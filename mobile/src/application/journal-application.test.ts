import { describe, expect, it } from "vitest";

import { SessionJournalStore } from "../adapters/session-journal-store";
import {
  sessionJournalLedgerFromPayload,
  sessionJournalReportSha256,
  sessionJournalStateSha256,
  sessionJournalSummary,
  type SessionJournalPayload,
  type SessionJournalPayloadV3,
} from "../adapters/session-journal-restore";
import {
  createJournalExportArtifact,
  type JournalArchiveJson,
  parseJournalArchive,
} from "./journal-archive";
import type {
  CsvImportCommitEvidence,
  CsvImportCommitResult,
  DailyJournalCommitResult,
  ImportRollbackResult,
  JournalImportRollbackEvidence,
  JournalPlaybookDefinitionRecord,
  PlaybookDefinitionCommitResult,
  JournalRestoreCommitResult,
  ManualExecutionCommitResult,
  PreparedTradeReviewBatch,
  TradeReviewCommitResult,
} from "./journal-store";
import {
  JournalDailyEntryError,
  JournalImportError,
  JournalImportRollbackError,
  JournalManualExecutionError,
  JournalRestoreError,
  JournalTradeReviewError,
} from "./journal-store";
import {
  CsvImportCommitStatusUncertainError,
  CsvImportRolledBackError,
  DailyJournalCommitStatusUncertainError,
  ImportRollbackNotCommittedError,
  ImportRollbackStatusUncertainError,
  JournalApplication,
  JournalRestoreCommitStatusUncertainError,
  ManualExecutionCommitStatusUncertainError,
  PlaybookDefinitionCommitStatusUncertainError,
  TradeReviewCommitStatusUncertainError,
} from "./journal-application";
import { prepareCsvImport } from "./prepare-csv-import";
import type { PreparedCsvImport } from "./journal-store";
import type { PreparedDailyJournalEntry } from "./prepare-daily-journal";
import { prepareDailyJournalEntry } from "./prepare-daily-journal";
import type { PreparedJournalRestore } from "./journal-restore";
import {
  type ManualExecutionInput,
  type PreparedManualExecution,
  prepareManualExecution,
} from "./prepare-manual-execution";
import {
  preparePlaybookDefinition,
  type PreparedPlaybookDefinitionCommand,
} from "./prepare-playbook-definition";
import {
  prepareTradeReview,
  tradeReviewBatchRevision,
  type TradeReviewInput,
} from "./prepare-trade-review";

async function openTrade(
  store: SessionJournalStore,
  symbol: string,
  submissionCharacter: string,
  hour: number,
): Promise<string> {
  const result = await store.commitManualExecution(prepareManualExecution({
    submissionId: submissionCharacter.repeat(64),
    accountName: "Primary brokerage",
    timeZone: "UTC",
    defaultCurrency: "USD",
    symbol,
    assetClass: "stock",
    side: "BUY",
    positionEffect: "OPEN",
    quantity: "1",
    price: "100",
    fee: "0",
    executedAt: `2026-07-12T${String(hour).padStart(2, "0")}:30:00`,
  }));
  const instrument = result.ledger.instruments.find((candidate) => candidate.symbol === symbol);
  const trade = result.ledger.projection.trades.find((candidate) => (
    candidate.instrumentId === instrument?.id
  ));
  const subject = result.ledger.tradeSubjects.find((candidate) => (
    candidate.projectionTradeId === trade?.id
  ));
  if (subject === undefined) throw new Error(`Could not find the ${symbol} trade subject.`);
  return subject.tradeSubjectId;
}

function reviewInput(
  submissionId: string,
  tradeSubjectId: string,
  overrides: Partial<TradeReviewInput> = {},
): TradeReviewInput {
  return {
    submissionId,
    tradeSubjectId,
    expectedPreviousReviewId: null,
    state: "completed",
    note: "Waited for the planned entry.",
    setup: "Opening range break",
    mistakes: ["Entered early"],
    tags: ["Morning"],
    emotion: "Focused",
    playbook: {
      name: "ORB",
      rules: [{ name: "Wait for volume", outcome: "followed" }],
    },
    initialRisk: { amount: "100", currency: "USD" },
    plannedStop: "95",
    ...overrides,
  };
}

function playbookDefinitionRecord(
  command: PreparedPlaybookDefinitionCommand,
  overrides: Partial<JournalPlaybookDefinitionRecord> = {},
): JournalPlaybookDefinitionRecord {
  return Object.freeze({
    id: command.playbookId,
    versionId: command.versionId,
    version: 1,
    revision: command.revision,
    name: command.name,
    state: command.state,
    rules: Object.freeze(command.rules.map(({ text }) => text)),
    recordedAtUs: "1000000",
    ...overrides,
  });
}

class PlaybookFacadeStore extends SessionJournalStore {
  commitCalls = 0;
  libraryLoads = 0;
  commands: PreparedPlaybookDefinitionCommand[] = [];
  library: readonly JournalPlaybookDefinitionRecord[] = Object.freeze([]);

  async loadPlaybookLibrary(): Promise<readonly JournalPlaybookDefinitionRecord[]> {
    this.libraryLoads += 1;
    return this.library;
  }

  async commitPlaybookDefinition(
    command: PreparedPlaybookDefinitionCommand,
  ): Promise<PlaybookDefinitionCommitResult> {
    this.commitCalls += 1;
    this.commands.push(command);
    const existing = this.library.find(({ id }) => id === command.playbookId);
    if (
      existing?.versionId === command.versionId
      && existing.revision === command.revision
    ) {
      return Object.freeze({
        outcome: "duplicate",
        definition: existing,
        library: this.library,
      });
    }
    const definition = playbookDefinitionRecord(command);
    this.library = Object.freeze([definition]);
    return Object.freeze({
      outcome: "committed",
      definition,
      library: this.library,
    });
  }
}

describe("JournalApplication playbook definition workflow", () => {
  it("delegates secure command preparation only in the local journal", async () => {
    const store = new PlaybookFacadeStore();
    const application = new JournalApplication(store, "browser-session");
    const input = {
      submissionId: "a".repeat(64),
      action: "create" as const,
      playbookId: null,
      expectedPreviousVersionId: null,
      name: "  Opening   Range Breakout ",
      rules: [" Wait for confirmation "],
    };
    try {
      expect(application.preparePlaybookDefinition(input))
        .toEqual(preparePlaybookDefinition(input));
      expect(application.createPlaybookDefinitionSubmissionId())
        .toMatch(/^[a-f0-9]{64}$/);
      expect(await application.loadPlaybookLibrary()).toEqual([]);
      expect(store.libraryLoads).toBe(1);

      await application.exploreDemo();
      expect(() => application.preparePlaybookDefinition(input)).toThrow(/read-only/i);
      expect(() => application.createPlaybookDefinitionSubmissionId()).toThrow(/read-only/i);
      expect(await application.loadPlaybookLibrary()).toEqual([]);
      expect(store.libraryLoads).toBe(1);
    } finally {
      await application.close();
    }
  });

  it("passes committed and duplicate results through the facade", async () => {
    const store = new PlaybookFacadeStore();
    const application = new JournalApplication(store, "browser-session");
    const command = application.preparePlaybookDefinition({
      submissionId: "b".repeat(64),
      action: "create",
      playbookId: null,
      expectedPreviousVersionId: null,
      name: "Momentum",
      rules: ["Respect the stop"],
    });
    try {
      const committed = await application.commitPlaybookDefinition(command);
      expect(committed).toMatchObject({
        outcome: "committed",
        definition: {
          id: command.playbookId,
          versionId: command.versionId,
          revision: command.revision,
          name: "Momentum",
          rules: ["Respect the stop"],
        },
      });

      const duplicate = await application.commitPlaybookDefinition(command);
      expect(duplicate).toEqual({
        outcome: "duplicate",
        definition: committed.definition,
        library: committed.library,
      });
      expect(store.commitCalls).toBe(2);
      expect(store.commands).toEqual([command, command]);
    } finally {
      await application.close();
    }
  });

  it("reconciles a lost commit response only from the exact version and revision", async () => {
    class LostPlaybookResponseStore extends PlaybookFacadeStore {
      async commitPlaybookDefinition(
        command: PreparedPlaybookDefinitionCommand,
      ): Promise<PlaybookDefinitionCommitResult> {
        this.commitCalls += 1;
        this.commands.push(command);
        if (this.library.length === 0) {
          this.library = Object.freeze([playbookDefinitionRecord(command)]);
        }
        throw new Error("Native bridge response was lost.");
      }
    }

    const store = new LostPlaybookResponseStore();
    const application = new JournalApplication(store, "browser-session");
    const command = application.preparePlaybookDefinition({
      submissionId: "c".repeat(64),
      action: "create",
      playbookId: null,
      expectedPreviousVersionId: null,
      name: "Reversal",
      rules: ["Wait for exhaustion"],
    });
    try {
      const recovered = await application.commitPlaybookDefinitionSafely(command);
      expect(recovered).toEqual({
        outcome: "duplicate",
        definition: store.library[0],
        library: store.library,
      });
      expect(recovered.definition).toMatchObject({
        id: command.playbookId,
        versionId: command.versionId,
        revision: command.revision,
      });
      expect(store.commitCalls).toBe(2);
      expect(store.libraryLoads).toBe(1);
    } finally {
      await application.close();
    }
  });

  it.each(["version", "revision"] as const)(
    "keeps the result uncertain when the current %s does not match",
    async (mismatch) => {
      class UncertainPlaybookStore extends PlaybookFacadeStore {
        async commitPlaybookDefinition(
          command: PreparedPlaybookDefinitionCommand,
        ): Promise<PlaybookDefinitionCommitResult> {
          this.commitCalls += 1;
          this.commands.push(command);
          throw new Error("Native bridge is unavailable.");
        }
      }

      const store = new UncertainPlaybookStore();
      const application = new JournalApplication(store, "browser-session");
      const command = application.preparePlaybookDefinition({
        submissionId: "d".repeat(64),
        action: "create",
        playbookId: null,
        expectedPreviousVersionId: null,
        name: "Trend continuation",
        rules: [],
      });
      store.library = Object.freeze([playbookDefinitionRecord(command, mismatch === "version"
        ? { versionId: "f".repeat(64) }
        : { revision: "e".repeat(64) })]);
      try {
        await expect(application.commitPlaybookDefinitionSafely(command))
          .rejects.toBeInstanceOf(PlaybookDefinitionCommitStatusUncertainError);
        expect(store.commitCalls).toBe(2);
        expect(store.libraryLoads).toBe(1);
      } finally {
        await application.close();
      }
    },
  );
});

describe("JournalApplication manual recovery", () => {
  const manualRecoveryInput = (
    overrides: Partial<ManualExecutionInput> = {},
  ): ManualExecutionInput => ({
    submissionId: "a".repeat(64),
    accountName: "Primary brokerage",
    timeZone: "UTC",
    defaultCurrency: "USD",
    symbol: "AAPL",
    assetClass: "stock",
    side: "BUY",
    positionEffect: "OPEN",
    quantity: "1",
    price: "100",
    fee: "0",
    executedAt: "2026-07-12T14:30:00",
    ...overrides,
  });

  class CountingManualStore extends SessionJournalStore {
    commitCalls = 0;
    override async commitManualExecution(
      command: PreparedManualExecution,
    ): Promise<ManualExecutionCommitResult> {
      this.commitCalls += 1;
      return super.commitManualExecution(command);
    }
  }

  it("reads a committed execution before acknowledging a lost save response", async () => {
    const store = new SessionJournalStore();
    const application = new JournalApplication(store, "browser-session");
    const command = prepareManualExecution({
      submissionId: "d".repeat(64),
      accountName: "Primary brokerage",
      timeZone: "UTC",
      defaultCurrency: "USD",
      symbol: "AAPL",
      assetClass: "stock",
      side: "BUY",
      positionEffect: "OPEN",
      quantity: "1",
      price: "100",
      fee: "0",
      executedAt: "2026-07-12T14:30:00",
    });
    try {
      const committed = await store.commitManualExecution(command);
      const recoverable = await application.loadRecoverableManualExecutions();
      expect(recoverable).toEqual([{
        submissionId: command.submissionId,
        executionId: committed.executionId,
        symbol: "AAPL",
        side: "BUY",
      }]);

      await application.acknowledgeManualExecution(command.submissionId);
      expect(await application.loadRecoverableManualExecutions()).toEqual([]);
      expect((await application.loadWorkspace()).trades).toHaveLength(1);
    } finally {
      await application.close();
    }
  });

  it("reconciles a committed execution when every bridge commit response is lost", async () => {
    class LostResponseStore extends SessionJournalStore {
      override async commitManualExecution(
        command: PreparedManualExecution,
      ): Promise<ManualExecutionCommitResult> {
        await super.commitManualExecution(command);
        throw new Error("Native bridge response was lost.");
      }
    }
    const store = new LostResponseStore();
    const application = new JournalApplication(store, "browser-session");
    const command = prepareManualExecution({
      submissionId: "e".repeat(64),
      accountName: "Primary brokerage",
      timeZone: "UTC",
      defaultCurrency: "USD",
      symbol: "MSFT",
      assetClass: "stock",
      side: "BUY",
      positionEffect: "OPEN",
      quantity: "1",
      price: "200",
      fee: "0",
      executedAt: "2026-07-12T15:30:00",
    });
    try {
      const recovered = await application.commitManualSafely(command);
      expect(recovered).toMatchObject({ outcome: "duplicate" });
      expect(recovered.ledger.executions).toHaveLength(1);
      expect(await store.loadUnacknowledgedManualExecutions()).toHaveLength(1);
      await application.acknowledgeManualExecution(command.submissionId);
      expect((await store.load()).executions).toHaveLength(1);
    } finally {
      await application.close();
    }
  });

  it("keeps an unqueryable commit status explicit instead of allowing a new submission", async () => {
    class UnavailableStore extends SessionJournalStore {
      override async commitManualExecution(_command: PreparedManualExecution): Promise<never> {
        throw new Error("Native bridge is unavailable.");
      }

      override async loadManualExecutionCommitEvidence(): Promise<never> {
        throw new Error("Native bridge is unavailable.");
      }
    }
    const store = new UnavailableStore();
    const application = new JournalApplication(store, "browser-session");
    const command = prepareManualExecution({
      submissionId: "f".repeat(64),
      accountName: "Primary brokerage",
      timeZone: "UTC",
      defaultCurrency: "USD",
      symbol: "NVDA",
      assetClass: "stock",
      side: "BUY",
      positionEffect: "OPEN",
      quantity: "1",
      price: "100",
      fee: "0",
      executedAt: "2026-07-12T16:30:00",
    });
    try {
      await expect(application.commitManualSafely(command))
        .rejects.toBeInstanceOf(ManualExecutionCommitStatusUncertainError);
    } finally {
      await application.close();
    }
  });

  it("retries the same frozen command once after an unknown pre-commit failure", async () => {
    class PreCommitFlakyStore extends SessionJournalStore {
      commitCalls = 0;
      override async commitManualExecution(
        command: PreparedManualExecution,
      ): Promise<ManualExecutionCommitResult> {
        this.commitCalls += 1;
        if (this.commitCalls === 1) throw new Error("Native bridge is unavailable.");
        return super.commitManualExecution(command);
      }
    }
    const store = new PreCommitFlakyStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const command = prepareManualExecution(manualRecoveryInput());
      const committed = await application.commitManualSafely(command);
      expect(committed.outcome).toBe("committed");
      expect(store.commitCalls).toBe(2);
      expect((await store.load()).executions).toHaveLength(1);
    } finally {
      await application.close();
    }
  });

  it("rejects every changed canonical field after exactly one store call without touching the ledger", async () => {
    const baseInput = manualRecoveryInput();
    const original = prepareManualExecution(baseInput);
    const mutations: ReadonlyArray<readonly [string, () => PreparedManualExecution]> = [
      ["submissionId", () => ({ ...original, submissionId: "b".repeat(64) })],
      ["accountName", () => prepareManualExecution({
        ...baseInput,
        accountName: "Secondary brokerage",
      })],
      ["timeZone", () => prepareManualExecution({ ...baseInput, timeZone: "America/New_York" })],
      ["defaultCurrency", () => prepareManualExecution({ ...baseInput, defaultCurrency: "EUR" })],
      ["symbol", () => prepareManualExecution({ ...baseInput, symbol: "MSFT" })],
      ["assetClass", () => prepareManualExecution({ ...baseInput, assetClass: "etf" })],
      ["side", () => prepareManualExecution({ ...baseInput, side: "SELL" })],
      ["positionEffect", () => prepareManualExecution({ ...baseInput, positionEffect: "CLOSE" })],
      ["quantity", () => prepareManualExecution({ ...baseInput, quantity: "2" })],
      ["price", () => prepareManualExecution({ ...baseInput, price: "101" })],
      ["fee", () => prepareManualExecution({ ...baseInput, fee: "1" })],
      ["feeMinor", () => ({ ...original, feeMinor: "999" })],
      ["minorUnit", () => ({ ...original, minorUnit: 0 })],
      ["enteredAt", () => ({ ...original, enteredAt: "2026-07-12T14:31:00" })],
      ["executedAt", () => prepareManualExecution({
        ...baseInput,
        executedAt: "2026-07-12T15:30:00",
      })],
      ["occurredAtUs", () => ({ ...original, occurredAtUs: "1" })],
    ];
    for (const [field, mutate] of mutations) {
      const store = new CountingManualStore();
      const application = new JournalApplication(store, "browser-session");
      try {
        await application.commitManual(original);
        const ledgerBefore = JSON.stringify(await store.load());
        store.commitCalls = 0;
        await expect(application.commitManualSafely(mutate()), field)
          .rejects.toBeInstanceOf(JournalManualExecutionError);
        expect(store.commitCalls, field).toBe(1);
        expect(JSON.stringify(await store.load()), field).toBe(ledgerBefore);
      } finally {
        await application.close();
      }
    }
  });

  it("returns typed uncertain status for legacy revision-free evidence instead of false success", async () => {
    const command = prepareManualExecution(manualRecoveryInput());
    const source = new SessionJournalStore();
    class LegacyTrackingStore extends SessionJournalStore {
      commitCalls = 0;
      override async commitManualExecution(
        command: PreparedManualExecution,
      ): Promise<ManualExecutionCommitResult> {
        this.commitCalls += 1;
        return super.commitManualExecution(command);
      }
    }
    const store = new LegacyTrackingStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await source.commitManualExecution(command);
      const artifact = await source.exportUserData();
      const v4Payload = structuredClone(
        artifact.archive.payload.data,
      ) as unknown as SessionJournalPayload;
      const {
        rollbackReasons: _rollbackReasons,
        csvImportBindings: _csvImportBindings,
        ...legacyBase
      } = v4Payload;
      const v3Payload: SessionJournalPayloadV3 = {
        ...legacyBase,
        stateVersion: 3,
        manualSubmissions: v4Payload.manualSubmissions.map(([submissionId, submission]) => {
          const { revision: _revision, command: _command, ...legacySubmission } = submission;
          return [submissionId, legacySubmission] as const;
        }),
      };
      const v3Ledger = sessionJournalLedgerFromPayload(v3Payload);
      const legacyArtifact = createJournalExportArtifact({
        kind: artifact.archive.kind,
        formatVersion: artifact.archive.formatVersion,
        exportedAtUs: artifact.archive.exportedAtUs,
        source: artifact.archive.source,
        payload: {
          kind: "browser-session-state",
          version: 3,
          data: v3Payload as unknown as JournalArchiveJson,
        },
        attachments: artifact.archive.attachments,
        summary: sessionJournalSummary(v3Payload, v3Ledger),
        stateSha256: sessionJournalStateSha256(v3Payload),
        reportSha256: sessionJournalReportSha256(v3Ledger),
      });
      await store.commitUserDataRestore(
        await store.prepareUserDataRestore(legacyArtifact.contents),
      );

      await expect(application.commitManualSafely(command))
        .rejects.toBeInstanceOf(ManualExecutionCommitStatusUncertainError);
      // The known legacy condition converts immediately, without a retry.
      expect(store.commitCalls).toBe(1);
      const ledger = await store.load();
      expect(ledger.executions).toHaveLength(1);

      // The uncertain recovery never upgrades legacy evidence after the fact.
      const after = await store.exportUserData();
      const afterPayload = after.archive.payload.data as unknown as SessionJournalPayload;
      expect(afterPayload.manualSubmissions).toHaveLength(1);
      expect(afterPayload.manualSubmissions[0]?.[1].revision).toBeNull();
      expect(afterPayload.manualSubmissions[0]?.[1].command).toBeNull();
    } finally {
      await source.close();
      await application.close();
    }
  });
});

describe("JournalApplication CSV import recovery", () => {
  const csvImportCommand = (
    overrides: Partial<Parameters<typeof prepareCsvImport>[0]> = {},
  ): PreparedCsvImport => prepareCsvImport({
    rawInput: "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "csv-1,AAPL,BUY,1,100,0,USD,2026-07-01T14:30:00Z",
    sourceName: "fills.csv",
    accountName: "Primary brokerage",
    timeZone: "UTC",
    defaultCurrency: "USD",
    ...overrides,
  });

  class CountingCsvStore extends SessionJournalStore {
    commitCalls = 0;
    evidenceCalls = 0;
    readonly commitCommands: PreparedCsvImport[] = [];
    override async commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult> {
      this.commitCalls += 1;
      this.commitCommands.push(command);
      return super.commitCsvImport(command);
    }
    override async loadCsvImportCommitEvidence(
      command: PreparedCsvImport,
    ): Promise<CsvImportCommitEvidence | null> {
      this.evidenceCalls += 1;
      return super.loadCsvImportCommitEvidence(command);
    }
  }

  it("reconciles one exact duplicate when every bridge commit response is lost", async () => {
    class LostResponseCsvStore extends CountingCsvStore {
      override async commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult> {
        await super.commitCsvImport(command);
        throw new Error("Native bridge response was lost.");
      }
    }
    const store = new LostResponseCsvStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const command = csvImportCommand();
      const recovered = await application.commitCsvSafely(command);
      expect(recovered.outcome).toBe("duplicate");
      expect(store.commitCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect(store.commitCommands).toEqual([command, command]);
      expect(recovered.ledger.imports).toHaveLength(1);
      expect(recovered.ledger.executions).toHaveLength(1);
    } finally {
      await application.close();
    }
  });

  it("retries the same frozen command once after an unknown pre-commit failure", async () => {
    class PreCommitFlakyCsvStore extends CountingCsvStore {
      override async commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult> {
        if (this.commitCalls === 0) {
          this.commitCalls += 1;
          this.commitCommands.push(command);
          throw new Error("Native bridge is unavailable.");
        }
        return super.commitCsvImport(command);
      }
    }
    const store = new PreCommitFlakyCsvStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const command = csvImportCommand();
      const committed = await application.commitCsvSafely(command);
      expect(committed.outcome).toBe("committed");
      expect(store.commitCalls).toBe(2);
      expect(store.evidenceCalls).toBe(0);
      expect(store.commitCommands).toEqual([command, command]);
      expect(committed.ledger.imports).toHaveLength(1);
    } finally {
      await application.close();
    }
  });

  it("escapes a deterministic conflict after exactly one call without evidence", async () => {
    class ConflictCsvStore extends CountingCsvStore {
      override async commitCsvImport(): Promise<never> {
        this.commitCalls += 1;
        throw new JournalImportError({
          code: "execution_changed",
          message: "A row conflicts with an existing execution.",
        });
      }
    }
    const store = new ConflictCsvStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await expect(application.commitCsvSafely(csvImportCommand()))
        .rejects.toBeInstanceOf(JournalImportError);
      expect(store.commitCalls).toBe(1);
      expect(store.evidenceCalls).toBe(0);
    } finally {
      await application.close();
    }
  });

  it("runs exact evidence when a generic failure precedes a domain error", async () => {
    class FlakyThenConflictStore extends CountingCsvStore {
      override async commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult> {
        this.commitCalls += 1;
        this.commitCommands.push(command);
        if (this.commitCalls === 1) throw new Error("Native bridge is unavailable.");
        throw new JournalImportError({
          code: "preview_changed",
          message: "The CSV no longer matches the displayed preview.",
        });
      }
    }
    const store = new FlakyThenConflictStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      // The later domain error is not false proof of non-commit: evidence
      // decides, and absent evidence is typed uncertainty.
      await expect(application.commitCsvSafely(csvImportCommand()))
        .rejects.toBeInstanceOf(CsvImportCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect((await store.load()).imports).toHaveLength(0);
    } finally {
      await application.close();
    }
  });

  it("returns typed uncertainty after two unknown outcomes and a failed evidence read", async () => {
    class UnavailableCsvStore extends CountingCsvStore {
      override async commitCsvImport(): Promise<never> {
        this.commitCalls += 1;
        throw new Error("Native bridge is unavailable.");
      }
      override async loadCsvImportCommitEvidence(): Promise<never> {
        this.evidenceCalls += 1;
        throw new Error("Native bridge is unavailable.");
      }
    }
    const store = new UnavailableCsvStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await expect(application.commitCsvSafely(csvImportCommand()))
        .rejects.toBeInstanceOf(CsvImportCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
    } finally {
      await application.close();
    }
  });

  it("classifies exact rolled-back evidence distinctly, never as an active duplicate", async () => {
    class UnstableCsvStore extends CountingCsvStore {
      failCommits = false;
      override async commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult> {
        this.commitCalls += 1;
        this.commitCommands.push(command);
        if (this.failCommits) throw new Error("Native bridge response was lost.");
        return super.commitCsvImport(command);
      }
    }
    const store = new UnstableCsvStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const command = csvImportCommand();
      const committed = await store.commitCsvImport(command);
      await store.rollbackImport(committed.receipt.id, "Import used the wrong account");
      store.failCommits = true;
      store.commitCalls = 0;
      store.commitCommands.length = 0;

      const failure = await application.commitCsvSafely(command).then(
        () => {
          throw new Error("Expected rolled-back classification.");
        },
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(CsvImportRolledBackError);
      expect((failure as CsvImportRolledBackError).receipt.id).toBe(committed.receipt.id);
      expect(store.commitCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect((await store.load()).imports.filter((receipt) => (
        receipt.rolledBackAtUs === null
      ))).toHaveLength(0);
    } finally {
      await application.close();
    }
  });

  it("converts an evidence domain error to typed uncertainty after an unknown commit", async () => {
    class LostThenEvidenceErrorStore extends CountingCsvStore {
      override async commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult> {
        await super.commitCsvImport(command);
        throw new Error("Native bridge response was lost.");
      }
      override async loadCsvImportCommitEvidence(): Promise<never> {
        this.evidenceCalls += 1;
        throw new JournalImportError({
          code: "preview_changed",
          message: "The CSV no longer matches the displayed preview.",
        });
      }
    }
    const store = new LostThenEvidenceErrorStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const command = csvImportCommand();
      // Both commits landed but every response was lost; the evidence domain
      // error cannot prove non-commit, so the outcome is typed uncertainty
      // with the private detail kept out of the public message.
      const failure = await application.commitCsvSafely(command).then(
        () => {
          throw new Error("Expected typed uncertainty.");
        },
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(CsvImportCommitStatusUncertainError);
      expect(failure).not.toBeInstanceOf(JournalImportError);
      expect((failure as Error).message).toBe(
        "Hermes could not confirm whether this exact CSV import committed."
          + " Do not choose or prepare the file again;"
          + " check the status of this exact prepared import.",
      );
      expect((failure as Error).message).not.toContain("preview");
      expect(store.commitCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect((await store.load()).imports).toHaveLength(1);
      expect((await store.load()).executions).toHaveLength(1);
    } finally {
      await application.close();
    }
  });

  it("rejects a tampered prepared command deterministically without evidence", async () => {
    const store = new CountingCsvStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const command = csvImportCommand();
      const tampered = { ...command, sourceName: "other.csv" };
      await expect(application.commitCsvSafely(tampered))
        .rejects.toBeInstanceOf(JournalImportError);
      expect(store.commitCalls).toBe(1);
      expect(store.evidenceCalls).toBe(0);
      expect((await store.load()).imports).toHaveLength(0);
    } finally {
      await application.close();
    }
  });
});

describe("JournalApplication import rollback recovery", () => {
  const csvImportCommand = (): PreparedCsvImport => prepareCsvImport({
    rawInput: "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "csv-1,AAPL,BUY,1,100,0,USD,2026-07-01T14:30:00Z",
    sourceName: "fills.csv",
    accountName: "Primary brokerage",
    timeZone: "UTC",
    defaultCurrency: "USD",
  });
  const rollbackReason = "User confirmed rollback from the import history.";

  class CountingRollbackStore extends SessionJournalStore {
    rollbackCalls = 0;
    evidenceCalls = 0;
    readonly rollbackAttempts: Array<{
      readonly receiptId: string;
      readonly reason: string;
    }> = [];
    override async rollbackImport(
      receiptId: string,
      reason: string,
    ): Promise<ImportRollbackResult> {
      this.rollbackCalls += 1;
      this.rollbackAttempts.push({ receiptId, reason });
      return super.rollbackImport(receiptId, reason);
    }
    override async loadImportRollbackEvidence(
      receiptId: string,
    ): Promise<JournalImportRollbackEvidence | null> {
      this.evidenceCalls += 1;
      return super.loadImportRollbackEvidence(receiptId);
    }
  }

  it("reconciles one exact terminal rollback when every response is lost", async () => {
    class LostRollbackResponseStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        const result = await super.rollbackImport(receiptId, reason);
        if (this.rollbackCalls === 1) {
          throw new Error("Native bridge response was lost.");
        }
        return result;
      }
    }
    const store = new LostRollbackResponseStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      const recovered = await application.rollbackImportSafely(
        committed.receipt.id,
        rollbackReason,
      );
      expect(recovered.outcome).toBe("already-rolled-back");
      expect(recovered.receiptId).toBe(committed.receipt.id);
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(0);
      expect(store.rollbackAttempts).toEqual([
        { receiptId: committed.receipt.id, reason: rollbackReason },
        { receiptId: committed.receipt.id, reason: rollbackReason },
      ]);
      expect(recovered.snapshot.importHistory).toEqual([
        expect.objectContaining({ receiptId: committed.receipt.id, rolledBack: true }),
      ]);
      expect(recovered.snapshot.trades).toEqual([]);
    } finally {
      await application.close();
    }
  });

  it("retries the exact same rollback once after an unknown pre-commit failure", async () => {
    class PreCommitFlakyRollbackStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        if (this.rollbackCalls === 0) {
          this.rollbackCalls += 1;
          this.rollbackAttempts.push({ receiptId, reason });
          throw new Error("Native bridge is unavailable.");
        }
        return super.rollbackImport(receiptId, reason);
      }
    }
    const store = new PreCommitFlakyRollbackStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      const result = await application.rollbackImportSafely(committed.receipt.id, rollbackReason);
      expect(result.outcome).toBe("rolled-back");
      expect(result.receiptId).toBe(committed.receipt.id);
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(0);
      expect(store.rollbackAttempts).toEqual([
        { receiptId: committed.receipt.id, reason: rollbackReason },
        { receiptId: committed.receipt.id, reason: rollbackReason },
      ]);
      expect(result.snapshot.importHistory[0]?.rolledBack).toBe(true);
    } finally {
      await application.close();
    }
  });

  it("escapes a deterministic rollback error after exactly one call without evidence", async () => {
    const store = new CountingRollbackStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await expect(application.rollbackImportSafely("session-receipt:missing", rollbackReason))
        .rejects.toMatchObject({
          name: "JournalImportRollbackError",
          conflict: { code: "receipt_not_found" },
        });
      expect(store.rollbackCalls).toBe(1);
      expect(store.evidenceCalls).toBe(0);

      const committed = await store.commitCsvImport(csvImportCommand());
      await expect(application.rollbackImportSafely(committed.receipt.id, "ab"))
        .rejects.toMatchObject({
          name: "JournalImportRollbackError",
          conflict: { code: "invalid_reason" },
        });
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(0);
      expect((await store.load()).imports[0]?.rolledBackAtUs).toBeNull();
    } finally {
      await application.close();
    }
  });

  it("runs exact evidence when a generic failure precedes a domain error", async () => {
    class FlakyThenConflictRollbackStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        this.rollbackCalls += 1;
        this.rollbackAttempts.push({ receiptId, reason });
        if (this.rollbackCalls === 1) throw new Error("Native bridge is unavailable.");
        throw new JournalImportRollbackError({
          code: "invalid_reason",
          message: "Rollback reason must contain 3-500 characters.",
        });
      }
    }
    const store = new FlakyThenConflictRollbackStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      // The later domain error is not false proof of non-commit: coherent
      // evidence proves the receipt is still active, a known non-commit.
      await expect(application.rollbackImportSafely(committed.receipt.id, rollbackReason))
        .rejects.toBeInstanceOf(ImportRollbackNotCommittedError);
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect((await store.load()).imports[0]?.rolledBackAtUs).toBeNull();
    } finally {
      await application.close();
    }
  });

  it("returns typed uncertainty after two unknown outcomes and absent evidence", async () => {
    class AbsentEvidenceRollbackStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        this.rollbackCalls += 1;
        this.rollbackAttempts.push({ receiptId, reason });
        throw new Error("Native bridge is unavailable.");
      }
    }
    const store = new AbsentEvidenceRollbackStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await expect(application.rollbackImportSafely("session-receipt:missing", rollbackReason))
        .rejects.toBeInstanceOf(ImportRollbackStatusUncertainError);
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
    } finally {
      await application.close();
    }
  });

  it("returns typed uncertainty when the evidence read fails, without leaking detail", async () => {
    class EvidenceFailureRollbackStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        this.rollbackCalls += 1;
        this.rollbackAttempts.push({ receiptId, reason });
        throw new Error("Native bridge is unavailable.");
      }
      override async loadImportRollbackEvidence(): Promise<never> {
        this.evidenceCalls += 1;
        throw new Error("/private/journals/kevin.db injected evidence failure");
      }
    }
    const store = new EvidenceFailureRollbackStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      const failure = await application.rollbackImportSafely(committed.receipt.id, rollbackReason)
        .then(
          () => {
            throw new Error("Expected typed uncertainty.");
          },
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(ImportRollbackStatusUncertainError);
      expect((failure as Error).message).toBe(
        "Hermes could not confirm whether this import was rolled back."
          + " Do not roll it back again; check the status of this exact receipt.",
      );
      expect((failure as Error).message).not.toContain("kevin.db");
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect((await store.load()).imports[0]?.rolledBackAtUs).toBeNull();
    } finally {
      await application.close();
    }
  });

  it("synthesizes already-rolled-back only from proven terminal evidence", async () => {
    class UnavailableRollbackStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        this.rollbackCalls += 1;
        this.rollbackAttempts.push({ receiptId, reason });
        throw new Error("Native bridge is unavailable.");
      }
    }
    const store = new UnavailableRollbackStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      await CountingRollbackStore.prototype.rollbackImport.call(
        store,
        committed.receipt.id,
        rollbackReason,
      );
      store.rollbackCalls = 0;
      store.rollbackAttempts.length = 0;

      const recovered = await application.rollbackImportSafely(
        committed.receipt.id,
        "A different replay reason is never stored",
      );
      expect(recovered.outcome).toBe("already-rolled-back");
      expect(recovered.receiptId).toBe(committed.receipt.id);
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect(recovered.snapshot.importHistory).toEqual([
        expect.objectContaining({ receiptId: committed.receipt.id, rolledBack: true }),
      ]);
    } finally {
      await application.close();
    }
  });

  it("treats a mismatched or malformed direct result as unknown and reconciles", async () => {
    class ForgedResultStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        this.rollbackCalls += 1;
        this.rollbackAttempts.push({ receiptId, reason });
        const real = await SessionJournalStore.prototype.rollbackImport.call(
          this,
          receiptId,
          reason,
        );
        if (this.rollbackCalls === 1) {
          return { ...real, receiptId: "session-receipt:forged" };
        }
        return real;
      }
    }
    const store = new ForgedResultStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      // The first result claims a different receipt: an unknown outcome that
      // is retried, never a success. The exact retry proves terminal state.
      const recovered = await application.rollbackImportSafely(
        committed.receipt.id,
        rollbackReason,
      );
      expect(recovered.outcome).toBe("already-rolled-back");
      expect(recovered.receiptId).toBe(committed.receipt.id);
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(0);
    } finally {
      await application.close();
    }
  });

  it("treats a direct result with a wrong runtime outcome value as unknown", async () => {
    class WrongOutcomeStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        this.rollbackCalls += 1;
        this.rollbackAttempts.push({ receiptId, reason });
        const real = await SessionJournalStore.prototype.rollbackImport.call(
          this,
          receiptId,
          reason,
        );
        if (this.rollbackCalls === 1) {
          return { ...real, outcome: "committed" } as unknown as ImportRollbackResult;
        }
        return real;
      }
    }
    const store = new WrongOutcomeStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      const recovered = await application.rollbackImportSafely(
        committed.receipt.id,
        rollbackReason,
      );
      expect(recovered.outcome).toBe("already-rolled-back");
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(0);
    } finally {
      await application.close();
    }
  });

  it("rejects evidence for a different receipt as typed uncertainty", async () => {
    class ForeignEvidenceStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        this.rollbackCalls += 1;
        this.rollbackAttempts.push({ receiptId, reason });
        throw new Error("Native bridge is unavailable.");
      }
      override async loadImportRollbackEvidence(
        receiptId: string,
      ): Promise<JournalImportRollbackEvidence | null> {
        this.evidenceCalls += 1;
        const real = await SessionJournalStore.prototype.loadImportRollbackEvidence.call(
          this,
          receiptId,
        );
        if (real === null) return null;
        return { ...real, receiptId: "session-receipt:other" };
      }
    }
    const store = new ForeignEvidenceStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      await expect(application.rollbackImportSafely(committed.receipt.id, rollbackReason))
        .rejects.toBeInstanceOf(ImportRollbackStatusUncertainError);
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect((await store.load()).imports[0]?.rolledBackAtUs).toBeNull();
    } finally {
      await application.close();
    }
  });

  it("rejects terminal evidence whose ledger keeps the requested receipt active", async () => {
    class IncoherentTerminalEvidenceStore extends CountingRollbackStore {
      override async rollbackImport(
        receiptId: string,
        reason: string,
      ): Promise<ImportRollbackResult> {
        this.rollbackCalls += 1;
        this.rollbackAttempts.push({ receiptId, reason });
        throw new Error("Native bridge is unavailable.");
      }
      override async loadImportRollbackEvidence(
        receiptId: string,
      ): Promise<JournalImportRollbackEvidence | null> {
        this.evidenceCalls += 1;
        return {
          state: "rolled-back",
          receiptId,
          reason: "Forged terminal claim",
          ledger: await this.load(),
        };
      }
    }
    const store = new IncoherentTerminalEvidenceStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const committed = await store.commitCsvImport(csvImportCommand());
      await expect(application.rollbackImportSafely(committed.receipt.id, rollbackReason))
        .rejects.toBeInstanceOf(ImportRollbackStatusUncertainError);
      expect(store.rollbackCalls).toBe(2);
      expect(store.evidenceCalls).toBe(1);
      expect((await store.load()).imports[0]?.rolledBackAtUs).toBeNull();
    } finally {
      await application.close();
    }
  });
});

describe("JournalApplication trade review workflow", () => {
  it("prepares and saves one immutable review only in the local journal", async () => {
    const store = new SessionJournalStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await application.exploreDemo();
      expect(() => application.createReviewSubmissionId()).toThrow(/read-only/);
      await application.startJournal();

      const tradeSubjectId = await openTrade(store, "AAPL", "1", 10);
      const submissionId = application.createReviewSubmissionId();
      expect(submissionId).toMatch(/^[a-f0-9]{64}$/);
      const review = application.prepareReview(reviewInput(submissionId, tradeSubjectId));
      const batch = application.prepareReviewBatch([review], "single-review");

      const saved = await application.commitReviews(batch);
      expect(saved).toMatchObject({ outcome: "committed" });
      expect(saved.reviewIds).toHaveLength(1);
      expect(saved.ledger.tradeReviews).toEqual([
        expect.objectContaining({
          id: saved.reviewIds[0],
          tradeSubjectId,
          version: 1,
          state: "completed",
          revision: review.revision,
          note: "Waited for the planned entry.",
          tags: ["Morning"],
        }),
      ]);
      expect(Object.isFrozen(batch)).toBe(true);
      expect(Object.isFrozen(batch.reviews)).toBe(true);
    } finally {
      await application.close();
    }
  });

  it("passes through one stale single-review save and exposes only the competing fresh head", async () => {
    class ConcurrentSingleReviewStore extends SessionJournalStore {
      commitCalls = 0;
      private injectConcurrentHead = true;

      override async commitTradeReviews(
        command: PreparedTradeReviewBatch,
      ): Promise<TradeReviewCommitResult> {
        this.commitCalls += 1;
        if (!this.injectConcurrentHead) return super.commitTradeReviews(command);
        this.injectConcurrentHead = false;
        const target = command.reviews[0];
        if (target === undefined) throw new Error("Expected one target review.");
        const competing = prepareTradeReview(reviewInput(
          "8".repeat(64),
          target.tradeSubjectId,
          {
            expectedPreviousReviewId: target.expectedPreviousReviewId,
            state: "draft",
            note: "The competing immutable head.",
            setup: "Competing setup",
            tags: ["Competing"],
          },
        ));
        await super.commitTradeReviews({
          batchId: "competing-single-review",
          revision: tradeReviewBatchRevision(
            "competing-single-review",
            [competing],
          ),
          reviews: [competing],
        });
        return super.commitTradeReviews(command);
      }
    }

    const store = new ConcurrentSingleReviewStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const tradeSubjectId = await openTrade(store, "META", "7", 15);
      const local = application.prepareReview(reviewInput(
        "9".repeat(64),
        tradeSubjectId,
        { note: "This stale review must not commit." },
      ));
      const conflict = await application.commitReviewsSafely(
        application.prepareReviewBatch([local], "stale-single-review"),
      ).then(
        () => { throw new Error("Expected the stale review to fail."); },
        (error: unknown) => error,
      );

      expect(conflict).toBeInstanceOf(JournalTradeReviewError);
      expect((conflict as JournalTradeReviewError).conflict.code).toBe("review_changed");
      expect(store.commitCalls).toBe(1);
      const ledger = await store.load();
      expect(ledger.tradeReviews).toEqual([
        expect.objectContaining({
          tradeSubjectId,
          version: 1,
          state: "draft",
          note: "The competing immutable head.",
          setup: "Competing setup",
          tags: ["Competing"],
        }),
      ]);
      const competing = ledger.tradeReviews[0];
      if (competing === undefined) throw new Error("Expected the competing review head.");
      const fresh = await application.loadWorkspace();
      expect(fresh.provenance).toBe("local");
      expect(fresh.trades.find((trade) => trade.tradeSubjectId === tradeSubjectId))
        .toMatchObject({
          reviewId: competing.id,
          reviewVersion: 1,
          reviewStatus: "draft",
          note: "The competing immutable head.",
          setup: "Competing setup",
          tags: ["Competing"],
        });
    } finally {
      await application.close();
    }
  });

  it("reconciles current immutable heads after every commit response is lost", async () => {
    class LostReviewResponseStore extends SessionJournalStore {
      override async commitTradeReviews(
        command: PreparedTradeReviewBatch,
      ): Promise<TradeReviewCommitResult> {
        await super.commitTradeReviews(command);
        throw new Error("Native bridge response was lost.");
      }
    }

    const store = new LostReviewResponseStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const tradeSubjectId = await openTrade(store, "MSFT", "2", 11);
      const review = application.prepareReview(reviewInput(
        application.createReviewSubmissionId(),
        tradeSubjectId,
      ));
      const recovered = await application.commitReviewsSafely(
        application.prepareReviewBatch([review], "lost-response"),
      );

      expect(recovered.outcome).toBe("duplicate");
      expect(recovered.reviewIds).toEqual([recovered.ledger.tradeReviews[0]?.id]);
      expect(recovered.ledger.tradeReviews).toHaveLength(1);
      expect(recovered.ledger.tradeReviews[0]?.revision).toBe(review.revision);
    } finally {
      await application.close();
    }
  });

  it.each([
    "submission_changed",
    "review_changed",
    "trade_changed",
  ] as const)(
    "keeps a %s response uncertain after an earlier commit response was unknown",
    async (code) => {
      class AmbiguousThenDomainStore extends SessionJournalStore {
        commitCalls = 0;

        override async commitTradeReviews(
          _command: PreparedTradeReviewBatch,
        ): Promise<TradeReviewCommitResult> {
          this.commitCalls += 1;
          if (this.commitCalls === 1) {
            throw new Error("Native bridge response was lost.");
          }
          throw new JournalTradeReviewError({
            code,
            message: "Adapter state changed before exact receipt proof.",
          });
        }
      }

      const store = new AmbiguousThenDomainStore();
      const application = new JournalApplication(store, "browser-session");
      try {
        const tradeSubjectId = await openTrade(store, "IBM", "a", 11);
        const review = application.prepareReview(reviewInput(
          "b".repeat(64),
          tradeSubjectId,
        ));
        await expect(application.commitReviewsSafely(
          application.prepareReviewBatch([review], "ambiguous-domain"),
        )).rejects.toBeInstanceOf(TradeReviewCommitStatusUncertainError);
        expect(store.commitCalls).toBe(2);
        expect((await store.load()).tradeReviews).toEqual([]);
      } finally {
        await application.close();
      }
    },
  );

  it("keeps a later domain response uncertain when the first rejection reason is undefined", async () => {
    class UndefinedThenDomainStore extends SessionJournalStore {
      commitCalls = 0;

      override async commitTradeReviews(
        _command: PreparedTradeReviewBatch,
      ): Promise<TradeReviewCommitResult> {
        this.commitCalls += 1;
        if (this.commitCalls === 1) throw undefined;
        throw new JournalTradeReviewError({
          code: "review_changed",
          message: "A later domain response is not prior-attempt proof.",
        });
      }
    }

    const store = new UndefinedThenDomainStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const tradeSubjectId = await openTrade(store, "SAP", "6", 11);
      const review = application.prepareReview(reviewInput(
        "7".repeat(64),
        tradeSubjectId,
      ));
      await expect(application.commitReviewsSafely(
        application.prepareReviewBatch([review], "undefined-then-domain"),
      )).rejects.toBeInstanceOf(TradeReviewCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);
      expect((await store.load()).tradeReviews).toEqual([]);
    } finally {
      await application.close();
    }
  });

  it("recovers an exact committed review batch by receipt after newer heads advance", async () => {
    class ReceiptRecoveryReviewStore extends SessionJournalStore {
      commitCalls = 0;
      blockLoads = false;

      override async load(): ReturnType<SessionJournalStore["load"]> {
        if (this.blockLoads) throw new Error("Native read response is unavailable.");
        return super.load();
      }

      seed(command: PreparedTradeReviewBatch): Promise<TradeReviewCommitResult> {
        return super.commitTradeReviews(command);
      }

      override async commitTradeReviews(
        command: PreparedTradeReviewBatch,
      ): Promise<TradeReviewCommitResult> {
        this.commitCalls += 1;
        return super.commitTradeReviews(command);
      }
    }

    const store = new ReceiptRecoveryReviewStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const firstSubject = await openTrade(store, "ORCL", "c", 12);
      const secondSubject = await openTrade(store, "CSCO", "d", 13);
      const first = application.prepareReview(reviewInput(
        "e".repeat(64),
        firstSubject,
      ));
      const second = application.prepareReview(reviewInput(
        "f".repeat(64),
        secondSubject,
        { note: "Protected the second setup." },
      ));
      const exactBatch = application.prepareReviewBatch(
        [second, first],
        "historical-exact-batch",
      );
      expect(Object.isFrozen(exactBatch)).toBe(true);
      expect(Object.isFrozen(exactBatch.reviews)).toBe(true);

      store.blockLoads = true;
      await expect(application.commitReviewsSafely(exactBatch))
        .rejects.toBeInstanceOf(TradeReviewCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);

      store.blockLoads = false;
      const committed = await store.load();
      const originalBySubject = new Map(
        committed.tradeReviews.map((review) => [review.tradeSubjectId, review] as const),
      );
      const laterFirst = prepareTradeReview(reviewInput(
        "1".repeat(64),
        firstSubject,
        {
          expectedPreviousReviewId: originalBySubject.get(firstSubject)?.id ?? null,
          note: "A later first-subject review.",
        },
      ));
      const laterSecond = prepareTradeReview(reviewInput(
        "2".repeat(64),
        secondSubject,
        {
          expectedPreviousReviewId: originalBySubject.get(secondSubject)?.id ?? null,
          note: "A later second-subject review.",
        },
      ));
      await store.seed({
        batchId: "later-heads",
        revision: tradeReviewBatchRevision("later-heads", [laterFirst, laterSecond]),
        reviews: [laterFirst, laterSecond],
      });

      const recovered = await application.commitReviewsSafely(exactBatch);
      expect(recovered).toMatchObject({ outcome: "duplicate" });
      expect(recovered.reviewIds).toEqual([
        originalBySubject.get(secondSubject)?.id,
        originalBySubject.get(firstSubject)?.id,
      ]);
      expect(recovered.ledger.tradeReviews).toEqual(expect.arrayContaining([
        expect.objectContaining({
          tradeSubjectId: firstSubject,
          version: 2,
          revision: laterFirst.revision,
        }),
        expect.objectContaining({
          tradeSubjectId: secondSubject,
          version: 2,
          revision: laterSecond.revision,
        }),
      ]));
      expect(store.commitCalls).toBe(3);
    } finally {
      await application.close();
    }
  });

  it("does not prove identical review content saved under a different submission", async () => {
    class SameContentDifferentReviewSubmissionStore extends SessionJournalStore {
      commitCalls = 0;

      seed(command: PreparedTradeReviewBatch): Promise<TradeReviewCommitResult> {
        return super.commitTradeReviews(command);
      }

      override async commitTradeReviews(
        _command: PreparedTradeReviewBatch,
      ): Promise<TradeReviewCommitResult> {
        this.commitCalls += 1;
        throw new Error("Native bridge is unavailable.");
      }
    }

    const store = new SameContentDifferentReviewSubmissionStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const tradeSubjectId = await openTrade(store, "INTC", "3", 14);
      const exact = application.prepareReview(reviewInput(
        "4".repeat(64),
        tradeSubjectId,
      ));
      const differentSubmission = application.prepareReview(reviewInput(
        "5".repeat(64),
        tradeSubjectId,
      ));
      expect(differentSubmission.revision).not.toBe(exact.revision);
      await store.seed({
        batchId: "different-submission",
        revision: tradeReviewBatchRevision(
          "different-submission",
          [differentSubmission],
        ),
        reviews: [differentSubmission],
      });

      await expect(application.commitReviewsSafely(
        application.prepareReviewBatch([exact], "exact-missing-submission"),
      )).rejects.toBeInstanceOf(TradeReviewCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);
      expect((await store.load()).tradeReviews).toEqual([
        expect.objectContaining({
          revision: differentSubmission.revision,
          note: exact.note,
        }),
      ]);
    } finally {
      await application.close();
    }
  });

  it("atomically tags selected heads without changing review state, content, or executions", async () => {
    const store = new SessionJournalStore({ nowMs: () => 1_800_000_000_000 });
    const application = new JournalApplication(store, "browser-session");
    try {
      const completedSubject = await openTrade(store, "NVDA", "3", 12);
      const draftSubject = await openTrade(store, "TSLA", "4", 13);
      const newSubject = await openTrade(store, "AMD", "5", 14);
      const completed = application.prepareReview(reviewInput(
        "6".repeat(64),
        completedSubject,
      ));
      const draft = application.prepareReview(reviewInput(
        "7".repeat(64),
        draftSubject,
        {
          state: "draft",
          note: "Draft reflection.",
          setup: null,
          mistakes: [],
          tags: ["Watchlist"],
          emotion: null,
          playbook: null,
          initialRisk: null,
          plannedStop: null,
        },
      ));
      await application.commitReviews(application.prepareReviewBatch(
        [completed, draft],
        "seed-review-heads",
      ));
      const executionsBefore = (await store.load()).executions;

      const result = await application.addTagToTrades(
        [completedSubject, draftSubject, newSubject],
        "  Earnings   day  ",
      );
      const bySubject = new Map(
        result.ledger.tradeReviews.map((review) => [review.tradeSubjectId, review] as const),
      );

      expect(bySubject.get(completedSubject)).toMatchObject({
        version: 2,
        state: "completed",
        note: "Waited for the planned entry.",
        setup: "Opening range break",
        mistakes: ["Entered early"],
        emotion: "Focused",
        tags: ["Morning", "Earnings day"],
        playbookName: "ORB",
      });
      expect(bySubject.get(draftSubject)).toMatchObject({
        version: 2,
        state: "draft",
        note: "Draft reflection.",
        tags: ["Watchlist", "Earnings day"],
      });
      expect(bySubject.get(newSubject)).toMatchObject({
        version: 1,
        state: "draft",
        note: "",
        tags: ["Earnings day"],
        completedAtUs: null,
      });
      expect(result.ledger.executions).toEqual(executionsBefore);
    } finally {
      await application.close();
    }
  });

  it("passes through a stale-head conflict and leaves the rest of the tag batch untouched", async () => {
    class ConcurrentReviewStore extends SessionJournalStore {
      private injectConcurrentHead = true;

      override async commitTradeReviews(
        command: PreparedTradeReviewBatch,
      ): Promise<TradeReviewCommitResult> {
        if (!this.injectConcurrentHead) return super.commitTradeReviews(command);
        this.injectConcurrentHead = false;
        const target = command.reviews[0];
        if (target === undefined) throw new Error("Expected a target review.");
        const competing = prepareTradeReview({
          submissionId: "b".repeat(64),
          tradeSubjectId: target.tradeSubjectId,
          expectedPreviousReviewId: target.expectedPreviousReviewId,
          state: "draft",
          note: "Concurrent edit.",
          setup: null,
          mistakes: [],
          tags: [],
          emotion: null,
          playbook: null,
          initialRisk: null,
          plannedStop: null,
        });
        await super.commitTradeReviews({
          batchId: "concurrent-review",
          revision: tradeReviewBatchRevision("concurrent-review", [competing]),
          reviews: [competing],
        });
        return super.commitTradeReviews(command);
      }
    }

    const store = new ConcurrentReviewStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      const staleSubject = await openTrade(store, "META", "8", 15);
      const untouchedSubject = await openTrade(store, "GOOG", "9", 16);
      const executionsBefore = (await store.load()).executions;

      const conflict = await application.addTagToTrades(
        [staleSubject, untouchedSubject],
        "Gap up",
      ).then(
        () => { throw new Error("Expected the stale review batch to fail."); },
        (error: unknown) => error,
      );

      expect(conflict).toBeInstanceOf(JournalTradeReviewError);
      expect((conflict as JournalTradeReviewError).conflict.code).toBe("review_changed");
      const ledger = await store.load();
      expect(ledger.tradeReviews).toHaveLength(1);
      expect(ledger.tradeReviews[0]).toMatchObject({
        tradeSubjectId: staleSubject,
        note: "Concurrent edit.",
        tags: [],
      });
      expect(ledger.tradeReviews.some((review) => (
        review.tradeSubjectId === untouchedSubject
      ))).toBe(false);
      expect(ledger.executions).toEqual(executionsBefore);
    } finally {
      await application.close();
    }
  });
});

describe("JournalApplication daily-journal recovery", () => {
  function preparedDaily(): PreparedDailyJournalEntry {
    return prepareDailyJournalEntry({
      submissionId: "9".repeat(64),
      isoDate: "2026-07-13",
      expectedPreviousEntryId: null,
      state: "completed",
      title: "Protected the process",
      note: "Waited for confirmation.",
      emotion: "Focused",
      processScorePct: 90,
      tags: ["Patient"],
    });
  }

  it("passes through one deterministic stale-head failure and exposes only the competing head", async () => {
    class ConcurrentDailyStore extends SessionJournalStore {
      commitCalls = 0;
      private injectConcurrentHead = true;

      override async commitDailyJournalEntry(
        command: PreparedDailyJournalEntry,
      ): Promise<DailyJournalCommitResult> {
        this.commitCalls += 1;
        if (!this.injectConcurrentHead) return super.commitDailyJournalEntry(command);
        this.injectConcurrentHead = false;
        const competing = prepareDailyJournalEntry({
          submissionId: "8".repeat(64),
          isoDate: command.isoDate,
          expectedPreviousEntryId: command.expectedPreviousEntryId,
          state: "draft",
          title: "Saved on another screen",
          note: "The newer immutable daily reflection.",
          emotion: "Calm",
          processScorePct: 80,
          tags: ["Concurrent"],
        });
        await super.commitDailyJournalEntry(competing);
        return super.commitDailyJournalEntry(command);
      }
    }

    const store = new ConcurrentDailyStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await openTrade(store, "AAPL", "7", 11);
      const conflict = await application.commitDailyJournalSafely(preparedDaily()).then(
        () => { throw new Error("Expected the stale daily reflection to fail."); },
        (error: unknown) => error,
      );

      expect(conflict).toBeInstanceOf(JournalDailyEntryError);
      expect((conflict as JournalDailyEntryError).conflict.code).toBe("entry_changed");
      expect(store.commitCalls).toBe(1);
      const fresh = await application.loadWorkspace();
      expect(fresh.dailyJournal).toEqual([
        expect.objectContaining({
          isoDate: "2026-07-13",
          version: 1,
          title: "Saved on another screen",
          note: "The newer immutable daily reflection.",
        }),
      ]);
    } finally {
      await application.close();
    }
  });

  it("reconciles a committed daily reflection after both bridge responses are lost", async () => {
    class LostDailyResponseStore extends SessionJournalStore {
      commitCalls = 0;

      override async commitDailyJournalEntry(
        command: PreparedDailyJournalEntry,
      ): Promise<DailyJournalCommitResult> {
        this.commitCalls += 1;
        await super.commitDailyJournalEntry(command);
        throw new Error("Native bridge lost the committed response.");
      }
    }

    const store = new LostDailyResponseStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await openTrade(store, "AAPL", "8", 10);
      const command = preparedDaily();
      const result = await application.commitDailyJournalSafely(command);
      expect(result).toMatchObject({
        outcome: "duplicate",
        entryVersionId: result.ledger.dailyEntries[0]?.id,
      });
      expect(store.commitCalls).toBe(2);
      expect(result.ledger.dailyEntries).toEqual([
        expect.objectContaining({ revision: command.revision, version: 1 }),
      ]);
    } finally {
      await application.close();
    }
  });

  it("recovers the exact committed submission by receipt after a newer head advances", async () => {
    class ReceiptRecoveryDailyStore extends SessionJournalStore {
      commitCalls = 0;
      blockLoads = false;

      override async load(): ReturnType<SessionJournalStore["load"]> {
        if (this.blockLoads) throw new Error("Native read response is unavailable.");
        return super.load();
      }

      override async commitDailyJournalEntry(
        command: PreparedDailyJournalEntry,
      ): Promise<DailyJournalCommitResult> {
        this.commitCalls += 1;
        return super.commitDailyJournalEntry(command);
      }
    }

    const store = new ReceiptRecoveryDailyStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await openTrade(store, "AAPL", "8", 10);
      const exactCommand = preparedDaily();
      expect(Object.isFrozen(exactCommand)).toBe(true);
      expect(Object.isFrozen(exactCommand.tags)).toBe(true);

      store.blockLoads = true;
      await expect(application.commitDailyJournalSafely(exactCommand))
        .rejects.toBeInstanceOf(DailyJournalCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);

      store.blockLoads = false;
      const committedHead = (await store.load()).dailyEntries[0];
      if (committedHead === undefined) throw new Error("Expected the uncertain save to have committed.");
      const competing = prepareDailyJournalEntry({
        submissionId: "8".repeat(64),
        isoDate: exactCommand.isoDate,
        expectedPreviousEntryId: committedHead.id,
        state: "draft",
        title: "Saved after the lost response",
        note: "A later writer advanced the current head.",
        emotion: "Calm",
        processScorePct: 80,
        tags: ["Later"],
      });
      await store.commitDailyJournalEntry(competing);

      const recovered = await application.commitDailyJournalSafely(exactCommand);
      expect(recovered).toMatchObject({
        outcome: "duplicate",
        entryVersionId: committedHead.id,
      });
      expect(recovered.ledger.dailyEntries).toEqual([
        expect.objectContaining({
          version: 2,
          revision: competing.revision,
          title: "Saved after the lost response",
        }),
      ]);
      expect(store.commitCalls).toBe(4);
    } finally {
      await application.close();
    }
  });

  it("does not reconcile identical authored content from a different submission", async () => {
    class SameContentDifferentSubmissionStore extends SessionJournalStore {
      commitCalls = 0;

      seed(command: PreparedDailyJournalEntry): Promise<DailyJournalCommitResult> {
        return super.commitDailyJournalEntry(command);
      }

      override async commitDailyJournalEntry(
        _command: PreparedDailyJournalEntry,
      ): Promise<DailyJournalCommitResult> {
        this.commitCalls += 1;
        throw new Error("Native bridge is unavailable.");
      }
    }

    const store = new SameContentDifferentSubmissionStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await openTrade(store, "AAPL", "8", 10);
      const exactCommand = preparedDaily();
      const differentSubmission = prepareDailyJournalEntry({
        submissionId: "7".repeat(64),
        isoDate: exactCommand.isoDate,
        expectedPreviousEntryId: exactCommand.expectedPreviousEntryId,
        state: exactCommand.state,
        title: exactCommand.title,
        note: exactCommand.note,
        emotion: exactCommand.emotion,
        processScorePct: exactCommand.processScorePct,
        tags: exactCommand.tags,
      });
      expect(differentSubmission.revision).not.toBe(exactCommand.revision);
      await store.seed(differentSubmission);

      await expect(application.commitDailyJournalSafely(exactCommand))
        .rejects.toBeInstanceOf(DailyJournalCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);
      expect((await store.load()).dailyEntries).toEqual([
        expect.objectContaining({
          revision: differentSubmission.revision,
          note: exactCommand.note,
        }),
      ]);
    } finally {
      await application.close();
    }
  });

  it("keeps an unqueryable daily-reflection save explicitly uncertain", async () => {
    class UnavailableDailyStore extends SessionJournalStore {
      commitCalls = 0;

      override async commitDailyJournalEntry(
        _command: PreparedDailyJournalEntry,
      ): Promise<DailyJournalCommitResult> {
        this.commitCalls += 1;
        throw new Error("Native bridge is unavailable.");
      }
    }

    const store = new UnavailableDailyStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await openTrade(store, "AAPL", "7", 11);
      await expect(application.commitDailyJournalSafely(preparedDaily()))
        .rejects.toBeInstanceOf(DailyJournalCommitStatusUncertainError);
      expect(store.commitCalls).toBe(2);
      expect((await store.load()).dailyEntries).toEqual([]);
    } finally {
      await application.close();
    }
  });
});

describe("JournalApplication user-data export", () => {
  it("delegates a local export and returns a self-verifying archive artifact", async () => {
    const store = new SessionJournalStore({ nowMs: () => 1_750_000_000_000 });
    const application = new JournalApplication(store, "browser-session");
    try {
      const artifact = await application.exportUserData();
      const parsed = parseJournalArchive(artifact.contents);

      expect(parsed).toEqual(artifact.archive);
      expect(parsed).toMatchObject({
        kind: "hermes-journal-export",
        formatVersion: 1,
        payload: { kind: "browser-session-state", version: 5 },
      });
      expect(artifact.fileName).toMatch(/^hermes-journal-export-.*\.json$/);
    } finally {
      await application.close();
    }
  });

  it("never exports the hidden local journal while the fictional demo is visible", async () => {
    class ObservedStore extends SessionJournalStore {
      exportCalls = 0;

      override async exportUserData() {
        this.exportCalls += 1;
        return super.exportUserData();
      }
    }

    const store = new ObservedStore();
    const application = new JournalApplication(store, "browser-session");
    try {
      await application.exploreDemo();
      await expect(application.exportUserData()).rejects.toThrow(/local journal/);
      expect(store.exportCalls).toBe(0);

      await application.startJournal();
      await application.exportUserData();
      expect(store.exportCalls).toBe(1);
    } finally {
      await application.close();
    }
  });
});

describe("JournalApplication user-data restore", () => {
  it("reconciles an exact committed restore after the first bridge response is lost", async () => {
    class LostRestoreResponseStore extends SessionJournalStore {
      commitCalls = 0;

      override async commitUserDataRestore(
        command: PreparedJournalRestore,
      ): Promise<JournalRestoreCommitResult> {
        this.commitCalls += 1;
        const result = await super.commitUserDataRestore(command);
        if (this.commitCalls === 1) throw new Error("Native bridge response was lost.");
        return result;
      }
    }

    const source = new SessionJournalStore({ nowMs: () => 1_750_000_000_000 });
    const destination = new LostRestoreResponseStore({ nowMs: () => 1_750_000_001_000 });
    const application = new JournalApplication(destination, "browser-session");
    try {
      await openTrade(source, "AAPL", "a", 10);
      const artifact = await source.exportUserData();
      const prepared = await application.prepareUserDataRestore(artifact.contents);

      expect(prepared.preview.target).toBe("empty");
      const recovered = await application.commitUserDataRestoreSafely(prepared);

      expect(recovered.outcome).toBe("already-restored");
      expect(destination.commitCalls).toBe(2);
      expect(recovered.ledger.executions).toHaveLength(1);
      expect((await destination.load()).executions).toHaveLength(1);
    } finally {
      await application.close();
      await source.close();
    }
  });

  it("does not retry a deterministic restore conflict", async () => {
    class ConflictStore extends SessionJournalStore {
      commitCalls = 0;

      override async commitUserDataRestore(
        _command: PreparedJournalRestore,
      ): Promise<JournalRestoreCommitResult> {
        this.commitCalls += 1;
        throw new JournalRestoreError({
          code: "journal_not_empty",
          message: "Restore requires an empty journal.",
        });
      }
    }

    const source = new SessionJournalStore();
    const destination = new ConflictStore();
    const application = new JournalApplication(destination, "browser-session");
    try {
      await openTrade(source, "MSFT", "b", 11);
      const prepared = await application.prepareUserDataRestore(
        (await source.exportUserData()).contents,
      );

      await expect(application.commitUserDataRestoreSafely(prepared))
        .rejects.toBeInstanceOf(JournalRestoreError);
      expect(destination.commitCalls).toBe(1);
    } finally {
      await application.close();
      await source.close();
    }
  });

  it("never reaches the private restore store while the fictional demo is visible", async () => {
    class ObservedRestoreStore extends SessionJournalStore {
      prepareCalls = 0;
      commitCalls = 0;

      override async prepareUserDataRestore(contents: string): Promise<PreparedJournalRestore> {
        this.prepareCalls += 1;
        return super.prepareUserDataRestore(contents);
      }

      override async commitUserDataRestore(
        command: PreparedJournalRestore,
      ): Promise<JournalRestoreCommitResult> {
        this.commitCalls += 1;
        return super.commitUserDataRestore(command);
      }
    }

    const source = new SessionJournalStore();
    const destination = new ObservedRestoreStore();
    const application = new JournalApplication(destination, "browser-session");
    try {
      await openTrade(source, "NVDA", "c", 12);
      const contents = (await source.exportUserData()).contents;
      const prepared = await application.prepareUserDataRestore(contents);
      expect(destination.prepareCalls).toBe(1);

      await application.exploreDemo();
      await expect(application.prepareUserDataRestore(contents)).rejects.toThrow(/local journal/);
      await expect(application.commitUserDataRestore(prepared)).rejects.toThrow(/local journal/);
      expect(destination.prepareCalls).toBe(1);
      expect(destination.commitCalls).toBe(0);
    } finally {
      await application.close();
      await source.close();
    }
  });

  it("keeps a repeatedly unqueryable restore status explicit", async () => {
    class UnavailableRestoreStore extends SessionJournalStore {
      commitCalls = 0;

      override async commitUserDataRestore(
        _command: PreparedJournalRestore,
      ): Promise<JournalRestoreCommitResult> {
        this.commitCalls += 1;
        throw new Error("Native bridge is unavailable.");
      }
    }

    const source = new SessionJournalStore();
    const destination = new UnavailableRestoreStore();
    const application = new JournalApplication(destination, "browser-session");
    try {
      await openTrade(source, "META", "d", 13);
      const prepared = await application.prepareUserDataRestore(
        (await source.exportUserData()).contents,
      );

      await expect(application.commitUserDataRestoreSafely(prepared))
        .rejects.toBeInstanceOf(JournalRestoreCommitStatusUncertainError);
      expect(destination.commitCalls).toBe(2);
      expect((await destination.load()).executions).toHaveLength(0);
    } finally {
      await application.close();
      await source.close();
    }
  });
});
