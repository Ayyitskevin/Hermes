import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";

import type {
  SqlDatabase,
  SqlParameters,
  SqlRow,
  SqlRunResult,
} from "../../application/sql-database";
import type {
  JournalLedgerSnapshot,
  JournalPlaybookDefinitionRecord,
  ManualExecutionCommitResult,
} from "../../application/journal-store";
import { JournalImportError } from "../../application/journal-store";
import { JournalManualExecutionError } from "../../application/journal-store";
import { ManualExecutionExactEvidenceUnavailableError } from "../../application/journal-store";
import {
  JournalApplication,
  ManualExecutionCommitStatusUncertainError,
} from "../../application/journal-application";
import {
  createJournalExportArtifact,
  parseJournalArchive,
} from "../../application/journal-archive";
import { prepareCsvImport } from "../../application/prepare-csv-import";
import {
  type DailyJournalEntryInput,
  prepareDailyJournalEntry,
} from "../../application/prepare-daily-journal";
import {
  prepareManualExecution,
  type ManualExecutionInput,
  type PreparedManualExecution,
} from "../../application/prepare-manual-execution";
import { preparePlaybookDefinition } from "../../application/prepare-playbook-definition";
import {
  type PreparedTradeReview,
  prepareTradeReview,
  tradeReviewBatchRevision,
  type TradeReviewInput,
} from "../../application/prepare-trade-review";
import { MOBILE_SCHEMA_MIGRATIONS, sha256Hex } from "./schema";
import {
  SQLITE_JOURNAL_ARCHIVE_TABLES,
  type SqliteArchiveTable,
} from "./journal-archive";
import {
  SqliteJournalStore,
  type JournalStoreRuntime,
} from "./sqlite-journal-store";

const ROUND_TRIP_CSV = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
  + "fill-1,AAPL,BTO,2,100,0.10,USD,2026-07-01T13:30:00Z\r\n"
  + "fill-2,AAPL,STC,2,110,0.10,USD,2026-07-01T14:30:00Z";

const sqlJs = initSqlJs();

class SqlJsDatabase implements SqlDatabase {
  private inTransaction = false;
  private closed = false;

  constructor(private readonly database: Database) {}

  async execute(statement: string): Promise<SqlRunResult> {
    this.assertOpen();
    this.database.run(statement);
    return { changes: this.database.getRowsModified() };
  }

  async run(statement: string, values: SqlParameters = []): Promise<SqlRunResult> {
    this.assertOpen();
    this.database.run(statement, [...values]);
    return { changes: this.database.getRowsModified() };
  }

  async query<Row extends SqlRow>(
    statement: string,
    values: SqlParameters = [],
  ): Promise<readonly Row[]> {
    this.assertOpen();
    const prepared = this.database.prepare(statement);
    try {
      prepared.bind([...values]);
      const rows: Row[] = [];
      while (prepared.step()) {
        rows.push(prepared.getAsObject() as Row);
      }
      return rows;
    } finally {
      prepared.free();
    }
  }

  async transaction<Result>(operation: () => Promise<Result>): Promise<Result> {
    this.assertOpen();
    if (this.inTransaction) throw new Error("Nested test transactions are not supported.");
    this.database.run("BEGIN IMMEDIATE");
    this.inTransaction = true;
    try {
      const result = await operation();
      this.database.run("COMMIT");
      return result;
    } catch (error) {
      this.database.run("ROLLBACK");
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.inTransaction) throw new Error("Cannot close during a test transaction.");
    this.database.close();
    this.closed = true;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("The SQL.js test database is closed.");
  }
}

class RestoreFaultDatabase implements SqlDatabase {
  private failExecutionInsertAt: number | null = null;
  private executionInsertCount = 0;
  private failPlaybookRuleInsertAt: number | null = null;
  private playbookRuleInsertCount = 0;
  private failNextQuery = false;
  private armPostCommitVerificationFailure = false;
  private loseNextTransactionResponse = false;

  constructor(private readonly delegate: SqlDatabase) {}

  failOnExecutionInsert(number: number): void {
    this.failExecutionInsertAt = number;
    this.executionInsertCount = 0;
  }
  failOnPlaybookRuleInsert(number: number): void {
    this.failPlaybookRuleInsertAt = number;
    this.playbookRuleInsertCount = 0;
  }


  loseNextCommittedResponse(): void {
    this.loseNextTransactionResponse = true;
  }

  failNextPostCommitVerification(): void {
    this.armPostCommitVerificationFailure = true;
  }

  async execute(statement: string): Promise<SqlRunResult> {
    return this.delegate.execute(statement);
  }

  async run(statement: string, values: SqlParameters = []): Promise<SqlRunResult> {
    if (
      this.failExecutionInsertAt !== null
      && statement.startsWith('INSERT INTO "executions"')
    ) {
      this.executionInsertCount += 1;
      if (this.executionInsertCount === this.failExecutionInsertAt) {
        this.failExecutionInsertAt = null;
        throw new Error("Injected restore insert failure.");
      }
    }
    if (
      this.failPlaybookRuleInsertAt !== null
      && statement.startsWith("INSERT INTO playbook_definition_rules")
    ) {
      this.playbookRuleInsertCount += 1;
      if (this.playbookRuleInsertCount === this.failPlaybookRuleInsertAt) {
        this.failPlaybookRuleInsertAt = null;
        throw new Error("Injected playbook rule insert failure.");
      }
    }
    return this.delegate.run(statement, values);
  }

  async query<Row extends SqlRow>(
    statement: string,
    values: SqlParameters = [],
  ): Promise<readonly Row[]> {
    if (this.failNextQuery) {
      this.failNextQuery = false;
      throw new Error("Injected deterministic post-commit verification failure.");
    }
    return this.delegate.query<Row>(statement, values);
  }

  async transaction<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = await this.delegate.transaction(operation);
    if (this.armPostCommitVerificationFailure) {
      this.armPostCommitVerificationFailure = false;
      this.failNextQuery = true;
    }
    if (this.loseNextTransactionResponse) {
      this.loseNextTransactionResponse = false;
      throw new Error("Injected committed response loss.");
    }
    return result;
  }

  async close(): Promise<void> {
    await this.delegate.close();
  }
}

interface StoreOperationGate {
  readonly started: Promise<void>;
  readonly released: Promise<void>;
  isStarted(): boolean;
  signalStarted(): void;
  release(): void;
}

function createStoreOperationGate(): StoreOperationGate {
  let startedSignaled = false;
  let resolveStarted = (): void => undefined;
  let release = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    resolveStarted = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    started,
    released,
    isStarted: () => startedSignaled,
    signalStarted() {
      startedSignaled = true;
      resolveStarted();
    },
    release,
  };
}

class BlockingStoreOperationDatabase implements SqlDatabase {
  private acknowledgementGate: StoreOperationGate | null = null;
  private closeGate: StoreOperationGate | null = null;
  private transactionGate: StoreOperationGate | null = null;

  constructor(private readonly delegate: SqlDatabase) {}

  blockNextAcknowledgement(): StoreOperationGate {
    if (this.acknowledgementGate !== null) {
      throw new Error("An acknowledgement gate is already active.");
    }
    const gate = createStoreOperationGate();
    this.acknowledgementGate = gate;
    return gate;
  }

  blockNextTransaction(): StoreOperationGate {
    if (this.transactionGate !== null) {
      throw new Error("A transaction gate is already active.");
    }
    const gate = createStoreOperationGate();
    this.transactionGate = gate;
    return gate;
  }

  blockNextClose(): StoreOperationGate {
    if (this.closeGate !== null) {
      throw new Error("A close gate is already active.");
    }
    const gate = createStoreOperationGate();
    this.closeGate = gate;
    return gate;
  }

  async execute(statement: string): Promise<SqlRunResult> {
    return this.delegate.execute(statement);
  }

  async run(statement: string, values: SqlParameters = []): Promise<SqlRunResult> {
    const gate = this.acknowledgementGate;
    if (
      gate !== null
      && statement.startsWith("UPDATE manual_execution_submissions")
      && statement.includes("acknowledged_at_ms")
    ) {
      this.acknowledgementGate = null;
      gate.signalStarted();
      await gate.released;
    }
    return this.delegate.run(statement, values);
  }

  async query<Row extends SqlRow>(
    statement: string,
    values: SqlParameters = [],
  ): Promise<readonly Row[]> {
    return this.delegate.query<Row>(statement, values);
  }

  async transaction<Result>(operation: () => Promise<Result>): Promise<Result> {
    const gate = this.transactionGate;
    if (gate !== null) {
      this.transactionGate = null;
      gate.signalStarted();
      await gate.released;
    }
    return this.delegate.transaction(operation);
  }

  async close(): Promise<void> {
    const gate = this.closeGate;
    if (gate !== null) {
      this.closeGate = null;
      gate.signalStarted();
      await gate.released;
    }
    await this.delegate.close();
  }
}

function deterministicRuntime(): JournalStoreRuntime {
  let idSequence = 0;
  let clockMs = 1_800_000_000_000;
  return {
    nowMs() {
      const value = clockMs;
      clockMs += 1;
      return value;
    },
    newId(prefix) {
      idSequence += 1;
      return `${prefix}:test-${String(idSequence).padStart(4, "0")}`;
    },
  };
}

async function createHarness(
  runtime: JournalStoreRuntime = deterministicRuntime(),
  database?: SqlDatabase,
) {
  const SQL = await sqlJs;
  const resolvedDatabase = database ?? new SqlJsDatabase(new SQL.Database());
  await resolvedDatabase.execute("PRAGMA foreign_keys = ON");
  await resolvedDatabase.transaction(async () => {
    for (const migration of MOBILE_SCHEMA_MIGRATIONS) {
      for (const statement of migration.statements) {
        await resolvedDatabase.execute(statement);
      }
    }
    const current = MOBILE_SCHEMA_MIGRATIONS.at(-1);
    if (current === undefined) throw new Error("Test schema has no migrations.");
    await resolvedDatabase.execute(`PRAGMA user_version = ${current.toVersion}`);
  });
  return {
    database: resolvedDatabase,
    store: new SqliteJournalStore(resolvedDatabase, runtime),
  };
}

/** Read-only result fault: rewrites query rows without touching stored data. */
class FaultedQueryDatabase extends SqlJsDatabase {
  fault: ((statement: string, rows: readonly SqlRow[]) => readonly SqlRow[]) | null = null;
  runFault: ((statement: string, result: SqlRunResult) => SqlRunResult) | null = null;
  strongBinderQueries = 0;
  transitionUpdates = 0;

  override async query<Row extends SqlRow>(
    statement: string,
    values: SqlParameters = [],
  ): Promise<readonly Row[]> {
    if (statement.includes("instrument_quote_currency_code")) {
      this.strongBinderQueries += 1;
    }
    const rows = await super.query<Row>(statement, values);
    if (this.fault === null) return rows;
    return this.fault(statement, rows) as readonly Row[];
  }

  override async run(statement: string, values: SqlParameters = []): Promise<SqlRunResult> {
    if (statement.includes("SET state = 'committed'")) {
      this.transitionUpdates += 1;
    }
    const result = await super.run(statement, values);
    if (this.runFault === null) return result;
    return this.runFault(statement, result);
  }
}

class CountingSqliteStore extends SqliteJournalStore {
  commitCalls = 0;
  override async commitManualExecution(
    command: PreparedManualExecution,
  ): Promise<ManualExecutionCommitResult> {
    this.commitCalls += 1;
    return super.commitManualExecution(command);
  }
}

/**
 * Holds a transaction open after its operation completes, then forces a
 * rollback. A second store sharing the connection must fail safely instead
 * of reading the uncommitted work.
 */
class HoldingTransactionDatabase implements SqlDatabase {
  private pendingHold: { signal: () => void; released: Promise<void> } | null = null;

  constructor(private readonly delegate: SqlDatabase) {}

  holdNextTransaction(): { started: Promise<void>; release: () => void } {
    if (this.pendingHold !== null) throw new Error("A transaction hold is already armed.");
    let signal = (): void => undefined;
    let release = (): void => undefined;
    const started = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.pendingHold = { signal, released };
    return { started, release };
  }

  async execute(statement: string): Promise<SqlRunResult> {
    return this.delegate.execute(statement);
  }

  async run(statement: string, values: SqlParameters = []): Promise<SqlRunResult> {
    return this.delegate.run(statement, values);
  }

  async query<Row extends SqlRow>(
    statement: string,
    values: SqlParameters = [],
  ): Promise<readonly Row[]> {
    return this.delegate.query<Row>(statement, values);
  }

  async transaction<Result>(operation: () => Promise<Result>): Promise<Result> {
    const hold = this.pendingHold;
    this.pendingHold = null;
    return this.delegate.transaction(async () => {
      const result = await operation();
      if (hold !== null) {
        hold.signal();
        await hold.released;
        throw new Error("Test-induced rollback after the held transaction.");
      }
      return result;
    });
  }

  async close(): Promise<void> {
    return this.delegate.close();
  }
}

function preparedCsv(rawInput = ROUND_TRIP_CSV, sourceName = "fills.csv") {
  return prepareCsvImport({
    rawInput,
    sourceName,
    accountName: "Main brokerage",
    timeZone: "America/New_York",
    defaultCurrency: "USD",
  });
}

function preparedManual(
  submissionDigit: string,
  overrides: Partial<ManualExecutionInput> = {},
) {
  return prepareManualExecution({
    submissionId: submissionDigit.repeat(64),
    accountName: "Main brokerage",
    timeZone: "America/New_York",
    defaultCurrency: "USD",
    symbol: "AAPL",
    assetClass: "stock",
    side: "BUY",
    positionEffect: "OPEN",
    quantity: "2",
    price: "100",
    fee: "0.10",
    executedAt: "2026-07-01T09:30:00",
    ...overrides,
  });
}

function preparedPlaybookCreate(
  submissionDigit: string,
  name = "Momentum",
  rules: readonly string[] = ["Wait for confirmation", "Respect the stop"],
) {
  return preparePlaybookDefinition({
    submissionId: submissionDigit.repeat(64),
    action: "create",
    playbookId: null,
    expectedPreviousVersionId: null,
    name,
    rules,
  });
}

function preparedPlaybookRevision(
  submissionDigit: string,
  action: "edit" | "archive" | "restore",
  current: JournalPlaybookDefinitionRecord,
  overrides: { readonly name?: string; readonly rules?: readonly string[] } = {},
) {
  return preparePlaybookDefinition({
    submissionId: submissionDigit.repeat(64),
    action,
    playbookId: current.id,
    expectedPreviousVersionId: current.versionId,
    name: overrides.name ?? current.name,
    rules: overrides.rules ?? current.rules,
  });
}

function preparedReview(
  tradeSubjectId: string,
  submissionDigit: string,
  overrides: Partial<TradeReviewInput> = {},
): PreparedTradeReview {
  return prepareTradeReview({
    submissionId: submissionDigit.repeat(64),
    tradeSubjectId,
    expectedPreviousReviewId: null,
    state: "completed",
    note: "Waited for confirmation and managed the exit deliberately.",
    setup: "Opening-range breakout",
    mistakes: ["Late exit"],
    tags: ["A+ setup"],
    emotion: "Focused",
    playbook: {
      name: "Momentum",
      rules: [
        { name: "Wait for confirmation", outcome: "followed" },
        { name: "Respect the stop", outcome: "followed" },
      ],
    },
    initialRisk: { amount: "10", currency: "USD" },
    plannedStop: "95",
    ...overrides,
  });
}

function preparedReviewBatch(batchId: string, reviews: readonly PreparedTradeReview[]) {
  return {
    batchId,
    reviews,
    revision: tradeReviewBatchRevision(batchId, reviews),
  };
}

function preparedDailyEntry(
  submissionDigit: string,
  overrides: Partial<DailyJournalEntryInput> = {},
) {
  return prepareDailyJournalEntry({
    submissionId: submissionDigit.repeat(64),
    isoDate: "2026-07-13",
    expectedPreviousEntryId: null,
    state: "draft",
    title: "Protected the process",
    note: "Waited for confirmation.",
    emotion: "Focused",
    processScorePct: 88,
    tags: ["Patient"],
    ...overrides,
  });
}

async function scalar(database: SqlDatabase, statement: string): Promise<number | string | null> {
  const rows = await database.query<SqlRow>(statement);
  const first = rows[0];
  if (first === undefined) throw new Error(`Query returned no row: ${statement}`);
  const value = Object.values(first)[0];
  if (typeof value !== "number" && typeof value !== "string" && value !== null) {
    throw new Error(`Query returned an unsupported scalar: ${statement}`);
  }
  return value;
}

async function count(database: SqlDatabase, table: string): Promise<number> {
  const value = await scalar(database, `SELECT COUNT(*) AS count FROM ${table}`);
  if (typeof value !== "number") throw new Error(`Invalid count for ${table}`);
  return value;
}

async function expectHealthyDatabase(database: SqlDatabase): Promise<void> {
  expect(await scalar(database, "PRAGMA foreign_keys")).toBe(1);
  expect(await scalar(database, "PRAGMA quick_check")).toBe("ok");
  expect(await database.query("PRAGMA foreign_key_check")).toEqual([]);
}

describe("SqliteJournalStore", () => {
  it("loads an empty migrated journal without manufacturing state", async () => {
    const { database, store } = await createHarness();
    try {
      const ledger = await store.load();

      expect(ledger).toMatchObject({
        workspace: null,
        accounts: [],
        instruments: [],
        executions: [],
        imports: [],
      });
      expect(ledger.projection).toEqual({
        executions: [],
        trades: [],
        allocations: [],
        lotMatches: [],
        moneyTotals: [],
      });
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("persists, retries, rolls back around, and restores immutable daily-entry chains", async () => {
    const source = await createHarness();
    const destination = await createHarness();
    const replay = await createHarness();
    try {
      await expect(source.store.commitDailyJournalEntry(preparedDailyEntry("a")))
        .rejects.toMatchObject({ conflict: { code: "workspace_changed" } });
      expect(await count(source.database, "daily_journal_entry_versions")).toBe(0);

      const imported = await source.store.commitCsvImport(preparedCsv());
      const firstCommand = preparedDailyEntry("a");
      const first = await source.store.commitDailyJournalEntry(firstCommand);
      expect(first.ledger.dailyEntries).toEqual([
        expect.objectContaining({
          id: first.entryVersionId,
          version: 1,
          state: "draft",
          emotion: "Focused",
          tags: ["Patient"],
        }),
      ]);
      expect(await source.store.commitDailyJournalEntry(firstCommand)).toMatchObject({
        outcome: "duplicate",
        entryVersionId: first.entryVersionId,
      });
      await expect(source.store.commitDailyJournalEntry(preparedDailyEntry("a", {
        note: "Changed after the same submission ID was saved.",
      }))).rejects.toMatchObject({ conflict: { code: "submission_changed" } });

      const edit = await source.store.commitDailyJournalEntry(preparedDailyEntry("b", {
        expectedPreviousEntryId: first.entryVersionId,
        state: "completed",
        title: null,
        note: "Stayed patient and skipped a weak setup.",
        emotion: "focused",
        processScorePct: 93,
        tags: ["patient", "No trade"],
      }));
      expect(edit.ledger.dailyEntries).toEqual([
        expect.objectContaining({
          id: edit.entryVersionId,
          version: 2,
          state: "completed",
          emotion: "Focused",
          tags: ["Patient", "No trade"],
        }),
      ]);
      const beforeHistoricalReplay = await source.store.exportUserData();
      expect(await source.store.commitDailyJournalEntry(firstCommand)).toMatchObject({
        outcome: "duplicate",
        entryVersionId: first.entryVersionId,
        ledger: {
          dailyEntries: [expect.objectContaining({
            id: edit.entryVersionId,
            version: 2,
          })],
        },
      });
      expect((await source.store.exportUserData()).archive.stateSha256)
        .toBe(beforeHistoricalReplay.archive.stateSha256);
      expect(await count(source.database, "daily_journal_entry_versions")).toBe(2);
      expect(await count(source.database, "daily_journal_entry_heads")).toBe(1);
      expect(await count(source.database, "daily_journal_entry_term_assignments")).toBe(5);
      expect(await source.database.query(
        `SELECT version_number, supersedes_version_id
           FROM daily_journal_entry_versions ORDER BY version_number`,
      )).toEqual([
        { version_number: 1, supersedes_version_id: null },
        { version_number: 2, supersedes_version_id: first.entryVersionId },
      ]);

      const stateBeforeStale = (await source.store.exportUserData()).archive.stateSha256;
      await expect(source.store.commitDailyJournalEntry(preparedDailyEntry("c", {
        expectedPreviousEntryId: first.entryVersionId,
      }))).rejects.toMatchObject({ conflict: { code: "entry_changed" } });
      expect((await source.store.exportUserData()).archive.stateSha256).toBe(stateBeforeStale);
      await expect(source.database.run(
        "UPDATE daily_journal_entry_versions SET note_text = 'mutated' WHERE id = ?",
        [first.entryVersionId],
      )).rejects.toThrow(/immutable/i);

      const afterRollback = await source.store.rollbackImport(
        imported.receipt.id,
        "Daily reflections are not owned by CSV receipts",
      );
      expect(afterRollback.ledger.dailyEntries).toEqual([
        expect.objectContaining({ id: edit.entryVersionId, version: 2 }),
      ]);

      const artifact = await source.store.exportUserData();
      const prepared = await destination.store.prepareUserDataRestore(artifact.contents);
      const restored = await destination.store.commitUserDataRestore(prepared);
      expect(restored.ledger.dailyEntries).toEqual(afterRollback.ledger.dailyEntries);
      expect(await count(destination.database, "daily_journal_entry_versions")).toBe(2);
      expect(await count(destination.database, "daily_journal_entry_heads")).toBe(1);
      expect((await destination.store.exportUserData()).archive.stateSha256)
        .toBe(artifact.archive.stateSha256);

      const restoredHead = restored.ledger.dailyEntries[0];
      if (restoredHead === undefined) throw new Error("Restored daily-entry head is missing.");
      const continued = await destination.store.commitDailyJournalEntry(preparedDailyEntry("d", {
        expectedPreviousEntryId: restoredHead.id,
        state: "completed",
        title: null,
        note: "Continued after native restore.",
        emotion: "FOCUSED",
        processScorePct: 95,
        tags: ["PATIENT", "NO TRADE"],
      }));
      expect(continued.ledger.dailyEntries).toEqual([
        expect.objectContaining({
          version: 3,
          emotion: "Focused",
          tags: ["Patient", "No trade"],
        }),
      ]);
      expect(await count(destination.database, "daily_journal_entry_versions")).toBe(3);
      const continuedArtifact = await destination.store.exportUserData();
      const replayPrepared = await replay.store.prepareUserDataRestore(continuedArtifact.contents);
      const replayed = await replay.store.commitUserDataRestore(replayPrepared);
      expect(replayed.ledger.dailyEntries).toEqual(continued.ledger.dailyEntries);
      expect((await replay.store.exportUserData()).archive.stateSha256)
        .toBe(continuedArtifact.archive.stateSha256);
      await expectHealthyDatabase(source.database);
      await expectHealthyDatabase(destination.database);
      await expectHealthyDatabase(replay.database);
    } finally {
      await source.store.close();
      await destination.store.close();
      await replay.store.close();
    }
  });

  it("persists immutable review versions, exact risk metadata, and retry identity", async () => {
    const { database, store } = await createHarness();
    try {
      const imported = await store.commitCsvImport(preparedCsv());
      const tradeSubjectId = imported.ledger.tradeSubjects[0]?.tradeSubjectId;
      if (tradeSubjectId === undefined) throw new Error("Expected one durable trade subject.");
      const firstCommand = preparedReviewBatch("review-batch-one", [
        preparedReview(tradeSubjectId, "a"),
      ]);

      const first = await store.commitTradeReviews(firstCommand);
      const firstReview = first.ledger.tradeReviews[0];
      expect(first.outcome).toBe("committed");
      expect(firstReview).toMatchObject({
        tradeSubjectId,
        version: 1,
        state: "completed",
        setup: "Opening-range breakout",
        mistakes: ["Late exit"],
        emotion: "Focused",
        tags: ["A+ setup"],
        playbookName: "Momentum",
        initialRisk: { amount: "10", currency: "USD" },
        plannedStop: "95",
        resultRMetricId: "result-r",
        resultRMetricVersion: 1,
        percentReturnMetricId: "percent-return",
        percentReturnMetricVersion: 1,
      });
      expect(firstReview?.rules).toEqual([
        expect.objectContaining({ text: "Wait for confirmation", outcome: "followed" }),
        expect.objectContaining({ text: "Respect the stop", outcome: "followed" }),
      ]);

      const duplicate = await store.commitTradeReviews(firstCommand);
      expect(duplicate).toMatchObject({
        outcome: "duplicate",
        reviewIds: first.reviewIds,
      });
      expect(await count(database, "trade_review_versions")).toBe(1);

      const firstReviewId = firstReview?.id;
      if (firstReviewId === undefined) throw new Error("Expected the first review head.");
      const edit = preparedReviewBatch("review-batch-two", [
        preparedReview(tradeSubjectId, "b", {
          expectedPreviousReviewId: firstReviewId,
          note: "The plan worked; the final scale-out was still late.",
          tags: ["Needs work"],
          playbook: {
            name: "momentum",
            rules: [
              { name: "wait for confirmation", outcome: "followed" },
              { name: "respect the stop", outcome: "broken" },
            ],
          },
        }),
      ]);
      const edited = await store.commitTradeReviews(edit);
      expect(edited.ledger.tradeReviews).toHaveLength(1);
      expect(edited.ledger.tradeReviews[0]).toMatchObject({
        version: 2,
        note: "The plan worked; the final scale-out was still late.",
        tags: ["Needs work"],
      });
      expect(await count(database, "trade_review_versions")).toBe(2);
      expect(await count(database, "trade_review_heads")).toBe(1);
      expect(await database.query(
        "SELECT version_number, supersedes_version_id FROM trade_review_versions ORDER BY version_number",
      )).toEqual([
        { version_number: 1, supersedes_version_id: null },
        { version_number: 2, supersedes_version_id: firstReviewId },
      ]);
      await expect(database.run(
        "UPDATE trade_review_versions SET note_text = 'mutated' WHERE id = ?",
        [firstReviewId],
      )).rejects.toThrow(/immutable/);

      const recreated = new SqliteJournalStore(database, deterministicRuntime());
      const reloaded = await recreated.load();
      expect(reloaded.tradeReviews[0]).toMatchObject({
        id: edited.reviewIds[0],
        version: 2,
        playbookName: "Momentum",
      });
      const visibleEdit = reloaded.tradeReviews[0];
      if (visibleEdit === undefined) throw new Error("Expected the reloaded review head.");
      expect(prepareTradeReview({
        submissionId: edit.reviews[0]!.submissionId,
        tradeSubjectId: visibleEdit.tradeSubjectId,
        expectedPreviousReviewId: edit.reviews[0]!.expectedPreviousReviewId,
        state: visibleEdit.state,
        note: visibleEdit.note,
        setup: visibleEdit.setup,
        mistakes: visibleEdit.mistakes,
        tags: visibleEdit.tags,
        emotion: visibleEdit.emotion,
        playbook: visibleEdit.playbookName === null ? null : {
          name: visibleEdit.playbookName,
          rules: visibleEdit.rules.map((rule) => ({
            name: rule.text,
            outcome: rule.outcome,
          })),
        },
        initialRisk: visibleEdit.initialRisk,
        plannedStop: visibleEdit.plannedStop,
      }).revision).toBe(visibleEdit.revision);

      const beforeHistoricalReplay = await store.exportUserData();
      const historicalRetry = await store.commitTradeReviews(firstCommand);
      expect(historicalRetry).toMatchObject({
        outcome: "duplicate",
        reviewIds: first.reviewIds,
        ledger: {
          tradeReviews: [expect.objectContaining({
            id: edited.reviewIds[0],
            version: 2,
          })],
        },
      });
      expect((await store.exportUserData()).archive.stateSha256)
        .toBe(beforeHistoricalReplay.archive.stateSha256);
      expect(await count(database, "trade_review_versions")).toBe(2);
      expect(await count(database, "trade_review_heads")).toBe(1);
      expect(await database.query(
        `SELECT submission_id, version_number
           FROM trade_review_versions ORDER BY version_number`,
      )).toEqual([
        { submission_id: firstCommand.reviews[0]?.submissionId, version_number: 1 },
        { submission_id: edit.reviews[0]?.submissionId, version_number: 2 },
      ]);

      const validTamperBase = preparedReview(tradeSubjectId, "c", {
        expectedPreviousReviewId: visibleEdit.id,
      });
      const tampered = {
        ...validTamperBase,
        note: "Changed after the immutable review command was prepared.",
      };
      await expect(store.commitTradeReviews(preparedReviewBatch(
        "tampered-review",
        [tampered],
      ))).rejects.toMatchObject({ conflict: { code: "review_changed" } });
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("keeps repeated stale review predecessors out of a v1-to-v4 immutable chain", async () => {
    const { database, store } = await createHarness();
    try {
      const imported = await store.commitCsvImport(preparedCsv());
      const tradeSubjectId = imported.ledger.tradeSubjects[0]?.tradeSubjectId;
      if (tradeSubjectId === undefined) throw new Error("Expected one durable trade subject.");
      const executionsBefore = imported.ledger.executions;

      const first = await store.commitTradeReviews(preparedReviewBatch("race-v1", [
        preparedReview(tradeSubjectId, "a", {
          state: "draft",
          note: "Original review.",
        }),
      ]));
      const firstId = first.reviewIds[0];
      if (firstId === undefined) throw new Error("Expected review version one.");
      const second = await store.commitTradeReviews(preparedReviewBatch("race-v2", [
        preparedReview(tradeSubjectId, "b", {
          expectedPreviousReviewId: firstId,
          note: "First competing completed review.",
        }),
      ]));
      const secondId = second.reviewIds[0];
      if (secondId === undefined) throw new Error("Expected review version two.");

      const beforeFirstStale = await store.exportUserData();
      await expect(store.commitTradeReviews(preparedReviewBatch("stale-from-v1", [
        preparedReview(tradeSubjectId, "c", {
          expectedPreviousReviewId: firstId,
          note: "This stale version-one successor must not commit.",
        }),
      ]))).rejects.toMatchObject({ conflict: { code: "review_changed" } });
      expect((await store.exportUserData()).archive.stateSha256)
        .toBe(beforeFirstStale.archive.stateSha256);

      const third = await store.commitTradeReviews(preparedReviewBatch("race-v3", [
        preparedReview(tradeSubjectId, "d", {
          expectedPreviousReviewId: secondId,
          note: "Second competing completed review.",
        }),
      ]));
      const thirdId = third.reviewIds[0];
      if (thirdId === undefined) throw new Error("Expected review version three.");

      const beforeSecondStale = await store.exportUserData();
      await expect(store.commitTradeReviews(preparedReviewBatch("stale-from-v2", [
        preparedReview(tradeSubjectId, "e", {
          expectedPreviousReviewId: secondId,
          note: "This stale version-two successor must not commit.",
        }),
      ]))).rejects.toMatchObject({ conflict: { code: "review_changed" } });
      expect((await store.exportUserData()).archive.stateSha256)
        .toBe(beforeSecondStale.archive.stateSha256);

      const fourth = await store.commitTradeReviews(preparedReviewBatch("race-v4", [
        preparedReview(tradeSubjectId, "f", {
          expectedPreviousReviewId: thirdId,
          note: "The explicitly reconciled completed review.",
          setup: "Reconciled setup",
          tags: ["Local final"],
        }),
      ]));
      const fourthId = fourth.reviewIds[0];
      if (fourthId === undefined) throw new Error("Expected review version four.");
      expect(fourth.ledger.tradeReviews).toEqual([
        expect.objectContaining({
          id: fourthId,
          version: 4,
          state: "completed",
          note: "The explicitly reconciled completed review.",
          setup: "Reconciled setup",
          tags: ["Local final"],
        }),
      ]);
      expect(fourth.ledger.executions).toEqual(executionsBefore);
      expect(await database.query(
        `SELECT id, version_number, supersedes_version_id
           FROM trade_review_versions
          ORDER BY version_number`,
      )).toEqual([
        { id: firstId, version_number: 1, supersedes_version_id: null },
        { id: secondId, version_number: 2, supersedes_version_id: firstId },
        { id: thirdId, version_number: 3, supersedes_version_id: secondId },
        { id: fourthId, version_number: 4, supersedes_version_id: thirdId },
      ]);
      expect(await count(database, "trade_review_heads")).toBe(1);
      expect(await count(database, "trade_review_versions")).toBe(4);
      expect(await database.query(
        `SELECT submission_id, id
           FROM trade_review_versions
          ORDER BY version_number`,
      )).toEqual([
        { submission_id: "a".repeat(64), id: firstId },
        { submission_id: "b".repeat(64), id: secondId },
        { submission_id: "d".repeat(64), id: thirdId },
        { submission_id: "f".repeat(64), id: fourthId },
      ]);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("exports complete SQLite facts and history beyond the current read model", async () => {
    const { database, store } = await createHarness();
    try {
      const imported = await store.commitCsvImport(preparedCsv());
      const tradeSubjectId = imported.ledger.tradeSubjects[0]?.tradeSubjectId;
      if (tradeSubjectId === undefined) throw new Error("Expected one durable trade subject.");

      const manualCommand = preparedManual("9", {
        symbol: "MSFT",
        assetClass: "etf",
        quantity: "1",
        price: "400",
        fee: "0",
        executedAt: "2026-07-02T09:30:00",
      });
      const manual = await store.commitManualExecution(manualCommand);

      const first = await store.commitTradeReviews(preparedReviewBatch("export-review-one", [
        preparedReview(tradeSubjectId, "d"),
      ]));
      const firstReviewId = first.reviewIds[0];
      if (firstReviewId === undefined) throw new Error("Expected the first review version.");

      const second = await store.commitTradeReviews(preparedReviewBatch("export-review-two", [
        preparedReview(tradeSubjectId, "e", {
          expectedPreviousReviewId: firstReviewId,
          note: "The exit followed the plan, but the stop rule needs work.",
          tags: ["Needs work"],
          playbook: {
            name: "momentum",
            rules: [
              { name: "wait for confirmation", outcome: "followed" },
              { name: "respect the stop", outcome: "broken" },
            ],
          },
        }),
      ]));
      const secondReviewId = second.reviewIds[0];
      if (secondReviewId === undefined) throw new Error("Expected the second review version.");

      const visible = await store.load();
      expect(visible.tradeReviews.map((review) => review.id)).toEqual([secondReviewId]);

      const artifact = await store.exportUserData();
      const archive = parseJournalArchive(artifact.contents);
      expect(archive).toEqual(artifact.archive);
      expect(artifact.mediaType).toBe("application/vnd.hermes.journal+json");
      expect(archive.payload).toMatchObject({ kind: "sqlite-table-set", version: 2 });
      expect(archive.stateSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(archive.reportSha256).toMatch(/^[0-9a-f]{64}$/);

      const data = archive.payload.data as unknown as {
        readonly tableFormatVersion: number;
        readonly tables: readonly SqliteArchiveTable[];
      };
      expect(data.tableFormatVersion).toBe(1);
      expect(data.tables.map((table) => table.name)).toEqual(SQLITE_JOURNAL_ARCHIVE_TABLES);

      const tableRows = (name: typeof SQLITE_JOURNAL_ARCHIVE_TABLES[number]) => {
        const table = data.tables.find((candidate) => candidate.name === name);
        if (table === undefined) throw new Error("Missing exported SQLite table " + name + ".");
        return table.rows.map((row) => Object.fromEntries(table.columns.map((column, index) => [
          column.name,
          row[index] ?? null,
        ])));
      };

      expect(tableRows("import_batches")).toEqual([
        expect.objectContaining({
          source_kind: "generic_csv",
          source_name: "fills.csv",
          parser_id: "generic-csv",
          parser_version: "1",
          mapping_json: expect.stringContaining("\"timeZone\":\"America/New_York\""),
        }),
      ]);
      expect(tableRows("import_source_rows")).toEqual(expect.arrayContaining([
        expect.objectContaining({
          row_ordinal: "1",
          source_text: "fill-1,AAPL,BTO,2,100,0.10,USD,2026-07-01T13:30:00Z\r\n",
        }),
        expect.objectContaining({
          row_ordinal: "2",
          source_text: "fill-2,AAPL,STC,2,110,0.10,USD,2026-07-01T14:30:00Z",
        }),
      ]));
      expect(tableRows("execution_sources").map((row) => row.source_kind).sort()).toEqual([
        "import",
        "import",
        "manual",
      ]);
      expect(tableRows("manual_execution_submissions")).toEqual([
        expect.objectContaining({
          submission_id: manualCommand.submissionId,
          state: "committed",
          execution_id: manual.executionId,
          command_json: expect.stringContaining("\"symbol\":\"MSFT\""),
        }),
      ]);

      expect(tableRows("trade_review_versions")).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: firstReviewId,
          version_number: "1",
          supersedes_version_id: null,
          note_text: "Waited for confirmation and managed the exit deliberately.",
          result_r_metric_id: "result-r",
          result_r_metric_version: "1",
          percent_return_metric_id: "percent-return",
          percent_return_metric_version: "1",
        }),
        expect.objectContaining({
          id: secondReviewId,
          version_number: "2",
          supersedes_version_id: firstReviewId,
          note_text: "The exit followed the plan, but the stop rule needs work.",
        }),
      ]));
      expect(tableRows("trade_review_heads")).toEqual([
        expect.objectContaining({ review_version_id: secondReviewId }),
      ]);
      expect(tableRows("review_terms").map((row) => row.name).sort()).toEqual([
        "A+ setup",
        "Focused",
        "Late exit",
        "Needs work",
        "Opening-range breakout",
      ]);
      expect(tableRows("playbooks")).toEqual([
        expect.objectContaining({ name: "Momentum", normalized_name: "momentum" }),
      ]);
      expect(tableRows("playbook_rules").map((row) => row.rule_text).sort()).toEqual([
        "Respect the stop",
        "Wait for confirmation",
      ]);
      expect(tableRows("trade_review_term_assignments")).toHaveLength(8);
      expect(tableRows("trade_review_rule_results").map((row) => row.outcome).sort()).toEqual([
        "broken",
        "followed",
        "followed",
        "followed",
      ]);

      expect(tableRows("metric_definitions")).toEqual(expect.arrayContaining([
        expect.objectContaining({
          metric_id: "result-r",
          version: "1",
          fraction_digits: "12",
          rounding_mode: "half_away_from_zero",
          description: expect.stringContaining("initial risk"),
        }),
        expect.objectContaining({
          metric_id: "percent-return",
          version: "1",
          fraction_digits: "12",
          rounding_mode: "half_away_from_zero",
          description: expect.stringContaining("entry notional"),
        }),
      ]));
      expect(archive.summary).toEqual({
        workspaceName: "My Journal",
        currency: "USD",
        timeZone: "America/New_York",
        accounts: "1",
        activeExecutions: "3",
        executionVersions: "3",
        importReceipts: "1",
        rolledBackImports: "0",
        currentReviews: "1",
        reviewVersions: "2",
        reviewTerms: "5",
        playbooks: "1",
        attachments: "0",
        attachmentBytes: "0",
      });
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });


  it("previews by rollback, atomically restores review history, and reconciles retry", async () => {
    const source = await createHarness();
    const destination = await createHarness();
    const staleDestination = await createHarness();
    const otherSource = await createHarness();
    try {
      const imported = await source.store.commitCsvImport(preparedCsv());
      const tradeSubjectId = imported.ledger.tradeSubjects[0]?.tradeSubjectId;
      if (tradeSubjectId === undefined) throw new Error("Expected a restorable trade subject.");
      await source.store.commitManualExecution(preparedManual("6", {
        symbol: "MSFT",
        assetClass: "stock",
        quantity: "1",
        price: "400",
        fee: "0",
        executedAt: "2026-07-02T09:30:00",
      }));
      const first = await source.store.commitTradeReviews(preparedReviewBatch(
        "restore-review-one",
        [preparedReview(tradeSubjectId, "1")],
      ));
      const firstReviewId = first.reviewIds[0];
      if (firstReviewId === undefined) throw new Error("Expected restore review version one.");
      const second = await source.store.commitTradeReviews(preparedReviewBatch(
        "restore-review-two",
        [preparedReview(tradeSubjectId, "2", {
          expectedPreviousReviewId: firstReviewId,
          note: "Second immutable restore version.",
          tags: ["Needs work"],
        })],
      ));
      const secondReviewId = second.reviewIds[0];
      if (secondReviewId === undefined) throw new Error("Expected restore review version two.");
      await source.store.commitTradeReviews(preparedReviewBatch(
        "restore-review-three",
        [preparedReview(tradeSubjectId, "3", {
          expectedPreviousReviewId: secondReviewId,
          note: "Third immutable restore version.",
          tags: ["Reviewed"],
        })],
      ));
      await source.database.run(
        "UPDATE workspaces SET created_at_ms = CAST(? AS INTEGER), updated_at_ms = CAST(? AS INTEGER)",
        ["9007199254740993", "9007199254740993"],
      );
      await source.database.run(
        `INSERT INTO execution_fee_components (
           execution_version_id, workspace_id, component_ordinal,
           category, currency_code, cost_minor
         )
         SELECT id, workspace_id, 98, 'other', quote_currency_code, CAST(? AS INTEGER)
           FROM execution_versions ORDER BY id LIMIT 1`,
        ["-9223372036854775808"],
      );
      await source.database.run(
        `INSERT INTO execution_fee_components (
           execution_version_id, workspace_id, component_ordinal,
           category, currency_code, cost_minor
         )
         SELECT id, workspace_id, 99, 'other', quote_currency_code, CAST(? AS INTEGER)
           FROM execution_versions ORDER BY id LIMIT 1`,
        ["9223372036854775807"],
      );
      const artifact = await source.store.exportUserData();

      const baseline = await destination.store.exportUserData();
      const migrationRowsBefore = await destination.database.query(
        "SELECT version, name, checksum_sha256, applied_at_ms FROM schema_migrations ORDER BY version",
      );
      const prepared = await destination.store.prepareUserDataRestore(artifact.contents);
      expect(prepared.preview).toMatchObject({
        target: "empty",
        payloadKind: "sqlite-table-set",
        payloadVersion: 2,
        stateSha256: artifact.archive.stateSha256,
        reportSha256: artifact.archive.reportSha256,
        summary: artifact.archive.summary,
      });

      await expect(destination.store.commitUserDataRestore({
        ...prepared,
        contents: "not the previewed archive",
      })).rejects.toMatchObject({ conflict: { code: "preview_changed" } });

      const afterPreview = await destination.store.exportUserData();
      expect(afterPreview.archive.stateSha256).toBe(baseline.archive.stateSha256);
      expect(afterPreview.archive.reportSha256).toBe(baseline.archive.reportSha256);
      expect(await count(destination.database, "workspaces")).toBe(0);
      expect(await count(destination.database, "trade_review_versions")).toBe(0);
      expect(await destination.database.query(
        "SELECT version, name, checksum_sha256, applied_at_ms FROM schema_migrations ORDER BY version",
      )).toEqual(migrationRowsBefore);

      const restored = await destination.store.commitUserDataRestore(prepared);
      expect(restored).toMatchObject({
        outcome: "committed",
        stateSha256: artifact.archive.stateSha256,
        reportSha256: artifact.archive.reportSha256,
      });
      expect(restored.ledger.tradeReviews).toEqual([
        expect.objectContaining({
          version: 3,
          note: "Third immutable restore version.",
          tags: ["Reviewed"],
        }),
      ]);
      expect(await count(destination.database, "trade_review_versions")).toBe(3);
      expect(await count(destination.database, "trade_review_heads")).toBe(1);
      expect(await destination.database.query(
        `SELECT version_number, supersedes_version_id
           FROM trade_review_versions ORDER BY version_number`,
      )).toEqual([
        { version_number: 1, supersedes_version_id: null },
        { version_number: 2, supersedes_version_id: firstReviewId },
        { version_number: 3, supersedes_version_id: secondReviewId },
      ]);
      expect(await destination.database.query(
        "SELECT version, name, checksum_sha256, applied_at_ms FROM schema_migrations ORDER BY version",
      )).toEqual(migrationRowsBefore);
      expect(await scalar(
        destination.database,
        "SELECT CAST(created_at_ms AS TEXT) FROM workspaces",
      )).toBe("9007199254740993");
      expect(await destination.database.query(
        `SELECT CAST(cost_minor AS TEXT) AS cost_minor_text
           FROM execution_fee_components
          WHERE cost_minor IN (CAST(? AS INTEGER), CAST(? AS INTEGER))
          ORDER BY cost_minor`,
        ["-9223372036854775808", "9223372036854775807"],
      )).toEqual([
        { cost_minor_text: "-9223372036854775808" },
        { cost_minor_text: "9223372036854775807" },
      ]);

      const destinationArtifact = await destination.store.exportUserData();
      expect(destinationArtifact.archive.stateSha256).toBe(artifact.archive.stateSha256);
      expect(destinationArtifact.archive.reportSha256).toBe(artifact.archive.reportSha256);
      expect(destinationArtifact.archive.summary).toEqual(artifact.archive.summary);
      const retry = await destination.store.commitUserDataRestore(prepared);
      expect(retry.outcome).toBe("already-restored");
      expect(await count(destination.database, "trade_review_versions")).toBe(3);

      await otherSource.store.commitManualExecution(preparedManual("7", {
        symbol: "NVDA",
      }));
      const differentArtifact = await otherSource.store.exportUserData();
      await expect(destination.store.prepareUserDataRestore(differentArtifact.contents))
        .rejects.toMatchObject({ conflict: { code: "journal_not_empty" } });

      const stalePrepared = await staleDestination.store.prepareUserDataRestore(artifact.contents);
      await staleDestination.store.commitManualExecution(preparedManual("8", {
        symbol: "META",
      }));
      await expect(staleDestination.store.commitUserDataRestore(stalePrepared))
        .rejects.toMatchObject({ conflict: { code: "journal_not_empty" } });
      expect((await staleDestination.store.load()).instruments.map((item) => item.symbol))
        .toEqual(["META"]);
      await expectHealthyDatabase(destination.database);
      await expectHealthyDatabase(staleDestination.database);
    } finally {
      await source.store.close();
      await destination.store.close();
      await staleDestination.store.close();
      await otherSource.store.close();
    }
  });
  it("rolls back an injected partial replay and reconciles a lost commit response", async () => {
    const source = await createHarness();
    const failedHarness = await createHarness();
    const lostHarness = await createHarness();
    const failedDatabase = new RestoreFaultDatabase(failedHarness.database);
    const lostDatabase = new RestoreFaultDatabase(lostHarness.database);
    const failedStore = new SqliteJournalStore(failedDatabase, deterministicRuntime());
    const lostStore = new SqliteJournalStore(lostDatabase, deterministicRuntime());
    try {
      await source.store.commitCsvImport(preparedCsv());
      const artifact = await source.store.exportUserData();

      const failedPrepared = await failedStore.prepareUserDataRestore(artifact.contents);
      failedDatabase.failOnExecutionInsert(2);
      await expect(failedStore.commitUserDataRestore(failedPrepared))
        .rejects.toMatchObject({ conflict: { code: "verification_failed" } });
      expect(await count(failedHarness.database, "workspaces")).toBe(0);
      expect(await count(failedHarness.database, "executions")).toBe(0);
      expect(await count(failedHarness.database, "execution_versions")).toBe(0);
      expect((await failedStore.commitUserDataRestore(failedPrepared)).outcome)
        .toBe("committed");
      expect(await count(failedHarness.database, "executions")).toBe(2);

      const lostPrepared = await lostStore.prepareUserDataRestore(artifact.contents);
      lostDatabase.loseNextCommittedResponse();
      await expect(lostStore.commitUserDataRestore(lostPrepared))
        .rejects.toThrow(/committed response loss/i);
      expect(await count(lostHarness.database, "executions")).toBe(2);
      const reconciled = await lostStore.commitUserDataRestore(lostPrepared);
      expect(reconciled.outcome).toBe("already-restored");
      expect(reconciled.stateSha256).toBe(artifact.archive.stateSha256);
      expect(reconciled.reportSha256).toBe(artifact.archive.reportSha256);
      await expectHealthyDatabase(failedHarness.database);
      await expectHealthyDatabase(lostHarness.database);
    } finally {
      await source.store.close();
      await failedStore.close();
      await lostStore.close();
    }
  });

  it("leaves fresh post-commit failures raw for reconciliation retry", async () => {
    const source = await createHarness();
    const destination = await createHarness();
    const faultDatabase = new RestoreFaultDatabase(destination.database);
    const store = new SqliteJournalStore(faultDatabase, deterministicRuntime());
    try {
      await source.store.commitCsvImport(preparedCsv());
      const artifact = await source.store.exportUserData();
      const prepared = await store.prepareUserDataRestore(artifact.contents);

      faultDatabase.failNextPostCommitVerification();
      await expect(store.commitUserDataRestore(prepared)).rejects.toMatchObject({
        name: "Error",
        message: expect.stringMatching(/post-commit verification failure/i),
      });
      expect(await count(destination.database, "executions")).toBe(2);
      expect((await store.commitUserDataRestore(prepared)).outcome).toBe("already-restored");
      await expectHealthyDatabase(destination.database);
    } finally {
      await source.store.close();
      await store.close();
    }
  });

  it("keeps an earlier acknowledgement outside restore preview rollback", async () => {
    const source = await createHarness();
    const destination = await createHarness();
    const database = new BlockingStoreOperationDatabase(destination.database);
    const store = new SqliteJournalStore(database, deterministicRuntime());
    let acknowledgementGate: StoreOperationGate | null = null;
    let restoreGate: StoreOperationGate | null = null;
    let acknowledgement: Promise<void> | null = null;
    let preview: Promise<unknown> | null = null;
    try {
      await source.store.commitCsvImport(preparedCsv());
      const artifact = await source.store.exportUserData();
      const command = preparedManual("8", { symbol: "META" });
      await store.commitManualExecution(command);

      acknowledgementGate = database.blockNextAcknowledgement();
      restoreGate = database.blockNextTransaction();
      acknowledgement = store.acknowledgeManualExecution(command.submissionId);
      await acknowledgementGate.started;
      preview = store.prepareUserDataRestore(artifact.contents);
      await Promise.resolve();
      expect(restoreGate.isStarted()).toBe(false);

      acknowledgementGate.release();
      await acknowledgement;
      acknowledgement = null;
      await restoreGate.started;
      restoreGate.release();
      await expect(preview).rejects.toMatchObject({
        conflict: { code: "journal_not_empty" },
      });
      preview = null;
      expect(await store.loadUnacknowledgedManualExecutions()).toEqual([]);
      expect(await scalar(
        destination.database,
        "SELECT COUNT(*) FROM manual_execution_submissions WHERE acknowledged_at_ms IS NOT NULL",
      )).toBe(1);
    } finally {
      acknowledgementGate?.release();
      restoreGate?.release();
      if (acknowledgement !== null) await acknowledgement.catch(() => undefined);
      if (preview !== null) await preview.catch(() => undefined);
      await source.store.close();
      await store.close();
    }
  });

  it("queues regular work behind a restore that reserved the store", async () => {
    const source = await createHarness();
    const destination = await createHarness();
    const database = new BlockingStoreOperationDatabase(destination.database);
    const store = new SqliteJournalStore(database, deterministicRuntime());
    await source.store.commitCsvImport(preparedCsv());
    const artifact = await source.store.exportUserData();
    const gate = database.blockNextTransaction();
    const preview = store.prepareUserDataRestore(artifact.contents);
    let loadSettled = false;
    let load: Promise<JournalLedgerSnapshot> | null = null;
    try {
      await gate.started;
      load = store.load().finally(() => {
        loadSettled = true;
      });
      await Promise.resolve();
      expect(loadSettled).toBe(false);

      gate.release();
      expect((await preview).preview.target).toBe("empty");
      expect((await load).workspace).toBeNull();
      load = null;
    } finally {
      gate.release();
      await preview.catch(() => undefined);
      if (load !== null) await load.catch(() => undefined);
      await source.store.close();
      await store.close();
    }
  });

  it("queues close behind earlier work and rejects work requested after close", async () => {
    const destination = await createHarness();
    const database = new BlockingStoreOperationDatabase(destination.database);
    const store = new SqliteJournalStore(database, deterministicRuntime());
    const command = preparedManual("9", { symbol: "MSFT" });
    await store.commitManualExecution(command);
    const acknowledgementGate = database.blockNextAcknowledgement();
    const closeGate = database.blockNextClose();
    const acknowledgement = store.acknowledgeManualExecution(command.submissionId);
    await acknowledgementGate.started;
    const closing = store.close();
    try {
      await Promise.resolve();
      expect(closeGate.isStarted()).toBe(false);
      await expect(store.load()).rejects.toThrow(/store is closing/i);
      await expect(store.prepareUserDataRestore("not parsed while closing")).rejects.toMatchObject({
        name: "Error",
        message: expect.stringMatching(/store is closing/i),
      });

      acknowledgementGate.release();
      await acknowledgement;
      await closeGate.started;
      expect(await scalar(
        destination.database,
        "SELECT COUNT(*) FROM manual_execution_submissions WHERE acknowledged_at_ms IS NOT NULL",
      )).toBe(1);
      closeGate.release();
      await closing;
    } finally {
      acknowledgementGate.release();
      closeGate.release();
      await Promise.allSettled([acknowledgement, closing]);
      await store.close().catch(() => undefined);
    }
  });

  it("rolls back source state that the current mobile workspace cannot render", async () => {
    const source = await createHarness();
    const destination = await createHarness();
    try {
      await source.store.commitManualExecution(preparedManual("4"));
      await source.database.run(
        "UPDATE workspaces SET time_zone_id = ?",
        ["Mars/Olympus"],
      );
      const artifact = await source.store.exportUserData();

      await expect(destination.store.prepareUserDataRestore(artifact.contents))
        .rejects.toMatchObject({
          conflict: {
            code: "verification_failed",
            message: expect.stringMatching(/unsupported time zone/i),
          },
        });
      expect(await count(destination.database, "workspaces")).toBe(0);
      expect(await count(destination.database, "executions")).toBe(0);
      await expectHealthyDatabase(destination.database);
    } finally {
      await source.store.close();
      await destination.store.close();
    }
  });

  it("rejects a self-consistent false report claim and rolls the preview back", async () => {
    const source = await createHarness();
    const destination = await createHarness();
    try {
      await source.store.commitManualExecution(preparedManual("5"));
      const artifact = await source.store.exportUserData();
      const archive = artifact.archive;
      const falseReport = createJournalExportArtifact({
        kind: archive.kind,
        formatVersion: archive.formatVersion,
        exportedAtUs: archive.exportedAtUs,
        source: archive.source,
        payload: archive.payload,
        attachments: archive.attachments,
        summary: archive.summary,
        stateSha256: archive.stateSha256,
        reportSha256: "f".repeat(64),
      });

      await expect(destination.store.prepareUserDataRestore(falseReport.contents))
        .rejects.toMatchObject({
          conflict: {
            code: "verification_failed",
            message: expect.stringMatching(/report digest/i),
          },
        });
      expect(await count(destination.database, "workspaces")).toBe(0);
      expect(await count(destination.database, "executions")).toBe(0);
      await expectHealthyDatabase(destination.database);
    } finally {
      await source.store.close();
      await destination.store.close();
    }
  });

  it("rolls back every review in a batch when a later optimistic head is stale", async () => {
    const { database, store } = await createHarness();
    const twoTrades = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "a-in,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "a-out,AAPL,STC,1,110,0,USD,2026-07-01T14:30:00Z\r\n"
      + "m-in,MSFT,BTO,1,400,0,USD,2026-07-01T15:30:00Z\r\n"
      + "m-out,MSFT,STC,1,410,0,USD,2026-07-01T16:30:00Z";
    try {
      const imported = await store.commitCsvImport(preparedCsv(twoTrades));
      const firstSubject = imported.ledger.tradeSubjects[0]?.tradeSubjectId;
      const secondSubject = imported.ledger.tradeSubjects[1]?.tradeSubjectId;
      if (firstSubject === undefined || secondSubject === undefined) {
        throw new Error("Expected two durable trade subjects.");
      }
      const initialReview = preparedReview(firstSubject, "c");
      await store.commitTradeReviews(preparedReviewBatch("initial-review", [initialReview]));
      const versionCount = await count(database, "trade_review_versions");
      const termCount = await count(database, "review_terms");

      await expect(store.commitTradeReviews(preparedReviewBatch("mixed-retry", [
        initialReview,
        preparedReview(secondSubject, "d", { setup: "Pullback" }),
      ]))).rejects.toMatchObject({ conflict: { code: "submission_changed" } });
      expect(await count(database, "trade_review_versions")).toBe(versionCount);
      expect(await count(database, "trade_review_heads")).toBe(1);
      expect(await count(database, "review_terms")).toBe(termCount);

      const atomicBatch = preparedReviewBatch("atomic-stale-review", [
        preparedReview(secondSubject, "d", {
          setup: "Pullback",
          mistakes: ["Oversized"],
          tags: ["Batch-only tag"],
        }),
        preparedReview(firstSubject, "e", {
          expectedPreviousReviewId: null,
          note: "This edit intentionally carries a stale predecessor.",
        }),
      ]);
      await expect(store.commitTradeReviews(atomicBatch)).rejects.toMatchObject({
        conflict: { code: "review_changed" },
      });
      expect(await count(database, "trade_review_versions")).toBe(versionCount);
      expect(await count(database, "trade_review_heads")).toBe(1);
      expect(await count(database, "review_terms")).toBe(termCount);
      expect((await store.load()).tradeReviews).toHaveLength(1);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("keeps an old review on its opening subject when replacement executions create a new trade", async () => {
    const { store } = await createHarness();
    try {
      const imported = await store.commitCsvImport(preparedCsv());
      const oldSubjectId = imported.ledger.tradeSubjects[0]?.tradeSubjectId;
      if (oldSubjectId === undefined) throw new Error("Expected an original trade subject.");
      await store.commitTradeReviews(preparedReviewBatch("review-before-replacement", [
        preparedReview(oldSubjectId, "f"),
      ]));
      await store.rollbackImport(imported.receipt.id, "Replace source executions");
      const replacement = await store.commitCsvImport(preparedCsv(
        ROUND_TRIP_CSV.replace("fill-1", "replacement-1").replace("fill-2", "replacement-2"),
      ));
      const newSubjectId = replacement.ledger.tradeSubjects[0]?.tradeSubjectId;

      expect(newSubjectId).toBeDefined();
      expect(newSubjectId).not.toBe(oldSubjectId);
      expect(replacement.ledger.tradeReviews).toEqual([
        expect.objectContaining({ tradeSubjectId: oldSubjectId }),
      ]);
      expect(replacement.ledger.tradeReviews.some((review) => (
        review.tradeSubjectId === newSubjectId
      ))).toBe(false);
    } finally {
      await store.close();
    }
  });

  it("commits manual fills through immutable sources and exact projections without import receipts", async () => {
    const { database, store } = await createHarness();
    try {
      const entry = await store.commitManualExecution(preparedManual("1"));
      const exit = await store.commitManualExecution(preparedManual("2", {
        side: "SELL",
        positionEffect: "CLOSE",
        price: "110",
        executedAt: "2026-07-01T10:30:00",
      }));

      expect(entry.outcome).toBe("committed");
      expect(exit.ledger.imports).toEqual([]);
      expect(exit.ledger.executions).toHaveLength(2);
      expect(exit.ledger.projection.trades[0]).toMatchObject({
        direction: "LONG",
        status: "CLOSED",
        enteredQuantity: "2",
        exitedQuantity: "2",
        moneyTotals: [{
          currency: "USD",
          grossPnl: "20",
          feeCost: "0.2",
          netPnl: "19.8",
        }],
      });
      expect(await count(database, "execution_sources")).toBe(2);
      expect(await scalar(
        database,
        "SELECT COUNT(*) FROM execution_sources WHERE source_kind = 'manual'",
      )).toBe(2);
      expect(await count(database, "import_batches")).toBe(0);
      expect(await count(database, "import_receipts")).toBe(0);
      expect(await count(database, "projection_rebuild_runs")).toBe(2);
      expect(await expectHealthyDatabase(database)).toBeUndefined();
    } finally {
      await store.close();
    }
  });

  it("replays the same manual submission idempotently without rebuilding", async () => {
    const { database, store } = await createHarness();
    try {
      const command = preparedManual("3");
      const first = await store.commitManualExecution(command);
      const duplicate = await store.commitManualExecution(command);

      expect(duplicate).toMatchObject({
        outcome: "duplicate",
        executionId: first.executionId,
      });
      expect(await count(database, "executions")).toBe(1);
      expect(await count(database, "execution_versions")).toBe(1);
      expect(await count(database, "projection_rebuild_runs")).toBe(1);
      expect(await store.loadUnacknowledgedManualExecutions()).toEqual([{
        submissionId: command.submissionId,
        executionId: first.executionId,
        symbol: "AAPL",
        side: "BUY",
      }]);

      const recreatedStore = new SqliteJournalStore(database, deterministicRuntime());
      const recovered = await recreatedStore.loadUnacknowledgedManualExecutions();
      expect(recovered).toHaveLength(1);
      const replayAfterResponseLoss = await recreatedStore.commitManualExecution(command);
      expect(replayAfterResponseLoss).toMatchObject({
        outcome: "duplicate",
        executionId: first.executionId,
      });
      expect(await count(database, "executions")).toBe(1);
      await recreatedStore.acknowledgeManualExecution(command.submissionId);
      expect(await recreatedStore.loadUnacknowledgedManualExecutions()).toEqual([]);
      await expect(database.run(
        "UPDATE manual_execution_submissions SET acknowledged_at_ms = NULL WHERE submission_id = ?",
        [command.submissionId],
      )).rejects.toThrow(/state cannot regress/);
    } finally {
      await store.close();
    }
  });

  it("keeps manual ETF and generic-CSV stock identities separate by asset class", async () => {
    const { store } = await createHarness();
    try {
      const manualEtf = await store.commitManualExecution(preparedManual("7", {
        symbol: "SPY",
        assetClass: "etf",
      }));
      const imported = await store.commitCsvImport(preparedCsv(
        "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
          + "csv-spy,SPY,BUY,1,500,0,USD,2026-07-01T14:30:00Z",
      ));
      expect(imported.ledger.instruments
        .filter((instrument) => instrument.symbol === "SPY")
        .map((instrument) => instrument.assetClass))
        .toEqual(["etf", "stock"]);
      expect(imported.ledger.executions.find((execution) => execution.id === manualEtf.executionId)
        ?.instrumentId).not.toBe(imported.ledger.executions.find((execution) => (
        execution.id !== manualEtf.executionId
      ))?.instrumentId);
      const firstExport = await store.exportUserData();
      const secondExport = await store.exportUserData();
      expect(secondExport.archive.stateSha256).toBe(firstExport.archive.stateSha256);
      expect(secondExport.archive.reportSha256).toBe(firstExport.archive.reportSha256);
    } finally {
      await store.close();
    }
  });

  it("atomically rejects changed or invalid manual submissions", async () => {
    const { database, store } = await createHarness();
    try {
      const committed = preparedManual("4");
      await store.commitManualExecution(committed);
      const before = {
        executions: await count(database, "executions"),
        versions: await count(database, "execution_versions"),
        runs: await count(database, "projection_rebuild_runs"),
      };

      await expect(store.commitManualExecution(preparedManual("4", {
        price: "101",
      }))).rejects.toThrow(/already staged with different/);
      expect({
        executions: await count(database, "executions"),
        versions: await count(database, "execution_versions"),
        runs: await count(database, "projection_rebuild_runs"),
      }).toEqual(before);
    } finally {
      await store.close();
    }

    const invalidHarness = await createHarness();
    try {
      await expect(invalidHarness.store.commitManualExecution(preparedManual("5", {
        side: "SELL",
        positionEffect: "CLOSE",
      }))).rejects.toThrow(/CLOSE execution cannot act on a flat position/);
      expect(await count(invalidHarness.database, "workspaces")).toBe(0);
      expect(await count(invalidHarness.database, "executions")).toBe(0);
      expect(await count(invalidHarness.database, "projection_rebuild_runs")).toBe(0);
    } finally {
      await invalidHarness.store.close();
    }
  });

  it("proves exact manual commit evidence only for the frozen prepared command", async () => {
    const { database, store } = await createHarness();
    try {
      const command = preparedManual("3");
      const committed = await store.commitManualExecution(command);

      await expect(store.loadManualExecutionCommitEvidence(preparedManual("4")))
        .resolves.toBeNull();
      const evidence = await store.loadManualExecutionCommitEvidence(command);
      expect(evidence?.executionId).toBe(committed.executionId);
      expect(evidence?.ledger.executions.map((execution) => execution.id))
        .toEqual([committed.executionId]);

      // Native response loss can span a restart: evidence stays durable.
      const recreated = new SqliteJournalStore(database, deterministicRuntime());
      const durable = await recreated.loadManualExecutionCommitEvidence(command);
      expect(durable?.executionId).toBe(committed.executionId);

      // A changed canonical command is a deterministic conflict, never success.
      await expect(recreated.loadManualExecutionCommitEvidence(preparedManual("3", {
        price: "101",
      }))).rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(recreated.loadManualExecutionCommitEvidence({
        ...command,
        enteredAt: "2026-07-01T09:31:00",
      })).rejects.toBeInstanceOf(JournalManualExecutionError);

      const ledger = await recreated.load();
      expect(ledger.executions).toHaveLength(1);
      expect(ledger.executions[0]?.price).toBe("100");
    } finally {
      await store.close();
    }
  });

  it("rejects every changed canonical manual field without touching the ledger", async () => {
    const base = preparedManual("4");
    const mutations: ReadonlyArray<readonly [string, () => PreparedManualExecution]> = [
      ["submissionId", () => ({ ...base, submissionId: "5".repeat(64) })],
      ["accountName", () => preparedManual("4", { accountName: "Other brokerage" })],
      ["timeZone", () => preparedManual("4", { timeZone: "UTC" })],
      ["defaultCurrency", () => preparedManual("4", { defaultCurrency: "EUR" })],
      ["symbol", () => preparedManual("4", { symbol: "MSFT" })],
      ["assetClass", () => preparedManual("4", { assetClass: "etf" })],
      ["side", () => preparedManual("4", { side: "SELL" })],
      ["positionEffect", () => preparedManual("4", { positionEffect: "CLOSE" })],
      ["quantity", () => preparedManual("4", { quantity: "3" })],
      ["price", () => preparedManual("4", { price: "101" })],
      ["fee", () => preparedManual("4", { fee: "0.25" })],
      ["feeMinor", () => ({ ...base, feeMinor: "999" })],
      ["minorUnit", () => ({ ...base, minorUnit: 0 })],
      ["enteredAt", () => ({ ...base, enteredAt: "2026-07-01T09:31:00" })],
      ["executedAt", () => preparedManual("4", { executedAt: "2026-07-01T10:30:00" })],
      ["occurredAtUs", () => ({ ...base, occurredAtUs: "1" })],
    ];
    for (const [field, mutate] of mutations) {
      const { database, store } = await createHarness();
      try {
        await store.commitManualExecution(base);
        const before = {
          ledger: JSON.stringify(await store.load()),
          submissions: await count(database, "manual_execution_submissions"),
        };
        await expect(store.commitManualExecution(mutate()), field)
          .rejects.toBeInstanceOf(JournalManualExecutionError);
        expect(JSON.stringify(await store.load()), field).toBe(before.ledger);
        expect(await count(database, "manual_execution_submissions"), field)
          .toBe(before.submissions);
      } finally {
        await store.close();
      }
    }
  });

  it("never returns exact evidence when actual current facts changed behind stored hashes", async () => {
    const ownershipFault = (mutate: (row: SqlRow) => SqlRow) => (
      statement: string,
      rows: readonly SqlRow[],
    ) => (
      statement.includes("instrument_quote_currency_code") ? rows.map(mutate) : rows
    );
    const feeRowsFault = (mutate: (rows: readonly SqlRow[]) => readonly SqlRow[]) => (
      statement: string,
      rows: readonly SqlRow[],
    ) => (
      statement.includes("WHERE fee.execution_version_id = ?") ? mutate(rows) : rows
    );
    const versionFault = (mutate: (rows: readonly SqlRow[]) => readonly SqlRow[]) => (
      statement: string,
      rows: readonly SqlRow[],
    ) => (
      statement.includes("external_order_id") ? mutate(rows) : rows
    );
    const cases: ReadonlyArray<readonly [
      string,
      (statement: string, rows: readonly SqlRow[]) => readonly SqlRow[],
    ]> = [
      ["altered price", ownershipFault((row) => ({ ...row, price_text: "101" }))],
      ["altered time", ownershipFault((row) => ({ ...row, executed_at_us_text: "1" }))],
      ["altered account", ownershipFault((row) => ({ ...row, account_name: "Other brokerage" }))],
      ["altered instrument", ownershipFault((row) => ({ ...row, symbol: "MSFT" }))],
      ["altered source key", ownershipFault((row) => ({
        ...row,
        stable_source_key: "manual:v1:other",
      }))],
      ["altered workspace currency", ownershipFault((row) => ({
        ...row,
        default_currency_code: "EUR",
      }))],
      ["altered multiplier", ownershipFault((row) => ({ ...row, multiplier_text: "100" }))],
      ["altered payload hash", ownershipFault((row) => ({
        ...row,
        source_payload_sha256: "0".repeat(64),
      }))],
      ["altered fee minor", feeRowsFault((rows) => rows.map((row) => ({
        ...row,
        cost_minor_text: "11",
      })))],
      ["missing fee row", feeRowsFault(() => [])],
      ["extra fee row", feeRowsFault((rows) => (
        rows[0] === undefined ? rows : [...rows, { ...rows[0], component_ordinal: 1 }]
      ))],
      ["extra execution version", versionFault((rows) => (
        rows[0] === undefined ? rows : [...rows, { ...rows[0], id: "version:shadow" }]
      ))],
      ["non-canonical current version", versionFault((rows) => rows.map((row) => ({
        ...row,
        version_number: 2,
      })))],
      ["external order id", versionFault((rows) => rows.map((row) => ({
        ...row,
        external_order_id: "ext-order",
      })))],
      ["external execution id", versionFault((rows) => rows.map((row) => ({
        ...row,
        external_execution_id: "ext-exec",
      })))],
      ["edit reason", versionFault((rows) => rows.map((row) => ({
        ...row,
        edit_reason: "tampered",
      })))],
    ];
    for (const [label, fault] of cases) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const command = preparedManual("3");
        await store.commitManualExecution(command);
        const ledgerBefore = JSON.stringify(await store.load());
        database.fault = fault;
        await expect(store.loadManualExecutionCommitEvidence(command), label)
          .resolves.toBeNull();
        // The reviewer path: exact retry must also fail closed through the
        // shared strong binder, never return duplicate, never mutate.
        database.strongBinderQueries = 0;
        await expect(store.commitManualExecution(command), label)
          .rejects.toBeInstanceOf(JournalManualExecutionError);
        expect(database.strongBinderQueries, `${label} binder reached by retry`)
          .toBeGreaterThan(0);
        expect(JSON.stringify(await store.load()), label).toBe(ledgerBefore);
        database.fault = null;
        const control = await store.loadManualExecutionCommitEvidence(command);
        expect(control, `${label} positive control`).not.toBeNull();
        const retry = await store.commitManualExecution(command);
        expect(retry.outcome, `${label} exact retry positive control`).toBe("duplicate");
      } finally {
        await store.close();
      }
    }
  });

  it("fails exact evidence safely while another store holds an uncommitted transaction", async () => {
    const SQL = await sqlJs;
    const shared = new HoldingTransactionDatabase(new SqlJsDatabase(new SQL.Database()));
    const { store: storeA } = await createHarness(deterministicRuntime(), shared);
    const storeB = new SqliteJournalStore(shared, deterministicRuntime());
    try {
      const command = preparedManual("3");
      const gate = shared.holdNextTransaction();
      const commitPromise = storeA.commitManualExecution(command);
      await gate.started;

      // Store A's committed-state rows exist but its transaction is open:
      // Store B must fail safely rather than read uncommitted proof.
      await expect(storeB.loadManualExecutionCommitEvidence(command)).rejects.toThrow();

      gate.release();
      await expect(commitPromise).rejects.toThrow(/Test-induced rollback/);
      expect(await count(shared, "manual_execution_submissions")).toBe(0);
      expect(await count(shared, "executions")).toBe(0);
      await expect(storeB.loadManualExecutionCommitEvidence(command)).resolves.toBeNull();
    } finally {
      await storeA.close();
    }
  });

  it("commitManualSafely cannot false-succeed through retry when actual facts do not bind", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    await createHarness(deterministicRuntime(), database);
    const store = new CountingSqliteStore(database, deterministicRuntime());
    const application = new JournalApplication(store, "encrypted-device");
    try {
      const command = preparedManual("3");
      await application.commitManual(command);
      const ledgerBefore = JSON.stringify(await store.load());

      // The reviewer path: facts faulted to price 101 while stored
      // revision/command JSON and source payload hash remain plausible.
      database.fault = (statement, rows) => (
        statement.includes("instrument_quote_currency_code")
          ? rows.map((row) => ({ ...row, price_text: "101" }))
          : rows
      );
      store.commitCalls = 0;
      await expect(application.commitManualSafely(command))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      expect(store.commitCalls).toBe(1);
      expect(JSON.stringify(await store.load())).toBe(ledgerBefore);

      // Coherent facts still recover response loss as one exact duplicate.
      database.fault = null;
      const recovered = await application.commitManualSafely(command);
      expect(recovered.outcome).toBe("duplicate");
      expect(recovered.ledger.executions).toHaveLength(1);
    } finally {
      await application.close();
    }
  });

  it("rejects retry and evidence when a committed submission link does not match the identity execution", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const commandA = preparedManual("3");
      const commandB = preparedManual("4", { symbol: "MSFT" });
      const committedA = await store.commitManualExecution(commandA);
      const committedB = await store.commitManualExecution(commandB);
      expect(committedB.executionId).not.toBe(committedA.executionId);
      const ledgerBefore = JSON.stringify(await store.load());

      // Swapped-link simulation: submission A now points at execution B.
      database.fault = (statement, rows) => (
        statement.includes("FROM manual_execution_submissions")
          ? rows.map((row) => ({ ...row, execution_id: committedB.executionId }))
          : rows
      );
      await expect(store.commitManualExecution(commandA))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(store.loadManualExecutionCommitEvidence(commandA)).resolves.toBeNull();
      database.fault = null;
      expect(JSON.stringify(await store.load())).toBe(ledgerBefore);
      expect(await count(database, "executions")).toBe(2);
      expect(await count(database, "manual_execution_submissions")).toBe(2);

      const retry = await store.commitManualExecution(commandA);
      expect(retry).toMatchObject({
        outcome: "duplicate",
        executionId: committedA.executionId,
      });
    } finally {
      await store.close();
    }
  });

  it("never falls through to fresh creation when a committed submission loses its identity execution", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const command = preparedManual("3");
      await store.commitManualExecution(command);
      const ledgerBefore = JSON.stringify(await store.load());
      database.fault = (statement, rows) => (
        statement.includes("SELECT id FROM executions") ? [] : rows
      );
      await expect(store.commitManualExecution(command))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      database.fault = null;
      expect(JSON.stringify(await store.load())).toBe(ledgerBefore);
      expect(await count(database, "executions")).toBe(1);
      expect(await count(database, "manual_execution_submissions")).toBe(1);
    } finally {
      await store.close();
    }
  });

  it("refuses to backfill exact evidence for an identity execution without a submission", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    await createHarness(deterministicRuntime(), database);
    const store = new CountingSqliteStore(database, deterministicRuntime());
    const application = new JournalApplication(store, "encrypted-device");
    try {
      const command = preparedManual("3");
      const equivalent = preparedManual("3", { executedAt: "2026-07-01T09:30:00-04:00" });
      // The same instant in another representation shares execution facts but
      // never the lossless enteredAt/revision evidence.
      expect(equivalent.occurredAtUs).toBe(command.occurredAtUs);
      expect(equivalent.enteredAt).not.toBe(command.enteredAt);
      expect(equivalent.revision).not.toBe(command.revision);
      await store.commitManualExecution(command);
      const submissionsBefore = await count(database, "manual_execution_submissions");

      database.fault = (statement, rows) => (
        statement.includes("FROM manual_execution_submissions") ? [] : rows
      );
      for (const candidate of [command, equivalent]) {
        await expect(store.commitManualExecution(candidate))
          .rejects.toBeInstanceOf(ManualExecutionExactEvidenceUnavailableError);
      }
      store.commitCalls = 0;
      await expect(application.commitManualSafely(command))
        .rejects.toBeInstanceOf(ManualExecutionCommitStatusUncertainError);
      expect(store.commitCalls).toBe(1);
      database.fault = null;
      expect(await count(database, "manual_execution_submissions")).toBe(submissionsBefore);
      expect(await count(database, "executions")).toBe(1);
      const retry = await store.commitManualExecution(command);
      expect(retry.outcome).toBe("duplicate");
    } finally {
      await application.close();
    }
  });

  it("commits a durable pending exact command and transitions pending replay exactly once", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      await store.commitManualExecution(preparedManual("1"));
      // A durable pending exact command may complete fresh creation.
      const pendingCommand = preparedManual("5", { symbol: "MSFT" });
      await database.run(
        `INSERT INTO manual_execution_submissions (
          submission_id, workspace_id, revision_sha256, command_json,
          state, created_at_ms
        ) VALUES (?, ?, ?, ?, 'pending', ?)`,
        [
          pendingCommand.submissionId,
          "workspace:primary",
          pendingCommand.revision,
          JSON.stringify(pendingCommand),
          1_800_000_000_000,
        ],
      );
      database.transitionUpdates = 0;
      const committed = await store.commitManualExecution(pendingCommand);
      expect(committed.outcome).toBe("committed");
      expect(database.transitionUpdates).toBe(1);
      expect(await count(database, "executions")).toBe(2);

      // A pending replay against the existing exact identity proves facts
      // first, then requires exactly one transition before duplicate.
      database.fault = (statement, rows) => (
        statement.includes("FROM manual_execution_submissions")
          ? rows.map((row) => ({ ...row, state: "pending", execution_id: null }))
          : rows
      );
      database.runFault = (statement, result) => (
        statement.includes("SET state = 'committed'") ? { changes: 1 } : result
      );
      database.transitionUpdates = 0;
      const replay = await store.commitManualExecution(pendingCommand);
      expect(replay).toMatchObject({
        outcome: "duplicate",
        executionId: committed.executionId,
      });
      expect(database.transitionUpdates).toBe(1);

      // A zero-row transition rolls back and never returns success.
      database.runFault = null;
      const ledgerBefore = JSON.stringify(await store.load());
      await expect(store.commitManualExecution(pendingCommand))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      database.fault = null;
      expect(JSON.stringify(await store.load())).toBe(ledgerBefore);
      expect(await count(database, "executions")).toBe(2);
    } finally {
      await store.close();
    }
  });

  it("binds zero-fee commands to the currency exponent and rejects fresh commits against a mismatch", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const zeroFee = preparedManual("3", { fee: "0" });
      await store.commitManualExecution(zeroFee);
      database.fault = (statement, rows) => (
        statement.includes("instrument_quote_currency_code")
          ? rows.map((row) => ({ ...row, workspace_minor_unit_exponent: 0 }))
          : rows
      );
      await expect(store.commitManualExecution(zeroFee))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(store.loadManualExecutionCommitEvidence(zeroFee)).resolves.toBeNull();
      database.fault = null;
      const retry = await store.commitManualExecution(zeroFee);
      expect(retry.outcome).toBe("duplicate");

      // Fresh creation validates the stored exponent instead of trusting
      // ON CONFLICT DO NOTHING.
      database.fault = (statement, rows) => (
        statement.includes("SELECT minor_unit_exponent FROM currencies")
          ? rows.map((row) => ({ ...row, minor_unit_exponent: 0 }))
          : rows
      );
      const before = {
        executions: await count(database, "executions"),
        submissions: await count(database, "manual_execution_submissions"),
      };
      await expect(store.commitManualExecution(preparedManual("4", { symbol: "MSFT" })))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      expect(await count(database, "executions")).toBe(before.executions);
      expect(await count(database, "manual_execution_submissions")).toBe(before.submissions);
    } finally {
      await store.close();
    }
  });

  it("fails proof for noncanonical linked instruments while shadow rows cannot perturb coherent retry", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const command = preparedManual("3");
      const committed = await store.commitManualExecution(command);

      // A linked manual stock/ETF instrument with derivative metadata never proves.
      database.fault = (statement, rows) => (
        statement.includes("instrument_quote_currency_code")
          ? rows.map((row) => ({ ...row, expires_on: "2027-01-01" }))
          : rows
      );
      await expect(store.loadManualExecutionCommitEvidence(command)).resolves.toBeNull();
      await expect(store.commitManualExecution(command))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      database.fault = null;

      // A schema-valid shadow instrument cannot perturb coherent retry or
      // capture fresh canonical identity.
      await database.run(
        `INSERT INTO instruments (
          id, workspace_id, symbol, asset_class, quote_currency_code,
          multiplier_text, expires_on, created_at_ms
        ) VALUES ('instrument:shadow', 'workspace:primary', 'AAPL', 'stock', 'USD', '1', '2027-01-01', 1)`,
      );
      const retry = await store.commitManualExecution(command);
      expect(retry).toMatchObject({
        outcome: "duplicate",
        executionId: committed.executionId,
      });
      const canonicalInstrumentId = committed.ledger.executions[0]?.instrumentId;
      const fresh = await store.commitManualExecution(preparedManual("4"));
      expect(fresh.ledger.executions.at(-1)?.instrumentId).toBe(canonicalInstrumentId);
      expect(fresh.ledger.instruments.map(({ id }) => id)).toContain("instrument:shadow");
    } finally {
      await store.close();
    }
  });

  it("surfaces deterministic manual metadata conflicts after exactly one store call", async () => {
    const accountHarness = await createHarness();
    const accountStore = new CountingSqliteStore(accountHarness.database, deterministicRuntime());
    const accountApplication = new JournalApplication(accountStore, "encrypted-device");
    try {
      await accountHarness.store.commitManualExecution(preparedManual("1", {
        accountName: "Other brokerage",
      }));
      await accountHarness.database.run(
        "INSERT INTO currencies (code, minor_unit_exponent, display_name)"
          + " VALUES ('EUR', 2, 'EUR') ON CONFLICT(code) DO NOTHING",
      );
      await accountHarness.database.run(
        `INSERT INTO accounts (
          id, workspace_id, name, account_kind, base_currency_code, created_at_ms
        ) VALUES ('account:shadow', 'workspace:primary', 'Main brokerage', 'brokerage', 'EUR', 1)`,
      );
      accountStore.commitCalls = 0;
      await expect(accountApplication.commitManualSafely(preparedManual("3")))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      expect(accountStore.commitCalls).toBe(1);
    } finally {
      await accountApplication.close();
    }

    for (const metadata of [
      { quoteCurrency: "EUR", multiplier: "1" },
      { quoteCurrency: "USD", multiplier: "100" },
    ] as const) {
      const harness = await createHarness();
      const countingStore = new CountingSqliteStore(harness.database, deterministicRuntime());
      const application = new JournalApplication(countingStore, "encrypted-device");
      try {
        await harness.store.commitManualExecution(preparedManual("1"));
        await harness.database.run(
          "INSERT INTO currencies (code, minor_unit_exponent, display_name)"
            + " VALUES ('EUR', 2, 'EUR') ON CONFLICT(code) DO NOTHING",
        );
        await harness.database.run(
          `INSERT INTO instruments (
            id, workspace_id, symbol, asset_class, quote_currency_code,
            multiplier_text, created_at_ms
          ) VALUES (?, 'workspace:primary', 'MSFT', 'stock', ?, ?, 1)`,
          [
            `instrument:shadow-${metadata.quoteCurrency}-${metadata.multiplier}`,
            metadata.quoteCurrency,
            metadata.multiplier,
          ],
        );
        countingStore.commitCalls = 0;
        await expect(application.commitManualSafely(preparedManual("3", { symbol: "MSFT" })))
          .rejects.toBeInstanceOf(JournalManualExecutionError);
        expect(countingStore.commitCalls).toBe(1);
      } finally {
        await application.close();
      }
    }
  });

  it("fails closed when another execution carries the manual stable source key", async () => {
    const { database, store } = await createHarness();
    try {
      const commandA = preparedManual("3");
      const commandB = preparedManual("4", { symbol: "MSFT" });
      await store.commitManualExecution(commandA);
      const committedB = await store.commitManualExecution(commandB);
      const retryControl = await store.commitManualExecution(commandA);
      expect(retryControl.outcome).toBe("duplicate");
      expect(await store.loadManualExecutionCommitEvidence(commandA)).not.toBeNull();

      // Schema-valid: attach A's stable key to B's current version.
      const headRows = await database.query<SqlRow>(
        "SELECT execution_version_id FROM execution_heads WHERE execution_id = ?",
        [committedB.executionId],
      );
      const versionBId = headRows[0]?.execution_version_id;
      if (typeof versionBId !== "string") throw new Error("Expected B's current version.");
      await database.run(
        `INSERT INTO execution_sources (
          id, execution_version_id, workspace_id, source_kind,
          stable_source_key, source_payload_sha256, recorded_at_ms
        ) VALUES ('source:shadow-a', ?, 'workspace:primary', 'manual', ?, ?, 1)`,
        [versionBId, `manual:v1:${commandA.submissionId}`, "0".repeat(64)],
      );

      await expect(store.commitManualExecution(commandA))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(store.loadManualExecutionCommitEvidence(commandA)).resolves.toBeNull();
      // B now carries two source rows on one execution: it also fails closed.
      await expect(store.commitManualExecution(commandB))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(store.loadManualExecutionCommitEvidence(commandB)).resolves.toBeNull();
      expect(await count(database, "executions")).toBe(2);
      expect(await count(database, "manual_execution_submissions")).toBe(2);
    } finally {
      await store.close();
    }
  });

  it("refuses creation when the stable key is owned without submission or identity", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    await createHarness(deterministicRuntime(), database);
    const store = new CountingSqliteStore(database, deterministicRuntime());
    const application = new JournalApplication(store, "encrypted-device");
    try {
      const command = preparedManual("3");
      await store.commitManualExecution(command);
      database.fault = (statement, rows) => {
        if (statement.includes("FROM manual_execution_submissions")) return [];
        if (statement.includes("SELECT id FROM executions")) return [];
        return rows;
      };
      await expect(store.commitManualExecution(command))
        .rejects.toBeInstanceOf(ManualExecutionExactEvidenceUnavailableError);
      store.commitCalls = 0;
      await expect(application.commitManualSafely(command))
        .rejects.toBeInstanceOf(ManualExecutionCommitStatusUncertainError);
      expect(store.commitCalls).toBe(1);
      database.fault = null;
      expect(await count(database, "executions")).toBe(1);
      expect(await count(database, "manual_execution_submissions")).toBe(1);
    } finally {
      await application.close();
    }
  });

  it("rejects a pending command whose stable key is already owned elsewhere", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const command = preparedManual("3");
      await store.commitManualExecution(command);
      const ledgerBefore = JSON.stringify(await store.load());
      database.fault = (statement, rows) => {
        if (statement.includes("FROM manual_execution_submissions")) {
          return rows.map((row) => ({ ...row, state: "pending", execution_id: null }));
        }
        if (statement.includes("SELECT id FROM executions")) return [];
        return rows;
      };
      await expect(store.commitManualExecution(command))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      database.fault = null;
      expect(JSON.stringify(await store.load())).toBe(ledgerBefore);
      expect(await count(database, "executions")).toBe(1);
    } finally {
      await store.close();
    }
  });

  it("fails closed on contradictory import or manual provenance attached to the execution", async () => {
    for (const kind of ["import-source", "second-manual-key", "import-occurrence"] as const) {
      const { database, store } = await createHarness();
      try {
        const command = preparedManual("3");
        const committed = await store.commitManualExecution(command);
        await store.commitCsvImport(preparedCsv());
        const positive = await store.commitManualExecution(command);
        expect(positive.outcome).toBe("duplicate");

        const headRows = await database.query<SqlRow>(
          "SELECT execution_version_id FROM execution_heads WHERE execution_id = ?",
          [committed.executionId],
        );
        const versionId = headRows[0]?.execution_version_id;
        const accountId = (await database.query<SqlRow>(
          "SELECT account_id FROM executions WHERE id = ?",
          [committed.executionId],
        ))[0]?.account_id;
        const importRow = (await database.query<SqlRow>(
          "SELECT import_batch_id, import_source_row_id"
            + " FROM import_execution_occurrences ORDER BY id LIMIT 1 OFFSET 1",
        ))[0];
        const importBatchId = importRow?.import_batch_id;
        const importSourceRowId = importRow?.import_source_row_id;
        if (
          typeof versionId !== "string"
          || typeof accountId !== "string"
          || typeof importBatchId !== "string"
          || typeof importSourceRowId !== "string"
        ) {
          throw new Error("Expected committed head, account, and import occurrence rows.");
        }
        if (kind === "import-source") {
          await database.run(
            `INSERT INTO execution_sources (
              id, execution_version_id, workspace_id, source_kind, import_batch_id,
              import_source_row_id, stable_source_key, source_payload_sha256, recorded_at_ms
            ) VALUES ('source:shadow-import', ?, 'workspace:primary', 'import', ?, ?, 'import:shadow', ?, 1)`,
            [versionId, importBatchId, importSourceRowId, "0".repeat(64)],
          );
        } else if (kind === "second-manual-key") {
          await database.run(
            `INSERT INTO execution_sources (
              id, execution_version_id, workspace_id, source_kind,
              stable_source_key, source_payload_sha256, recorded_at_ms
            ) VALUES ('source:shadow-manual', ?, 'workspace:primary', 'manual', ?, ?, 1)`,
            [versionId, `manual:v1:${"9".repeat(64)}`, "0".repeat(64)],
          );
        } else {
          // A synthetic retained source row leaves its (batch, source row)
          // pair free for the shadow ownership row.
          const batchId = (await database.query<SqlRow>(
            "SELECT id FROM import_batches ORDER BY id LIMIT 1",
          ))[0]?.id;
          if (typeof batchId !== "string") throw new Error("Expected an import batch.");
          await database.run(
            `INSERT INTO import_source_rows (
              id, batch_id, row_ordinal, source_text, normalized_row_json, row_sha256
            ) VALUES ('source-row:shadow', ?, 99, 'shadow', '{"skipped":true}', ?)`,
            [batchId, "0".repeat(64)],
          );
          await database.run(
            `INSERT INTO import_execution_occurrences (
              id, import_batch_id, import_source_row_id, workspace_id, account_id,
              execution_id, execution_version_id, occurrence_kind, recorded_at_ms
            ) VALUES ('occurrence:shadow', ?, 'source-row:shadow', 'workspace:primary', ?, ?, ?, 'duplicate', 1)`,
            [
              batchId,
              accountId,
              committed.executionId,
              versionId,
            ],
          );
        }
        await expect(store.commitManualExecution(command), kind)
          .rejects.toBeInstanceOf(JournalManualExecutionError);
        await expect(store.loadManualExecutionCommitEvidence(command), kind)
          .resolves.toBeNull();
      } finally {
        await store.close();
      }
    }
  });

  it("fails closed on archived linked account and rejects archived-name fresh creation deterministically", async () => {
    const linked = await createHarness();
    try {
      const command = preparedManual("3");
      await linked.store.commitManualExecution(command);
      await linked.database.run(
        "UPDATE accounts SET archived_at_ms = 2000000000000 WHERE workspace_id = 'workspace:primary'",
      );
      await expect(linked.store.commitManualExecution(command))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(linked.store.loadManualExecutionCommitEvidence(command)).resolves.toBeNull();
    } finally {
      await linked.store.close();
    }

    const fresh = await createHarness();
    const countingStore = new CountingSqliteStore(fresh.database, deterministicRuntime());
    const application = new JournalApplication(countingStore, "encrypted-device");
    try {
      await fresh.store.commitManualExecution(preparedManual("1"));
      await fresh.database.run(
        "UPDATE accounts SET archived_at_ms = 2000000000000 WHERE workspace_id = 'workspace:primary'",
      );
      const before = {
        accounts: await count(fresh.database, "accounts"),
        executions: await count(fresh.database, "executions"),
      };
      countingStore.commitCalls = 0;
      await expect(application.commitManualSafely(preparedManual("3", { symbol: "MSFT" })))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      expect(countingStore.commitCalls).toBe(1);
      expect(await count(fresh.database, "accounts")).toBe(before.accounts);
      expect(await count(fresh.database, "executions")).toBe(before.executions);
    } finally {
      await application.close();
    }
  });

  it("fails closed on archived workspace for linked retry and fresh creation", async () => {
    const linked = await createHarness();
    try {
      const command = preparedManual("3");
      await linked.store.commitManualExecution(command);
      await linked.database.run(
        "UPDATE workspaces SET archived_at_ms = 2000000000000 WHERE id = 'workspace:primary'",
      );
      await expect(linked.store.commitManualExecution(command))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(linked.store.loadManualExecutionCommitEvidence(command)).resolves.toBeNull();
    } finally {
      await linked.store.close();
    }

    const fresh = await createHarness();
    const countingStore = new CountingSqliteStore(fresh.database, deterministicRuntime());
    const application = new JournalApplication(countingStore, "encrypted-device");
    try {
      await fresh.store.commitManualExecution(preparedManual("1"));
      await fresh.database.run(
        "UPDATE workspaces SET archived_at_ms = 2000000000000 WHERE id = 'workspace:primary'",
      );
      const currenciesBefore = await count(fresh.database, "currencies");
      countingStore.commitCalls = 0;
      await expect(application.commitManualSafely(preparedManual("3", {
        defaultCurrency: "EUR",
        symbol: "MSFT",
      }))).rejects.toBeInstanceOf(JournalManualExecutionError);
      expect(countingStore.commitCalls).toBe(1);
      // The currency upsert rolled back with the rejected transaction.
      expect(await count(fresh.database, "currencies")).toBe(currenciesBefore);
      expect(await count(fresh.database, "executions")).toBe(1);
    } finally {
      await application.close();
    }
  });

  it("surfaces a deterministic typed conflict for an empty-expiry canonical-slot collision", async () => {
    const harness = await createHarness();
    const countingStore = new CountingSqliteStore(harness.database, deterministicRuntime());
    const application = new JournalApplication(countingStore, "encrypted-device");
    try {
      await harness.store.commitManualExecution(preparedManual("1"));
      // Schema-valid empty-string expiry occupies the COALESCE uniqueness slot.
      await harness.database.run(
        `INSERT INTO instruments (
          id, workspace_id, symbol, asset_class, quote_currency_code,
          multiplier_text, expires_on, created_at_ms
        ) VALUES ('instrument:empty-expiry', 'workspace:primary', 'MSFT', 'stock', 'USD', '1', '', 1)`,
      );
      countingStore.commitCalls = 0;
      await expect(application.commitManualSafely(preparedManual("3", { symbol: "MSFT" })))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      expect(countingStore.commitCalls).toBe(1);
      expect(await count(harness.database, "instruments")).toBe(2);
      expect(await count(harness.database, "executions")).toBe(1);
    } finally {
      await application.close();
    }
  });

  it("treats malformed proof columns as bridge failures, never as proof", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const command = preparedManual("3");
      await store.commitManualExecution(command);
      database.fault = (statement, rows) => (
        statement.includes("instrument_quote_currency_code")
          ? rows.map(({ workspace_archived_at_ms: _ignored, ...rest }) => rest)
          : rows
      );
      await expect(store.commitManualExecution(command))
        .rejects.toThrow(/malformed proof row/);
      await expect(store.commitManualExecution(command))
        .rejects.not.toBeInstanceOf(JournalManualExecutionError);
      await expect(store.loadManualExecutionCommitEvidence(command))
        .rejects.toThrow(/malformed proof row/);
    } finally {
      await store.close();
    }
  });

  it("treats omitted or wrong-typed nullable proof columns as generic bridge failures", async () => {
    for (const column of ["expires_on", "strike_price_text", "option_right"] as const) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const command = preparedManual("3");
        await store.commitManualExecution(command);
        const ledgerBefore = JSON.stringify(await store.load());
        database.fault = (statement, rows) => (
          statement.includes("instrument_quote_currency_code")
            ? rows.map(({ [column]: _ignored, ...rest }) => rest)
            : rows
        );
        await expect(store.commitManualExecution(command), column)
          .rejects.toThrow(/malformed proof row/);
        await expect(store.commitManualExecution(command), column)
          .rejects.not.toBeInstanceOf(JournalManualExecutionError);
        await expect(store.loadManualExecutionCommitEvidence(command), column)
          .rejects.toThrow(/malformed proof row/);
        database.fault = null;
        expect(JSON.stringify(await store.load()), column).toBe(ledgerBefore);
        const control = await store.commitManualExecution(command);
        expect(control.outcome, `${column} positive control`).toBe("duplicate");
      } finally {
        await store.close();
      }
    }

    // Present-undefined and wrong-typed nullable TEXT results are also generic.
    for (const faultValue of [undefined, 42] as const) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const command = preparedManual("3");
        await store.commitManualExecution(command);
        database.fault = (statement, rows) => (
          statement.includes("instrument_quote_currency_code")
            ? rows.map((row) => ({ ...row, option_right: faultValue }))
            : rows
        );
        await expect(store.commitManualExecution(command))
          .rejects.not.toBeInstanceOf(JournalManualExecutionError);
        await expect(store.loadManualExecutionCommitEvidence(command))
          .rejects.toThrow();
      } finally {
        await store.close();
      }
    }
  });

  it("takes the generic uncertainty path when ensure archive columns are missing or wrong-typed", async () => {
    for (const target of ["workspaces", "accounts"] as const) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      await createHarness(deterministicRuntime(), database);
      const store = new CountingSqliteStore(database, deterministicRuntime());
      const application = new JournalApplication(store, "encrypted-device");
      try {
        await store.commitManualExecution(preparedManual("1"));
        const before = {
          executions: await count(database, "executions"),
          submissions: await count(database, "manual_execution_submissions"),
          currencies: await count(database, "currencies"),
          accounts: await count(database, "accounts"),
        };
        const marker = target === "workspaces"
          ? "FROM workspaces WHERE id"
          : "FROM accounts WHERE workspace_id";
        database.fault = (statement, rows) => (
          statement.includes(marker)
            ? rows.map(({ archived_at_ms: _ignored, ...rest }) => rest)
            : rows
        );
        store.commitCalls = 0;
        await expect(application.commitManualSafely(preparedManual("3", { symbol: "MSFT" })), target)
          .rejects.toBeInstanceOf(ManualExecutionCommitStatusUncertainError);
        expect(store.commitCalls, target).toBe(2);
        expect(await count(database, "executions"), target).toBe(before.executions);
        expect(await count(database, "manual_execution_submissions"), target)
          .toBe(before.submissions);
        expect(await count(database, "currencies"), target).toBe(before.currencies);
        expect(await count(database, "accounts"), target).toBe(before.accounts);
      } finally {
        await application.close();
      }
    }

    // A wrong-typed archive value stays generic, never a deterministic conflict.
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    await createHarness(deterministicRuntime(), database);
    const store = new CountingSqliteStore(database, deterministicRuntime());
    const application = new JournalApplication(store, "encrypted-device");
    try {
      await store.commitManualExecution(preparedManual("1"));
      database.fault = (statement, rows) => (
        statement.includes("FROM workspaces WHERE id")
          ? rows.map((row) => ({ ...row, archived_at_ms: "archived" }))
          : rows
      );
      store.commitCalls = 0;
      await expect(application.commitManualSafely(preparedManual("3", { symbol: "MSFT" })))
        .rejects.toBeInstanceOf(ManualExecutionCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);
    } finally {
      await application.close();
    }
  });

  it("treats a malformed pending submission link as generic failure, never write authority", async () => {
    for (const mode of ["omit", "undefined", "wrong-type"] as const) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      await createHarness(deterministicRuntime(), database);
      const store = new CountingSqliteStore(database, deterministicRuntime());
      const application = new JournalApplication(store, "encrypted-device");
      try {
        await store.commitManualExecution(preparedManual("1"));
        const pendingCommand = preparedManual("3", { symbol: "MSFT" });
        await database.run(
          `INSERT INTO manual_execution_submissions (
            submission_id, workspace_id, revision_sha256, command_json,
            state, created_at_ms
          ) VALUES (?, ?, ?, ?, 'pending', ?)`,
          [
            pendingCommand.submissionId,
            "workspace:primary",
            pendingCommand.revision,
            JSON.stringify(pendingCommand),
            1_800_000_000_000,
          ],
        );
        const before = {
          executions: await count(database, "executions"),
          versions: await count(database, "execution_versions"),
          sources: await count(database, "execution_sources"),
          instruments: await count(database, "instruments"),
          submissions: await count(database, "manual_execution_submissions"),
          currencies: await count(database, "currencies"),
          accounts: await count(database, "accounts"),
          ledger: JSON.stringify(await store.load()),
        };
        database.fault = (statement, rows) => {
          if (!statement.includes("FROM manual_execution_submissions")) return rows;
          if (mode === "omit") return rows.map(({ execution_id: _ignored, ...rest }) => rest);
          if (mode === "undefined") return rows.map((row) => ({ ...row, execution_id: undefined }));
          return rows.map((row) => ({ ...row, execution_id: 42 }));
        };

        await expect(store.commitManualExecution(pendingCommand), mode)
          .rejects.toThrow();
        await expect(store.commitManualExecution(pendingCommand), mode)
          .rejects.not.toBeInstanceOf(JournalManualExecutionError);
        store.commitCalls = 0;
        await expect(application.commitManualSafely(pendingCommand), mode)
          .rejects.toBeInstanceOf(ManualExecutionCommitStatusUncertainError);
        expect(store.commitCalls, mode).toBe(2);
        await expect(store.loadManualExecutionCommitEvidence(pendingCommand), mode)
          .rejects.toThrow();

        database.fault = null;
        expect(await count(database, "executions"), mode).toBe(before.executions);
        expect(await count(database, "execution_versions"), mode).toBe(before.versions);
        expect(await count(database, "execution_sources"), mode).toBe(before.sources);
        expect(await count(database, "instruments"), mode).toBe(before.instruments);
        expect(await count(database, "manual_execution_submissions"), mode)
          .toBe(before.submissions);
        expect(await count(database, "currencies"), mode).toBe(before.currencies);
        expect(await count(database, "accounts"), mode).toBe(before.accounts);
        expect(JSON.stringify(await store.load()), mode).toBe(before.ledger);

        // Real SQL NULL pending link still performs the exact creation.
        const committed = await store.commitManualExecution(pendingCommand);
        expect(committed.outcome, `${mode} pending control`).toBe("committed");
      } finally {
        await application.close();
      }
    }
  });

  it("treats a malformed committed submission link as generic failure, never deterministic", async () => {
    for (const mode of ["omit", "undefined"] as const) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      await createHarness(deterministicRuntime(), database);
      const store = new CountingSqliteStore(database, deterministicRuntime());
      const application = new JournalApplication(store, "encrypted-device");
      try {
        const command = preparedManual("3");
        await store.commitManualExecution(command);
        const ledgerBefore = JSON.stringify(await store.load());
        database.fault = (statement, rows) => {
          if (!statement.includes("FROM manual_execution_submissions")) return rows;
          if (mode === "omit") return rows.map(({ execution_id: _ignored, ...rest }) => rest);
          return rows.map((row) => ({ ...row, execution_id: undefined }));
        };

        await expect(store.commitManualExecution(command), mode)
          .rejects.toThrow();
        await expect(store.commitManualExecution(command), mode)
          .rejects.not.toBeInstanceOf(JournalManualExecutionError);
        store.commitCalls = 0;
        await expect(application.commitManualSafely(command), mode)
          .rejects.toBeInstanceOf(ManualExecutionCommitStatusUncertainError);
        expect(store.commitCalls, mode).toBe(2);
        await expect(store.loadManualExecutionCommitEvidence(command), mode)
          .rejects.toThrow();

        database.fault = null;
        expect(JSON.stringify(await store.load()), mode).toBe(ledgerBefore);
        const retry = await store.commitManualExecution(command);
        expect(retry.outcome, `${mode} committed control`).toBe("duplicate");
      } finally {
        await application.close();
      }
    }
  });

  it("keeps ordinary CSV import behavior when archive columns are absent from bridge rows", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      database.fault = (statement, rows) => (
        (
          statement.includes("FROM workspaces WHERE id")
          || statement.includes("FROM accounts WHERE workspace_id")
        )
          ? rows.map(({ archived_at_ms: _ignored, ...rest }) => rest)
          : rows
      );
      const imported = await store.commitCsvImport(preparedCsv());
      expect(imported.outcome).toBe("committed");
      database.fault = null;
      const replay = await store.commitCsvImport(preparedCsv());
      expect(replay.outcome).toBe("duplicate");
    } finally {
      await store.close();
    }
  });

  it("keeps manual facts outside CSV receipt rollback coverage", async () => {
    const { database, store } = await createHarness();
    try {
      const manual = await store.commitManualExecution(preparedManual("6"));
      const csv = await store.commitCsvImport(preparedCsv(
        "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
        + "csv-exit,AAPL,STC,2,110,0.10,USD,2026-07-01T14:30:00Z",
      ));
      const rolledBack = await store.rollbackImport(csv.receipt.id, "Remove only the CSV exit");

      expect(rolledBack.ledger.executions.map((execution) => execution.id)).toEqual([
        manual.executionId,
      ]);
      expect(rolledBack.ledger.projection.trades[0]).toMatchObject({
        status: "OPEN",
        remainingQuantity: "2",
      });
      expect(await scalar(
        database,
        `SELECT COUNT(*) FROM import_execution_occurrences
          WHERE execution_id = '${manual.executionId}'`,
      )).toBe(0);
    } finally {
      await store.close();
    }
  });

  it("proves exact CSV import evidence only for the coherent frozen command", async () => {
    const { database, store } = await createHarness();
    try {
      const command = preparedCsv(ROUND_TRIP_CSV, "fills.csv");
      const committed = await store.commitCsvImport(command);
      const ledgerBefore = JSON.stringify(await store.load());

      const evidence = await store.loadCsvImportCommitEvidence(command);
      if (evidence?.status !== "active") throw new Error("Expected active exact evidence.");
      expect(evidence.receipt.id).toBe(committed.receipt.id);
      expect(evidence.ledger.imports.map((receipt) => receipt.id))
        .toEqual([committed.receipt.id]);

      // Zero or changed identity never proves.
      await expect(store.loadCsvImportCommitEvidence(preparedCsv(ROUND_TRIP_CSV, "renamed.csv")))
        .resolves.toBeNull();
      await expect(store.loadCsvImportCommitEvidence(prepareCsvImport({
        rawInput: ROUND_TRIP_CSV,
        sourceName: "fills.csv",
        accountName: "Other brokerage",
        timeZone: "America/New_York",
        defaultCurrency: "USD",
      }))).resolves.toBeNull();
      await expect(store.loadCsvImportCommitEvidence(prepareCsvImport({
        rawInput: ROUND_TRIP_CSV,
        sourceName: "fills.csv",
        accountName: "Main brokerage",
        timeZone: "UTC",
        defaultCurrency: "USD",
      }))).resolves.toBeNull();
      await expect(store.loadCsvImportCommitEvidence(prepareCsvImport({
        rawInput: "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
          + "fill-9,MSFT,BTO,1,50,0,USD,2026-07-02T13:30:00Z",
        sourceName: "fills.csv",
        accountName: "Main brokerage",
        timeZone: "America/New_York",
        defaultCurrency: "USD",
      }))).resolves.toBeNull();
      await expect(store.loadCsvImportCommitEvidence({
        ...command,
        revision: "0".repeat(64),
      })).rejects.toBeInstanceOf(JournalImportError);

      expect(JSON.stringify(await store.load())).toBe(ledgerBefore);
      expect(await count(database, "import_receipts")).toBe(1);

      // Exact rolled-back classification stays distinct.
      await store.rollbackImport(committed.receipt.id, "Import used the wrong account");
      const rolledBack = await store.loadCsvImportCommitEvidence(command);
      if (rolledBack?.status !== "rolled-back") {
        throw new Error("Expected typed rolled-back evidence.");
      }
      expect(rolledBack.receipt.id).toBe(committed.receipt.id);

      // Re-import after rollback proves the new active receipt.
      const reimported = await store.commitCsvImport(command);
      expect(reimported.outcome).toBe("committed");
      const reimportEvidence = await store.loadCsvImportCommitEvidence(command);
      if (reimportEvidence?.status !== "active") {
        throw new Error("Expected active evidence after re-import.");
      }
      expect(reimportEvidence.receipt.id).toBe(reimported.receipt.id);

      // Physically multiple active matches are not proof.
      const batch = (await database.query<SqlRow>(
        "SELECT account_id, source_name, parser_id, parser_version, input_sha256,"
          + " mapping_json, mapping_sha256 FROM import_batches ORDER BY id DESC LIMIT 1",
      ))[0];
      const batchValues = batch === undefined ? undefined : [
        batch.account_id,
        batch.source_name,
        batch.parser_id,
        batch.parser_version,
        batch.input_sha256,
        batch.mapping_json,
        batch.mapping_sha256,
      ];
      if (
        batchValues === undefined
        || batchValues.some((value, index) => (
          index === 3 ? typeof value !== "number" : typeof value !== "string"
        ))
      ) {
        throw new Error("Expected the committed batch identity.");
      }
      await database.run(
        `INSERT INTO import_batches (
          id, workspace_id, account_id, source_kind, source_name, parser_id,
          parser_version, input_sha256, mapping_json, mapping_sha256, imported_at_ms
        ) VALUES ('import-batch:shadow', 'workspace:primary', ?, 'generic_csv', ?, ?, ?, ?, ?, ?, 1)`,
        batchValues as (string | number)[],
      );
      await database.run(
        `INSERT INTO import_receipts (
          id, batch_id, outcome, source_row_count, accepted_row_count,
          rejected_row_count, skipped_row_count, warning_count,
          execution_version_count, result_sha256, recorded_at_ms
        ) VALUES ('import-receipt:shadow', 'import-batch:shadow', 'committed', 2, 2, 0, 0, 0, 2, ?, 1)`,
        ["0".repeat(64)],
      );
      await expect(store.loadCsvImportCommitEvidence(command)).resolves.toBeNull();
    } finally {
      await store.close();
    }
  });

  it("treats malformed CSV proof columns as generic bridge failures", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const command = preparedCsv(ROUND_TRIP_CSV, "fills.csv");
      await store.commitCsvImport(command);
      database.fault = (statement, rows) => (
        statement.includes("receipt.warning_count")
          ? rows.map(({ warning_count: _ignored, ...rest }) => rest)
          : rows
      );
      await expect(store.loadCsvImportCommitEvidence(command)).rejects.toThrow();
      database.fault = null;
      const evidence = await store.loadCsvImportCommitEvidence(command);
      expect(evidence?.status).toBe("active");
    } finally {
      await store.close();
    }
  });

  it("never claims a receipt from a different source kind or mapping document", async () => {
    for (const scenario of ["broker-kind", "mutated-mapping"] as const) {
      const { database, store } = await createHarness();
      try {
        const command = preparedCsv(ROUND_TRIP_CSV, "fills.csv");
        const setup = await store.commitCsvImport(preparedCsv(
          "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
            + "other-1,MSFT,BTO,1,50,0,USD,2026-07-02T13:30:00Z",
          "other.csv",
        ));
        const batch = (await database.query<SqlRow>(
          "SELECT account_id, source_name, parser_id, parser_version, input_sha256,"
            + " mapping_json, mapping_sha256 FROM import_batches ORDER BY id DESC LIMIT 1",
        ))[0];
        const batchIdentity = batch === undefined ? undefined : {
          accountId: batch.account_id,
          sourceName: batch.source_name,
          parserId: batch.parser_id,
          parserVersion: batch.parser_version,
          inputSha256: batch.input_sha256,
          mappingJson: batch.mapping_json,
          mappingSha256: batch.mapping_sha256,
        };
        if (
          batchIdentity === undefined
          || typeof batchIdentity.accountId !== "string"
          || typeof batchIdentity.sourceName !== "string"
          || typeof batchIdentity.parserId !== "string"
          || typeof batchIdentity.parserVersion !== "number"
          || typeof batchIdentity.inputSha256 !== "string"
          || typeof batchIdentity.mappingJson !== "string"
          || typeof batchIdentity.mappingSha256 !== "string"
        ) {
          throw new Error("Expected the committed batch identity.");
        }
        // Craft the target command's exact durable identity, but with a
        // different source kind or a mutated mapping document under its hash.
        const targetInputSha256 = sha256Hex(ROUND_TRIP_CSV);
        const targetMappingJson = JSON.stringify({
          columns: {},
          timeZone: "America/New_York",
          defaultCurrency: "USD",
        });
        const targetMappingSha256 = sha256Hex(targetMappingJson);
        await database.run(
          `INSERT INTO import_batches (
            id, workspace_id, account_id, source_kind, source_name, parser_id,
            parser_version, input_sha256, mapping_json, mapping_sha256, imported_at_ms
          ) VALUES ('import-batch:shadow', 'workspace:primary', ?, ?, 'fills.csv', ?, ?, ?, ?, ?, 1)`,
          [
            batchIdentity.accountId,
            scenario === "broker-kind" ? "broker_csv" : "generic_csv",
            batchIdentity.parserId,
            batchIdentity.parserVersion,
            targetInputSha256,
            scenario === "broker-kind"
              ? targetMappingJson
              : '{"columns":{},"timeZone":"UTC","defaultCurrency":"EUR"}',
            targetMappingSha256,
          ],
        );
        await database.run(
          `INSERT INTO import_receipts (
            id, batch_id, outcome, source_row_count, accepted_row_count,
            rejected_row_count, skipped_row_count, warning_count,
            execution_version_count, result_sha256, recorded_at_ms
          ) VALUES ('import-receipt:shadow', 'import-batch:shadow', 'committed', 2, 2, 0, 0, 0, 2, ?, 1)`,
          ["0".repeat(64)],
        );

        // The crafted receipt is never claimed as this exact command's proof.
        await expect(store.loadCsvImportCommitEvidence(command), scenario)
          .resolves.toBeNull();
        // Replay creates the genuine receipt instead of claiming the shadow.
        const replay = await store.commitCsvImport(command);
        expect(replay.outcome, scenario).toBe("committed");
        const evidence = await store.loadCsvImportCommitEvidence(command);
        if (evidence?.status !== "active") {
          throw new Error(`Expected active evidence after genuine commit for ${scenario}.`);
        }
        expect(evidence.receipt.id).toBe(replay.receipt.id);
        expect(evidence.receipt.id).not.toBe("import-receipt:shadow");
        expect(setup.receipt.id).not.toBe(replay.receipt.id);
      } finally {
        await store.close();
      }
    }
  });

  it("treats missing, undefined, or wrong-typed rollback state as generic evidence failure", async () => {
    for (const rolledBack of [false, true] as const) {
      for (const mode of ["omit", "undefined", "wrong-type"] as const) {
        const SQL = await sqlJs;
        const database = new FaultedQueryDatabase(new SQL.Database());
        const { store } = await createHarness(deterministicRuntime(), database);
        try {
          const command = preparedCsv(ROUND_TRIP_CSV, "fills.csv");
          const committed = await store.commitCsvImport(command);
          if (rolledBack) {
            await store.rollbackImport(committed.receipt.id, "Import used the wrong account");
          }
          database.fault = (statement, rows) => {
            if (!statement.includes("rollback_at_ms_text")) return rows;
            if (mode === "omit") return rows.map(({ rollback_at_ms_text: _ignored, ...rest }) => rest);
            if (mode === "undefined") return rows.map((row) => ({ ...row, rollback_at_ms_text: undefined }));
            return rows.map((row) => ({ ...row, rollback_at_ms_text: 42 }));
          };
          await expect(store.loadCsvImportCommitEvidence(command), `${rolledBack} ${mode}`)
            .rejects.toThrow();
          database.fault = null;
          const evidence = await store.loadCsvImportCommitEvidence(command);
          expect(evidence?.status, `${rolledBack} ${mode} control`).toBe(
            rolledBack ? "rolled-back" : "active",
          );
        } finally {
          await store.close();
        }
      }
    }
  });

  it("fails evidence on corrupted batch rows, occurrences, or version linkage", async () => {
    const cases: ReadonlyArray<readonly [
      string,
      (statement: string, rows: readonly SqlRow[]) => readonly SqlRow[],
    ]> = [
      ["corrupted source text", (statement, rows) => (
        statement.includes("FROM import_source_rows")
          ? rows.map((row, index) => (index === 0 ? { ...row, source_text: "tampered" } : row))
          : rows
      )],
      ["corrupted normalized row", (statement, rows) => (
        statement.includes("FROM import_source_rows")
          ? rows.map((row, index) => (index === 0 ? { ...row, normalized_row_json: "{}" } : row))
          : rows
      )],
      ["corrupted row hash", (statement, rows) => (
        statement.includes("FROM import_source_rows")
          ? rows.map((row, index) => (index === 0 ? { ...row, row_sha256: "0".repeat(64) } : row))
          : rows
      )],
      ["corrupted occurrence kind", (statement, rows) => (
        statement.includes("FROM import_execution_occurrences")
          ? rows.map((row) => ({ ...row, occurrence_kind: "duplicate" }))
          : rows
      )],
      ["corrupted occurrence ownership", (statement, rows) => (
        statement.includes("FROM import_execution_occurrences")
          ? rows.map((row) => ({ ...row, account_id: "account:other" }))
          : rows
      )],
      ["missing occurrence", (statement, rows) => (
        statement.includes("FROM import_execution_occurrences") ? rows.slice(1) : rows
      )],
      ["extra occurrence", (statement, rows) => (
        statement.includes("FROM import_execution_occurrences")
          ? (rows[0] === undefined ? rows : [...rows, { ...rows[0] }])
          : rows
      )],
      ["broken version link", (statement, rows) => (
        statement.includes("FROM execution_versions") ? [] : rows
      )],
      ["missing instrument", (statement, rows) => (
        statement.includes("asset_class = 'stock'") ? [] : rows
      )],
      ["corrupted version quantity", (statement, rows) => (
        statement.includes("FROM execution_versions")
          ? rows.map((row, index) => (index === 0 ? { ...row, quantity_text: "9" } : row))
          : rows
      )],
      ["corrupted version price", (statement, rows) => (
        statement.includes("FROM execution_versions")
          ? rows.map((row, index) => (index === 0 ? { ...row, price_text: "999" } : row))
          : rows
      )],
      ["corrupted external execution id", (statement, rows) => (
        statement.includes("FROM execution_versions")
          ? rows.map((row) => ({ ...row, external_execution_id: "other" }))
          : rows
      )],
      ["corrupted fee value", (statement, rows) => (
        statement.includes("FROM execution_fee_components")
          ? rows.map((row) => ({ ...row, cost_minor_text: "999" }))
          : rows
      )],
      ["missing fee row", (statement, rows) => (
        statement.includes("FROM execution_fee_components") ? [] : rows
      )],
      ["stale active head", (statement, rows) => (
        statement.includes("FROM execution_heads")
          ? rows.map((row) => ({ ...row, execution_version_id: "execution-version:older" }))
          : rows
      )],
      ["corrupted execution account", (statement, rows) => (
        statement.includes("FROM executions\n          WHERE id = ?")
          ? rows.map((row) => ({ ...row, account_id: "account:other" }))
          : rows
      )],
      ["corrupted execution instrument", (statement, rows) => (
        statement.includes("FROM executions\n          WHERE id = ?")
          ? rows.map((row) => ({ ...row, instrument_id: "instrument:other" }))
          : rows
      )],
      ["consistent count drift", (statement, rows) => (
        statement.includes("FROM import_receipts")
          ? rows.map((row) => ({ ...row, execution_version_count: 1, warning_count: 1 }))
          : rows
      )],
      ["void occurrence version", (statement, rows) => (
        statement.includes("FROM execution_versions")
          ? rows.map((row) => ({ ...row, is_void: 1 }))
          : rows
      )],
      ["extra source row on version", (statement, rows) => (
        statement.includes("COUNT(*) AS total")
          ? rows.map((row) => ({ ...row, total: 2 }))
          : rows
      )],
    ];
    for (const [label, fault] of cases) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const command = preparedCsv(ROUND_TRIP_CSV, "fills.csv");
        await store.commitCsvImport(command);
        database.fault = fault;
        // Evidence and ordinary duplicate replay agree: neither returns proof.
        await expect(store.loadCsvImportCommitEvidence(command), label).resolves.toBeNull();
        await expect(store.commitCsvImport(command), label).rejects.toThrow();
        expect((await store.load()).imports, label).toHaveLength(1);
        database.fault = null;
        const evidence = await store.loadCsvImportCommitEvidence(command);
        expect(evidence?.status, `${label} positive control`).toBe("active");
        const replay = await store.commitCsvImport(command);
        expect(replay.outcome, `${label} replay control`).toBe("duplicate");
      } finally {
        await store.close();
      }
    }
  });

  it("rejects a forged second created occurrence at the same written execution", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const command = preparedCsv(
        "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
          + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
          + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z",
        "fills.csv",
      );
      const committed = await store.commitCsvImport(command);
      expect(committed.receipt).toMatchObject({ acceptedRows: 2, executionCount: 1 });
      database.fault = (statement, rows) => {
        if (statement.includes("FROM import_execution_occurrences")) {
          return rows.map((row, index) => (
            index === 1 ? { ...row, occurrence_kind: "created" } : row
          ));
        }
        if (statement.includes("COUNT(*) AS total")) return rows;
        if (statement.includes("FROM execution_sources")) {
          return rows.length === 0 ? [{ bound: 1 }] : rows;
        }
        if (statement.includes("FROM import_receipts")) {
          return rows.map((row) => ({ ...row, execution_version_count: 2, warning_count: 0 }));
        }
        return rows;
      };
      // Two created occurrences at one written execution/version can never
      // satisfy the written cardinalities, even with consistent counts.
      await expect(store.loadCsvImportCommitEvidence(command)).resolves.toBeNull();
      await expect(store.commitCsvImport(command)).rejects.toThrow();
      database.fault = null;
      const evidence = await store.loadCsvImportCommitEvidence(command);
      expect(evidence?.status).toBe("active");
      const replay = await store.commitCsvImport(command);
      expect(replay.outcome).toBe("duplicate");
    } finally {
      await store.close();
    }
  });

  it("rejects a void occurrence version for rolled-back evidence too", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const command = preparedCsv(ROUND_TRIP_CSV, "fills.csv");
      const committed = await store.commitCsvImport(command);
      await store.rollbackImport(committed.receipt.id, "Import used the wrong account");
      database.fault = (statement, rows) => (
        statement.includes("FROM execution_versions")
          ? rows.map((row) => ({ ...row, is_void: 1 }))
          : rows
      );
      await expect(store.loadCsvImportCommitEvidence(command)).resolves.toBeNull();
      database.fault = null;
      const evidence = await store.loadCsvImportCommitEvidence(command);
      expect(evidence?.status).toBe("rolled-back");
    } finally {
      await store.close();
    }
  });

  it("treats a missing or wrong-typed external execution id as a generic bridge failure", async () => {
    for (const mode of ["omit", "undefined", "wrong-type"] as const) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const command = preparedCsv(ROUND_TRIP_CSV, "fills.csv");
        await store.commitCsvImport(command);
        database.fault = (statement, rows) => {
          if (!statement.includes("FROM execution_versions")) return rows;
          if (mode === "omit") return rows.map(({ external_execution_id: _ignored, ...rest }) => rest);
          if (mode === "undefined") return rows.map((row) => ({ ...row, external_execution_id: undefined }));
          return rows.map((row) => ({ ...row, external_execution_id: 42 }));
        };
        await expect(store.loadCsvImportCommitEvidence(command), mode).rejects.toThrow();
        await expect(store.commitCsvImport(command), mode).rejects.toThrow();
        database.fault = null;
        const evidence = await store.loadCsvImportCommitEvidence(command);
        expect(evidence?.status, `${mode} control`).toBe("active");
      } finally {
        await store.close();
      }
    }
  });

  it("requires a duplicate occurrence's source to be its genuine prior writer", async () => {
    const repeatedCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z";
    const cases: ReadonlyArray<readonly [
      string,
      (statement: string, rows: readonly SqlRow[]) => readonly SqlRow[],
    ]> = [
      ["non-writing duplicate source", (statement, rows) => (
        statement.includes("FROM import_execution_occurrences AS occurrence")
          ? rows.map((row) => ({ ...row, occurrence_kind: "duplicate" }))
          : rows
      )],
      ["missing writing occurrence", (statement, rows) => (
        statement.includes("FROM import_execution_occurrences AS occurrence") ? [] : rows
      )],
      ["reversed source ordinal", (statement, rows) => (
        statement.includes("source_row.row_ordinal")
          ? rows.map((row) => ({ ...row, row_ordinal: 99 }))
          : rows
      )],
    ];
    for (const [label, fault] of cases) {
      const SQL = await sqlJs;
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const command = preparedCsv(repeatedCsv, "fills.csv");
        const committed = await store.commitCsvImport(command);
        expect(committed.receipt).toMatchObject({ acceptedRows: 2, executionCount: 1 });
        // Healthy same-batch repeated row: row 1 writes, row 2 duplicates.
        const healthyEvidence = await store.loadCsvImportCommitEvidence(command);
        expect(healthyEvidence?.status, `${label} healthy evidence`).toBe("active");
        database.fault = fault;
        await expect(store.loadCsvImportCommitEvidence(command), label).resolves.toBeNull();
        await expect(store.commitCsvImport(command), label).rejects.toThrow();
        database.fault = null;
        const evidence = await store.loadCsvImportCommitEvidence(command);
        expect(evidence?.status, `${label} positive control`).toBe("active");
        const replay = await store.commitCsvImport(command);
        expect(replay.outcome, `${label} replay control`).toBe("duplicate");
      } finally {
        await store.close();
      }
    }
  });

  it("fails closed on equal or regressed cross-batch writer times", async () => {
    const firstCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z";
    const repeatedCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "fill-2,AAPL,STC,1,110,0,USD,2026-07-01T14:30:00Z";
    const scriptedRuntime = (times: readonly number[]): JournalStoreRuntime => {
      let timeIndex = 0;
      let idSequence = 0;
      return {
        nowMs() {
          const value = times[timeIndex] ?? times.at(-1) ?? 0;
          timeIndex += 1;
          return value;
        },
        newId(prefix) {
          idSequence += 1;
          return `${prefix}:clk-${String(idSequence).padStart(4, "0")}`;
        },
      };
    };
    const variants: ReadonlyArray<readonly [
      string,
      readonly number[],
      "fails-closed" | "healthy",
    ]> = [
      // A strictly earlier writer proves the healthy cross-batch duplicate.
      ["strictly earlier writer", [5, 10], "healthy"],
      // Equal clocks cannot order the batches: honest uncertainty, no proof.
      ["equal-time reversal", [9, 9], "fails-closed"],
      // A writer that appears later by clock cannot claim the duplicate.
      ["clock-regressed writer", [10, 5], "fails-closed"],
    ];
    for (const [label, times, expectation] of variants) {
      const { store } = await createHarness(scriptedRuntime(times));
      try {
        await store.commitCsvImport(preparedCsv(firstCsv, "first.csv"));
        await store.commitCsvImport(preparedCsv(repeatedCsv, "repeated.csv"));
        const command = preparedCsv(repeatedCsv, "repeated.csv");
        if (expectation === "healthy") {
          const evidence = await store.loadCsvImportCommitEvidence(command);
          if (evidence?.status !== "active") {
            throw new Error(`Expected active cross-batch evidence for ${label}.`);
          }
          const replay = await store.commitCsvImport(command);
          expect(replay.outcome, label).toBe("duplicate");
        } else {
          await expect(store.loadCsvImportCommitEvidence(command), label).resolves.toBeNull();
          await expect(store.commitCsvImport(command), label).rejects.toThrow();
        }
      } finally {
        await store.close();
      }
    }
  });

  it("rejects a writer batch without a committed receipt", async () => {
    const { database, store } = await createHarness();
    try {
      const setupCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
        + "fill-9,MSFT,BTO,1,50,0,USD,2026-07-01T13:30:00Z";
      const setup = await store.commitCsvImport(preparedCsv(setupCsv, "setup.csv"));
      const accountId = setup.receipt.accountId;
      // An orphan batch writes the version a later receipt duplicates, on its
      // own AAPL instrument so the close acts on the opened position.
      await database.run(
        `INSERT INTO instruments (
          id, workspace_id, symbol, asset_class, quote_currency_code,
          multiplier_text, created_at_ms
        ) VALUES ('instrument:aapl-orphan', 'workspace:primary', 'AAPL', 'stock', 'USD', '1', 1)`,
      );
      const instrumentId = "instrument:aapl-orphan";
      await database.run(
        `INSERT INTO import_batches (
          id, workspace_id, account_id, source_kind, source_name, parser_id,
          parser_version, input_sha256, mapping_json, mapping_sha256, imported_at_ms
        ) VALUES ('import-batch:orphan', 'workspace:primary', ?, 'generic_csv', 'orphan.csv', 'generic-csv', 1, ?, '{}', ?, 1)`,
        [accountId, "0".repeat(64), "0".repeat(64)],
      );
      await database.run(
        `INSERT INTO import_source_rows (
          id, batch_id, row_ordinal, source_text, normalized_row_json, row_sha256
        ) VALUES ('import-row:orphan', 'import-batch:orphan', 1, 'orphan', '{"skipped":true}', ?)`,
        ["0".repeat(64)],
      );
      const identityHash = sha256Hex(JSON.stringify({
        workspaceId: "workspace:primary",
        accountId,
        parserId: "generic-csv",
        externalExecutionId: "fill-1",
      }));
      const payloadHash = sha256Hex(JSON.stringify({
        executionId: "fill-1",
        symbol: "AAPL",
        side: "buy",
        positionEffect: "open",
        quantity: "1",
        price: "100",
        fee: "0",
        currency: "USD",
        executedAt: "2026-07-01T13:30:00Z",
      }));
      await database.run(
        `INSERT INTO executions (
          id, workspace_id, account_id, instrument_id, ledger_sequence,
          identity_sha256, created_at_ms
        ) VALUES ('execution:orphan', 'workspace:primary', ?, ?, '2', ?, 1)`,
        [accountId, instrumentId, identityHash],
      );
      await database.run(
        `INSERT INTO execution_versions (
          id, execution_id, workspace_id, version_number, side, position_effect,
          quantity_text, price_text, quote_currency_code, executed_at_us,
          external_execution_id, is_void, version_sha256, recorded_at_ms
        ) VALUES ('execution-version:orphan', 'execution:orphan', 'workspace:primary', 1, 'buy', 'open', '1', '100', 'USD', '1782912600000000', 'fill-1', 0, ?, 1)`,
        ["0".repeat(64)],
      );
      await database.run(
        `INSERT INTO execution_sources (
          id, execution_version_id, workspace_id, source_kind, import_batch_id,
          import_source_row_id, stable_source_key, source_payload_sha256, recorded_at_ms
        ) VALUES ('execution-source:orphan', 'execution-version:orphan', 'workspace:primary', 'import', 'import-batch:orphan', 'import-row:orphan', 'generic-csv:v1:external:fill-1', ?, 1)`,
        [payloadHash],
      );
      await database.run(
        `INSERT INTO import_execution_occurrences (
          id, import_batch_id, import_source_row_id, workspace_id, account_id,
          execution_id, execution_version_id, occurrence_kind, recorded_at_ms
        ) VALUES ('occurrence:orphan', 'import-batch:orphan', 'import-row:orphan', 'workspace:primary', ?, 'execution:orphan', 'execution-version:orphan', 'created', 1)`,
        [accountId],
      );
      await database.run(
        `INSERT INTO execution_heads (
          execution_id, workspace_id, execution_version_id, changed_at_ms
        ) VALUES ('execution:orphan', 'workspace:primary', 'execution-version:orphan', 1)`,
      );

      // The duplicating batch/receipt is itself genuine and committed.
      const duplicateCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
        + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
        + "fill-2,AAPL,STC,1,110,0,USD,2026-07-01T14:30:00Z";
      const command = preparedCsv(duplicateCsv, "duplicate.csv");
      await store.commitCsvImport(command);

      // The claimed writer batch has no committed receipt: not a writer.
      await expect(store.loadCsvImportCommitEvidence(command)).resolves.toBeNull();
      await expect(store.commitCsvImport(command)).rejects.toThrow();
    } finally {
      await store.close();
    }
  });

  it("classifies the newest coherent rolled-back receipt across repeated cycles", async () => {
    const scriptedRuntime = (times: readonly number[]): JournalStoreRuntime => {
      let idSequence = 0;
      let timeIndex = 0;
      return {
        nowMs() {
          const value = times[timeIndex] ?? times.at(-1) ?? 0;
          timeIndex += 1;
          return value;
        },
        newId(prefix) {
          idSequence += 1;
          return `${prefix}:tie-${String(idSequence).padStart(4, "0")}`;
        },
      };
    };
    const constantRuntime = (): JournalStoreRuntime => {
      let idSequence = 0;
      return {
        nowMs: () => 1_800_000_000_000,
        newId(prefix) {
          idSequence += 1;
          return `${prefix}:tie-${String(idSequence).padStart(4, "0")}`;
        },
      };
    };
    // recorded_at_ms 9 vs 11: lexical string comparison would pick the older
    // receipt; numeric recorded time must win.
    for (const runtime of [scriptedRuntime([9, 9, 11, 11]), constantRuntime()]) {
      const { store } = await createHarness(runtime);
      try {
        const command = preparedCsv(ROUND_TRIP_CSV, "fills.csv");
        const first = await store.commitCsvImport(command);
        await store.rollbackImport(first.receipt.id, "First import used the wrong account");
        const second = await store.commitCsvImport(command);
        await store.rollbackImport(second.receipt.id, "Second import duplicated history");

        const evidence = await store.loadCsvImportCommitEvidence(command);
        if (evidence?.status !== "rolled-back") {
          throw new Error("Expected typed rolled-back evidence.");
        }
        expect(evidence.receipt.id).toBe(second.receipt.id);
        expect(evidence.ledger.imports).toHaveLength(2);
      } finally {
        await store.close();
      }
    }
  });

  it("atomically commits a two-fill round trip with exact receipt and projection values", async () => {
    const { database, store } = await createHarness();
    try {
      const result = await store.commitCsvImport(preparedCsv());

      expect(result.outcome).toBe("committed");
      expect(result.receipt).toMatchObject({
        sourceName: "fills.csv",
        sourceRows: 2,
        acceptedRows: 2,
        rejectedRows: 0,
        skippedRows: 0,
        warningCount: 0,
        executionCount: 2,
        rolledBackAtUs: null,
      });
      expect(result.ledger.executions).toHaveLength(2);
      const reviewEvidence = await store.loadImportReviewEvidence(result.receipt.id);
      expect(reviewEvidence.receipt).toEqual(result.receipt);
      expect(reviewEvidence.occurrenceExecutionIds).toEqual(
        result.ledger.executions.map((execution) => execution.id),
      );
      expect(Object.isFrozen(reviewEvidence.occurrenceExecutionIds)).toBe(true);
      expect(result.ledger.projection.trades).toHaveLength(1);
      expect(result.ledger.projection.trades[0]).toMatchObject({
        direction: "LONG",
        status: "CLOSED",
        enteredQuantity: "2",
        exitedQuantity: "2",
        remainingQuantity: "0",
        entryNotional: "200",
        exitNotional: "220",
        moneyTotals: [{
          currency: "USD",
          grossPnl: "20",
          feeCost: "0.2",
          netPnl: "19.8",
          feeMinorUnit: 2,
        }],
      });
      expect(await count(database, "executions")).toBe(2);
      expect(await count(database, "execution_versions")).toBe(2);
      expect(await count(database, "execution_fee_components")).toBe(2);
      expect(await count(database, "import_receipts")).toBe(1);
      expect(await count(database, "projection_rebuild_runs")).toBe(1);
      expect(await count(database, "trade_projections")).toBe(1);
      expect(await count(database, "trade_execution_allocations")).toBe(2);
      expect(await count(database, "trade_lot_matches")).toBe(1);
      expect(await scalar(
        database,
        "SELECT generation FROM projection_active_state WHERE workspace_id = 'workspace:primary'",
      )).toBe(1);
      expect(await database.query(
        "SELECT gross_pnl_text, fee_cost_text, net_pnl_text FROM trade_money_totals",
      )).toEqual([{ gross_pnl_text: "20", fee_cost_text: "0.2", net_pnl_text: "19.8" }]);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("rejects noncommitted and occurrence-kind-corrupted review evidence", async () => {
    const { database, store } = await createHarness();
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      await database.execute("DROP TRIGGER import_receipts_reject_update");
      await database.execute("DROP TRIGGER import_execution_occurrences_reject_update");
      await database.run(
        `UPDATE import_receipts
            SET outcome = 'rejected',
                source_row_count = 0,
                accepted_row_count = 0,
                rejected_row_count = 0,
                skipped_row_count = 0,
                warning_count = 0,
                execution_version_count = 0
          WHERE id = ?`,
        [committed.receipt.id],
      );

      await expect(store.loadImportReviewEvidence(committed.receipt.id))
        .rejects.toThrow(/committed receipt/i);

      await database.run(
        `UPDATE import_receipts
            SET outcome = 'committed',
                source_row_count = 2,
                accepted_row_count = 2,
                rejected_row_count = 0,
                skipped_row_count = 0,
                warning_count = 0,
                execution_version_count = 2
          WHERE id = ?`,
        [committed.receipt.id],
      );
      await database.run(
        `UPDATE import_execution_occurrences
            SET occurrence_kind = 'duplicate'
          WHERE id = (
            SELECT MIN(occurrence.id)
              FROM import_execution_occurrences AS occurrence
              JOIN import_receipts AS receipt
                ON receipt.batch_id = occurrence.import_batch_id
             WHERE receipt.id = ?
          )`,
        [committed.receipt.id],
      );

      await expect(store.loadImportReviewEvidence(committed.receipt.id))
        .rejects.toThrow(/does not reconcile/i);
    } finally {
      await store.close();
    }
  });

  it("rejects contradictory written-execution occurrence evidence", async () => {
    const { database, store } = await createHarness();
    const threeExecutionCsv =
      "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "written-1,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "written-2,AAPL,STC,1,110,0,USD,2026-07-01T14:30:00Z\r\n"
      + "written-3,MSFT,BTO,1,400,0,USD,2026-07-01T15:30:00Z";
    try {
      const committed = await store.commitCsvImport(
        preparedCsv(threeExecutionCsv, "three-executions.csv"),
      );
      const occurrences = await database.query<{
        id: string;
        execution_id: string;
        execution_version_id: string;
      }>(
        `SELECT occurrence.id, occurrence.execution_id, occurrence.execution_version_id
           FROM import_execution_occurrences AS occurrence
           JOIN import_source_rows AS source_row
             ON source_row.id = occurrence.import_source_row_id
          WHERE occurrence.import_batch_id = (
            SELECT receipt.batch_id FROM import_receipts AS receipt WHERE receipt.id = ?
          )
          ORDER BY source_row.row_ordinal`,
        [committed.receipt.id],
      );
      const [first, second, third] = occurrences;
      if (first === undefined || second === undefined || third === undefined) {
        throw new Error("Expected three immutable import occurrences.");
      }
      await database.execute("DROP TRIGGER import_receipts_reject_update");
      await database.execute("DROP TRIGGER import_execution_occurrences_reject_update");
      await database.run(
        `UPDATE import_receipts
            SET execution_version_count = 2
          WHERE id = ?`,
        [committed.receipt.id],
      );
      await database.run(
        `UPDATE import_execution_occurrences
            SET execution_id = ?,
                execution_version_id = ?,
                occurrence_kind = 'restored'
          WHERE id = ?`,
        [first.execution_id, first.execution_version_id, second.id],
      );
      await database.run(
        `UPDATE import_execution_occurrences
            SET execution_id = ?,
                execution_version_id = ?,
                occurrence_kind = 'duplicate'
          WHERE id = ?`,
        [second.execution_id, second.execution_version_id, third.id],
      );

      await expect(store.loadImportReviewEvidence(committed.receipt.id))
        .rejects.toThrow(/does not reconcile/i);
    } finally {
      await store.close();
    }
  });

  it("preserves repeated accepted-row occurrence multiplicity for one execution", async () => {
    const { store } = await createHarness();
    const repeated =
      "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "same-fill,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "same-fill,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z";
    try {
      const committed = await store.commitCsvImport(
        preparedCsv(repeated, "repeated.csv"),
      );
      const evidence = await store.loadImportReviewEvidence(committed.receipt.id);

      expect(committed.receipt).toMatchObject({ acceptedRows: 2, executionCount: 1 });
      expect(evidence.occurrenceExecutionIds).toHaveLength(2);
      expect(new Set(evidence.occurrenceExecutionIds).size).toBe(1);
      expect(evidence.occurrenceExecutionIds[0]).toBe(evidence.occurrenceExecutionIds[1]);
    } finally {
      await store.close();
    }
  });

  it("queues receipt evidence behind rollback and then rejects the inactive receipt", async () => {
    const destination = await createHarness();
    const database = new BlockingStoreOperationDatabase(destination.database);
    const store = new SqliteJournalStore(database, deterministicRuntime());
    const committed = await store.commitCsvImport(preparedCsv());
    const gate = database.blockNextTransaction();
    const rollback = store.rollbackImport(committed.receipt.id, "Queue evidence behind rollback");
    let evidenceSettled = false;
    let evidence: Promise<unknown> | null = null;
    try {
      await gate.started;
      evidence = store.loadImportReviewEvidence(committed.receipt.id).finally(() => {
        evidenceSettled = true;
      });
      await Promise.resolve();
      expect(evidenceSettled).toBe(false);

      gate.release();
      await rollback;
      await expect(evidence).rejects.toThrow(/active receipt/i);
      evidence = null;
    } finally {
      gate.release();
      await rollback.catch(() => undefined);
      if (evidence !== null) await evidence.catch(() => undefined);
      await store.close();
    }
  });

  it("returns the original receipt for an identical import without rebuilding", async () => {
    const { database, store } = await createHarness();
    try {
      const first = await store.commitCsvImport(preparedCsv());
      const duplicate = await store.commitCsvImport(preparedCsv());

      expect(duplicate.outcome).toBe("duplicate");
      expect(duplicate.receipt.id).toBe(first.receipt.id);
      expect((await store.loadImportReviewEvidence(duplicate.receipt.id)).occurrenceExecutionIds)
        .toEqual((await store.loadImportReviewEvidence(first.receipt.id)).occurrenceExecutionIds);
      expect(duplicate.ledger.executions).toHaveLength(2);
      expect(duplicate.ledger.imports).toHaveLength(1);
      expect(await count(database, "import_batches")).toBe(1);
      expect(await count(database, "import_receipts")).toBe(1);
      expect(await count(database, "executions")).toBe(2);
      expect(await count(database, "projection_rebuild_runs")).toBe(1);
      expect(await scalar(database, "SELECT generation FROM projection_active_state")).toBe(1);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("matches Session semantics when identical CSV content has a different source name", async () => {
    const { database, store } = await createHarness();
    try {
      const first = await store.commitCsvImport(preparedCsv());
      const renamed = await store.commitCsvImport(
        preparedCsv(ROUND_TRIP_CSV, "renamed-fills.csv"),
      );

      expect(renamed.outcome).toBe("committed");
      expect(renamed.receipt.id).not.toBe(first.receipt.id);
      expect(renamed.receipt).toMatchObject({
        sourceName: "renamed-fills.csv",
        acceptedRows: 2,
        executionCount: 0,
      });
      expect(renamed.ledger.executions).toHaveLength(2);
      expect(renamed.ledger.imports).toHaveLength(2);
      expect(await count(database, "import_batches")).toBe(2);
      expect(await count(database, "import_receipts")).toBe(2);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("does not collapse identical fills that lack an external execution ID", async () => {
    const { database, store } = await createHarness();
    const identicalFills = "Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "AAPL,BUY,2,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "AAPL,BUY,2,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "AAPL,SELL,4,110,0,USD,2026-07-01T14:30:00Z";
    try {
      const result = await store.commitCsvImport(preparedCsv(identicalFills));
      expect(result.ledger.executions).toHaveLength(3);
      expect(result.ledger.projection.trades[0]).toMatchObject({
        enteredQuantity: "4",
        exitedQuantity: "4",
        moneyTotals: [expect.objectContaining({ netPnl: "40" })],
      });
      expect(await count(database, "executions")).toBe(3);
    } finally {
      await store.close();
    }
  });

  it("does not duplicate no-ID executions when a later export reorders rows", async () => {
    const { database, store } = await createHarness();
    const firstOrder = "Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "AAPL,BUY,1,101,0,USD,2026-07-01T13:31:00Z\r\n"
      + "AAPL,SELL,2,110,0,USD,2026-07-01T14:30:00Z";
    const reordered = "Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "AAPL,BUY,1,101,0,USD,2026-07-01T13:31:00Z\r\n"
      + "AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "AAPL,SELL,2,110,0,USD,2026-07-01T14:30:00Z";
    try {
      await store.commitCsvImport(preparedCsv(firstOrder));
      const result = await store.commitCsvImport(preparedCsv(reordered));

      expect(result.outcome).toBe("committed");
      expect(result.receipt.executionCount).toBe(0);
      expect(result.receipt.warningCount).toBe(3);
      const evidence = await store.loadImportReviewEvidence(result.receipt.id);
      expect(evidence.occurrenceExecutionIds).toHaveLength(3);
      expect(new Set(evidence.occurrenceExecutionIds).size).toBe(3);
      expect(result.ledger.executions).toHaveLength(3);
      expect(result.ledger.imports).toHaveLength(2);
      expect(await count(database, "executions")).toBe(3);
    } finally {
      await store.close();
    }
  });

  it("scopes exact-file deduplication to the selected account", async () => {
    const { database, store } = await createHarness();
    try {
      await store.commitCsvImport(preparedCsv());
      const secondAccount = prepareCsvImport({
        rawInput: ROUND_TRIP_CSV,
        sourceName: "fills.csv",
        accountName: "Second brokerage",
        timeZone: "America/New_York",
        defaultCurrency: "USD",
      });
      const result = await store.commitCsvImport(secondAccount);

      expect(result.outcome).toBe("committed");
      expect(result.ledger.accounts).toHaveLength(2);
      expect(result.ledger.executions).toHaveLength(4);
      expect(await count(database, "import_batches")).toBe(2);
    } finally {
      await store.close();
    }
  });

  it("keeps shared executions active while a later overlapping receipt remains active", async () => {
    const { database, store } = await createHarness();
    const firstCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "fill-1,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z";
    const overlappingCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "fill-1,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "fill-2,AAPL,SELL,1,110,0,USD,2026-07-01T14:30:00Z";
    try {
      const first = await store.commitCsvImport(preparedCsv(firstCsv));
      const second = await store.commitCsvImport(preparedCsv(overlappingCsv));
      expect(second.ledger.executions).toHaveLength(2);
      expect(second.receipt).toMatchObject({ acceptedRows: 2, executionCount: 1 });
      expect(await count(database, "import_execution_occurrences")).toBe(3);
      const secondEvidence = await store.loadImportReviewEvidence(second.receipt.id);
      expect(secondEvidence.occurrenceExecutionIds).toHaveLength(2);
      expect(new Set(secondEvidence.occurrenceExecutionIds).size).toBe(2);

      const afterFirstRollback = await store.rollbackImport(
        first.receipt.id,
        "Remove the earlier overlapping import",
      );
      expect(afterFirstRollback.ledger.executions).toHaveLength(2);
      expect(afterFirstRollback.ledger.projection.moneyTotals[0]?.netPnl).toBe("10");
      await expect(store.loadImportReviewEvidence(first.receipt.id))
        .rejects.toThrow(/active receipt/i);
      await expect(store.loadImportReviewEvidence(second.receipt.id))
        .resolves.toMatchObject({ occurrenceExecutionIds: secondEvidence.occurrenceExecutionIds });
      expect(await scalar(
        database,
        `SELECT reverted_execution_count
           FROM import_rollbacks WHERE import_receipt_id = '${first.receipt.id}'`,
      )).toBe(0);

      const duplicate = await store.commitCsvImport(preparedCsv(overlappingCsv));
      expect(duplicate.outcome).toBe("duplicate");
      expect(duplicate.ledger.executions).toHaveLength(2);
      expect((await store.loadImportReviewEvidence(duplicate.receipt.id)).occurrenceExecutionIds)
        .toEqual(secondEvidence.occurrenceExecutionIds);

      const afterSecondRollback = await store.rollbackImport(
        second.receipt.id,
        "Remove the remaining overlapping import",
      );
      expect(afterSecondRollback.ledger.executions).toEqual([]);
      await expect(store.loadImportReviewEvidence(second.receipt.id))
        .rejects.toThrow(/active receipt/i);
      expect(await scalar(
        database,
        `SELECT reverted_execution_count
           FROM import_rollbacks WHERE import_receipt_id = '${second.receipt.id}'`,
      )).toBe(2);

      const restored = await store.commitCsvImport(preparedCsv(overlappingCsv));
      expect(restored.receipt.id).not.toBe(second.receipt.id);
      expect((await store.loadImportReviewEvidence(restored.receipt.id)).occurrenceExecutionIds)
        .toEqual(secondEvidence.occurrenceExecutionIds);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("keeps a later trade on its immutable subject when an earlier trade is rolled back", async () => {
    const { database, store } = await createHarness();
    const firstTrade = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "a-entry,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "a-exit,AAPL,STC,1,110,0,USD,2026-07-01T14:30:00Z";
    const secondTrade = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "b-entry,AAPL,BTO,1,120,0,USD,2026-07-02T13:30:00Z\r\n"
      + "b-exit,AAPL,STC,1,130,0,USD,2026-07-02T14:30:00Z";
    const activeSubjectForB = () => scalar(
      database,
      `SELECT projection.trade_subject_id
         FROM trade_projections AS projection
         JOIN projection_active_state AS active
           ON active.active_rebuild_run_id = projection.rebuild_run_id
         JOIN trade_execution_allocations AS allocation
           ON allocation.rebuild_run_id = projection.rebuild_run_id
          AND allocation.trade_subject_id = projection.trade_subject_id
         JOIN execution_versions AS version
           ON version.id = allocation.execution_version_id
        WHERE version.external_execution_id = 'b-entry'
          AND allocation.effect = 'entry'`,
    );
    try {
      const first = await store.commitCsvImport(preparedCsv(firstTrade));
      await store.commitCsvImport(preparedCsv(secondTrade));
      const subjectBefore = await activeSubjectForB();

      await store.rollbackImport(first.receipt.id, "Remove the earlier independent trade");

      expect(await activeSubjectForB()).toBe(subjectBefore);
      expect((await store.load()).projection.trades).toHaveLength(1);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("uses a workspace-global execution sequence across equal-timestamp batches", async () => {
    const { database, store } = await createHarness();
    const entry = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "z-entry,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z";
    const exit = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "a-exit,AAPL,STC,1,110,0,USD,2026-07-01T13:30:00Z";
    try {
      await store.commitCsvImport(preparedCsv(entry));
      const result = await store.commitCsvImport(preparedCsv(exit));

      expect(result.ledger.projection.trades[0]).toMatchObject({
        status: "CLOSED",
        moneyTotals: [expect.objectContaining({ netPnl: "10" })],
      });
      expect(await database.query(
        `SELECT version.external_execution_id, execution.ledger_sequence
           FROM execution_heads AS head
           JOIN execution_versions AS version ON version.id = head.execution_version_id
           JOIN executions AS execution ON execution.id = head.execution_id
          ORDER BY execution.ledger_sequence`,
      )).toEqual([
        { external_execution_id: "z-entry", ledger_sequence: 1 },
        { external_execution_id: "a-exit", ledger_sequence: 2 },
      ]);
    } finally {
      await store.close();
    }
  });

  it("preserves equal-timestamp ordering when a rolled-back file is restored in reverse", async () => {
    const { database, store } = await createHarness();
    const original = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "entry,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "exit,AAPL,STC,1,110,0,USD,2026-07-01T13:30:00Z";
    const reversed = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "exit,AAPL,STC,1,110,0,USD,2026-07-01T13:30:00Z\r\n"
      + "entry,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z";
    try {
      const first = await store.commitCsvImport(preparedCsv(original));
      await store.rollbackImport(first.receipt.id, "Restore from a differently ordered export");
      const restored = await store.commitCsvImport(preparedCsv(reversed));

      expect(restored.outcome).toBe("committed");
      expect(restored.ledger.projection.trades[0]).toMatchObject({
        status: "CLOSED",
        moneyTotals: [expect.objectContaining({ netPnl: "10" })],
      });
      expect(await database.query(
        `SELECT version.external_execution_id, execution.ledger_sequence
           FROM execution_heads AS head
           JOIN execution_versions AS version ON version.id = head.execution_version_id
           JOIN executions AS execution ON execution.id = head.execution_id
          ORDER BY execution.ledger_sequence`,
      )).toEqual([
        { external_execution_id: "entry", ledger_sequence: 1 },
        { external_execution_id: "exit", ledger_sequence: 2 },
      ]);
    } finally {
      await store.close();
    }
  });

  it("rolls back every staged write when a stable source identity changes payload", async () => {
    const { database, store } = await createHarness();
    try {
      await store.commitCsvImport(preparedCsv());
      const before = {
        batches: await count(database, "import_batches"),
        rows: await count(database, "import_source_rows"),
        issues: await count(database, "import_issues"),
        receipts: await count(database, "import_receipts"),
        executions: await count(database, "executions"),
        versions: await count(database, "execution_versions"),
        runs: await count(database, "projection_rebuild_runs"),
        generation: await scalar(database, "SELECT generation FROM projection_active_state"),
      };
      const changedSecondFill = ROUND_TRIP_CSV.replace(
        "fill-2,AAPL,STC,2,110,0.10",
        "fill-2,MSFT,STC,2,110,0.10",
      );

      await expect(store.commitCsvImport(preparedCsv(changedSecondFill))).rejects.toMatchObject({
        name: "JournalImportError",
        conflict: { code: "execution_changed" },
      });

      expect({
        batches: await count(database, "import_batches"),
        rows: await count(database, "import_source_rows"),
        issues: await count(database, "import_issues"),
        receipts: await count(database, "import_receipts"),
        executions: await count(database, "executions"),
        versions: await count(database, "execution_versions"),
        runs: await count(database, "projection_rebuild_runs"),
        generation: await scalar(database, "SELECT generation FROM projection_active_state"),
      }).toEqual(before);
      expect((await store.load()).executions).toHaveLength(2);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("voids imported executions on receipt rollback while retaining immutable history", async () => {
    const { database, store } = await createHarness();
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      const rolledBack = await store.rollbackImport(
        committed.receipt.id,
        "User requested a complete rollback",
      );

      expect(rolledBack.ledger.executions).toEqual([]);
      expect(rolledBack.ledger.projection.trades).toEqual([]);
      expect(rolledBack.ledger.imports).toHaveLength(1);
      expect(rolledBack.ledger.imports[0]).toMatchObject({
        id: committed.receipt.id,
        executionCount: 2,
        rolledBackAtUs: expect.stringMatching(/^[0-9]+$/),
      });
      expect(await count(database, "import_batches")).toBe(1);
      expect(await count(database, "import_source_rows")).toBe(2);
      expect(await count(database, "import_receipts")).toBe(1);
      expect(await count(database, "import_rollbacks")).toBe(1);
      expect(await count(database, "executions")).toBe(2);
      expect(await count(database, "execution_versions")).toBe(4);
      expect(await count(database, "execution_sources")).toBe(2);
      expect(await count(database, "execution_fee_components")).toBe(2);
      expect(await scalar(
        database,
        `SELECT COUNT(*) FROM execution_heads AS head
          JOIN execution_versions AS version ON version.id = head.execution_version_id
         WHERE version.is_void = 1`,
      )).toBe(2);
      expect(await count(database, "projection_rebuild_runs")).toBe(2);
      expect(await scalar(database, "SELECT generation FROM projection_active_state")).toBe(2);
      expect(await count(database, "trade_projections")).toBe(1);
      await expect(
        database.run(
          "UPDATE import_receipts SET warning_count = 99 WHERE id = ?",
          [committed.receipt.id],
        ),
      ).rejects.toThrow(/immutable/);
      await expect(
        database.run(
          "UPDATE trade_projections SET status = 'open' WHERE rowid = (SELECT rowid FROM trade_projections LIMIT 1)",
        ),
      ).rejects.toThrow(/immutable/);
      await expect(
        database.run(
          "DELETE FROM projection_rebuild_runs WHERE id = (SELECT id FROM projection_rebuild_runs LIMIT 1)",
        ),
      ).rejects.toThrow(/immutable/);
      await expectHealthyDatabase(database);

      const restored = await store.commitCsvImport(preparedCsv());
      expect(restored.outcome).toBe("committed");
      expect(restored.ledger.executions).toHaveLength(2);
      expect(restored.ledger.imports).toHaveLength(2);
      expect(await count(database, "executions")).toBe(2);
      expect(await count(database, "execution_versions")).toBe(6);
      expect(await count(database, "execution_sources")).toBe(4);
      expect(await count(database, "execution_fee_components")).toBe(4);
      expect(await count(database, "import_batches")).toBe(2);
      expect(await count(database, "import_receipts")).toBe(2);
      expect(await scalar(database, "SELECT generation FROM projection_active_state")).toBe(3);
      const rebuilds = await database.query<SqlRow>(
        `SELECT input_heads_sha256, output_sha256
           FROM projection_rebuild_runs ORDER BY started_at_ms, id`,
      );
      expect(rebuilds).toHaveLength(3);
      expect(rebuilds[0]?.input_heads_sha256).not.toBe(rebuilds[2]?.input_heads_sha256);
      expect(rebuilds[0]?.output_sha256).toBe(rebuilds[2]?.output_sha256);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("keeps rollback audit time causal when the device clock moves backward", async () => {
    const ids = deterministicRuntime();
    const times = [2_000, 1_000];
    const { database, store } = await createHarness({
      nowMs: () => times.shift() ?? 1_000,
      newId: (prefix) => ids.newId(prefix),
    });
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      const rolledBack = await store.rollbackImport(
        committed.receipt.id,
        "Clock moved backward after the import",
      );

      expect(committed.receipt.importedAtUs).toBe("2000000");
      expect(rolledBack.ledger.imports[0]?.rolledBackAtUs).toBe("2000000");
      expect(await scalar(
        database,
        "SELECT recorded_at_ms FROM import_rollbacks LIMIT 1",
      )).toBe(2_000);
    } finally {
      await store.close();
    }
  });

  it("returns already-rolled-back for terminal replays with zero new effects", async () => {
    const { database, store } = await createHarness();
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      const first = await store.rollbackImport(
        committed.receipt.id,
        "First exact rollback reason",
      );
      expect(first.outcome).toBe("rolled-back");
      expect(first.receiptId).toBe(committed.receipt.id);
      expect(first.ledger.imports[0]?.rolledBackAtUs).not.toBeNull();

      const capture = async () => ({
        rollbacks: await count(database, "import_rollbacks"),
        executions: await count(database, "executions"),
        versions: await count(database, "execution_versions"),
        rebuildRuns: await count(database, "projection_rebuild_runs"),
        generation: await scalar(database, "SELECT generation FROM projection_active_state"),
        rollbackRows: await database.query<SqlRow>(
          "SELECT import_receipt_id, reason, reverted_execution_count, recorded_at_ms FROM import_rollbacks",
        ),
        heads: await database.query<SqlRow>(
          "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
        ),
        voidReasons: await database.query<SqlRow>(
          "SELECT id, edit_reason FROM execution_versions WHERE is_void = 1 ORDER BY id",
        ),
      });
      const before = await capture();

      // A replay with any reason — different, unnormalized, or invalid — is
      // the same terminal operation: no clock, ID, projection, or writes.
      for (const replayReason of [
        "A different replay reason is ignored",
        "ab",
        "x".repeat(600),
      ]) {
        const replay = await store.rollbackImport(committed.receipt.id, replayReason);
        expect(replay.outcome).toBe("already-rolled-back");
        expect(replay.receiptId).toBe(committed.receipt.id);
        expect(replay.ledger).toEqual(first.ledger);
      }
      expect(await capture()).toEqual(before);
      expect(before.rollbacks).toBe(1);
      expect(before.rollbackRows[0]?.reason).toBe("First exact rollback reason");
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("types missing receipts and invalid first-rollback reasons deterministically", async () => {
    const { database, store } = await createHarness();
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      // Existence resolves before reason validation.
      await expect(store.rollbackImport("receipt-missing", "ab"))
        .rejects.toMatchObject({
          name: "JournalImportRollbackError",
          conflict: { code: "receipt_not_found" },
        });
      for (const invalid of ["ab", "x".repeat(501), "   "]) {
        await expect(store.rollbackImport(committed.receipt.id, invalid))
          .rejects.toMatchObject({
            name: "JournalImportRollbackError",
            conflict: { code: "invalid_reason" },
          });
      }
      expect(await count(database, "import_rollbacks")).toBe(0);
      expect((await store.load()).imports[0]?.rolledBackAtUs).toBeNull();
      const evidence = await store.loadImportRollbackEvidence(committed.receipt.id);
      expect(evidence?.state).toBe("active");
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("returns coherent tagged evidence for active, rolled-back, and missing receipts", async () => {
    const { database, store } = await createHarness();
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      expect(await store.loadImportRollbackEvidence("receipt-missing")).toBeNull();

      const active = await store.loadImportRollbackEvidence(committed.receipt.id);
      expect(active?.state).toBe("active");
      expect(active?.receiptId).toBe(committed.receipt.id);
      expect(active?.reason).toBeNull();
      expect(active?.ledger.imports).toEqual([committed.receipt]);
      expect(Object.isFrozen(active)).toBe(true);

      await store.rollbackImport(committed.receipt.id, "Evidence reason persists");
      const terminal = await store.loadImportRollbackEvidence(committed.receipt.id);
      expect(terminal?.state).toBe("rolled-back");
      expect(terminal?.receiptId).toBe(committed.receipt.id);
      expect(terminal?.reason).toBe("Evidence reason persists");
      expect(terminal?.ledger.imports[0]?.rolledBackAtUs).not.toBeNull();
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("settles concurrent different reasons with one immutable winner", async () => {
    const { database, store } = await createHarness();
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      const [first, second] = await Promise.all([
        store.rollbackImport(committed.receipt.id, "First concurrent reason"),
        store.rollbackImport(committed.receipt.id, "Second concurrent reason"),
      ]);
      expect([first.outcome, second.outcome].sort()).toEqual([
        "already-rolled-back",
        "rolled-back",
      ]);
      expect(first.receiptId).toBe(committed.receipt.id);
      expect(second.receiptId).toBe(committed.receipt.id);
      expect(await count(database, "import_rollbacks")).toBe(1);
      const storedReason = await scalar(database, "SELECT reason FROM import_rollbacks");
      expect(["First concurrent reason", "Second concurrent reason"]).toContain(storedReason);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("queues rollback evidence behind an in-flight rollback", async () => {
    const destination = await createHarness();
    const database = new BlockingStoreOperationDatabase(destination.database);
    const store = new SqliteJournalStore(database, deterministicRuntime());
    const committed = await store.commitCsvImport(preparedCsv());
    const gate = database.blockNextTransaction();
    const rollback = store.rollbackImport(committed.receipt.id, "Queue rollback evidence");
    let evidenceSettled = false;
    let evidencePromise: Promise<unknown> | null = null;
    try {
      await gate.started;
      evidencePromise = store.loadImportRollbackEvidence(committed.receipt.id).finally(() => {
        evidenceSettled = true;
      });
      await Promise.resolve();
      expect(evidenceSettled).toBe(false);

      gate.release();
      await rollback;
      const evidence = await evidencePromise as {
        state: string;
        reason: string | null;
      } | null;
      expect(evidence?.state).toBe("rolled-back");
      expect(evidence?.reason).toBe("Queue rollback evidence");
      evidencePromise = null;
    } finally {
      gate.release();
      await rollback.catch(() => undefined);
      if (evidencePromise !== null) await evidencePromise.catch(() => undefined);
      await store.close();
    }
  });

  it("treats missing, undefined, or wrong-typed rollback evidence columns as generic failure", async () => {
    for (const rolledBack of [false, true] as const) {
      for (const mode of ["omit", "undefined", "wrong-type"] as const) {
        const SQL = await sqlJs;
        const database = new FaultedQueryDatabase(new SQL.Database());
        const { store } = await createHarness(deterministicRuntime(), database);
        try {
          const committed = await store.commitCsvImport(preparedCsv());
          if (rolledBack) {
            await store.rollbackImport(committed.receipt.id, "Import used the wrong account");
          }
          database.fault = (statement, rows) => {
            if (!statement.includes("rollback_reason")) return rows;
            if (mode === "omit") return rows.map(({ rollback_reason: _ignored, ...rest }) => rest);
            if (mode === "undefined") return rows.map((row) => ({ ...row, rollback_reason: undefined }));
            return rows.map((row) => ({ ...row, rollback_reason: 42 }));
          };
          await expect(store.loadImportRollbackEvidence(committed.receipt.id), `${rolledBack} ${mode}`)
            .rejects.toThrow();
          database.fault = null;
          const evidence = await store.loadImportRollbackEvidence(committed.receipt.id);
          expect(evidence?.state, `${rolledBack} ${mode} control`).toBe(
            rolledBack ? "rolled-back" : "active",
          );
        } finally {
          await store.close();
        }
      }
    }
  });

  it("fails closed on a forged terminal tuple, duplicate rows, or receipt rebinding", async () => {
    const SQL = await sqlJs;
    // A forged timestamp alone is an incoherent mixed tuple: generic failure.
    for (const mode of ["timestamp-only", "full-tuple", "duplicate", "rebound-id"] as const) {
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const committed = await store.commitCsvImport(preparedCsv());
        database.fault = (statement, rows) => {
          if (!statement.includes("AS rollback_id")) return rows;
          if (mode === "timestamp-only") {
            return rows.map((row) => ({ ...row, rollback_at_ms_text: "123" }));
          }
          if (mode === "full-tuple") {
            return rows.map((row) => ({
              ...row,
              rollback_id: "import-rollback:forged",
              rollback_at_ms_text: "123",
              rollback_reason: "Forged terminal tuple",
            }));
          }
          if (mode === "duplicate") return [...rows, ...rows];
          return rows.map((row) => ({ ...row, id: "receipt:rebound" }));
        };
        await expect(
          store.rollbackImport(committed.receipt.id, "A valid rollback reason"),
          mode,
        ).rejects.toThrow();
        expect(await count(database, "import_rollbacks"), mode).toBe(0);
        expect((await store.load()).imports[0]?.rolledBackAtUs, mode).toBeNull();
        database.fault = null;
        // Healthy control: the same exact rollback still succeeds once.
        const control = await store.rollbackImport(committed.receipt.id, "A valid rollback reason");
        expect(control.outcome, mode).toBe("rolled-back");
        await expectHealthyDatabase(database);
      } finally {
        await store.close();
      }
    }
  });

  it("fails closed when exact source rows are substituted, omitted, or duplicated", async () => {
    const SQL = await sqlJs;
    for (const mode of ["substitute", "omit", "duplicate"] as const) {
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const first = await store.commitCsvImport(preparedCsv(ROUND_TRIP_CSV, "first.csv"));
        const secondCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
          + "other-fill,MSFT,BUY,2,200,0,USD,2026-07-01T15:30:00Z";
        const second = await store.commitCsvImport(preparedCsv(secondCsv, "second.csv"));
        const foreignRows = await database.query<SqlRow>(
          `SELECT occurrence.execution_id AS execution_id
             FROM import_execution_occurrences AS occurrence
             JOIN import_receipts AS receipt ON receipt.batch_id = occurrence.import_batch_id
            WHERE receipt.id = ? LIMIT 1`,
          [second.receipt.id],
        );
        const foreignExecutionId = foreignRows[0]?.execution_id;
        if (typeof foreignExecutionId !== "string") {
          throw new Error("Expected a foreign execution for the substitution fault.");
        }
        database.fault = (statement, rows) => {
          if (!statement.includes("occurrence_batch_id")) return rows;
          if (mode === "substitute") {
            // The exact R1 source result carries R2's execution instead.
            return rows.map((row) => ({
              ...row,
              occurrence_execution_id: foreignExecutionId,
              execution_id: foreignExecutionId,
            }));
          }
          if (mode === "omit") return [];
          return [...rows, ...rows];
        };
        await expect(
          store.rollbackImport(first.receipt.id, "Exact source proof must fail closed"),
          mode,
        ).rejects.toThrow();
        // The transaction rolled back: zero rollback rows, both receipts and
        // every execution still active.
        expect(await count(database, "import_rollbacks"), mode).toBe(0);
        const ledger = await store.load();
        expect(ledger.imports.find((receipt) => receipt.id === first.receipt.id)
          ?.rolledBackAtUs, mode).toBeNull();
        expect(ledger.imports.find((receipt) => receipt.id === second.receipt.id)
          ?.rolledBackAtUs, mode).toBeNull();
        expect(ledger.executions, mode).toHaveLength(3);
        database.fault = null;
        // Healthy control: the exact rollback succeeds and voids only
        // first.csv executions.
        const control = await store.rollbackImport(
          first.receipt.id,
          "Exact source proof must fail closed",
        );
        expect(control.outcome, mode).toBe("rolled-back");
        const afterControl = await store.load();
        expect(afterControl.executions, mode).toHaveLength(1);
        expect(afterControl.imports.find((receipt) => receipt.id === second.receipt.id)
          ?.rolledBackAtUs, mode).toBeNull();
        await expectHealthyDatabase(database);
      } finally {
        await store.close();
      }
    }
  });

  it("rejects forged coverage classification before either exclusive or shared mutation", async () => {
    const SQL = await sqlJs;

    const exclusiveDatabase = new FaultedQueryDatabase(new SQL.Database());
    const exclusiveHarness = await createHarness(deterministicRuntime(), exclusiveDatabase);
    try {
      const committed = await exclusiveHarness.store.commitCsvImport(preparedCsv());
      exclusiveDatabase.fault = (statement, rows) => (
        statement.includes("/* rollback-coverage */")
          ? rows.map((row) => ({ ...row, has_other_active_receipt: 1 }))
          : rows
      );
      await expect(exclusiveHarness.store.rollbackImport(
        committed.receipt.id,
        "Forged positive coverage must not skip exact ownership",
      )).rejects.toThrow(/exact rebinding/i);
      expect(await count(exclusiveDatabase, "import_rollbacks")).toBe(0);
      expect((await exclusiveHarness.store.load()).executions).toHaveLength(2);
      exclusiveDatabase.fault = null;
      await expect(exclusiveHarness.store.rollbackImport(
        committed.receipt.id,
        "Healthy exclusive control",
      )).resolves.toMatchObject({ outcome: "rolled-back" });
    } finally {
      await exclusiveHarness.store.close();
    }

    const sharedDatabase = new FaultedQueryDatabase(new SQL.Database());
    const sharedHarness = await createHarness(deterministicRuntime(), sharedDatabase);
    const firstCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "shared-fill,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z";
    const secondCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "shared-fill,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "second-fill,AAPL,SELL,1,110,0,USD,2026-07-01T14:30:00Z";
    try {
      const first = await sharedHarness.store.commitCsvImport(preparedCsv(firstCsv, "first.csv"));
      await sharedHarness.store.commitCsvImport(preparedCsv(secondCsv, "second.csv"));
      let armed = true;
      sharedDatabase.fault = (statement, rows) => {
        if (!armed || !statement.includes("/* rollback-coverage */")) return rows;
        armed = false;
        return rows.map((row) => ({ ...row, has_other_active_receipt: 0 }));
      };
      await expect(sharedHarness.store.rollbackImport(
        first.receipt.id,
        "One-shot negative coverage must not void a shared execution",
      )).rejects.toThrow(/exact rebinding/i);
      expect(armed).toBe(false);
      expect(await count(sharedDatabase, "import_rollbacks")).toBe(0);
      expect((await sharedHarness.store.load()).executions).toHaveLength(2);
      sharedDatabase.fault = null;
      const control = await sharedHarness.store.rollbackImport(
        first.receipt.id,
        "Healthy shared control",
      );
      expect(control.outcome).toBe("rolled-back");
      expect(control.ledger.executions).toHaveLength(2);
      expect(await scalar(
        sharedDatabase,
        `SELECT reverted_execution_count FROM import_rollbacks
          WHERE import_receipt_id = '${first.receipt.id}'`,
      )).toBe(0);
      await expectHealthyDatabase(sharedDatabase);
    } finally {
      await sharedHarness.store.close();
    }
  });

  it("grounds a coordinated three-read shared-coverage lie in actual SQLite state", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    const faultedShapes = new Set<string>();
    const coordinatedSharedLie = (statement: string, rows: readonly SqlRow[]) => {
      if (statement.includes("/* rollback-coverage */")) {
        faultedShapes.add("primary");
        return rows.map((row) => ({ ...row, has_other_active_receipt: 1 }));
      }
      if (statement.includes("/* exact-terminal-heads */")) {
        faultedShapes.add("independent");
        return rows.map((row) => ({ ...row, overlapping_active_receipt: 1 }));
      }
      if (statement.includes("/* exact-terminal-predicate */")) {
        faultedShapes.add("aggregate");
        return rows.map((row) => ({ ...row, violation_count: 0 }));
      }
      return rows;
    };
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      const before = {
        versions: await count(database, "execution_versions"),
        heads: await database.query<SqlRow>(
          "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
        ),
      };
      database.fault = coordinatedSharedLie;
      await expect(store.rollbackImport(
        committed.receipt.id,
        "Coordinated read lies still require stored coverage",
      )).rejects.toThrow(/database-side exact binding/i);
      expect(faultedShapes).toEqual(new Set(["primary", "independent"]));
      expect(await count(database, "import_rollbacks")).toBe(0);
      expect(await count(database, "execution_versions")).toBe(before.versions);
      expect(await database.query(
        "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
      )).toEqual(before.heads);
      expect((await store.load()).executions).toHaveLength(2);
      await expect(store.rollbackImport(
        committed.receipt.id,
        "A second faulted attempt is not terminal replay",
      )).rejects.toThrow(/database-side exact binding/i);
      await expect(store.loadImportRollbackEvidence(committed.receipt.id))
        .resolves.toMatchObject({ state: "active" });

      database.fault = null;
      const healthy = await store.rollbackImport(
        committed.receipt.id,
        "Healthy exclusive retry after coordinated read faults",
      );
      expect(healthy.outcome).toBe("rolled-back");
      expect(healthy.ledger.executions).toEqual([]);
      const terminalBefore = {
        rollbacks: await count(database, "import_rollbacks"),
        versions: await count(database, "execution_versions"),
        heads: await database.query<SqlRow>(
          "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
        ),
      };

      faultedShapes.clear();
      database.fault = coordinatedSharedLie;
      await expect(store.rollbackImport(committed.receipt.id, "Faulted terminal replay"))
        .rejects.toThrow(/terminal proof/i);
      await expect(store.loadImportRollbackEvidence(committed.receipt.id))
        .resolves.toBeNull();
      expect(faultedShapes).toEqual(new Set(["primary", "independent"]));
      expect({
        rollbacks: await count(database, "import_rollbacks"),
        versions: await count(database, "execution_versions"),
        heads: await database.query<SqlRow>(
          "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
        ),
      }).toEqual(terminalBefore);

      database.fault = null;
      await expect(store.rollbackImport(committed.receipt.id, "Healthy terminal replay"))
        .resolves.toMatchObject({ outcome: "already-rolled-back" });
      await expect(store.loadImportRollbackEvidence(committed.receipt.id))
        .resolves.toMatchObject({ state: "rolled-back" });
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("grounds a coordinated forged terminal tuple in the actual rollback row", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    const sharedCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "shared-fill,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z";
    const durableRollbackState = async () => ({
      rollbacks: await count(database, "import_rollbacks"),
      executionVersions: await count(database, "execution_versions"),
      heads: await database.query<SqlRow>(
        "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
      ),
      projectionRuns: await count(database, "projection_rebuild_runs"),
      activeProjection: await database.query<SqlRow>(
        `SELECT workspace_id, active_rebuild_run_id, generation,
                execution_heads_sha256, activated_at_ms
           FROM projection_active_state
          ORDER BY workspace_id`,
      ),
      tradeProjections: await count(database, "trade_projections"),
      allocations: await count(database, "trade_execution_allocations"),
      lotMatches: await count(database, "trade_lot_matches"),
      moneyTotals: await count(database, "trade_money_totals"),
    });
    try {
      const first = await store.commitCsvImport(preparedCsv(sharedCsv, "r1.csv"));
      const second = await store.commitCsvImport(preparedCsv(sharedCsv, "r2.csv"));
      expect(first.receipt.id).not.toBe(second.receipt.id);
      expect(second.receipt.executionCount).toBe(0);
      expect(second.ledger.executions).toHaveLength(1);
      expect(await count(database, "import_execution_occurrences")).toBe(2);
      const before = await durableRollbackState();
      const activeExecutionId = second.ledger.executions[0]?.id;
      if (activeExecutionId === undefined) throw new Error("Expected one shared execution.");

      const forgedTerminal = {
        id: "import-rollback:forged-terminal",
        recordedAtMs: "123",
        reason: "Forged query-only terminal tuple",
      };
      const faultedShapes = new Set<string>();
      database.fault = (statement, rows) => {
        if (
          statement.includes("batch.account_id")
          && statement.includes("rollback.id AS rollback_id")
        ) {
          faultedShapes.add("evidence-tuple");
          return rows.map((row) => ({
            ...row,
            rollback_id: forgedTerminal.id,
            rollback_at_ms_text: forgedTerminal.recordedAtMs,
            rollback_reason: forgedTerminal.reason,
          }));
        }
        if (
          statement.includes("receipt.recorded_at_ms,")
          && statement.includes("rollback.id AS rollback_id")
        ) {
          faultedShapes.add("initial-tuple");
          return rows.map((row) => ({
            ...row,
            rollback_id: forgedTerminal.id,
            rollback_at_ms_text: forgedTerminal.recordedAtMs,
            rollback_reason: forgedTerminal.reason,
          }));
        }
        if (statement.includes("/* exact-terminal-predicate */")) {
          faultedShapes.add("summary");
          return rows.map((row) => ({ ...row, terminal_count: 1 }));
        }
        if (
          statement.includes("WHERE batch.workspace_id = ?")
          && statement.includes("rollback_at_ms_text")
          && !statement.includes("rollback.id AS rollback_id")
        ) {
          faultedShapes.add("ledger-timestamp");
          return rows.map((row) => (
            row.id === first.receipt.id
              ? { ...row, rollback_at_ms_text: forgedTerminal.recordedAtMs }
              : row
          ));
        }
        return rows;
      };

      await expect(store.rollbackImport(
        first.receipt.id,
        "A forged terminal tuple cannot replace the actual rollback row",
      )).rejects.toThrow(/terminal proof/i);
      // The database-side tuple sentinel rejects before fact/summary evidence
      // or a forged ledger can turn an active receipt into terminal success.
      expect(faultedShapes).toEqual(new Set(["initial-tuple"]));
      expect(await durableRollbackState()).toEqual(before);
      expect(await count(database, "import_rollbacks")).toBe(0);

      await expect(store.loadImportRollbackEvidence(first.receipt.id)).resolves.toBeNull();
      expect(faultedShapes).toEqual(new Set([
        "initial-tuple",
        "evidence-tuple",
        "ledger-timestamp",
      ]));
      expect(await durableRollbackState()).toEqual(before);

      database.fault = null;
      const actualBeforeRollback = await store.load();
      expect(actualBeforeRollback.executions).toHaveLength(1);
      expect(actualBeforeRollback.executions[0]?.id).toBe(activeExecutionId);
      expect(actualBeforeRollback.imports.find((receipt) => receipt.id === first.receipt.id)
        ?.rolledBackAtUs).toBeNull();
      expect(actualBeforeRollback.imports.find((receipt) => receipt.id === second.receipt.id)
        ?.rolledBackAtUs).toBeNull();
      await expect(store.loadImportRollbackEvidence(first.receipt.id))
        .resolves.toMatchObject({ state: "active" });

      const healthy = await store.rollbackImport(
        first.receipt.id,
        "Record the real shared rollback",
      );
      expect(healthy.outcome).toBe("rolled-back");
      expect(healthy.ledger.executions).toHaveLength(1);
      expect(healthy.ledger.executions[0]?.id).toBe(activeExecutionId);
      expect(healthy.ledger.imports.find((receipt) => receipt.id === second.receipt.id)
        ?.rolledBackAtUs).toBeNull();
      expect(await count(database, "import_rollbacks")).toBe(1);
      expect(await scalar(
        database,
        `SELECT reverted_execution_count FROM import_rollbacks
          WHERE import_receipt_id = '${first.receipt.id}'`,
      )).toBe(0);

      const terminal = await durableRollbackState();
      for (const field of ["id", "time", "reason"] as const) {
        database.fault = (statement, rows) => {
          if (!statement.includes("rollback.id AS rollback_id")) return rows;
          return rows.map((row) => ({
            ...row,
            ...(field === "id" ? { rollback_id: "import-rollback:wrong" } : {}),
            ...(field === "time" ? { rollback_at_ms_text: "0" } : {}),
            ...(field === "reason" ? { rollback_reason: "Wrong stored reason" } : {}),
          }));
        };
        await expect(store.rollbackImport(first.receipt.id, "Any replay reason"), field)
          .rejects.toThrow(/terminal proof/i);
        await expect(store.loadImportRollbackEvidence(first.receipt.id), field)
          .resolves.toBeNull();
        expect(await durableRollbackState(), field).toEqual(terminal);
      }

      database.fault = null;
      await expect(store.rollbackImport(first.receipt.id, "Healthy terminal replay"))
        .resolves.toMatchObject({ outcome: "already-rolled-back" });
      await expect(store.loadImportRollbackEvidence(first.receipt.id))
        .resolves.toMatchObject({ state: "rolled-back", reason: "Record the real shared rollback" });
      expect(await durableRollbackState()).toEqual(terminal);
      await expectHealthyDatabase(database);
    } finally {
      database.fault = null;
      await store.close();
    }
  });

  it("rejects coordinated partial and empty rollback fact sets by stored cardinality", async () => {
    const SQL = await sqlJs;
    for (const mode of ["partial", "empty"] as const) {
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      const durableRollbackState = async () => ({
        rollbacks: await count(database, "import_rollbacks"),
        executionVersions: await count(database, "execution_versions"),
        heads: await database.query<SqlRow>(
          "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
        ),
        projectionRuns: await count(database, "projection_rebuild_runs"),
        activeProjection: await database.query<SqlRow>(
          `SELECT workspace_id, active_rebuild_run_id, generation,
                  execution_heads_sha256, activated_at_ms
             FROM projection_active_state
            ORDER BY workspace_id`,
        ),
        tradeProjections: await count(database, "trade_projections"),
        allocations: await count(database, "trade_execution_allocations"),
        lotMatches: await count(database, "trade_lot_matches"),
        moneyTotals: await count(database, "trade_money_totals"),
      });
      let primaryReads = 0;
      let independentReads = 0;
      let aggregateReads = 0;
      const resetReads = () => {
        primaryReads = 0;
        independentReads = 0;
        aggregateReads = 0;
      };
      const coordinatedOmission = (statement: string, rows: readonly SqlRow[]) => {
        if (statement.includes("/* rollback-coverage */")) {
          primaryReads += 1;
          return mode === "partial" ? rows.slice(1) : [];
        }
        if (statement.includes("/* exact-terminal-heads */")) {
          independentReads += 1;
          return mode === "partial" ? rows.slice(1) : [];
        }
        if (statement.includes("/* exact-terminal-predicate */")) {
          aggregateReads += 1;
          return rows.map((row) => ({
            ...row,
            linked_count: mode === "partial" ? 1 : 0,
            violation_count: 0,
          }));
        }
        return rows;
      };
      try {
        const committed = await store.commitCsvImport(preparedCsv());
        const activeExecutionIds = (await store.load()).executions
          .map((execution) => execution.id)
          .sort();
        expect(activeExecutionIds, mode).toHaveLength(2);
        const before = await durableRollbackState();

        database.fault = coordinatedOmission;
        await expect(store.rollbackImport(
          committed.receipt.id,
          "Coordinated omissions cannot shrink the exact rollback set",
        ), `${mode} initial rollback`).rejects.toThrow(/database-side cardinality binding/i);
        // The database sentinel runs before any write or returned aggregate can
        // participate in success, so the forged linked_count is never trusted.
        expect({ primaryReads, independentReads, aggregateReads }, mode).toEqual({
          primaryReads: 1,
          independentReads: 1,
          aggregateReads: 0,
        });
        expect(await durableRollbackState(), mode).toEqual(before);
        const stillActive = await store.load();
        expect(stillActive.executions.map((execution) => execution.id).sort(), mode)
          .toEqual(activeExecutionIds);
        expect(stillActive.imports.find((receipt) => receipt.id === committed.receipt.id)
          ?.rolledBackAtUs, mode).toBeNull();
        await expect(store.loadImportRollbackEvidence(committed.receipt.id), mode)
          .resolves.toMatchObject({ state: "active" });

        database.fault = null;
        const healthy = await store.rollbackImport(
          committed.receipt.id,
          "Healthy retry after coordinated omission",
        );
        expect(healthy.outcome, mode).toBe("rolled-back");
        expect(healthy.ledger.executions, mode).toEqual([]);
        const terminal = await durableRollbackState();
        expect(terminal.rollbacks, mode).toBe(1);

        resetReads();
        database.fault = coordinatedOmission;
        await expect(store.rollbackImport(
          committed.receipt.id,
          "Faulted replay cannot shrink the exact rollback set",
        ), `${mode} terminal replay`).rejects.toThrow(/terminal proof/i);
        await expect(store.loadImportRollbackEvidence(committed.receipt.id), mode)
          .resolves.toBeNull();
        expect({ primaryReads, independentReads, aggregateReads }, mode).toEqual({
          primaryReads: 2,
          independentReads: 2,
          aggregateReads: 0,
        });
        expect(await durableRollbackState(), mode).toEqual(terminal);

        database.fault = null;
        await expect(store.rollbackImport(committed.receipt.id, "Healthy terminal replay"), mode)
          .resolves.toMatchObject({ outcome: "already-rolled-back" });
        await expect(store.loadImportRollbackEvidence(committed.receipt.id), mode)
          .resolves.toMatchObject({ state: "rolled-back" });
        expect(await durableRollbackState(), mode).toEqual(terminal);
        await expectHealthyDatabase(database);
      } finally {
        database.fault = null;
        await store.close();
      }
    }
  });

  it("requires exactly one affected workspace from the rollback cardinality sentinel", async () => {
    const SQL = await sqlJs;
    for (const reportedChanges of [0, 2] as const) {
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const committed = await store.commitCsvImport(preparedCsv());
        const before = {
          versions: await count(database, "execution_versions"),
          heads: await database.query<SqlRow>(
            "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
          ),
          projectionRuns: await count(database, "projection_rebuild_runs"),
        };
        database.runFault = (statement, result) => (
          statement.includes("/* rollback-cardinality-sentinel */")
            ? { ...result, changes: reportedChanges }
            : result
        );

        await expect(store.rollbackImport(
          committed.receipt.id,
          "The sentinel must affect exactly one workspace",
        ), String(reportedChanges)).rejects.toThrow(/database-side cardinality binding/i);
        expect(await count(database, "import_rollbacks"), String(reportedChanges)).toBe(0);
        expect(await count(database, "execution_versions"), String(reportedChanges))
          .toBe(before.versions);
        expect(await database.query(
          "SELECT execution_id, execution_version_id FROM execution_heads ORDER BY execution_id",
        ), String(reportedChanges)).toEqual(before.heads);
        expect(await count(database, "projection_rebuild_runs"), String(reportedChanges))
          .toBe(before.projectionRuns);
        expect((await store.load()).executions, String(reportedChanges)).toHaveLength(2);

        database.runFault = null;
        await expect(store.rollbackImport(
          committed.receipt.id,
          "Healthy retry after a rejected sentinel result",
        ), String(reportedChanges)).resolves.toMatchObject({ outcome: "rolled-back" });
        await expectHealthyDatabase(database);
      } finally {
        database.runFault = null;
        await store.close();
      }
    }
  });

  it("independently rebinds paired batch and paired current payload aliases", async () => {
    const SQL = await sqlJs;
    for (const mode of ["paired-batches", "paired-head-payload"] as const) {
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      try {
        const committed = await store.commitCsvImport(preparedCsv());
        database.fault = (statement, rows) => {
          if (!statement.includes("/* rollback-coverage */")) return rows;
          if (mode === "paired-batches") {
            return rows.map((row) => ({
              ...row,
              receipt_batch_id: "import-batch:paired-forgery",
              occurrence_batch_id: "import-batch:paired-forgery",
            }));
          }
          return rows.map((row) => ({
            ...row,
            head_version_id: "execution-version:paired-forgery",
            current_version_id: "execution-version:paired-forgery",
            price_text: "999",
            version_sha256: "f".repeat(64),
          }));
        };
        await expect(store.rollbackImport(
          committed.receipt.id,
          "Paired aliases still require an independent database fact",
        ), mode).rejects.toThrow(/exact rebinding/i);
        expect(await count(database, "import_rollbacks"), mode).toBe(0);
        expect(await count(database, "execution_versions"), mode).toBe(2);
        database.fault = null;
        await expect(store.rollbackImport(
          committed.receipt.id,
          "Healthy paired-binder control",
        ), mode).resolves.toMatchObject({ outcome: "rolled-back" });
        await expectHealthyDatabase(database);
      } finally {
        await store.close();
      }
    }
  });

  it("rejects substituted, omitted, duplicated, or injected terminal coverage rows", async () => {
    const SQL = await sqlJs;
    for (const mode of ["substitute", "omit", "duplicate", "inject"] as const) {
      const database = new FaultedQueryDatabase(new SQL.Database());
      const { store } = await createHarness(deterministicRuntime(), database);
      const corrupt = (rows: readonly SqlRow[]): readonly SqlRow[] => {
        const first = rows[0];
        if (first === undefined) return rows;
        if (mode === "omit") return rows.slice(1);
        if (mode === "duplicate") return [first, ...rows];
        const foreignId = `execution:${mode}-terminal-forgery`;
        const forged = {
          ...first,
          occurrence_execution_id: foreignId,
          execution_id: foreignId,
          head_execution_id: foreignId,
          current_execution_id: foreignId,
        };
        return mode === "substitute" ? [forged, ...rows.slice(1)] : [...rows, forged];
      };
      try {
        const committed = await store.commitCsvImport(preparedCsv());
        let coverageReads = 0;
        database.fault = (statement, rows) => {
          if (!statement.includes("/* rollback-coverage */")) return rows;
          coverageReads += 1;
          return coverageReads === 2 ? corrupt(rows) : rows;
        };
        await expect(store.rollbackImport(
          committed.receipt.id,
          "Post-write terminal facts must be independently exact",
        ), `${mode} first rollback`).rejects.toThrow(/terminal coverage proof/i);
        expect(coverageReads, mode).toBe(2);
        expect(await count(database, "import_rollbacks"), mode).toBe(0);
        expect(await count(database, "execution_versions"), mode).toBe(2);

        database.fault = null;
        await store.rollbackImport(
          committed.receipt.id,
          "Healthy terminal control",
        );
        database.fault = (statement, rows) => (
          statement.includes("/* rollback-coverage */") ? corrupt(rows) : rows
        );
        await expect(store.rollbackImport(committed.receipt.id, "Any replay reason"), mode)
          .rejects.toThrow(/terminal proof/i);
        await expect(store.loadImportRollbackEvidence(committed.receipt.id), mode)
          .resolves.toBeNull();

        database.fault = null;
        await expect(store.rollbackImport(committed.receipt.id, "Any replay reason"), mode)
          .resolves.toMatchObject({ outcome: "already-rolled-back" });
        await expect(store.loadImportRollbackEvidence(committed.receipt.id), mode)
          .resolves.toMatchObject({ state: "rolled-back" });
        await expectHealthyDatabase(database);
      } finally {
        await store.close();
      }
    }
  });

  it("rejects terminal replay and evidence when exact coverage does not hold", async () => {
    const SQL = await sqlJs;
    const database = new FaultedQueryDatabase(new SQL.Database());
    const { store } = await createHarness(deterministicRuntime(), database);
    try {
      const committed = await store.commitCsvImport(preparedCsv());
      await store.rollbackImport(committed.receipt.id, "Coverage applies to replay and evidence");
      // A terminal receipt whose exclusively owned executions still read as
      // active is never terminal proof, for replay or evidence.
      database.fault = (statement, rows) => (
        statement.includes("rollback-coverage")
          ? rows.map((row) => ({ ...row, is_void: 0 }))
          : rows
      );
      await expect(store.rollbackImport(committed.receipt.id, "Any replay reason"))
        .rejects.toThrow();
      expect(await store.loadImportRollbackEvidence(committed.receipt.id)).toBeNull();
      database.fault = null;
      // Healthy controls: terminal replay and evidence succeed.
      const replay = await store.rollbackImport(committed.receipt.id, "Any replay reason");
      expect(replay.outcome).toBe("already-rolled-back");
      const evidence = await store.loadImportRollbackEvidence(committed.receipt.id);
      expect(evidence?.state).toBe("rolled-back");
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("commits playbook definition lifecycle transitions with stable identity and deterministic heads", async () => {
    const { database, store } = await createHarness();
    try {
      await store.commitCsvImport(preparedCsv());

      const create = preparedPlaybookCreate("1", "Zulu");
      const created = await store.commitPlaybookDefinition(create);
      expect(created).toMatchObject({
        outcome: "committed",
        definition: {
          id: create.playbookId,
          versionId: create.versionId,
          version: 1,
          revision: create.revision,
          name: "Zulu",
          state: "active",
          rules: ["Wait for confirmation", "Respect the stop"],
        },
      });

      const duplicate = await store.commitPlaybookDefinition(create);
      expect(duplicate).toMatchObject({
        outcome: "duplicate",
        definition: { id: created.definition.id, versionId: created.definition.versionId },
      });
      expect(await count(database, "playbook_definition_versions")).toBe(1);

      await expect(store.commitPlaybookDefinition(
        preparedPlaybookCreate("1", "Changed after submission"),
      )).rejects.toMatchObject({ conflict: { code: "submission_changed" } });
      await expect(store.commitPlaybookDefinition(
        preparedPlaybookCreate("2", "zULU"),
      )).rejects.toMatchObject({ conflict: { code: "duplicate_name" } });
      expect(await count(database, "playbook_definitions")).toBe(1);

      const staleEdit = preparedPlaybookRevision("4", "edit", created.definition, {
        name: "Stale edit",
      });
      const edited = await store.commitPlaybookDefinition(
        preparedPlaybookRevision("3", "edit", created.definition, {
          name: "Gamma",
          rules: ["Enter on the close", "Risk one unit"],
        }),
      );
      expect(edited.definition).toMatchObject({
        id: created.definition.id,
        version: 2,
        name: "Gamma",
        state: "active",
        rules: ["Enter on the close", "Risk one unit"],
      });
      const exactHistoricalRetry = await store.commitPlaybookDefinition(create);
      expect(exactHistoricalRetry).toMatchObject({
        outcome: "duplicate",
        definition: {
          id: created.definition.id,
          versionId: created.definition.versionId,
          version: 1,
          name: "Zulu",
        },
        library: [{
          versionId: edited.definition.versionId,
          version: 2,
          name: "Gamma",
        }],
      });
      await expect(store.commitPlaybookDefinition(staleEdit))
        .rejects.toMatchObject({ conflict: { code: "definition_changed" } });

      const archived = await store.commitPlaybookDefinition(
        preparedPlaybookRevision("5", "archive", edited.definition),
      );
      expect(archived.definition).toMatchObject({
        id: created.definition.id,
        version: 3,
        name: "Gamma",
        state: "archived",
        rules: edited.definition.rules,
      });
      expect(await store.loadPlaybookLibrary()).toEqual([archived.definition]);

      await expect(store.commitPlaybookDefinition(
        preparedPlaybookCreate("6", "gAmMa"),
      )).rejects.toMatchObject({ conflict: { code: "duplicate_name" } });
      await expect(store.commitPlaybookDefinition(
        preparedPlaybookRevision("7", "edit", archived.definition, { name: "Not allowed" }),
      )).rejects.toMatchObject({ conflict: { code: "invalid_transition" } });

      const restored = await store.commitPlaybookDefinition(
        preparedPlaybookRevision("8", "restore", archived.definition),
      );
      expect(restored.definition).toMatchObject({
        id: created.definition.id,
        version: 4,
        name: "Gamma",
        state: "active",
      });
      const alpha = await store.commitPlaybookDefinition(
        preparedPlaybookCreate("9", "Alpha", ["Define invalidation"]),
      );
      expect((await store.loadPlaybookLibrary()).map(({ name }) => name))
        .toEqual(["Alpha", "Gamma"]);
      expect(alpha.library.map(({ id }) => id))
        .toEqual([alpha.definition.id, restored.definition.id]);

      expect(await database.query(
        "SELECT version_number, action, state FROM playbook_definition_versions "
          + "WHERE playbook_id = ? ORDER BY version_number",
        [created.definition.id],
      )).toEqual([
        { version_number: 1, action: "create", state: "active" },
        { version_number: 2, action: "edit", state: "active" },
        { version_number: 3, action: "archive", state: "archived" },
        { version_number: 4, action: "restore", state: "active" },
      ]);
      expect(await count(database, "playbook_definitions")).toBe(2);
      expect(await count(database, "playbook_definition_versions")).toBe(5);
      expect(await count(database, "playbook_definition_heads")).toBe(2);
      await expect(database.run(
        "UPDATE playbook_definition_versions SET name_snapshot = 'Mutated' WHERE id = ?",
        [created.definition.versionId],
      )).rejects.toThrow(/immutable/);
      await expect(database.run(
        "UPDATE playbook_definition_rules SET rule_text_snapshot = 'Mutated' "
          + "WHERE definition_version_id = ? AND ordinal = 0",
        [created.definition.versionId],
      )).rejects.toThrow(/immutable/);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });

  it("rolls back incomplete playbook versions and recovers an exact lost-response retry", async () => {
    const harness = await createHarness();
    const faultDatabase = new RestoreFaultDatabase(harness.database);
    const store = new SqliteJournalStore(faultDatabase, deterministicRuntime());
    try {
      await store.commitCsvImport(preparedCsv());
      const command = preparedPlaybookCreate("a");

      faultDatabase.failOnPlaybookRuleInsert(2);
      await expect(store.commitPlaybookDefinition(command))
        .rejects.toThrow("Injected playbook rule insert failure.");
      expect(await count(faultDatabase, "playbook_definitions")).toBe(0);
      expect(await count(faultDatabase, "playbook_definition_versions")).toBe(0);
      expect(await count(faultDatabase, "playbook_definition_rules")).toBe(0);
      expect(await count(faultDatabase, "playbook_definition_heads")).toBe(0);

      faultDatabase.loseNextCommittedResponse();
      await expect(store.commitPlaybookDefinition(command))
        .rejects.toThrow("Injected committed response loss.");
      const recovered = await store.commitPlaybookDefinition(command);
      expect(recovered).toMatchObject({
        outcome: "duplicate",
        definition: {
          id: command.playbookId,
          versionId: command.versionId,
          revision: command.revision,
          version: 1,
        },
      });
      expect(await count(faultDatabase, "playbook_definitions")).toBe(1);
      expect(await count(faultDatabase, "playbook_definition_versions")).toBe(1);
      expect(await count(faultDatabase, "playbook_definition_rules")).toBe(2);
      expect(await count(faultDatabase, "playbook_definition_heads")).toBe(1);
      await expectHealthyDatabase(faultDatabase);
    } finally {
      await store.close();
    }
  });

  it("loads exact historical playbook links after rename and archive while legacy reviews stay null", async () => {
    const { database, store } = await createHarness();
    try {
      const twoTradeCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
        + "fill-1,AAPL,BTO,2,100,0.10,USD,2026-07-01T13:30:00Z\r\n"
        + "fill-2,AAPL,STC,2,110,0.10,USD,2026-07-01T14:30:00Z\r\n"
        + "fill-3,MSFT,BTO,1,400,0.10,USD,2026-07-01T15:30:00Z\r\n"
        + "fill-4,MSFT,STC,1,410,0.10,USD,2026-07-01T16:30:00Z";
      const imported = await store.commitCsvImport(preparedCsv(twoTradeCsv));
      const firstSubjectId = imported.ledger.tradeSubjects[0]?.tradeSubjectId;
      const secondSubjectId = imported.ledger.tradeSubjects[1]?.tradeSubjectId;
      if (firstSubjectId === undefined || secondSubjectId === undefined) {
        throw new Error("Expected two durable trade subjects.");
      }

      const firstVersion = (await store.commitPlaybookDefinition(
        preparedPlaybookCreate("b"),
      )).definition;
      const renamed = (await store.commitPlaybookDefinition(
        preparedPlaybookRevision("c", "edit", firstVersion, {
          name: "Momentum revised",
          rules: ["Enter after the close", "Use a hard stop"],
        }),
      )).definition;
      const archived = (await store.commitPlaybookDefinition(
        preparedPlaybookRevision("d", "archive", renamed),
      )).definition;
      expect(archived.state).toBe("archived");

      const historicalReference = {
        id: firstVersion.id,
        versionId: firstVersion.versionId,
        revision: firstVersion.revision,
      };
      const batch = preparedReviewBatch("historical-definition-and-legacy", [
        preparedReview(secondSubjectId, "f", {
          playbook: {
            name: "MOMENTUM",
            rules: [
              { name: "WAIT FOR CONFIRMATION", outcome: "followed" },
              { name: "RESPECT THE STOP", outcome: "followed" },
            ],
          },
        }),
        preparedReview(firstSubjectId, "e", {
          playbook: {
            name: firstVersion.name,
            definition: historicalReference,
            rules: firstVersion.rules.map((name) => ({
              name,
              outcome: "followed" as const,
            })),
          },
        }),
      ]);
      const committed = await store.commitTradeReviews(batch);
      expect(committed.outcome).toBe("committed");
      const historicalReview = committed.ledger.tradeReviews.find(
        ({ tradeSubjectId }) => tradeSubjectId === firstSubjectId,
      );
      const legacyReview = committed.ledger.tradeReviews.find(
        ({ tradeSubjectId }) => tradeSubjectId === secondSubjectId,
      );
      expect(historicalReview).toMatchObject({
        playbookName: firstVersion.name,
        playbookDefinition: historicalReference,
      });
      expect(historicalReview?.rules.map(({ text }) => text)).toEqual(firstVersion.rules);
      expect(legacyReview).toMatchObject({
        playbookName: "MOMENTUM",
        playbookDefinition: null,
      });
      expect(legacyReview?.rules.map(({ text }) => text)).toEqual([
        "WAIT FOR CONFIRMATION",
        "RESPECT THE STOP",
      ]);
      expect(committed.ledger.playbooks).toEqual([expect.objectContaining({
        name: "MOMENTUM",
      })]);

      const retry = await store.commitTradeReviews(batch);
      expect(retry).toMatchObject({
        outcome: "duplicate",
        reviewIds: committed.reviewIds,
      });
      expect(await database.query(
        "SELECT review_version_id, playbook_id, definition_version_id, revision_sha256 "
          + "FROM trade_review_playbook_definition_links",
      )).toEqual([{
        review_version_id: historicalReview?.id,
        playbook_id: historicalReference.id,
        definition_version_id: historicalReference.versionId,
        revision_sha256: historicalReference.revision,
      }]);

      const reloaded = await store.load();
      expect(reloaded.tradeReviews.find(
        ({ tradeSubjectId }) => tradeSubjectId === firstSubjectId,
      )?.playbookDefinition).toEqual(historicalReference);
      expect(reloaded.tradeReviews.find(
        ({ tradeSubjectId }) => tradeSubjectId === secondSubjectId,
      )?.playbookDefinition).toBeNull();

      if (historicalReview === undefined) throw new Error("Expected the historical review.");
      const mismatched = preparedReview(firstSubjectId, "0", {
        expectedPreviousReviewId: historicalReview.id,
        playbook: {
          name: archived.name,
          definition: historicalReference,
          rules: archived.rules.map((name) => ({
            name,
            outcome: "followed" as const,
          })),
        },
      });
      await expect(store.commitTradeReviews(preparedReviewBatch(
        "mismatched-historical-definition",
        [mismatched],
      ))).rejects.toMatchObject({ conflict: { code: "review_changed" } });
      expect(await count(database, "trade_review_versions")).toBe(2);
      expect(await count(database, "trade_review_playbook_definition_links")).toBe(1);
      await expectHealthyDatabase(database);
    } finally {
      await store.close();
    }
  });
});
