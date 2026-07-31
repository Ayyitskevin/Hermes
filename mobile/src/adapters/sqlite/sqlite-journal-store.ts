import type {
  JournalAccountRecord,
  JournalDailyEntryRecord,
  JournalImportReceipt,
  JournalImportReviewEvidence,
  JournalInstrumentRecord,
  JournalLedgerSnapshot,
  JournalPlaybookRecord,
  JournalRestoreCommitResult,
  JournalReviewRuleOutcome,
  JournalReviewTermCategory,
  JournalReviewTermRecord,
  JournalStore,
  JournalTradeSubjectRecord,
  JournalTradeReviewRecord,
  JournalWorkspaceRecord,
  CsvImportCommitEvidence,
  ImportRollbackResult,
  JournalImportRollbackEvidence,
  ManualExecutionCommitEvidence,
  ManualExecutionCommitResult,
  DailyJournalCommitResult,
  PreparedTradeReviewBatch,
  PreparedCsvImport,
  TradeReviewCommitResult,
  CsvImportCommitResult,
  UnacknowledgedManualExecution,
} from "../../application/journal-store";
import {
  JournalDailyEntryError,
  JournalImportError,
  JournalImportRollbackError,
  JournalManualExecutionError,
  JournalPlaybookDefinitionError,
  JournalRestoreError,
  JournalTradeReviewError,
  ManualExecutionExactEvidenceUnavailableError,
} from "../../application/journal-store";
import {
  type PreparedPlaybookDefinitionCommand,
  verifyPreparedPlaybookDefinition,
} from "../../application/prepare-playbook-definition";
import {
  canonicalJournalArchiveJson,
  createJournalExportArtifact,
  JOURNAL_ARCHIVE_KIND,
  type JournalArchiveJson,
  type JournalExportArtifact,
} from "../../application/journal-archive";
import {
  journalArchiveReportSha256,
  journalArchiveSummary,
} from "../../application/journal-archive-derived";
import { workspaceSnapshotFromLedger } from "../../application/workspace-snapshot";
import {
  manualExecutionSourcePayloadHash,
  type PreparedManualExecution,
  verifyPreparedManualExecution,
} from "../../application/prepare-manual-execution";
import {
  assertPreparedJournalRestoreRevision,
  createPreparedJournalRestore,
  type PreparedJournalRestore,
} from "../../application/journal-restore";
import {
  assertSqliteRestoreDatabaseHealthy,
  classifySqliteRestoreDestination,
  restoreSqliteJournalTables,
  sqlitePortableTablesEqual,
} from "./journal-restore-database";
import {
  decodeSqliteJournalRestoreArchive,
  type DecodedSqliteJournalRestoreArchive,
} from "./journal-restore";
import { verifyPreparedCsvImport } from "../../application/prepare-csv-import";
import {
  type PreparedTradeReview,
  tradeReviewBatchRevision,
  verifyPreparedTradeReview,
} from "../../application/prepare-trade-review";
import {
  type PreparedDailyJournalEntry,
  validateDailyJournalIdentifier,
  verifyPreparedDailyJournalEntry,
} from "../../application/prepare-daily-journal";
import type { SqlDatabase, SqlRow } from "../../application/sql-database";
import { currencyMinorUnit } from "../../core/currency";
import type {
  ExecutionFee,
  LedgerExecution,
  TradeAllocation,
  TradeNormalizationResult,
} from "../../core/ledger";
import { normalizeTrades } from "../../core/normalize-trades";
import { readSqliteJournalArchive, sqliteArchiveTable } from "./journal-archive";
import {
  MOBILE_SCHEMA_MIGRATIONS,
  sha256Hex,
} from "./schema";
import { stableTradeSubjectHash } from "./trade-subject";

const WORKSPACE_ID = "workspace:primary";
const PARSER_ID = "generic-csv";
const PARSER_VERSION = 1;

export interface JournalStoreRuntime {
  nowMs(): number;
  newId(prefix: string): string;
}

const DEFAULT_RUNTIME: JournalStoreRuntime = {
  nowMs: () => Date.now(),
  newId(prefix) {
    const uuid = globalThis.crypto?.randomUUID?.();
    if (uuid === undefined) {
      throw new Error("A cryptographically secure UUID source is required for the journal ledger.");
    }
    return `${prefix}:${uuid}`;
  },
};

interface ActiveExecutionRow extends SqlRow {
  execution_id: unknown;
  execution_version_id: unknown;
  account_id: unknown;
  instrument_id: unknown;
  side: unknown;
  position_effect: unknown;
  quantity_text: unknown;
  price_text: unknown;
  quote_currency_code: unknown;
  executed_at_us_text: unknown;
  ledger_sequence_text: unknown;
  multiplier_text: unknown;
}

interface ActiveFeeRow extends SqlRow {
  execution_version_id: unknown;
  category: unknown;
  currency_code: unknown;
  cost_minor_text: unknown;
  minor_unit_exponent: unknown;
}

interface LoadedExecutions {
  readonly executions: readonly LedgerExecution[];
  readonly versionIdByExecutionId: ReadonlyMap<string, string>;
}

interface LoadedReviewState {
  readonly tradeReviews: readonly JournalTradeReviewRecord[];
  readonly reviewTerms: readonly JournalReviewTermRecord[];
  readonly playbooks: readonly JournalPlaybookRecord[];
}

interface LoadedDailyEntryState {
  readonly dailyEntries: readonly JournalDailyEntryRecord[];
}

interface LoadedPlaybookDefinitionHead {
  readonly id: string;
  readonly versionId: string;
  readonly version: number;
  readonly revision: string;
  readonly name: string;
  readonly state: "active" | "archived";
  readonly rules: readonly string[];
  readonly recordedAtUs: string;
}

interface ReviewPlaybookDefinitionReference {
  readonly id: string;
  readonly versionId: string;
  readonly revision: string;
}

interface RollbackExecutionFact {
  readonly receiptId: string;
  readonly receiptBatchId: string;
  readonly occurrenceBatchId: string;
  readonly occurrenceExecutionId: string;
  readonly executionId: string;
  readonly headExecutionId: string;
  readonly headVersionId: string;
  readonly currentExecutionId: string;
  readonly currentVersionId: string;
  readonly versionNumber: number;
  readonly side: string;
  readonly positionEffect: string;
  readonly quantityText: string;
  readonly priceText: string;
  readonly quoteCurrencyCode: string;
  readonly executedAtUs: string;
  readonly versionSha256: string;
  readonly isVoid: number;
  readonly hasOtherActiveReceipt: number;
}

function requireText(row: SqlRow, column: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new Error(`SQLite returned an invalid ${column} value.`);
  }
  return value;
}

function nullableText(row: SqlRow, column: string): string | null {
  const value = row[column];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`SQLite returned an invalid ${column} value.`);
  }
  return value;
}

function requireSafeInteger(row: SqlRow, column: string): number {
  const value = row[column];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`SQLite returned an invalid ${column} value.`);
  }
  return value;
}

/**
 * Proof-critical nullable TEXT check. A missing/undefined bridge column is a
 * malformed result (generic error), never silently treated as SQL NULL.
 */
function isNullableTextNull(row: SqlRow, column: string): boolean {
  if (!(column in row) || row[column] === undefined) {
    throw new Error(`SQLite returned a malformed proof row missing ${column}.`);
  }
  const value = row[column];
  if (value === null) return true;
  if (typeof value === "string") return false;
  throw new Error(`SQLite returned an invalid ${column} value.`);
}

/**
 * Proof-critical nullable safe-integer check. A missing/undefined bridge
 * column is a malformed result (generic error), never silently SQL NULL.
 */
function isNullableIntegerNull(row: SqlRow, column: string): boolean {
  if (!(column in row) || row[column] === undefined) {
    throw new Error(`SQLite returned a malformed proof row missing ${column}.`);
  }
  const value = row[column];
  if (value === null) return true;
  if (typeof value === "number" && Number.isSafeInteger(value)) return false;
  throw new Error(`SQLite returned an invalid ${column} value.`);
}

/**
 * Strict nullable TEXT value reader for proof-critical columns. Unlike the
 * permissive nullableText, a missing/undefined/wrong-typed bridge column is a
 * generic malformed-result failure, never a silent SQL NULL.
 */
function requireNullableText(row: SqlRow, column: string): string | null {
  return isNullableTextNull(row, column) ? null : requireText(row, column);
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value);
}

function stableCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizedReviewName(value: string): string {
  return value.toLocaleLowerCase("en-US");
}

function verifyTradeReviewBatchForCommit(
  command: PreparedTradeReviewBatch,
): readonly PreparedTradeReview[] {
  try {
    if (!Array.isArray(command.reviews) || command.reviews.length === 0) {
      throw new Error("A trade-review batch must contain at least one reviewed trade.");
    }
    const verified = command.reviews.map((review) => verifyPreparedTradeReview(review));
    if (tradeReviewBatchRevision(command.batchId, verified) !== command.revision) {
      throw new Error("Trade-review batch values changed after review. Review them again.");
    }
    return verified;
  } catch (error) {
    if (error instanceof JournalTradeReviewError) throw error;
    throw new JournalTradeReviewError({
      code: "review_changed",
      message: error instanceof Error ? error.message : "The trade-review batch is invalid.",
    });
  }
}

function isoToEpochMicroseconds(instant: string): string {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(instant);
  if (match === null) throw new Error(`Unsupported canonical execution timestamp: ${instant}`);
  const epochMilliseconds = Date.parse(`${match[1]}.000Z`);
  if (!Number.isSafeInteger(epochMilliseconds) || epochMilliseconds < 0) {
    throw new Error(`Execution timestamp is outside the local ledger range: ${instant}`);
  }
  const fraction = match[2] ?? "";
  if (/[^0]/.test(fraction.slice(6))) {
    throw new Error("Execution timestamps may contain at most microsecond precision.");
  }
  const microseconds = fraction.slice(0, 6).padEnd(6, "0");
  return String((BigInt(epochMilliseconds) / 1000n) * 1_000_000n + BigInt(microseconds));
}

function decimalToMinorUnits(value: string, exponent: number): string {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(value);
  if (match === null) throw new Error(`Fee is not a canonical decimal: ${value}`);
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (/[^0]/.test(fraction.slice(exponent))) {
    throw new Error(`Fee ${value} has more precision than the currency supports.`);
  }
  return `${whole}${fraction.slice(0, exponent).padEnd(exponent, "0")}`.replace(/^0+(?=[0-9])/, "");
}

function feeCategory(value: string): ExecutionFee["category"] {
  switch (value) {
    case "commission": return "COMMISSION";
    case "regulatory": return "REGULATORY";
    case "exchange": return "EXCHANGE";
    case "routing": return "ROUTING";
    case "other": return "OTHER";
    default: throw new Error(`SQLite returned an unknown fee category: ${value}`);
  }
}

function emptyLedger(): JournalLedgerSnapshot {
  return {
    workspace: null,
    accounts: [],
    instruments: [],
    executions: [],
    projection: normalizeTrades([]),
    tradeSubjects: [],
    tradeReviews: [],
    dailyEntries: [],
    reviewTerms: [],
    playbooks: [],
    imports: [],
  };
}

interface VerifiedSqliteRestoreEvidence {
  readonly ledger: JournalLedgerSnapshot;
  readonly stateSha256: string;
  readonly reportSha256: string;
  readonly summary: DecodedSqliteJournalRestoreArchive["summary"];
}

class SqliteRestorePreviewRollback extends Error {
  constructor(readonly evidence: VerifiedSqliteRestoreEvidence) {
    super("Verified SQLite restore preview rollback.");
    this.name = "SqliteRestorePreviewRollback";
  }
}

function restoreErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The restore archive could not be verified.";
}

function decodeNativeRestoreArchive(contents: string): DecodedSqliteJournalRestoreArchive {
  try {
    return decodeSqliteJournalRestoreArchive(contents);
  } catch (error) {
    if (error instanceof JournalRestoreError) throw error;
    const message = restoreErrorMessage(error);
    const code = /supported native SQLite journal payload/i.test(message)
      ? "unsupported_payload"
      : /migration|schema|table format|column manifest|pinned table/i.test(message)
        ? "incompatible_schema"
        : /valid JSON|not a Hermes|archive checksum|journal export/i.test(message)
          ? "invalid_archive"
          : "invalid_payload";
    throw new JournalRestoreError({ code, message });
  }
}

function restoreSummaryJson(
  summary: DecodedSqliteJournalRestoreArchive["summary"],
): string {
  return canonicalJournalArchiveJson(summary as unknown as JournalArchiveJson);
}

function assertPreparedRestoreIntegrity(prepared: PreparedJournalRestore): void {
  try {
    assertPreparedJournalRestoreRevision(prepared);
  } catch (error) {
    throw new JournalRestoreError({
      code: "preview_changed",
      message: restoreErrorMessage(error),
    });
  }
}

function assertPreparedRestoreMatchesSource(
  prepared: PreparedJournalRestore,
  source: DecodedSqliteJournalRestoreArchive,
): void {
  assertPreparedRestoreIntegrity(prepared);
  const preview = prepared.preview;
  if (
    preview.archiveSha256 !== source.archiveSha256
    || preview.stateSha256 !== source.stateSha256
    || preview.reportSha256 !== source.claimedReportSha256
    || preview.exportedAtUs !== source.exportedAtUs
    || preview.payloadKind !== source.payloadKind
    || preview.payloadVersion !== source.payloadVersion
    || restoreSummaryJson(preview.summary) !== restoreSummaryJson(source.summary)
  ) {
    throw new JournalRestoreError({
      code: "preview_changed",
      message: "The restore archive no longer matches its verified preview. Preview it again.",
    });
  }
}

function verificationFailure(error: unknown): JournalRestoreError {
  if (error instanceof JournalRestoreError) return error;
  return new JournalRestoreError({
    code: "verification_failed",
    message: restoreErrorMessage(error),
  });
}

export class SqliteJournalStore implements JournalStore {
  private schemaVerified = false;
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private closeRequested = false;
  private operationTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly database: SqlDatabase,
    private readonly runtime: JournalStoreRuntime = DEFAULT_RUNTIME,
  ) {}

  async load(): Promise<JournalLedgerSnapshot> {
    return this.withRegularStoreOperation(async () => {
      this.assertOpen();
      await this.verifySchema();
      return this.loadWithinConnection();
    });
  }
  async loadPlaybookLibrary(): Promise<readonly LoadedPlaybookDefinitionHead[]> {
    return this.withRegularStoreOperation(async () => {
      this.assertOpen();
      await this.verifySchema();
      return this.loadPlaybookLibraryWithinConnection();
    });
  }

  async commitPlaybookDefinition(command: PreparedPlaybookDefinitionCommand) {
    return this.withRegularStoreOperation(async () => {
      this.assertOpen();
      await this.verifySchema();
      let definition: PreparedPlaybookDefinitionCommand;
      try {
        definition = verifyPreparedPlaybookDefinition(command);
      } catch (error) {
        throw new JournalPlaybookDefinitionError({
          code: "definition_changed",
          message: error instanceof Error
            ? error.message
            : "The playbook definition is invalid.",
        });
      }

      const transactionResult = await this.database.transaction(async () => {
        const observedNowMs = this.runtime.nowMs();
        if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
          throw new JournalPlaybookDefinitionError({
            code: "submission_changed",
            message: "The journal clock is outside the supported playbook range.",
          });
        }
        const workspaceRows = await this.database.query<SqlRow>(
          "SELECT id FROM workspaces WHERE id = ? AND archived_at_ms IS NULL LIMIT 1",
          [WORKSPACE_ID],
        );
        if (workspaceRows[0] === undefined) {
          throw new JournalPlaybookDefinitionError({
            code: "definition_changed",
            message: "Add or import an execution before saving a playbook.",
          });
        }

        const existingRows = await this.database.query<SqlRow>(
          `SELECT id, playbook_id, revision_sha256
             FROM playbook_definition_versions
            WHERE workspace_id = ? AND submission_id = ?
            LIMIT 1`,
          [WORKSPACE_ID, definition.submissionId],
        );
        const existing = existingRows[0];
        if (existing !== undefined) {
          if (
            requireText(existing, "id") !== definition.versionId
            || requireText(existing, "playbook_id") !== definition.playbookId
            || requireText(existing, "revision_sha256") !== definition.revision
          ) {
            throw new JournalPlaybookDefinitionError({
              code: "submission_changed",
              message: "This playbook submission was already saved with different values.",
            });
          }
          return {
            outcome: "duplicate" as const,
            playbookId: definition.playbookId,
            versionId: definition.versionId,
          };
        }

        const headRows = await this.database.query<SqlRow>(
          `SELECT head.definition_version_id, head.current_state,
                  version.version_number, version.recorded_at_ms,
                  version.name_snapshot, version.normalized_name
             FROM playbook_definition_heads AS head
             JOIN playbook_definition_versions AS version
               ON version.id = head.definition_version_id
              AND version.workspace_id = head.workspace_id
              AND version.playbook_id = head.playbook_id
            WHERE head.workspace_id = ? AND head.playbook_id = ?
            LIMIT 1`,
          [WORKSPACE_ID, definition.playbookId],
        );
        const head = headRows[0];
        const previousVersionId = head === undefined
          ? null
          : requireText(head, "definition_version_id");

        if (definition.action === "create") {
          const identityRows = await this.database.query<SqlRow>(
            `SELECT id, create_submission_id
               FROM playbook_definitions
              WHERE workspace_id = ?
                AND (id = ? OR create_submission_id = ?)
              LIMIT 1`,
            [WORKSPACE_ID, definition.playbookId, definition.submissionId],
          );
          if (
            identityRows[0] !== undefined
            || head !== undefined
            || definition.expectedPreviousVersionId !== null
          ) {
            throw new JournalPlaybookDefinitionError({
              code: "definition_changed",
              message: "This playbook identity already exists. Reload the library.",
            });
          }
        } else if (
          head === undefined
          || previousVersionId !== definition.expectedPreviousVersionId
        ) {
          throw new JournalPlaybookDefinitionError({
            code: "definition_changed",
            message: "This playbook changed on another screen. Reload it before saving.",
          });
        }

        const previousState = head === undefined
          ? null
          : requireText(head, "current_state");
        const validTransition = definition.action === "create"
          ? previousState === null && definition.state === "active"
          : definition.action === "edit"
            ? previousState === "active" && definition.state === "active"
            : definition.action === "archive"
              ? previousState === "active" && definition.state === "archived"
              : previousState === "archived" && definition.state === "active";
        if (!validTransition) {
          throw new JournalPlaybookDefinitionError({
            code: "invalid_transition",
            message: `A playbook cannot ${definition.action} from its current state.`,
          });
        }

        if (
          head !== undefined
          && (definition.action === "archive" || definition.action === "restore")
        ) {
          const currentRules = await this.loadPlaybookDefinitionRuleTexts(previousVersionId!);
          if (
            requireText(head, "name_snapshot") !== definition.name
            || requireText(head, "normalized_name") !== definition.normalizedName
            || currentRules.length !== definition.rules.length
            || currentRules.some((rule, index) => rule !== definition.rules[index]?.text)
          ) {
            throw new JournalPlaybookDefinitionError({
              code: "invalid_transition",
              message: "Archive and restore keep the exact current playbook name and rules.",
            });
          }
        }

        const duplicateNameRows = await this.database.query<SqlRow>(
          `SELECT playbook_id
             FROM playbook_definition_heads
            WHERE workspace_id = ? AND normalized_current_name = ?
              AND playbook_id <> ?
            LIMIT 1`,
          [WORKSPACE_ID, definition.normalizedName, definition.playbookId],
        );
        if (duplicateNameRows[0] !== undefined) {
          throw new JournalPlaybookDefinitionError({
            code: "duplicate_name",
            message: "Another active or archived playbook already uses this name.",
          });
        }

        const previousVersion = head === undefined
          ? 0
          : requireSafeInteger(head, "version_number");
        const previousRecordedAtMs = head === undefined
          ? 0
          : requireSafeInteger(head, "recorded_at_ms");
        const recordedAtMs = Math.max(observedNowMs, previousRecordedAtMs);

        if (definition.action === "create") {
          await this.database.run(
            `INSERT INTO playbook_definitions (
              id, workspace_id, create_submission_id, created_at_ms
            ) VALUES (?, ?, ?, ?)`,
            [definition.playbookId, WORKSPACE_ID, definition.submissionId, recordedAtMs],
          );
        }
        await this.database.run(
          `INSERT INTO playbook_definition_versions (
            id, workspace_id, playbook_id, version_number,
            supersedes_version_id, action, submission_id, revision_sha256,
            name_snapshot, normalized_name, state, recorded_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            definition.versionId,
            WORKSPACE_ID,
            definition.playbookId,
            previousVersion + 1,
            previousVersionId,
            definition.action,
            definition.submissionId,
            definition.revision,
            definition.name,
            definition.normalizedName,
            definition.state,
            recordedAtMs,
          ],
        );
        for (const rule of definition.rules) {
          await this.database.run(
            `INSERT INTO playbook_definition_rules (
              definition_version_id, workspace_id, playbook_id, ordinal,
              rule_text_snapshot, normalized_rule_text
            ) VALUES (?, ?, ?, ?, ?, ?)`,
            [
              definition.versionId,
              WORKSPACE_ID,
              definition.playbookId,
              rule.ordinal,
              rule.text,
              rule.normalizedText,
            ],
          );
        }

        if (previousVersionId === null) {
          await this.database.run(
            `INSERT INTO playbook_definition_heads (
              workspace_id, playbook_id, definition_version_id,
              normalized_current_name, current_state, changed_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?)`,
            [
              WORKSPACE_ID,
              definition.playbookId,
              definition.versionId,
              definition.normalizedName,
              definition.state,
              recordedAtMs,
            ],
          );
        } else {
          const update = await this.database.run(
            `UPDATE playbook_definition_heads
                SET definition_version_id = ?, normalized_current_name = ?,
                    current_state = ?, changed_at_ms = ?
              WHERE workspace_id = ? AND playbook_id = ?
                AND definition_version_id = ?`,
            [
              definition.versionId,
              definition.normalizedName,
              definition.state,
              recordedAtMs,
              WORKSPACE_ID,
              definition.playbookId,
              previousVersionId,
            ],
          );
          if (update.changes !== 1) {
            throw new JournalPlaybookDefinitionError({
              code: "definition_changed",
              message: "This playbook changed while it was being saved.",
            });
          }
        }
        return {
          outcome: "committed" as const,
          playbookId: definition.playbookId,
          versionId: definition.versionId,
        };
      });

      const library = await this.loadPlaybookLibraryWithinConnection();
      const current = library.find(({ id }) => id === transactionResult.playbookId);
      const persisted = await this.loadPlaybookDefinitionVersionWithinConnection(
        transactionResult.playbookId,
        transactionResult.versionId,
      );
      if (
        current === undefined
        || persisted === null
        || persisted.revision !== definition.revision
      ) {
        throw new Error("The committed playbook definition lost its current head.");
      }
      if (
        transactionResult.outcome === "committed"
        && current.versionId !== persisted.versionId
      ) {
        throw new Error("The committed playbook definition did not become the current head.");
      }
      return { outcome: transactionResult.outcome, definition: persisted, library };
    });
  }


  async loadImportReviewEvidence(receiptId: string): Promise<JournalImportReviewEvidence> {
    return this.withRegularStoreOperation(async () => {
      this.assertOpen();
      await this.verifySchema();
      return this.database.transaction(async () => {
        const ledger = await this.loadWithinConnection();
        const receiptMatches = ledger.imports.filter((receipt) => receipt.id === receiptId);
        const receipt = receiptMatches[0];
        if (
          receiptMatches.length !== 1
          || receipt === undefined
          || receipt.rolledBackAtUs !== null
        ) {
          throw new Error("Import review evidence requires one exact active receipt.");
        }
        const receiptStateRows = await this.database.query<SqlRow>(
          `SELECT receipt.outcome
             FROM import_receipts AS receipt
             JOIN import_batches AS batch ON batch.id = receipt.batch_id
            WHERE receipt.id = ? AND batch.workspace_id = ?`,
          [receiptId, WORKSPACE_ID],
        );
        if (
          receiptStateRows.length !== 1
          || requireText(receiptStateRows[0]!, "outcome") !== "committed"
        ) {
          throw new Error("Import review evidence requires a committed receipt.");
        }
        const occurrenceRows = await this.database.query<SqlRow>(
          `SELECT occurrence.execution_id, occurrence.account_id,
                  occurrence.occurrence_kind, receipt.outcome AS receipt_outcome
             FROM import_receipts AS receipt
             JOIN import_batches AS batch ON batch.id = receipt.batch_id
             JOIN import_execution_occurrences AS occurrence
               ON occurrence.import_batch_id = batch.id
              AND occurrence.workspace_id = batch.workspace_id
             JOIN import_source_rows AS source_row
               ON source_row.id = occurrence.import_source_row_id
              AND source_row.batch_id = batch.id
            WHERE receipt.id = ? AND batch.workspace_id = ?
            ORDER BY source_row.row_ordinal, occurrence.id`,
          [receiptId, WORKSPACE_ID],
        );
        let writtenOccurrenceCount = 0;
        const writtenExecutionIds = new Set<string>();
        const occurrenceExecutionIds = occurrenceRows.map((row) => {
          if (requireText(row, "receipt_outcome") !== "committed") {
            throw new Error("Import review evidence requires a committed receipt.");
          }
          if (requireText(row, "account_id") !== receipt.accountId) {
            throw new Error("Import review evidence crosses receipt accounts.");
          }
          const occurrenceKind = requireText(row, "occurrence_kind");
          if (
            occurrenceKind !== "created"
            && occurrenceKind !== "restored"
            && occurrenceKind !== "duplicate"
          ) {
            throw new Error("Import review evidence has an invalid occurrence outcome.");
          }
          const executionId = requireText(row, "execution_id");
          if (occurrenceKind !== "duplicate") {
            writtenOccurrenceCount += 1;
            writtenExecutionIds.add(executionId);
          }
          return executionId;
        });
        const uniqueExecutionIds = new Set(occurrenceExecutionIds);
        if (
          occurrenceExecutionIds.length !== receipt.acceptedRows
          || writtenOccurrenceCount !== receipt.executionCount
          || writtenExecutionIds.size !== writtenOccurrenceCount
          || uniqueExecutionIds.size < receipt.executionCount
          || uniqueExecutionIds.size > receipt.acceptedRows
        ) {
          throw new Error("Import review occurrence evidence does not reconcile with its receipt.");
        }
        const activeExecutions = new Map(ledger.executions.map((execution) => (
          [execution.id, execution] as const
        )));
        for (const executionId of uniqueExecutionIds) {
          const execution = activeExecutions.get(executionId);
          if (execution === undefined || execution.accountId !== receipt.accountId) {
            throw new Error("Import review evidence references a missing or cross-account execution.");
          }
        }
        return Object.freeze({
          receipt,
          occurrenceExecutionIds: Object.freeze(occurrenceExecutionIds),
          ledger,
        });
      });
    });
  }

  async exportUserData(): Promise<JournalExportArtifact> {
    return this.withRegularStoreOperation(
      () => this.exportUserDataWithinStoreOperation(),
    );
  }

  private async exportUserDataWithinStoreOperation(): Promise<JournalExportArtifact> {
    this.assertOpen();
    await this.verifySchema();
    return this.database.transaction(async () => {
      const durable = await readSqliteJournalArchive(this.database);
      const ledger = await this.loadWithinConnection();
      const reportSha256 = journalArchiveReportSha256(ledger);
      const observedNowMs = this.runtime.nowMs();
      if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
        throw new Error("The device clock is outside the journal export range.");
      }
      return createJournalExportArtifact({
        kind: JOURNAL_ARCHIVE_KIND,
        formatVersion: 1,
        exportedAtUs: String(BigInt(observedNowMs) * 1_000n),
        source: durable.source,
        payload: durable.payload,
        attachments: { version: 1, entries: [] },
        summary: journalArchiveSummary(ledger, {
          executionVersions: sqliteArchiveTable(durable, "execution_versions").rowCount,
          importReceipts: sqliteArchiveTable(durable, "import_receipts").rowCount,
          rolledBackImports: sqliteArchiveTable(durable, "import_rollbacks").rowCount,
          reviewVersions: sqliteArchiveTable(durable, "trade_review_versions").rowCount,
          reviewTerms: sqliteArchiveTable(durable, "review_terms").rowCount,
          playbooks: String(
            BigInt(sqliteArchiveTable(durable, "playbooks").rowCount)
            + BigInt(sqliteArchiveTable(durable, "playbook_definitions").rowCount),
          ),
        }),
        stateSha256: durable.stateSha256,
        reportSha256,
      });
    });
  }

  async prepareUserDataRestore(contents: string): Promise<PreparedJournalRestore> {
    return this.withExclusiveRestore(async () => {
      await this.verifySchema();
      const source = decodeNativeRestoreArchive(contents);
      let target: "empty" | "already-restored";
      let evidence: VerifiedSqliteRestoreEvidence;
      try {
        const verified = await this.database.transaction(async () => {
          try {
            const destination = await readSqliteJournalArchive(this.database);
            const destinationState = classifySqliteRestoreDestination(
              destination.tables,
              source.tables,
            );
            if (destinationState === "nonempty") {
              throw new JournalRestoreError({
                code: "journal_not_empty",
                message: "Restore is available only for an empty journal and never merges or overwrites data.",
              });
            }
            if (destinationState === "already-restored") {
              return {
                target: "already-restored" as const,
                evidence: await this.verifySqliteRestoreSource(source),
              };
            }
            await restoreSqliteJournalTables(this.database, source);
            throw new SqliteRestorePreviewRollback(
              await this.verifySqliteRestoreSource(source),
            );
          } catch (error) {
            if (
              error instanceof SqliteRestorePreviewRollback
              || error instanceof JournalRestoreError
            ) {
              throw error;
            }
            throw verificationFailure(error);
          }
        });
        target = verified.target;
        evidence = verified.evidence;
      } catch (error) {
        if (error instanceof SqliteRestorePreviewRollback) {
          target = "empty";
          evidence = error.evidence;
        } else {
          throw error;
        }
      }
      return createPreparedJournalRestore(contents, {
        archiveSha256: source.archiveSha256,
        stateSha256: evidence.stateSha256,
        reportSha256: evidence.reportSha256,
        exportedAtUs: source.exportedAtUs,
        payloadKind: source.payloadKind,
        payloadVersion: source.payloadVersion,
        summary: evidence.summary,
        target,
      });
    });
  }

  async commitUserDataRestore(
    prepared: PreparedJournalRestore,
  ): Promise<JournalRestoreCommitResult> {
    return this.withExclusiveRestore(async () => {
      await this.verifySchema();
      assertPreparedRestoreIntegrity(prepared);
      const source = decodeNativeRestoreArchive(prepared.contents);
      assertPreparedRestoreMatchesSource(prepared, source);
      const committed = await this.database.transaction(async () => {
        try {
          const destination = await readSqliteJournalArchive(this.database);
          const destinationState = classifySqliteRestoreDestination(
            destination.tables,
            source.tables,
          );
          if (destinationState === "nonempty") {
            throw new JournalRestoreError({
              code: "journal_not_empty",
              message: "The journal changed after preview. Restore never merges or overwrites data.",
            });
          }
          if (destinationState === "already-restored") {
            return {
              outcome: "already-restored" as const,
              evidence: await this.verifySqliteRestoreSource(source),
            };
          }
          if (prepared.preview.target !== "empty") {
            throw new JournalRestoreError({
              code: "preview_changed",
              message: "The destination no longer matches the verified restore preview.",
            });
          }
          await restoreSqliteJournalTables(this.database, source);
          return {
            outcome: "committed" as const,
            evidence: await this.verifySqliteRestoreSource(source),
          };
        } catch (error) {
          if (error instanceof JournalRestoreError) throw error;
          throw verificationFailure(error);
        }
      });

      const freshEvidence = await this.database.transaction(async () => {
        const destination = await readSqliteJournalArchive(this.database);
        if (
          classifySqliteRestoreDestination(destination.tables, source.tables)
          !== "already-restored"
        ) {
          throw new Error(
            "The committed restore could not be reconciled with the selected archive.",
          );
        }
        return this.verifySqliteRestoreSource(source);
      });
      return {
        outcome: committed.outcome,
        ledger: freshEvidence.ledger,
        stateSha256: freshEvidence.stateSha256,
        reportSha256: freshEvidence.reportSha256,
      };
    });
  }

  async commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult> {
    return this.withRegularStoreOperation(
      () => this.commitCsvImportWithinStoreOperation(command),
    );
  }

  private async commitCsvImportWithinStoreOperation(
    command: PreparedCsvImport,
  ): Promise<CsvImportCommitResult> {
    this.assertOpen();
    await this.verifySchema();
    const verified = verifyPreparedCsvImport(command);
    const preview = verified.preview;
    if (preview.rows.length === 0) {
      throw new JournalImportError({
        code: "preview_changed",
        message: "The CSV has no valid execution rows to import.",
        issues: preview.issues,
      });
    }

    const currency = verified.defaultCurrency;
    const minorUnit = currencyMinorUnit(currency);
    if (minorUnit === null) {
      throw new JournalImportError({
        code: "preview_changed",
        message: `${currency} is not yet supported by the execution ledger.`,
      });
    }

    const transactionResult = await this.database.transaction(async () => {
      const nowMs = this.runtime.nowMs();
      await this.ensureWorkspace(verified, currency, minorUnit, nowMs);
      const accountId = await this.ensureAccount(verified.accountName, currency, nowMs);
      const inputHash = sha256Hex(verified.rawInput);
      const mappingJson = canonicalJson({
        columns: verified.mapping ?? {},
        timeZone: verified.timeZone,
        defaultCurrency: currency,
      });
      const mappingHash = sha256Hex(mappingJson);
      const duplicate = await this.database.query<SqlRow>(
        `SELECT receipt.id AS receipt_id
           FROM import_batches AS batch
           JOIN import_receipts AS receipt ON receipt.batch_id = batch.id
           LEFT JOIN import_rollbacks AS rollback ON rollback.import_receipt_id = receipt.id
          WHERE batch.workspace_id = ?
            AND batch.account_id = ?
            AND batch.source_kind = 'generic_csv'
            AND batch.source_name = ?
            AND batch.input_sha256 = ?
            AND batch.parser_id = ?
            AND batch.parser_version = ?
            AND batch.mapping_sha256 = ?
            AND batch.mapping_json = ?
            AND receipt.outcome = 'committed'
            AND rollback.id IS NULL
          ORDER BY receipt.recorded_at_ms DESC, receipt.id DESC`,
        [
          WORKSPACE_ID,
          accountId,
          verified.sourceName,
          inputHash,
          PARSER_ID,
          PARSER_VERSION,
          mappingHash,
          mappingJson,
        ],
      );
      if (duplicate.length > 1) {
        throw new Error("Multiple active receipts match one exact CSV import revision.");
      }
      const duplicateReceiptId = duplicate[0] === undefined
        ? null
        : requireText(duplicate[0], "receipt_id");
      if (duplicateReceiptId !== null) {
        // The identity query only nominates: duplicate replay must pass the
        // same exact coherent proof as read-only evidence, in this snapshot.
        const provenReceipt = await this.proveCsvReceiptFacts(
          verified,
          duplicateReceiptId,
          false,
          accountId,
        );
        if (provenReceipt === null) {
          throw new Error("The exact active CSV receipt failed coherent duplicate proof.");
        }
        const provenLedger = await this.loadCsvCoherentLedger(provenReceipt);
        if (provenLedger === null) {
          throw new Error("The exact active CSV receipt failed coherent duplicate proof.");
        }
        return {
          outcome: "duplicate" as const,
          receipt: provenReceipt,
          ledger: provenLedger,
        };
      }

      const batchId = this.runtime.newId("import-batch");
      await this.database.run(
        `INSERT INTO import_batches (
          id, workspace_id, account_id, source_kind, source_name, parser_id, parser_version,
          input_sha256, mapping_json, mapping_sha256, imported_at_ms
        ) VALUES (?, ?, ?, 'generic_csv', ?, ?, ?, ?, ?, ?, ?)`,
        [
          batchId,
          WORKSPACE_ID,
          accountId,
          verified.sourceName,
          PARSER_ID,
          PARSER_VERSION,
          inputHash,
          mappingJson,
          mappingHash,
          nowMs,
        ],
      );

      const previewByRow = new Map(preview.rows.map((row) => [row.source.logicalRow, row]));
      const sourceIdByRow = new Map<number, string>();
      for (const record of preview.document.records.slice(1)) {
        const sourceRowId = this.runtime.newId("import-row");
        sourceIdByRow.set(record.logicalRow, sourceRowId);
        const normalized = previewByRow.get(record.logicalRow) ?? null;
        const normalizedJson = canonicalJson(normalized ?? { skipped: true });
        await this.database.run(
          `INSERT INTO import_source_rows (
            id, batch_id, row_ordinal, source_text, normalized_row_json, row_sha256
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            sourceRowId,
            batchId,
            record.logicalRow - 1,
            record.sourceText,
            normalizedJson,
            sha256Hex(record.sourceText),
          ],
        );
      }

      for (const issue of preview.issues) {
        const sourceRowId = issue.location === undefined
          ? null
          : sourceIdByRow.get(issue.location.logicalRow) ?? null;
        await this.database.run(
          `INSERT INTO import_issues (
            id, batch_id, source_row_id, severity, issue_code, column_name,
            message, details_json, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            this.runtime.newId("import-issue"),
            batchId,
            sourceRowId,
            issue.severity,
            issue.code,
            "field" in issue ? issue.field ?? null : null,
            issue.message,
            canonicalJson(issue),
            nowMs,
          ],
        );
      }

      let insertedExecutions = 0;
      let nextExecutionSequence = await this.nextExecutionSequenceStart();
      const fallbackOccurrences = new Map<string, number>();
      for (const row of preview.rows) {
        const instrumentId = await this.ensureInstrument(row.symbol, currency, "stock", nowMs);
        const sourceRowId = sourceIdByRow.get(row.source.logicalRow);
        if (sourceRowId === undefined) throw new Error("A preview row lost its immutable source record.");
        const fallbackIdentity = canonicalJson({
          executedAt: row.executedAt,
          side: row.side,
          positionEffect: row.positionEffect,
          quantity: row.quantity,
          price: row.price,
        });
        const fallbackHash = sha256Hex(fallbackIdentity);
        const occurrenceKey = `${instrumentId}:${fallbackHash}`;
        const fallbackOrdinal = (fallbackOccurrences.get(occurrenceKey) ?? 0) + 1;
        fallbackOccurrences.set(occurrenceKey, fallbackOrdinal);
        const stableSourceKey = row.executionId === null
          ? `${PARSER_ID}:v${PARSER_VERSION}:fingerprint:${fallbackHash}:${fallbackOrdinal}`
          : `${PARSER_ID}:v${PARSER_VERSION}:external:${row.executionId}`;
        const identityHash = sha256Hex(canonicalJson(row.executionId === null
          ? { workspaceId: WORKSPACE_ID, accountId, instrumentId, stableSourceKey }
          : {
              workspaceId: WORKSPACE_ID,
              accountId,
              parserId: PARSER_ID,
              externalExecutionId: row.executionId,
            }));
        const payload = canonicalJson({
          executionId: row.executionId,
          symbol: row.symbol,
          side: row.side,
          positionEffect: row.positionEffect,
          quantity: row.quantity,
          price: row.price,
          fee: row.fee,
          currency: row.currency,
          executedAt: row.executedAt,
        });
        const payloadHash = sha256Hex(payload);
        const existing = await this.database.query<SqlRow>(
          `SELECT execution.id AS execution_id, version.id AS current_version_id,
                  version.is_void, version.version_number,
                  CAST(execution.ledger_sequence AS TEXT) AS current_ledger_sequence_text,
                  (
                    SELECT source.source_payload_sha256
                      FROM execution_sources AS source
                      JOIN execution_versions AS source_version
                        ON source_version.id = source.execution_version_id
                     WHERE source_version.execution_id = execution.id
                     ORDER BY source_version.version_number DESC
                     LIMIT 1
                  ) AS source_payload_sha256
             FROM executions AS execution
             JOIN execution_heads AS head ON head.execution_id = execution.id
             JOIN execution_versions AS version ON version.id = head.execution_version_id
            WHERE execution.workspace_id = ? AND execution.identity_sha256 = ?
            LIMIT 1`,
          [WORKSPACE_ID, identityHash],
        );
        let executionId: string;
        let versionNumber = 1;
        let ledgerSequence: string;
        if (existing[0] !== undefined) {
          if (requireText(existing[0], "source_payload_sha256") !== payloadHash) {
            throw new JournalImportError({
              code: "execution_changed",
              message: `Row ${row.source.logicalRow} has the same source identity as an existing execution but different values.`,
            });
          }
          if (requireSafeInteger(existing[0], "is_void") === 0) {
            await this.recordImportOccurrence({
              batchId,
              sourceRowId,
              accountId,
              executionId: requireText(existing[0], "execution_id"),
              executionVersionId: requireText(existing[0], "current_version_id"),
              occurrenceKind: "duplicate",
              nowMs,
            });
            await this.database.run(
              `INSERT INTO import_issues (
                id, batch_id, source_row_id, severity, issue_code, message, created_at_ms
              ) VALUES (?, ?, ?, 'warning', 'duplicate_execution', ?, ?)`,
              [
                this.runtime.newId("import-issue"),
                batchId,
                sourceRowId,
                `Row ${row.source.logicalRow} already exists and was not duplicated.`,
                nowMs,
              ],
            );
            continue;
          }
          executionId = requireText(existing[0], "execution_id");
          versionNumber = requireSafeInteger(existing[0], "version_number") + 1;
          ledgerSequence = requireText(existing[0], "current_ledger_sequence_text");
        } else {
          executionId = this.runtime.newId("execution");
          if (!Number.isSafeInteger(nextExecutionSequence)) {
            throw new Error("The journal exhausted its stable execution ordering range.");
          }
          ledgerSequence = String(nextExecutionSequence);
          nextExecutionSequence += 1;
          await this.database.run(
            `INSERT INTO executions (
              id, workspace_id, account_id, instrument_id, ledger_sequence,
              identity_sha256, created_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              executionId,
              WORKSPACE_ID,
              accountId,
              instrumentId,
              ledgerSequence,
              identityHash,
              nowMs,
            ],
          );
        }

        const versionId = this.runtime.newId("execution-version");
        const versionHash = sha256Hex(canonicalJson({
          payloadHash,
          versionNumber,
          ledgerSequence,
          restoredByBatchId: versionNumber === 1 ? null : batchId,
          isVoid: false,
        }));
        await this.database.run(
          `INSERT INTO execution_versions (
            id, execution_id, workspace_id, version_number, side, position_effect,
            quantity_text, price_text, quote_currency_code, executed_at_us,
            external_execution_id, is_void, edit_reason,
            version_sha256, recorded_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          [
            versionId,
            executionId,
            WORKSPACE_ID,
            versionNumber,
            row.side,
            row.positionEffect === "unspecified" ? "auto" : row.positionEffect,
            row.quantity,
            row.price,
            currency,
            isoToEpochMicroseconds(row.executedAt),
            row.executionId,
            versionNumber === 1 ? null : "Restored by a later import after receipt rollback.",
            versionHash,
            nowMs,
          ],
        );
        const feeMinor = decimalToMinorUnits(row.fee, minorUnit);
        if (feeMinor !== "0") {
          await this.database.run(
            `INSERT INTO execution_fee_components (
              execution_version_id, workspace_id, component_ordinal, category,
              currency_code, cost_minor
            ) VALUES (?, ?, 0, 'commission', ?, ?)`,
            [versionId, WORKSPACE_ID, currency, feeMinor],
          );
        }
        await this.database.run(
          `INSERT INTO execution_sources (
            id, execution_version_id, workspace_id, source_kind, import_batch_id,
            import_source_row_id, stable_source_key, source_payload_sha256, recorded_at_ms
          ) VALUES (?, ?, ?, 'import', ?, ?, ?, ?, ?)`,
          [
            this.runtime.newId("execution-source"),
            versionId,
            WORKSPACE_ID,
            batchId,
            sourceRowId,
            stableSourceKey,
            payloadHash,
            nowMs,
          ],
        );
        await this.recordImportOccurrence({
          batchId,
          sourceRowId,
          accountId,
          executionId,
          executionVersionId: versionId,
          occurrenceKind: versionNumber === 1 ? "created" : "restored",
          nowMs,
        });
        if (versionNumber === 1) {
          await this.database.run(
            `INSERT INTO execution_heads (
              execution_id, workspace_id, execution_version_id, changed_at_ms
            ) VALUES (?, ?, ?, ?)`,
            [executionId, WORKSPACE_ID, versionId, nowMs],
          );
        } else {
          await this.database.run(
            `UPDATE execution_heads
                SET execution_version_id = ?, changed_at_ms = ?
              WHERE execution_id = ?`,
            [versionId, nowMs, executionId],
          );
        }
        insertedExecutions += 1;
      }

      const loaded = await this.loadActiveExecutions();
      const projection = normalizeTrades(loaded.executions);
      const projectionHash = await this.persistProjection(
        projection,
        loaded.versionIdByExecutionId,
        "import",
        nowMs,
      );
      const receiptId = this.runtime.newId("import-receipt");
      const warningCount = preview.issues.filter((issue) => issue.severity === "warning").length
        + (preview.rows.length - insertedExecutions);
      await this.database.run(
        `INSERT INTO import_receipts (
          id, batch_id, outcome, source_row_count, accepted_row_count,
          rejected_row_count, skipped_row_count, warning_count,
          execution_version_count, result_sha256, recorded_at_ms
        ) VALUES (?, ?, 'committed', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          receiptId,
          batchId,
          preview.totalDataRows,
          preview.validRows,
          preview.rejectedRows,
          preview.skippedRows,
          warningCount,
          insertedExecutions,
          projectionHash,
          nowMs,
        ],
      );
      return { outcome: "committed" as const, receiptId };
    });

    if (transactionResult.outcome === "duplicate") return transactionResult;
    const ledger = await this.loadWithinConnection();
    const receipt = ledger.imports.find((item) => item.id === transactionResult.receiptId);
    if (receipt === undefined) throw new Error("The committed import receipt could not be reloaded.");
    return { outcome: transactionResult.outcome, receipt, ledger };
  }

  async loadCsvImportCommitEvidence(
    command: PreparedCsvImport,
  ): Promise<CsvImportCommitEvidence | null> {
    return this.withRegularStoreOperation(
      () => this.loadCsvImportCommitEvidenceWithinStoreOperation(command),
    );
  }

  private async loadCsvImportCommitEvidenceWithinStoreOperation(
    command: PreparedCsvImport,
  ): Promise<CsvImportCommitEvidence | null> {
    this.assertOpen();
    await this.verifySchema();
    const verified = verifyPreparedCsvImport(command);
    const preview = verified.preview;
    if (preview.rows.length === 0) {
      throw new JournalImportError({
        code: "preview_changed",
        message: "The CSV has no valid execution rows to import.",
        issues: preview.issues,
      });
    }
    const currency = verified.defaultCurrency;
    if (currencyMinorUnit(currency) === null) {
      throw new JournalImportError({
        code: "preview_changed",
        message: `${currency} is not yet supported by the execution ledger.`,
      });
    }
    // Read-only: one snapshot covers identity, receipt coherence, and ledger.
    return this.database.transaction(async () => {
      const workspaceRows = await this.database.query<SqlRow>(
        "SELECT default_currency_code, time_zone_id, archived_at_ms FROM workspaces WHERE id = ?",
        [WORKSPACE_ID],
      );
      const workspace = workspaceRows[0];
      if (
        workspaceRows.length !== 1
        || workspace === undefined
        || requireText(workspace, "default_currency_code") !== currency
        || requireText(workspace, "time_zone_id") !== verified.timeZone
        || !isNullableIntegerNull(workspace, "archived_at_ms")
      ) {
        return null;
      }
      const accountRows = await this.database.query<SqlRow>(
        "SELECT id, base_currency_code, archived_at_ms FROM accounts WHERE workspace_id = ? AND name = ?",
        [WORKSPACE_ID, verified.accountName],
      );
      const account = accountRows[0];
      if (
        accountRows.length !== 1
        || account === undefined
        || requireText(account, "base_currency_code") !== currency
        || !isNullableIntegerNull(account, "archived_at_ms")
      ) {
        return null;
      }
      const accountId = requireText(account, "id");
      const inputHash = sha256Hex(verified.rawInput);
      const mappingJson = canonicalJson({
        columns: verified.mapping ?? {},
        timeZone: verified.timeZone,
        defaultCurrency: currency,
      });
      const mappingHash = sha256Hex(mappingJson);
      const matchRows = await this.database.query<SqlRow>(
        `SELECT receipt.id AS receipt_id, receipt.batch_id AS batch_id,
                receipt.recorded_at_ms AS receipt_recorded_at_ms,
                CASE WHEN rollback.id IS NULL THEN 1 ELSE 0 END AS is_active
           FROM import_batches AS batch
           JOIN import_receipts AS receipt ON receipt.batch_id = batch.id
           LEFT JOIN import_rollbacks AS rollback ON rollback.import_receipt_id = receipt.id
          WHERE batch.workspace_id = ?
            AND batch.account_id = ?
            AND batch.source_kind = 'generic_csv'
            AND batch.source_name = ?
            AND batch.input_sha256 = ?
            AND batch.parser_id = ?
            AND batch.parser_version = ?
            AND batch.mapping_sha256 = ?
            AND batch.mapping_json = ?
            AND receipt.outcome = 'committed'
          ORDER BY receipt.recorded_at_ms DESC, receipt.id DESC`,
        [
          WORKSPACE_ID,
          accountId,
          verified.sourceName,
          inputHash,
          PARSER_ID,
          PARSER_VERSION,
          mappingHash,
          mappingJson,
        ],
      );
      const activeIds = matchRows
        .filter((row) => requireSafeInteger(row, "is_active") === 1)
        .map((row) => requireText(row, "receipt_id"));
      // Several exact historical receipts are legitimate after rollback and
      // reimport cycles: classify the newest coherent one by numeric receipt
      // recorded time — never rollback time, never lexical comparison — then
      // by stable receipt ID. STRICT-table integers keep this numeric.
      const rolledBackCandidates = matchRows
        .filter((row) => requireSafeInteger(row, "is_active") === 0)
        .sort((left, right) => {
          const recordedDelta = requireSafeInteger(right, "receipt_recorded_at_ms")
            - requireSafeInteger(left, "receipt_recorded_at_ms");
          if (recordedDelta !== 0) return recordedDelta;
          return stableCompare(requireText(right, "receipt_id"), requireText(left, "receipt_id"));
        })
        .map((row) => requireText(row, "receipt_id"));

      if (activeIds.length > 1) return null;
      if (activeIds.length === 1) {
        const receipt = await this.proveCsvReceiptFacts(
          verified,
          activeIds[0] as string,
          false,
          accountId,
        );
        if (receipt === null) return null;
        const ledger = await this.loadCsvCoherentLedger(receipt);
        if (ledger === null) return null;
        return Object.freeze({ status: "active" as const, receipt, ledger });
      }
      for (const receiptId of rolledBackCandidates) {
        const receipt = await this.proveCsvReceiptFacts(verified, receiptId, true, accountId);
        if (receipt === null) continue;
        const ledger = await this.loadCsvCoherentLedger(receipt);
        if (ledger === null) continue;
        return Object.freeze({ status: "rolled-back" as const, receipt, ledger });
      }
      return null;
    });
  }

  /**
   * Transaction-local exact proof that one receipt's batch rows, occurrences,
   * executions, immutable versions, fees, sources, and heads still equal the
   * complete verified prepared command. Shared by read-only evidence and the
   * commit duplicate branch so replay success can never bypass reconciliation.
   */
  private async proveCsvReceiptFacts(
    verified: PreparedCsvImport,
    receiptId: string,
    rolledBack: boolean,
    accountId: string,
  ): Promise<JournalImportReceipt | null> {
    const preview = verified.preview;
    const receiptRows = await this.database.query<SqlRow>(
      `SELECT receipt.id, receipt.batch_id,
              receipt.source_row_count, receipt.accepted_row_count,
              receipt.rejected_row_count, receipt.skipped_row_count,
              receipt.warning_count, receipt.execution_version_count,
              CAST(receipt.recorded_at_ms AS TEXT) AS recorded_at_ms_text,
              CAST(rollback.recorded_at_ms AS TEXT) AS rollback_at_ms_text
         FROM import_receipts AS receipt
         LEFT JOIN import_rollbacks AS rollback ON rollback.import_receipt_id = receipt.id
        WHERE receipt.id = ?`,
      [receiptId],
    );
    const row = receiptRows[0];
    if (receiptRows.length !== 1 || row === undefined) return null;
    const rollbackMs = requireNullableText(row, "rollback_at_ms_text");
    if ((rollbackMs === null) === rolledBack) return null;
    if (
      requireSafeInteger(row, "source_row_count") !== preview.totalDataRows
      || requireSafeInteger(row, "accepted_row_count") !== preview.validRows
      || requireSafeInteger(row, "rejected_row_count") !== preview.rejectedRows
      || requireSafeInteger(row, "skipped_row_count") !== preview.skippedRows
    ) {
      return null;
    }
    const executionCount = requireSafeInteger(row, "execution_version_count");
    const expectedWarnings = preview.issues.filter((issue) => (
      issue.severity === "warning"
    )).length + (preview.validRows - executionCount);
    if (
      executionCount < 0
      || executionCount > preview.validRows
      || requireSafeInteger(row, "warning_count") !== expectedWarnings
    ) {
      return null;
    }
    const batchId = requireText(row, "batch_id");
    const previewByRow = new Map(preview.rows.map((previewRow) => [
      previewRow.source.logicalRow,
      previewRow,
    ]));
    const batchTimeRows = await this.database.query<SqlRow>(
      "SELECT imported_at_ms FROM import_batches WHERE id = ? LIMIT 1",
      [batchId],
    );
    if (batchTimeRows.length !== 1) return null;
    const batchImportedAtMs = requireSafeInteger(batchTimeRows[0] as SqlRow, "imported_at_ms");

    // Exact batch source rows: identity, bytes, hashes, normalization.
    const documentRecords = preview.document.records.slice(1);
    const sourceRows = await this.database.query<SqlRow>(
      `SELECT id, row_ordinal, source_text, normalized_row_json, row_sha256
         FROM import_source_rows
        WHERE batch_id = ?
        ORDER BY row_ordinal`,
      [batchId],
    );
    if (sourceRows.length !== documentRecords.length) return null;
    const sourceRowIdByLogicalRow = new Map<number, string>();
    const sourceRowOrdinalById = new Map<string, number>();
    for (const [index, sourceRow] of sourceRows.entries()) {
      const record = documentRecords[index];
      if (record === undefined) return null;
      const normalized = previewByRow.get(record.logicalRow) ?? null;
      if (
        requireSafeInteger(sourceRow, "row_ordinal") !== record.logicalRow - 1
        || requireText(sourceRow, "source_text") !== record.sourceText
        || requireText(sourceRow, "row_sha256") !== sha256Hex(record.sourceText)
        || requireText(sourceRow, "normalized_row_json") !== canonicalJson(
          normalized ?? { skipped: true },
        )
      ) {
        return null;
      }
      const sourceRowId = requireText(sourceRow, "id");
      sourceRowIdByLogicalRow.set(record.logicalRow, sourceRowId);
      sourceRowOrdinalById.set(sourceRowId, requireSafeInteger(sourceRow, "row_ordinal"));
    }

    // Exact occurrences: one per accepted preview row, valid kind/owner.
    const occurrenceRows = await this.database.query<SqlRow>(
      `SELECT import_source_row_id, execution_id, execution_version_id,
              occurrence_kind, account_id
         FROM import_execution_occurrences
        WHERE import_batch_id = ? AND workspace_id = ?`,
      [batchId, WORKSPACE_ID],
    );
    if (occurrenceRows.length !== preview.validRows) return null;
    const occurrenceBySourceRowId = new Map<string, SqlRow>();
    for (const occurrence of occurrenceRows) {
      const sourceRowId = requireText(occurrence, "import_source_row_id");
      if (occurrenceBySourceRowId.has(sourceRowId)) return null;
      occurrenceBySourceRowId.set(sourceRowId, occurrence);
      const kind = requireText(occurrence, "occurrence_kind");
      if (
        requireText(occurrence, "account_id") !== accountId
        || (kind !== "created" && kind !== "restored" && kind !== "duplicate")
      ) {
        return null;
      }
    }

    // Per accepted row: instrument/account ownership, immutable version facts,
    // exact fees, and the exact import source. Kind and counts reconcile.
    const fallbackOccurrences = new Map<string, number>();
    const writtenExecutionIds = new Set<string>();
    const writtenVersionIds = new Set<string>();
    let newVersionOccurrences = 0;
    let duplicateOccurrences = 0;
    for (const previewRow of preview.rows) {
      const minorUnit = currencyMinorUnit(previewRow.currency);
      if (minorUnit === null) return null;
      const instrumentRows = await this.database.query<SqlRow>(
        `SELECT id, quote_currency_code, multiplier_text
           FROM instruments
          WHERE workspace_id = ? AND symbol = ? AND asset_class = 'stock'
            AND expires_on IS NULL AND strike_price_text IS NULL AND option_right IS NULL`,
        [WORKSPACE_ID, previewRow.symbol],
      );
      if (
        instrumentRows.length !== 1
        || requireText(instrumentRows[0] as SqlRow, "quote_currency_code") !== (
          verified.defaultCurrency
        )
        || requireText(instrumentRows[0] as SqlRow, "multiplier_text") !== "1"
      ) {
        return null;
      }
      const instrumentId = requireText(instrumentRows[0] as SqlRow, "id");
      const fallbackHash = sha256Hex(canonicalJson({
        executedAt: previewRow.executedAt,
        side: previewRow.side,
        positionEffect: previewRow.positionEffect,
        quantity: previewRow.quantity,
        price: previewRow.price,
      }));
      const occurrenceKey = `${instrumentId}:${fallbackHash}`;
      const fallbackOrdinal = (fallbackOccurrences.get(occurrenceKey) ?? 0) + 1;
      fallbackOccurrences.set(occurrenceKey, fallbackOrdinal);
      const stableSourceKey = previewRow.executionId === null
        ? `${PARSER_ID}:v${PARSER_VERSION}:fingerprint:${fallbackHash}:${fallbackOrdinal}`
        : `${PARSER_ID}:v${PARSER_VERSION}:external:${previewRow.executionId}`;
      const payloadHash = sha256Hex(canonicalJson({
        executionId: previewRow.executionId,
        symbol: previewRow.symbol,
        side: previewRow.side,
        positionEffect: previewRow.positionEffect,
        quantity: previewRow.quantity,
        price: previewRow.price,
        fee: previewRow.fee,
        currency: previewRow.currency,
        executedAt: previewRow.executedAt,
      }));
      const sourceRowId = sourceRowIdByLogicalRow.get(previewRow.source.logicalRow);
      if (sourceRowId === undefined) return null;
      const occurrence = occurrenceBySourceRowId.get(sourceRowId);
      if (occurrence === undefined) return null;
      const executionId = requireText(occurrence, "execution_id");
      const executionVersionId = requireText(occurrence, "execution_version_id");

      const executionRows = await this.database.query<SqlRow>(
        `SELECT account_id, instrument_id
           FROM executions
          WHERE id = ? AND workspace_id = ?
          LIMIT 1`,
        [executionId, WORKSPACE_ID],
      );
      if (
        executionRows.length !== 1
        || requireText(executionRows[0] as SqlRow, "account_id") !== accountId
        || requireText(executionRows[0] as SqlRow, "instrument_id") !== instrumentId
      ) {
        return null;
      }

      const versionRows = await this.database.query<SqlRow>(
        `SELECT version_number, side, position_effect, quantity_text, price_text,
                quote_currency_code,
                CAST(executed_at_us AS TEXT) AS executed_at_us_text,
                external_order_id, external_execution_id, is_void
           FROM execution_versions
          WHERE id = ? AND execution_id = ? AND workspace_id = ?
          LIMIT 1`,
        [executionVersionId, executionId, WORKSPACE_ID],
      );
      const version = versionRows[0];
      if (versionRows.length !== 1 || version === undefined) return null;
      const externalExecutionId = requireNullableText(version, "external_execution_id");
      const expectedPositionEffect = previewRow.positionEffect === "unspecified"
        ? "auto"
        : previewRow.positionEffect;
      if (
        requireText(version, "side") !== previewRow.side
        || requireText(version, "position_effect") !== expectedPositionEffect
        || requireText(version, "quantity_text") !== previewRow.quantity
        || requireText(version, "price_text") !== previewRow.price
        || requireText(version, "quote_currency_code") !== previewRow.currency
        || requireText(version, "executed_at_us_text") !== (
          isoToEpochMicroseconds(previewRow.executedAt)
        )
        || !isNullableTextNull(version, "external_order_id")
        || externalExecutionId !== previewRow.executionId
        // The occurrence must reference the original nonvoid imported
        // version, for active and rolled-back receipts alike. Rollback may
        // put a later void version at the head; it never voids this one.
        || requireSafeInteger(version, "is_void") !== 0
      ) {
        return null;
      }

      const feeMinor = decimalToMinorUnits(previewRow.fee, minorUnit);
      const feeRows = await this.database.query<SqlRow>(
        `SELECT fee.component_ordinal, fee.category, fee.currency_code,
                CAST(fee.cost_minor AS TEXT) AS cost_minor_text,
                currency.minor_unit_exponent
           FROM execution_fee_components AS fee
           JOIN currencies AS currency ON currency.code = fee.currency_code
          WHERE fee.execution_version_id = ? AND fee.workspace_id = ?
          ORDER BY fee.component_ordinal`,
        [executionVersionId, WORKSPACE_ID],
      );
      const fee = feeRows[0];
      if (
        feeMinor === "0"
          ? feeRows.length !== 0
          : feeRows.length !== 1
            || fee === undefined
            || requireSafeInteger(fee, "component_ordinal") !== 0
            || requireText(fee, "category") !== "commission"
            || requireText(fee, "currency_code") !== previewRow.currency
            || requireText(fee, "cost_minor_text") !== feeMinor
            || requireSafeInteger(fee, "minor_unit_exponent") !== minorUnit
      ) {
        return null;
      }

      const batchSourceRows = await this.database.query<SqlRow>(
        `SELECT 1 AS bound
           FROM execution_sources
          WHERE execution_version_id = ? AND workspace_id = ?
            AND source_kind = 'import' AND import_batch_id = ?
            AND import_source_row_id = ? AND stable_source_key = ?
            AND source_payload_sha256 = ?`,
        [
          executionVersionId,
          WORKSPACE_ID,
          batchId,
          sourceRowId,
          stableSourceKey,
          payloadHash,
        ],
      );
      const versionNumber = requireSafeInteger(version, "version_number");
      const expectedKind = batchSourceRows.length === 1
        ? versionNumber === 1 ? "created" : "restored"
        : "duplicate";
      if (requireText(occurrence, "occurrence_kind") !== expectedKind) return null;
      if (expectedKind === "duplicate") {
        duplicateOccurrences += 1;
        const duplicateSourceRows = await this.database.query<SqlRow>(
          `SELECT import_batch_id, import_source_row_id
             FROM execution_sources
            WHERE execution_version_id = ? AND workspace_id = ?
              AND source_kind = 'import' AND stable_source_key = ?
              AND source_payload_sha256 = ?`,
          [executionVersionId, WORKSPACE_ID, stableSourceKey, payloadHash],
        );
        if (duplicateSourceRows.length !== 1) return null;
        // The retained source must be the genuine prior writer of this
        // immutable version: a created/restored occurrence on the same
        // execution/version with a committed receipt. Cross-batch order is
        // provable only from strictly earlier wall-clock time; equal or
        // regressed clocks fail closed rather than inventing chronology.
        const priorBatchId = requireText(duplicateSourceRows[0] as SqlRow, "import_batch_id");
        const priorSourceRowId = requireText(
          duplicateSourceRows[0] as SqlRow,
          "import_source_row_id",
        );
        const writingRows = await this.database.query<SqlRow>(
          `SELECT occurrence.occurrence_kind, batch.imported_at_ms,
                  source_row.row_ordinal
             FROM import_execution_occurrences AS occurrence
             JOIN import_batches AS batch ON batch.id = occurrence.import_batch_id
             JOIN import_source_rows AS source_row
               ON source_row.batch_id = occurrence.import_batch_id
              AND source_row.id = occurrence.import_source_row_id
            WHERE occurrence.import_batch_id = ?
              AND occurrence.import_source_row_id = ?
              AND occurrence.execution_id = ?
              AND occurrence.execution_version_id = ?
              AND occurrence.workspace_id = ?
            LIMIT 1`,
          [priorBatchId, priorSourceRowId, executionId, executionVersionId, WORKSPACE_ID],
        );
        const writing = writingRows[0];
        if (writingRows.length !== 1 || writing === undefined) return null;
        const writingKind = requireText(writing, "occurrence_kind");
        if (writingKind !== "created" && writingKind !== "restored") return null;
        const writerReceiptRows = await this.database.query<SqlRow>(
          `SELECT receipt.id
             FROM import_receipts AS receipt
            WHERE receipt.batch_id = ? AND receipt.outcome = 'committed'`,
          [priorBatchId],
        );
        if (writerReceiptRows.length !== 1) return null;
        if (
          priorBatchId === batchId
            ? requireSafeInteger(writing, "row_ordinal") >= (
                sourceRowOrdinalById.get(sourceRowId) ?? 0
              )
            : requireSafeInteger(writing, "imported_at_ms") >= batchImportedAtMs
        ) {
          return null;
        }
      } else {
        newVersionOccurrences += 1;
        writtenExecutionIds.add(executionId);
        writtenVersionIds.add(executionVersionId);
      }
      // Exactly one total source row may exist on each occurrence version:
      // the expected batch row for created/restored, or the one legitimate
      // prior import source for duplicate.
      const totalSourceRows = await this.database.query<SqlRow>(
        `SELECT COUNT(*) AS total
           FROM execution_sources
          WHERE execution_version_id = ? AND workspace_id = ?`,
        [executionVersionId, WORKSPACE_ID],
      );
      if (
        totalSourceRows.length !== 1
        || requireSafeInteger(totalSourceRows[0] as SqlRow, "total") !== 1
      ) {
        return null;
      }
      if (!rolledBack) {
        const headRows = await this.database.query<SqlRow>(
          `SELECT head.execution_version_id, version.is_void
             FROM execution_heads AS head
             JOIN execution_versions AS version ON version.id = head.execution_version_id
            WHERE head.execution_id = ?
            LIMIT 1`,
          [executionId],
        );
        if (
          headRows.length !== 1
          || requireText(headRows[0] as SqlRow, "execution_version_id") !== executionVersionId
          || requireSafeInteger(headRows[0] as SqlRow, "is_void") !== 0
        ) {
          return null;
        }
      }
    }
    if (
      newVersionOccurrences !== executionCount
      || writtenExecutionIds.size !== executionCount
      || writtenVersionIds.size !== executionCount
      || duplicateOccurrences !== preview.validRows - executionCount
    ) {
      return null;
    }
    return {
      id: receiptId,
      accountId,
      accountName: verified.accountName,
      sourceName: verified.sourceName,
      importedAtUs: `${requireText(row, "recorded_at_ms_text")}000`,
      sourceRows: preview.totalDataRows,
      acceptedRows: preview.validRows,
      rejectedRows: preview.rejectedRows,
      skippedRows: preview.skippedRows,
      warningCount: expectedWarnings,
      executionCount,
      rolledBackAtUs: rollbackMs === null ? null : `${rollbackMs}000`,
    };
  }

  private async loadCsvCoherentLedger(
    receipt: JournalImportReceipt,
  ): Promise<JournalLedgerSnapshot | null> {
    const ledger = await this.loadWithinConnection();
    const ledgerMatches = ledger.imports.filter((candidate) => candidate.id === receipt.id);
    if (
      ledgerMatches.length !== 1
      || canonicalJson(ledgerMatches[0]) !== canonicalJson(receipt)
    ) {
      return null;
    }
    return ledger;
  }


  async commitManualExecution(
    command: PreparedManualExecution,
  ): Promise<ManualExecutionCommitResult> {
    return this.withRegularStoreOperation(
      () => this.commitManualExecutionWithinStoreOperation(command),
    );
  }

  private async commitManualExecutionWithinStoreOperation(
    command: PreparedManualExecution,
  ): Promise<ManualExecutionCommitResult> {
    this.assertOpen();
    await this.verifySchema();
    const verified = verifyPreparedManualExecution(command);
    const transactionResult = await this.database.transaction(async () => {
      const nowMs = this.runtime.nowMs();
      const commandJson = canonicalJson(verified);
      // Submission and identity reconciliation precede any metadata ensure or
      // write: retry success must prove durable exact state, never create it.
      const submissionRows = await this.database.query<SqlRow>(
        `SELECT revision_sha256, command_json, state, execution_id
           FROM manual_execution_submissions
          WHERE submission_id = ? AND workspace_id = ?
          LIMIT 1`,
        [verified.submissionId, WORKSPACE_ID],
      );
      const submission = submissionRows[0];
      let submissionState: "pending" | "committed" | null = null;
      let linkedExecutionId: string | null = null;
      if (submission !== undefined) {
        if (
          requireText(submission, "revision_sha256") !== verified.revision
          || requireText(submission, "command_json") !== commandJson
        ) {
          throw new JournalManualExecutionError({
            code: "submission_changed",
            message: "This manual submission was already staged with different reviewed values.",
          });
        }
        const state = requireText(submission, "state");
        if (state !== "pending" && state !== "committed") {
          throw new Error("The manual execution submission has an invalid state.");
        }
        submissionState = state;
        linkedExecutionId = requireNullableText(submission, "execution_id");
        if (state === "committed" && linkedExecutionId === null) {
          throw new JournalManualExecutionError({
            code: "execution_changed",
            message: "The committed manual submission lost its execution link.",
          });
        }
        if (state === "pending" && linkedExecutionId !== null) {
          throw new JournalManualExecutionError({
            code: "execution_changed",
            message: "The pending manual submission has an unexpected execution link.",
          });
        }
      }
      const stableSourceKey = `manual:v1:${verified.submissionId}`;
      const identityHash = sha256Hex(canonicalJson({
        workspaceId: WORKSPACE_ID,
        sourceKind: "manual",
        stableSourceKey,
      }));
      const identityRows = await this.database.query<SqlRow>(
        `SELECT id FROM executions
          WHERE workspace_id = ? AND identity_sha256 = ?`,
        [WORKSPACE_ID, identityHash],
      );
      if (identityRows.length > 1) {
        throw new JournalManualExecutionError({
          code: "execution_changed",
          message: "The manual submission identity is not unique.",
        });
      }
      const identity = identityRows[0];
      const identityExecutionId = identity === undefined ? null : requireText(identity, "id");
      const globalSourceRows = await this.loadGlobalManualSourceRows(stableSourceKey);

      if (submissionState === "committed") {
        if (linkedExecutionId === null || identityExecutionId !== linkedExecutionId) {
          throw new JournalManualExecutionError({
            code: "execution_changed",
            message: "This manual submission no longer matches its committed execution facts.",
          });
        }
        const soleOwner = globalSourceRows.length === 1 ? globalSourceRows[0] : undefined;
        if (
          soleOwner === undefined
          || requireText(soleOwner, "source_kind") !== "manual"
          || requireText(soleOwner, "execution_id") !== linkedExecutionId
        ) {
          throw new JournalManualExecutionError({
            code: "execution_changed",
            message: "This manual submission no longer matches its committed execution facts.",
          });
        }
        if (!(await this.proveManualExecutionFacts(verified, linkedExecutionId))) {
          throw new JournalManualExecutionError({
            code: "execution_changed",
            message: "This manual submission no longer matches its committed execution facts.",
          });
        }
        return { outcome: "duplicate" as const, executionId: linkedExecutionId };
      }
      if (submissionState === null && (identityExecutionId !== null || globalSourceRows.length > 0)) {
        // An identity- or source-owned execution without its durable exact
        // command can never be backfilled from the retrying caller.
        throw new ManualExecutionExactEvidenceUnavailableError();
      }
      if (submissionState === "pending" && identityExecutionId !== null) {
        const soleOwner = globalSourceRows.length === 1 ? globalSourceRows[0] : undefined;
        if (
          soleOwner === undefined
          || requireText(soleOwner, "source_kind") !== "manual"
          || requireText(soleOwner, "execution_id") !== identityExecutionId
        ) {
          throw new JournalManualExecutionError({
            code: "execution_changed",
            message: "This manual submission no longer matches its committed execution facts.",
          });
        }
        if (!(await this.proveManualExecutionFacts(verified, identityExecutionId))) {
          throw new JournalManualExecutionError({
            code: "execution_changed",
            message: "This manual submission no longer matches its committed execution facts.",
          });
        }
        await this.commitPendingManualSubmission(verified, identityExecutionId, nowMs);
        return { outcome: "duplicate" as const, executionId: identityExecutionId };
      }
      if (submissionState === "pending" && globalSourceRows.length > 0) {
        // The exact stable key is already owned elsewhere; creating would
        // manufacture a second fill under one identity.
        throw new JournalManualExecutionError({
          code: "execution_changed",
          message: "This manual submission no longer matches its committed execution facts.",
        });
      }

      // Genuinely new execution: an absent submission and identity, or a
      // durable pending exact command whose execution never committed.
      await this.ensureWorkspace(
        verified,
        verified.defaultCurrency,
        verified.minorUnit,
        nowMs,
        "manual",
      );
      const accountId = await this.ensureAccount(
        verified.accountName,
        verified.defaultCurrency,
        nowMs,
        "manual",
      );
      const instrumentId = await this.ensureInstrument(
        verified.symbol,
        verified.defaultCurrency,
        verified.assetClass,
        nowMs,
        "manual",
      );
      const payloadHash = manualExecutionSourcePayloadHash(verified, accountId, instrumentId);
      if (submission === undefined) {
        await this.database.run(
          `INSERT INTO manual_execution_submissions (
            submission_id, workspace_id, revision_sha256, command_json,
            state, created_at_ms
          ) VALUES (?, ?, ?, ?, 'pending', ?)`,
          [
            verified.submissionId,
            WORKSPACE_ID,
            verified.revision,
            commandJson,
            nowMs,
          ],
        );
      }

      const executionId = this.runtime.newId("execution");
      const versionId = this.runtime.newId("execution-version");
      const ledgerSequence = await this.nextExecutionSequenceStart();
      await this.database.run(
        `INSERT INTO executions (
          id, workspace_id, account_id, instrument_id, ledger_sequence,
          identity_sha256, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          executionId,
          WORKSPACE_ID,
          accountId,
          instrumentId,
          ledgerSequence,
          identityHash,
          nowMs,
        ],
      );
      const versionHash = sha256Hex(canonicalJson({
        payloadHash,
        versionNumber: 1,
        ledgerSequence,
        sourceKind: "manual",
        isVoid: false,
      }));
      await this.database.run(
        `INSERT INTO execution_versions (
          id, execution_id, workspace_id, version_number, side, position_effect,
          quantity_text, price_text, quote_currency_code, executed_at_us,
          is_void, version_sha256, recorded_at_ms
        ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          versionId,
          executionId,
          WORKSPACE_ID,
          verified.side.toLocaleLowerCase("en-US"),
          verified.positionEffect.toLocaleLowerCase("en-US"),
          verified.quantity,
          verified.price,
          verified.defaultCurrency,
          verified.occurredAtUs,
          versionHash,
          nowMs,
        ],
      );
      if (verified.feeMinor !== "0") {
        await this.database.run(
          `INSERT INTO execution_fee_components (
            execution_version_id, workspace_id, component_ordinal, category,
            currency_code, cost_minor
          ) VALUES (?, ?, 0, 'commission', ?, ?)`,
          [versionId, WORKSPACE_ID, verified.defaultCurrency, verified.feeMinor],
        );
      }
      await this.database.run(
        `INSERT INTO execution_sources (
          id, execution_version_id, workspace_id, source_kind,
          stable_source_key, source_payload_sha256, recorded_at_ms
        ) VALUES (?, ?, ?, 'manual', ?, ?, ?)`,
        [
          this.runtime.newId("execution-source"),
          versionId,
          WORKSPACE_ID,
          stableSourceKey,
          payloadHash,
          nowMs,
        ],
      );
      await this.database.run(
        `INSERT INTO execution_heads (
          execution_id, workspace_id, execution_version_id, changed_at_ms
        ) VALUES (?, ?, ?, ?)`,
        [executionId, WORKSPACE_ID, versionId, nowMs],
      );

      const loaded = await this.loadActiveExecutions();
      // A normalization rejection is a deterministic property of the exact
      // command and ledger, never a retryable transport failure.
      let projection: TradeNormalizationResult;
      try {
        projection = normalizeTrades(loaded.executions);
      } catch (error) {
        throw new JournalManualExecutionError({
          code: "execution_changed",
          message: error instanceof Error ? error.message : "The manual execution is invalid.",
        });
      }
      await this.persistProjection(
        projection,
        loaded.versionIdByExecutionId,
        "edit",
        nowMs,
      );
      await this.commitPendingManualSubmission(verified, executionId, nowMs);
      return { outcome: "committed" as const, executionId };
    });
    return { ...transactionResult, ledger: await this.loadWithinConnection() };
  }

  async loadManualExecutionCommitEvidence(
    command: PreparedManualExecution,
  ): Promise<ManualExecutionCommitEvidence | null> {
    return this.withRegularStoreOperation(
      () => this.loadManualExecutionCommitEvidenceWithinStoreOperation(command),
    );
  }

  private async loadManualExecutionCommitEvidenceWithinStoreOperation(
    command: PreparedManualExecution,
  ): Promise<ManualExecutionCommitEvidence | null> {
    this.assertOpen();
    await this.verifySchema();
    const verified = verifyPreparedManualExecution(command);
    // Every proof read and the returned ledger share one snapshot. If another
    // store already holds a transaction on this connection, this fails safely
    // instead of reading uncommitted proof.
    return this.database.transaction(async () => {
      const submissionRows = await this.database.query<SqlRow>(
        `SELECT revision_sha256, command_json, state, execution_id
           FROM manual_execution_submissions
          WHERE submission_id = ? AND workspace_id = ?
          LIMIT 1`,
        [verified.submissionId, WORKSPACE_ID],
      );
      const submission = submissionRows[0];
      if (submission === undefined) return null;
      if (
        requireText(submission, "revision_sha256") !== verified.revision
        || requireText(submission, "command_json") !== canonicalJson(verified)
      ) {
        throw new JournalManualExecutionError({
          code: "submission_changed",
          message: "This manual submission was already staged with different reviewed values.",
        });
      }
      const state = requireText(submission, "state");
      if (state !== "pending" && state !== "committed") {
        throw new Error("The manual execution submission has an invalid state.");
      }
      // Validate the link before any pending return: a malformed selected
      // column is a generic bridge failure, never silent proof state.
      const executionId = requireNullableText(submission, "execution_id");
      if (state !== "committed") return null;
      if (executionId === null) return null;
      // Stored hashes are claims, not facts: every current workspace, account,
      // instrument, execution, and manual source value must equal the verified
      // frozen command before it becomes exact evidence.
      if (!(await this.proveManualExecutionFacts(verified, executionId))) return null;
      return { executionId, ledger: await this.loadWithinConnection() };
    });
  }

  /**
   * Every execution_sources row carrying the exact stable key, across all
   * executions, versions, workspaces, and source kinds. Manual submission IDs
   * are globally primary-keyed, so no import row or second execution can
   * benignly own the same key.
   */
  private async loadGlobalManualSourceRows(
    stableSourceKey: string,
  ): Promise<readonly SqlRow[]> {
    return this.database.query<SqlRow>(
      `SELECT source.id AS source_id, source.source_kind,
              source.stable_source_key, source.source_payload_sha256,
              source.workspace_id, source.import_batch_id,
              source.import_source_row_id,
              version.execution_id, version.id AS execution_version_id
         FROM execution_sources AS source
         JOIN execution_versions AS version ON version.id = source.execution_version_id
        WHERE source.stable_source_key = ?
        ORDER BY version.execution_id, version.id, source.id`,
      [stableSourceKey],
    );
  }

  /**
   * Transaction-local exact proof that the current execution facts and fees
   * owned by `manual:v1:<submissionId>` still equal the verified frozen
   * command. Shared by the commit duplicate branch and the read-only evidence
   * operation so retry success can never bypass reconciliation.
   */
  private async proveManualExecutionFacts(
    verified: PreparedManualExecution,
    executionId: string,
  ): Promise<boolean> {
    const identityHash = sha256Hex(canonicalJson({
      workspaceId: WORKSPACE_ID,
      sourceKind: "manual",
      stableSourceKey: `manual:v1:${verified.submissionId}`,
    }));
    const ownedRows = await this.database.query<SqlRow>(
      `SELECT execution.id AS execution_id, execution.account_id,
              execution.instrument_id,
              version.id AS execution_version_id, version.is_void,
              version.side, version.position_effect,
              version.quantity_text, version.price_text, version.quote_currency_code,
              CAST(version.executed_at_us AS TEXT) AS executed_at_us_text,
              source.stable_source_key, source.source_payload_sha256,
              instrument.symbol, instrument.asset_class,
              instrument.quote_currency_code AS instrument_quote_currency_code,
              instrument.multiplier_text,
              instrument.expires_on, instrument.strike_price_text,
              instrument.option_right,
              account.name AS account_name, account.base_currency_code,
              account.archived_at_ms AS account_archived_at_ms,
              workspace.default_currency_code, workspace.time_zone_id,
              workspace.archived_at_ms AS workspace_archived_at_ms,
              currency.minor_unit_exponent AS workspace_minor_unit_exponent
         FROM executions AS execution
         JOIN execution_heads AS head ON head.execution_id = execution.id
         JOIN execution_versions AS version ON version.id = head.execution_version_id
         JOIN execution_sources AS source
           ON source.execution_version_id = version.id
          AND source.source_kind = 'manual'
         JOIN instruments AS instrument ON instrument.id = execution.instrument_id
         JOIN accounts AS account ON account.id = execution.account_id
         JOIN workspaces AS workspace ON workspace.id = execution.workspace_id
         JOIN currencies AS currency ON currency.code = workspace.default_currency_code
        WHERE execution.workspace_id = ? AND execution.identity_sha256 = ?`,
      [WORKSPACE_ID, identityHash],
    );
    if (ownedRows.length !== 1) return false;
    const owned = ownedRows[0];
    if (owned === undefined || !this.matchesManualExecutionFacts(verified, executionId, owned)) {
      return false;
    }
    const expectedVersionId = requireText(owned, "execution_version_id");

    // Global source ownership: exactly one row carries the stable key, and it
    // is the expected manual source on this execution's current version.
    const stableSourceKey = `manual:v1:${verified.submissionId}`;
    const globalRows = await this.loadGlobalManualSourceRows(stableSourceKey);
    if (globalRows.length !== 1) return false;
    const globalRow = globalRows[0];
    if (
      globalRow === undefined
      || requireText(globalRow, "source_kind") !== "manual"
      || requireText(globalRow, "workspace_id") !== WORKSPACE_ID
      || requireText(globalRow, "execution_id") !== executionId
      || requireText(globalRow, "execution_version_id") !== expectedVersionId
      || requireText(globalRow, "source_payload_sha256") !== (
        manualExecutionSourcePayloadHash(
          verified,
          requireText(owned, "account_id"),
          requireText(owned, "instrument_id"),
        )
      )
      || !isNullableTextNull(globalRow, "import_batch_id")
      || !isNullableTextNull(globalRow, "import_source_row_id")
    ) {
      return false;
    }

    // Under the no-manual-edit contract the execution has exactly one version
    // and exactly one source row — the global row proven above.
    const versionRows = await this.database.query<SqlRow>(
      `SELECT id, version_number, external_order_id, external_execution_id,
              edit_reason
         FROM execution_versions
        WHERE execution_id = ? AND workspace_id = ?`,
      [executionId, WORKSPACE_ID],
    );
    if (versionRows.length !== 1) return false;
    const versionRow = versionRows[0];
    if (
      versionRow === undefined
      || requireText(versionRow, "id") !== expectedVersionId
      || requireSafeInteger(versionRow, "version_number") !== 1
      || !isNullableTextNull(versionRow, "external_order_id")
      || !isNullableTextNull(versionRow, "external_execution_id")
      || !isNullableTextNull(versionRow, "edit_reason")
    ) {
      return false;
    }
    const sourceRows = await this.database.query<SqlRow>(
      `SELECT source.id AS source_id
         FROM execution_sources AS source
         JOIN execution_versions AS version ON version.id = source.execution_version_id
        WHERE version.execution_id = ? AND version.workspace_id = ?`,
      [executionId, WORKSPACE_ID],
    );
    if (
      sourceRows.length !== 1
      || requireText(sourceRows[0] as SqlRow, "source_id") !== requireText(globalRow, "source_id")
    ) {
      return false;
    }

    // Manual facts never belong to CSV receipt ownership.
    const occurrenceRows = await this.database.query<SqlRow>(
      `SELECT 1 AS occurrence_present
         FROM import_execution_occurrences
        WHERE execution_id = ? AND workspace_id = ?
        LIMIT 1`,
      [executionId, WORKSPACE_ID],
    );
    if (occurrenceRows.length !== 0) return false;

    const feeRows = await this.database.query<SqlRow>(
      `SELECT fee.component_ordinal, fee.category, fee.currency_code,
              CAST(fee.cost_minor AS TEXT) AS cost_minor_text,
              currency.minor_unit_exponent
         FROM execution_fee_components AS fee
         JOIN currencies AS currency ON currency.code = fee.currency_code
        WHERE fee.execution_version_id = ? AND fee.workspace_id = ?
        ORDER BY fee.component_ordinal`,
      [expectedVersionId, WORKSPACE_ID],
    );
    return this.matchesManualExecutionFees(verified, feeRows);
  }

  private async commitPendingManualSubmission(
    verified: PreparedManualExecution,
    executionId: string,
    nowMs: number,
  ): Promise<void> {
    const result = await this.database.run(
      `UPDATE manual_execution_submissions
          SET state = 'committed', execution_id = ?, committed_at_ms = ?
        WHERE submission_id = ? AND workspace_id = ? AND state = 'pending'`,
      [executionId, nowMs, verified.submissionId, WORKSPACE_ID],
    );
    if (result.changes !== 1) {
      throw new JournalManualExecutionError({
        code: "execution_changed",
        message: "The manual submission state transition was not exact.",
      });
    }
  }

  private matchesManualExecutionFacts(
    verified: PreparedManualExecution,
    executionId: string,
    owned: SqlRow,
  ): boolean {
    const accountId = requireText(owned, "account_id");
    const instrumentId = requireText(owned, "instrument_id");
    return requireText(owned, "execution_id") === executionId
      && requireSafeInteger(owned, "is_void") === 0
      && requireText(owned, "stable_source_key") === `manual:v1:${verified.submissionId}`
      && requireText(owned, "source_payload_sha256") === manualExecutionSourcePayloadHash(
        verified,
        accountId,
        instrumentId,
      )
      && requireText(owned, "default_currency_code") === verified.defaultCurrency
      && requireText(owned, "time_zone_id") === verified.timeZone
      && requireSafeInteger(owned, "workspace_minor_unit_exponent") === verified.minorUnit
      && isNullableIntegerNull(owned, "workspace_archived_at_ms")
      && isNullableIntegerNull(owned, "account_archived_at_ms")
      && requireText(owned, "account_name") === verified.accountName
      && requireText(owned, "base_currency_code") === verified.defaultCurrency
      && requireText(owned, "symbol") === verified.symbol
      && requireText(owned, "asset_class") === verified.assetClass
      && requireText(owned, "instrument_quote_currency_code") === verified.defaultCurrency
      && requireText(owned, "multiplier_text") === "1"
      && isNullableTextNull(owned, "expires_on")
      && isNullableTextNull(owned, "strike_price_text")
      && isNullableTextNull(owned, "option_right")
      && requireText(owned, "side") === verified.side.toLocaleLowerCase("en-US")
      && requireText(owned, "position_effect") === verified.positionEffect.toLocaleLowerCase("en-US")
      && requireText(owned, "quantity_text") === verified.quantity
      && requireText(owned, "price_text") === verified.price
      && requireText(owned, "quote_currency_code") === verified.defaultCurrency
      && requireText(owned, "executed_at_us_text") === verified.occurredAtUs;
  }

  private matchesManualExecutionFees(
    verified: PreparedManualExecution,
    feeRows: readonly SqlRow[],
  ): boolean {
    if (verified.feeMinor === "0") return feeRows.length === 0;
    const fee = feeRows[0];
    return feeRows.length === 1
      && fee !== undefined
      && requireSafeInteger(fee, "component_ordinal") === 0
      && requireText(fee, "category") === "commission"
      && requireText(fee, "currency_code") === verified.defaultCurrency
      && requireText(fee, "cost_minor_text") === verified.feeMinor
      && requireSafeInteger(fee, "minor_unit_exponent") === verified.minorUnit;
  }

  async commitTradeReviews(command: PreparedTradeReviewBatch): Promise<TradeReviewCommitResult> {
    return this.withRegularStoreOperation(
      () => this.commitTradeReviewsWithinStoreOperation(command),
    );
  }

  private async commitTradeReviewsWithinStoreOperation(
    command: PreparedTradeReviewBatch,
  ): Promise<TradeReviewCommitResult> {
    this.assertOpen();
    await this.verifySchema();
    const verifiedReviews = verifyTradeReviewBatchForCommit(command);
    const subjectIds = new Set<string>();
    const submissionIds = new Set<string>();
    for (const review of verifiedReviews) {
      if (subjectIds.has(review.tradeSubjectId)) {
        throw new JournalTradeReviewError({
          code: "review_changed",
          message: "A trade-review batch cannot revise the same trade more than once.",
        });
      }
      if (submissionIds.has(review.submissionId)) {
        throw new JournalTradeReviewError({
          code: "submission_changed",
          message: "A trade-review batch cannot reuse one submission ID.",
        });
      }
      subjectIds.add(review.tradeSubjectId);
      submissionIds.add(review.submissionId);
    }

    const transactionResult = await this.database.transaction(async () => {
      const observedNowMs = this.runtime.nowMs();
      if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
        throw new Error("The journal clock is outside the supported review range.");
      }
      const workspaceRows = await this.database.query<SqlRow>(
        "SELECT id FROM workspaces WHERE id = ? LIMIT 1",
        [WORKSPACE_ID],
      );
      if (workspaceRows[0] === undefined) {
        throw new JournalTradeReviewError({
          code: "trade_changed",
          message: "Import or add an execution before saving a trade review.",
        });
      }

      const existingReviewIds = new Map<string, string>();
      for (const review of verifiedReviews) {
        const existingRows = await this.database.query<SqlRow>(
          `SELECT id, trade_subject_id, revision_sha256
             FROM trade_review_versions
            WHERE workspace_id = ? AND submission_id = ?
            LIMIT 1`,
          [WORKSPACE_ID, review.submissionId],
        );
        const existing = existingRows[0];
        if (existing !== undefined) {
          if (
            requireText(existing, "trade_subject_id") !== review.tradeSubjectId
            || requireText(existing, "revision_sha256") !== review.revision
          ) {
            throw new JournalTradeReviewError({
              code: "submission_changed",
              message: "This review submission was already saved with different values.",
            });
          }
          const existingReviewId = requireText(existing, "id");
          await this.assertReviewPlaybookDefinitionLink(
            existingReviewId,
            review.playbook?.definition ?? null,
          );
          existingReviewIds.set(review.submissionId, existingReviewId);
        }
      }
      if (existingReviewIds.size > 0 && existingReviewIds.size < verifiedReviews.length) {
        throw new JournalTradeReviewError({
          code: "submission_changed",
          message: "An atomic review batch cannot mix saved and unsaved submissions.",
        });
      }
      if (existingReviewIds.size === verifiedReviews.length) {
        return {
          outcome: "duplicate" as const,
          reviewIds: verifiedReviews.map((review) => {
            const id = existingReviewIds.get(review.submissionId);
            if (id === undefined) throw new Error("A duplicate review lost its version ID.");
            return id;
          }),
        };
      }

      const reviewIds: string[] = [];
      for (const review of verifiedReviews) {
        const activeSubjectRows = await this.database.query<SqlRow>(
          `SELECT projection.quote_currency_code
             FROM projection_active_state AS active
             JOIN trade_projections AS projection
               ON projection.workspace_id = active.workspace_id
              AND projection.rebuild_run_id = active.active_rebuild_run_id
            WHERE active.workspace_id = ?
              AND projection.trade_subject_id = ?
            LIMIT 1`,
          [WORKSPACE_ID, review.tradeSubjectId],
        );
        const activeSubject = activeSubjectRows[0];
        if (activeSubject === undefined) {
          throw new JournalTradeReviewError({
            code: "trade_changed",
            message: "This trade is no longer part of the current execution ledger.",
          });
        }
        if (
          review.initialRisk !== null
          && review.initialRisk.currency !== requireText(activeSubject, "quote_currency_code")
        ) {
          throw new JournalTradeReviewError({
            code: "trade_changed",
            message: "Initial risk must use the trade's exact P&L currency.",
          });
        }

        const headRows = await this.database.query<SqlRow>(
          `SELECT head.review_version_id, version.version_number, version.recorded_at_ms
             FROM trade_review_heads AS head
             JOIN trade_review_versions AS version
               ON version.id = head.review_version_id
              AND version.workspace_id = head.workspace_id
              AND version.trade_subject_id = head.trade_subject_id
            WHERE head.workspace_id = ? AND head.trade_subject_id = ?
            LIMIT 1`,
          [WORKSPACE_ID, review.tradeSubjectId],
        );
        const head = headRows[0];
        const previousReviewId = head === undefined
          ? null
          : requireText(head, "review_version_id");
        if (previousReviewId !== review.expectedPreviousReviewId) {
          throw new JournalTradeReviewError({
            code: "review_changed",
            message: "This trade review changed on another screen. Reload it before saving.",
          });
        }
        const previousVersion = head === undefined
          ? 0
          : requireSafeInteger(head, "version_number");
        const previousRecordedAtMs = head === undefined
          ? 0
          : requireSafeInteger(head, "recorded_at_ms");
        const recordedAtMs = Math.max(observedNowMs, previousRecordedAtMs);
        const reviewId = this.runtime.newId("trade-review");
        const playbookDefinition = await this.validateReviewPlaybookDefinition(
          review.playbook,
        );
        const playbook = await this.ensureReviewPlaybook(review.playbook, recordedAtMs);

        await this.database.run(
          `INSERT INTO trade_review_versions (
            id, workspace_id, trade_subject_id, version_number,
            supersedes_version_id, submission_id, revision_sha256, state,
            note_text, playbook_id, initial_risk_amount_text, risk_currency_code,
            planned_stop_price_text, result_r_metric_id, result_r_metric_version,
            percent_return_metric_id, percent_return_metric_version,
            recorded_at_ms, completed_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'result-r', ?,
                    'percent-return', ?, ?, ?)`,
          [
            reviewId,
            WORKSPACE_ID,
            review.tradeSubjectId,
            previousVersion + 1,
            previousReviewId,
            review.submissionId,
            review.revision,
            review.state,
            review.note,
            playbook?.id ?? null,
            review.initialRisk?.amount ?? null,
            review.initialRisk?.currency ?? null,
            review.plannedStop,
            review.resultRVersion,
            review.percentReturnVersion,
            recordedAtMs,
            review.state === "completed" ? recordedAtMs : null,
          ],
        );
        const assignments: readonly {
          readonly category: JournalReviewTermCategory;
          readonly values: readonly string[];
        }[] = [
          { category: "setup", values: review.setup === null ? [] : [review.setup] },
          { category: "mistake", values: review.mistakes },
          { category: "emotion", values: review.emotion === null ? [] : [review.emotion] },
          { category: "tag", values: review.tags },
        ];
        for (const assignment of assignments) {
          for (const [ordinal, value] of assignment.values.entries()) {
            const termId = await this.ensureReviewTerm(
              assignment.category,
              value,
              recordedAtMs,
            );
            await this.database.run(
              `INSERT INTO trade_review_term_assignments (
                review_version_id, workspace_id, trade_subject_id,
                term_id, category, ordinal
              ) VALUES (?, ?, ?, ?, ?, ?)`,
              [
                reviewId,
                WORKSPACE_ID,
                review.tradeSubjectId,
                termId,
                assignment.category,
                ordinal,
              ],
            );
          }
        }

        if (playbook !== null) {
          for (const [ordinal, rule] of playbook.rules.entries()) {
            await this.database.run(
              `INSERT INTO trade_review_rule_results (
                review_version_id, workspace_id, trade_subject_id,
                playbook_rule_id, outcome, rule_name_snapshot, ordinal
              ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [
                reviewId,
                WORKSPACE_ID,
                review.tradeSubjectId,
                rule.id,
                rule.outcome,
                rule.name,
                ordinal,
              ],
            );
          }
        }

        if (playbookDefinition !== null) {
          await this.database.run(
            `INSERT INTO trade_review_playbook_definition_links (
              review_version_id, workspace_id, trade_subject_id,
              playbook_id, definition_version_id, revision_sha256
            ) VALUES (?, ?, ?, ?, ?, ?)`,
            [
              reviewId,
              WORKSPACE_ID,
              review.tradeSubjectId,
              playbookDefinition.id,
              playbookDefinition.versionId,
              playbookDefinition.revision,
            ],
          );
        }

        if (previousReviewId === null) {
          await this.database.run(
            `INSERT INTO trade_review_heads (
              workspace_id, trade_subject_id, review_version_id, changed_at_ms
            ) VALUES (?, ?, ?, ?)`,
            [WORKSPACE_ID, review.tradeSubjectId, reviewId, recordedAtMs],
          );
        } else {
          const update = await this.database.run(
            `UPDATE trade_review_heads
                SET review_version_id = ?, changed_at_ms = ?
              WHERE workspace_id = ? AND trade_subject_id = ?
                AND review_version_id = ?`,
            [
              reviewId,
              recordedAtMs,
              WORKSPACE_ID,
              review.tradeSubjectId,
              previousReviewId,
            ],
          );
          if (update.changes !== 1) {
            throw new JournalTradeReviewError({
              code: "review_changed",
              message: "This trade review changed while it was being saved.",
            });
          }
        }
        reviewIds.push(reviewId);
      }
      return {
        outcome: "committed" as const,
        reviewIds,
      };
    });
    return { ...transactionResult, ledger: await this.loadWithinConnection() };
  }

  async commitDailyJournalEntry(
    command: PreparedDailyJournalEntry,
  ): Promise<DailyJournalCommitResult> {
    return this.withRegularStoreOperation(
      () => this.commitDailyJournalEntryWithinStoreOperation(command),
    );
  }

  private async commitDailyJournalEntryWithinStoreOperation(
    command: PreparedDailyJournalEntry,
  ): Promise<DailyJournalCommitResult> {
    this.assertOpen();
    await this.verifySchema();
    let entry: PreparedDailyJournalEntry;
    try {
      entry = verifyPreparedDailyJournalEntry(command);
    } catch (error) {
      throw new JournalDailyEntryError({
        code: "entry_changed",
        message: error instanceof Error ? error.message : "The daily reflection is invalid.",
      });
    }

    const transactionResult = await this.database.transaction(async () => {
      const observedNowMs = this.runtime.nowMs();
      if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
        throw new JournalDailyEntryError({
          code: "submission_changed",
          message: "The journal clock is outside the supported daily-reflection range.",
        });
      }
      const workspaceRows = await this.database.query<SqlRow>(
        "SELECT id FROM workspaces WHERE id = ? AND archived_at_ms IS NULL LIMIT 1",
        [WORKSPACE_ID],
      );
      if (workspaceRows[0] === undefined) {
        throw new JournalDailyEntryError({
          code: "workspace_changed",
          message: "Add or import an execution before saving a daily reflection.",
        });
      }

      const existingRows = await this.database.query<SqlRow>(
        `SELECT id, journal_date, revision_sha256
           FROM daily_journal_entry_versions
          WHERE workspace_id = ? AND submission_id = ?
          LIMIT 1`,
        [WORKSPACE_ID, entry.submissionId],
      );
      const existing = existingRows[0];
      if (existing !== undefined) {
        if (
          requireText(existing, "journal_date") !== entry.isoDate
          || requireText(existing, "revision_sha256") !== entry.revision
        ) {
          throw new JournalDailyEntryError({
            code: "submission_changed",
            message: "This daily-reflection submission was already saved with different values.",
          });
        }
        return {
          outcome: "duplicate" as const,
          entryVersionId: requireText(existing, "id"),
        };
      }

      const headRows = await this.database.query<SqlRow>(
        `SELECT head.entry_version_id, version.version_number,
                version.recorded_at_ms
           FROM daily_journal_entry_heads AS head
           JOIN daily_journal_entry_versions AS version
             ON version.id = head.entry_version_id
            AND version.workspace_id = head.workspace_id
            AND version.journal_date = head.journal_date
          WHERE head.workspace_id = ? AND head.journal_date = ?
          LIMIT 1`,
        [WORKSPACE_ID, entry.isoDate],
      );
      const head = headRows[0];
      const previousEntryId = head === undefined
        ? null
        : requireText(head, "entry_version_id");
      if (previousEntryId !== entry.expectedPreviousEntryId) {
        throw new JournalDailyEntryError({
          code: "entry_changed",
          message: "This daily reflection changed on another screen. Reload it before saving.",
        });
      }
      const previousVersion = head === undefined
        ? 0
        : requireSafeInteger(head, "version_number");
      const previousRecordedAtMs = head === undefined
        ? 0
        : requireSafeInteger(head, "recorded_at_ms");
      const recordedAtMs = Math.max(observedNowMs, previousRecordedAtMs);
      const entryVersionId = validateDailyJournalIdentifier(
        this.runtime.newId("daily-journal-entry"),
        "Generated daily-entry ID",
      );

      await this.database.run(
        `INSERT INTO daily_journal_entry_versions (
          id, workspace_id, journal_date, version_number,
          supersedes_version_id, submission_id, revision_sha256, state,
          title_text, note_text, process_score_pct, recorded_at_ms, completed_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entryVersionId,
          WORKSPACE_ID,
          entry.isoDate,
          previousVersion + 1,
          previousEntryId,
          entry.submissionId,
          entry.revision,
          entry.state,
          entry.title,
          entry.note,
          entry.processScorePct,
          recordedAtMs,
          entry.state === "completed" ? recordedAtMs : null,
        ],
      );

      const assignments: readonly {
        readonly category: "emotion" | "tag";
        readonly values: readonly string[];
      }[] = [
        { category: "emotion", values: entry.emotion === null ? [] : [entry.emotion] },
        { category: "tag", values: entry.tags },
      ];
      for (const assignment of assignments) {
        for (const [ordinal, value] of assignment.values.entries()) {
          const termId = await this.ensureReviewTerm(
            assignment.category,
            value,
            recordedAtMs,
          );
          await this.database.run(
            `INSERT INTO daily_journal_entry_term_assignments (
              entry_version_id, workspace_id, journal_date,
              term_id, category, ordinal
            ) VALUES (?, ?, ?, ?, ?, ?)`,
            [
              entryVersionId,
              WORKSPACE_ID,
              entry.isoDate,
              termId,
              assignment.category,
              ordinal,
            ],
          );
        }
      }

      if (previousEntryId === null) {
        await this.database.run(
          `INSERT INTO daily_journal_entry_heads (
            workspace_id, journal_date, entry_version_id, changed_at_ms
          ) VALUES (?, ?, ?, ?)`,
          [WORKSPACE_ID, entry.isoDate, entryVersionId, recordedAtMs],
        );
      } else {
        const update = await this.database.run(
          `UPDATE daily_journal_entry_heads
              SET entry_version_id = ?, changed_at_ms = ?
            WHERE workspace_id = ? AND journal_date = ?
              AND entry_version_id = ?`,
          [
            entryVersionId,
            recordedAtMs,
            WORKSPACE_ID,
            entry.isoDate,
            previousEntryId,
          ],
        );
        if (update.changes !== 1) {
          throw new JournalDailyEntryError({
            code: "entry_changed",
            message: "This daily reflection changed while it was being saved.",
          });
        }
      }
      return { outcome: "committed" as const, entryVersionId };
    });
    return { ...transactionResult, ledger: await this.loadWithinConnection() };
  }

  async loadUnacknowledgedManualExecutions(): Promise<readonly UnacknowledgedManualExecution[]> {
    return this.withRegularStoreOperation(
      () => this.loadUnacknowledgedManualExecutionsWithinStoreOperation(),
    );
  }

  private async loadUnacknowledgedManualExecutionsWithinStoreOperation(): Promise<
    readonly UnacknowledgedManualExecution[]
  > {
    this.assertOpen();
    await this.verifySchema();
    const rows = await this.database.query<SqlRow>(
      `SELECT submission.submission_id, submission.execution_id,
              instrument.symbol, version.side
         FROM manual_execution_submissions AS submission
         JOIN executions AS execution
           ON execution.id = submission.execution_id
          AND execution.workspace_id = submission.workspace_id
         JOIN instruments AS instrument ON instrument.id = execution.instrument_id
         JOIN execution_heads AS head ON head.execution_id = execution.id
         JOIN execution_versions AS version ON version.id = head.execution_version_id
        WHERE submission.workspace_id = ?
          AND submission.state = 'committed'
          AND submission.acknowledged_at_ms IS NULL
          AND version.is_void = 0
        ORDER BY submission.created_at_ms, submission.submission_id`,
      [WORKSPACE_ID],
    );
    return rows.map((row) => {
      const side = requireText(row, "side");
      if (side !== "buy" && side !== "sell") {
        throw new Error("SQLite returned an invalid manual execution side.");
      }
      return {
        submissionId: requireText(row, "submission_id"),
        executionId: requireText(row, "execution_id"),
        symbol: requireText(row, "symbol"),
        side: side === "buy" ? "BUY" : "SELL",
      };
    });
  }

  async acknowledgeManualExecution(submissionId: string): Promise<void> {
    return this.withRegularStoreOperation(
      () => this.acknowledgeManualExecutionWithinStoreOperation(submissionId),
    );
  }

  private async acknowledgeManualExecutionWithinStoreOperation(
    submissionId: string,
  ): Promise<void> {
    this.assertOpen();
    await this.verifySchema();
    const observedNowMs = this.runtime.nowMs();
    const result = await this.database.run(
      `UPDATE manual_execution_submissions
          SET acknowledged_at_ms = CASE
            WHEN committed_at_ms > ? THEN committed_at_ms
            ELSE ?
          END
        WHERE submission_id = ?
          AND workspace_id = ?
          AND state = 'committed'
          AND acknowledged_at_ms IS NULL`,
      [observedNowMs, observedNowMs, submissionId, WORKSPACE_ID],
    );
    if (result.changes === 0) {
      const rows = await this.database.query<SqlRow>(
        `SELECT acknowledged_at_ms
           FROM manual_execution_submissions
          WHERE submission_id = ? AND workspace_id = ? AND state = 'committed'`,
        [submissionId, WORKSPACE_ID],
      );
      if (rows[0] === undefined || rows[0].acknowledged_at_ms === null) {
        throw new Error("The manual execution confirmation is missing.");
      }
    }
  }

  async rollbackImport(receiptId: string, reason: string): Promise<ImportRollbackResult> {
    return this.withRegularStoreOperation(
      () => this.rollbackImportWithinStoreOperation(receiptId, reason),
    );
  }

  private async rollbackImportWithinStoreOperation(
    receiptId: string,
    reason: string,
  ): Promise<ImportRollbackResult> {
    this.assertOpen();
    await this.verifySchema();

    const outcome = await this.database.transaction(async () => {
      // receiptId alone is the terminal operation identity: resolve existence
      // and terminal state before reading the clock, generating IDs, or
      // validating the proposed reason. Exactly one row must exist; rollback
      // state is a coherent all-null active tuple or all-non-null terminal
      // tuple, never a single trusted column.
      const receiptRows = await this.database.query<SqlRow>(
        `SELECT receipt.id, receipt.recorded_at_ms,
                rollback.id AS rollback_id,
                CAST(rollback.recorded_at_ms AS TEXT) AS rollback_at_ms_text,
                rollback.reason AS rollback_reason
           FROM import_receipts AS receipt
           LEFT JOIN import_rollbacks AS rollback ON rollback.import_receipt_id = receipt.id
          WHERE receipt.id = ? AND receipt.outcome = 'committed'`,
        [receiptId],
      );
      if (receiptRows.length !== 1) {
        if (receiptRows.length === 0) {
          throw new JournalImportRollbackError({
            code: "receipt_not_found",
            message: "The import receipt is missing.",
          });
        }
        throw new Error("Import rollback proof returned duplicate receipt rows.");
      }
      const receiptRow = receiptRows[0] as SqlRow;
      if (requireText(receiptRow, "id") !== receiptId) {
        throw new Error("Import rollback proof returned a different receipt.");
      }
      const rollbackId = requireNullableText(receiptRow, "rollback_id");
      const rollbackMs = requireNullableText(receiptRow, "rollback_at_ms_text");
      const rollbackReason = requireNullableText(receiptRow, "rollback_reason");
      const terminalParts = [rollbackId, rollbackMs, rollbackReason].filter(
        (part) => part !== null,
      ).length;
      if (terminalParts !== 0 && terminalParts !== 3) {
        throw new Error("Import rollback proof returned an incoherent rollback tuple.");
      }
      if (terminalParts === 3) {
        // Terminal replay: zero clock, ID, projection, or write effects, and
        // the first stored reason is never compared, replaced, or appended —
        // even when the replay reason differs or is otherwise invalid. A
        // terminal receipt with an exclusively owned execution still active
        // is never terminal proof.
        if (!(await this.rollbackTerminalCoverageHolds(receiptId, {
          rollbackId: rollbackId as string,
          rollbackAtMs: rollbackMs as string,
          rollbackReason: rollbackReason as string,
        }))) {
          throw new Error("Import rollback terminal proof failed exact coverage.");
        }
        return "already-rolled-back" as const;
      }
      const normalizedReason = reason.trim();
      if (normalizedReason.length < 3 || normalizedReason.length > 500) {
        throw new JournalImportRollbackError({
          code: "invalid_reason",
          message: "Rollback reason must contain 3-500 characters.",
        });
      }
      let nowMs = this.runtime.nowMs();
      nowMs = Math.max(nowMs, requireSafeInteger(receiptRow, "recorded_at_ms"));
      // Two disjoint query shapes must agree on the complete exact linked set,
      // every redundant identity, the current payload, and coverage class.
      // Returned bridge rows classify work, but never directly author a write.
      const rollbackFacts = await this.readAndBindRollbackExecutionFacts(receiptId);
      let revertedExecutionCount = 0;
      for (const fact of rollbackFacts) {
        if (fact.isVoid === 1 || fact.hasOtherActiveReceipt === 1) continue;
        const versionId = this.runtime.newId("execution-version");
        const voidHash = sha256Hex(canonicalJson({
          previous: fact.versionSha256,
          rollbackReceiptId: receiptId,
          void: true,
        }));
        const inserted = await this.database.run(
          `INSERT INTO execution_versions (
            id, execution_id, workspace_id, version_number, side, position_effect,
            quantity_text, price_text, quote_currency_code, executed_at_us,
            is_void, edit_reason, version_sha256, recorded_at_ms
          )
          SELECT ?, current.execution_id, current.workspace_id,
                 current.version_number + 1, current.side, current.position_effect,
                 current.quantity_text, current.price_text,
                 current.quote_currency_code, current.executed_at_us,
                 1, ?, ?, ?
            FROM execution_versions AS current
            JOIN execution_heads AS head
              ON head.execution_id = current.execution_id
             AND head.execution_version_id = current.id
           WHERE current.id = ?
             AND current.execution_id = ?
             AND current.workspace_id = ?
             AND current.version_number = ?
             AND current.side = ?
             AND current.position_effect = ?
             AND current.quantity_text = ?
             AND current.price_text = ?
             AND current.quote_currency_code = ?
             AND CAST(current.executed_at_us AS TEXT) = ?
             AND current.version_sha256 = ?
             AND current.is_void = 0
             AND head.execution_id = ?
             AND head.execution_version_id = ?
             AND EXISTS (
               SELECT 1
                 FROM import_receipts AS target
                 JOIN import_execution_occurrences AS linked
                   ON linked.import_batch_id = target.batch_id
                WHERE target.id = ?
                  AND target.outcome = 'committed'
                  AND target.batch_id = ?
                  AND linked.import_batch_id = ?
                  AND linked.execution_id = ?
                  AND linked.execution_id = current.execution_id
             )
             AND NOT EXISTS (
               SELECT 1
                 FROM import_execution_occurrences AS covering_link
                 JOIN import_receipts AS covering_receipt
                   ON covering_receipt.batch_id = covering_link.import_batch_id
                 LEFT JOIN import_rollbacks AS covering_rollback
                   ON covering_rollback.import_receipt_id = covering_receipt.id
                WHERE covering_link.execution_id = current.execution_id
                  AND covering_receipt.id <> ?
                  AND covering_receipt.outcome = 'committed'
                  AND covering_rollback.id IS NULL
             )`,
          [
            versionId,
            normalizedReason,
            voidHash,
            nowMs,
            fact.currentVersionId,
            fact.currentExecutionId,
            WORKSPACE_ID,
            fact.versionNumber,
            fact.side,
            fact.positionEffect,
            fact.quantityText,
            fact.priceText,
            fact.quoteCurrencyCode,
            fact.executedAtUs,
            fact.versionSha256,
            fact.headExecutionId,
            fact.headVersionId,
            receiptId,
            fact.receiptBatchId,
            fact.occurrenceBatchId,
            fact.occurrenceExecutionId,
            receiptId,
          ],
        );
        if (inserted.changes !== 1) {
          throw new Error("Import rollback conditional void insertion lost exact ownership.");
        }
        const updated = await this.database.run(
          `UPDATE execution_heads
              SET execution_version_id = ?, changed_at_ms = ?
            WHERE execution_id = ?
              AND workspace_id = ?
              AND execution_version_id = ?
              AND EXISTS (
                SELECT 1
                  FROM import_receipts AS target
                  JOIN import_execution_occurrences AS linked
                    ON linked.import_batch_id = target.batch_id
                 WHERE target.id = ?
                   AND target.outcome = 'committed'
                   AND target.batch_id = ?
                   AND linked.import_batch_id = ?
                   AND linked.execution_id = ?
              )
              AND NOT EXISTS (
                SELECT 1
                  FROM import_execution_occurrences AS covering_link
                  JOIN import_receipts AS covering_receipt
                    ON covering_receipt.batch_id = covering_link.import_batch_id
                  LEFT JOIN import_rollbacks AS covering_rollback
                    ON covering_rollback.import_receipt_id = covering_receipt.id
                 WHERE covering_link.execution_id = execution_heads.execution_id
                   AND covering_receipt.id <> ?
                   AND covering_receipt.outcome = 'committed'
                   AND covering_rollback.id IS NULL
              )`,
          [
            versionId,
            nowMs,
            fact.executionId,
            WORKSPACE_ID,
            fact.currentVersionId,
            receiptId,
            fact.receiptBatchId,
            fact.occurrenceBatchId,
            fact.occurrenceExecutionId,
            receiptId,
          ],
        );
        if (updated.changes !== 1) {
          throw new Error("Import rollback conditional head update lost exact ownership.");
        }
        revertedExecutionCount += 1;
      }

      const loaded = await this.loadActiveExecutions();
      const projection = normalizeTrades(loaded.executions);
      const projectionHash = await this.persistProjection(
        projection,
        loaded.versionIdByExecutionId,
        "rollback",
        nowMs,
      );
      const rollbackRecordId = this.runtime.newId("import-rollback");
      const rollbackInserted = await this.database.run(
        `INSERT INTO import_rollbacks (
          id, import_receipt_id, reason, reverted_execution_count, result_sha256, recorded_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          rollbackRecordId,
          receiptId,
          normalizedReason,
          revertedExecutionCount,
          projectionHash,
          nowMs,
        ],
      );
      if (rollbackInserted.changes !== 1) {
        throw new Error("Import rollback audit insertion did not affect exactly one row.");
      }
      // Post-write, pre-commit: the stored audit count equals the
      // independently derived exclusive-active set, and every exact-receipt
      // execution is now void or still covered by another active committed
      // receipt. Any mismatch rolls the transaction back.
      const auditRows = await this.database.query<SqlRow>(
        `SELECT reverted_execution_count FROM import_rollbacks
          WHERE import_receipt_id = ?`,
        [receiptId],
      );
      if (
        auditRows.length !== 1
        || requireSafeInteger(auditRows[0] as SqlRow, "reverted_execution_count")
          !== rollbackFacts.filter(
            (fact) => fact.isVoid === 0 && fact.hasOtherActiveReceipt === 0,
          ).length
      ) {
        throw new Error("Import rollback audit count does not match the exact reverted set.");
      }
      if (!(await this.rollbackTerminalCoverageHolds(receiptId, {
        rollbackId: rollbackRecordId,
        rollbackAtMs: String(nowMs),
        rollbackReason: normalizedReason,
      }))) {
        throw new Error("Import rollback failed its exact terminal coverage proof.");
      }
      return "rolled-back" as const;
    });
    const ledger = await this.loadWithinConnection();
    // Both outcomes are terminal: the result ledger must contain exactly one
    // requested receipt and it must be rolled back. Anything else is an
    // unknown outcome, never a false success.
    const receiptMatches = ledger.imports.filter((receipt) => receipt.id === receiptId);
    if (
      receiptMatches.length !== 1
      || receiptMatches[0]?.rolledBackAtUs === null
      || receiptMatches[0]?.rolledBackAtUs === undefined
    ) {
      throw new Error("Import rollback result ledger is incoherent with the requested receipt.");
    }
    return Object.freeze({
      outcome,
      receiptId,
      ledger,
    });
  }

  /**
   * Read the complete linked execution set twice through deliberately
   * different SQL/alias shapes. Query results are only evidence after both
   * independently derived, fully bound row sets agree exactly.
   */
  private async readAndBindRollbackExecutionFacts(
    receiptId: string,
  ): Promise<readonly RollbackExecutionFact[]> {
    const primaryRows = await this.database.query<SqlRow>(
      `SELECT /* rollback-coverage */ DISTINCT
              target.id AS receipt_id,
              target.batch_id AS receipt_batch_id,
              occurrence.import_batch_id AS occurrence_batch_id,
              occurrence.execution_id AS occurrence_execution_id,
              execution.id AS execution_id,
              head.execution_id AS head_execution_id,
              head.execution_version_id AS head_version_id,
              current.execution_id AS current_execution_id,
              current.id AS current_version_id,
              current.version_number, current.side, current.position_effect,
              current.quantity_text, current.price_text, current.quote_currency_code,
              CAST(current.executed_at_us AS TEXT) AS executed_at_us_text,
              current.version_sha256, current.is_void,
              CASE WHEN EXISTS (
                SELECT 1
                  FROM import_execution_occurrences AS covering_occurrence
                  JOIN import_receipts AS covering_receipt
                    ON covering_receipt.batch_id = covering_occurrence.import_batch_id
                  LEFT JOIN import_rollbacks AS covering_rollback
                    ON covering_rollback.import_receipt_id = covering_receipt.id
                 WHERE covering_occurrence.execution_id = execution.id
                   AND covering_receipt.id <> target.id
                   AND covering_receipt.outcome = 'committed'
                   AND covering_rollback.id IS NULL
              ) THEN 1 ELSE 0 END AS has_other_active_receipt
         FROM import_receipts AS target
         JOIN import_execution_occurrences AS occurrence
           ON occurrence.import_batch_id = target.batch_id
         JOIN executions AS execution ON execution.id = occurrence.execution_id
         JOIN execution_heads AS head ON head.execution_id = execution.id
         JOIN execution_versions AS current ON current.id = head.execution_version_id
        WHERE target.id = ? AND target.outcome = 'committed'
        ORDER BY execution.id`,
      [receiptId],
    );
    const independentRows = await this.database.query<SqlRow>(
      `SELECT /* exact-terminal-heads */ DISTINCT
              owner.id AS owner_id,
              owner.batch_id AS owner_batch,
              link.import_batch_id AS linked_batch,
              link.execution_id AS linked_execution,
              pointer.execution_id AS pointer_execution,
              pointer.execution_version_id AS pointer_version,
              version.execution_id AS version_execution,
              version.id AS version_id,
              version.version_number AS payload_version,
              version.side AS payload_side,
              version.position_effect AS payload_position_effect,
              version.quantity_text AS payload_quantity,
              version.price_text AS payload_price,
              version.quote_currency_code AS payload_currency,
              CAST(version.executed_at_us AS TEXT) AS payload_executed_at,
              version.version_sha256 AS payload_sha256,
              version.is_void AS payload_is_void,
              CASE WHEN EXISTS (
                SELECT 1
                  FROM import_receipts AS other_owner
                  JOIN import_execution_occurrences AS other_link
                    ON other_link.import_batch_id = other_owner.batch_id
                  LEFT JOIN import_rollbacks AS other_rollback
                    ON other_rollback.import_receipt_id = other_owner.id
                 WHERE other_link.execution_id = link.execution_id
                   AND other_owner.id <> owner.id
                   AND other_owner.outcome = 'committed'
                   AND other_rollback.import_receipt_id IS NULL
              ) THEN 1 ELSE 0 END AS overlapping_active_receipt
         FROM import_execution_occurrences AS link
         JOIN import_receipts AS owner ON owner.batch_id = link.import_batch_id
         JOIN execution_heads AS pointer ON pointer.execution_id = link.execution_id
         JOIN execution_versions AS version
           ON version.id = pointer.execution_version_id
          AND version.execution_id = pointer.execution_id
        WHERE owner.id = ? AND owner.outcome = 'committed'
        ORDER BY pointer.execution_id`,
      [receiptId],
    );

    const validate = (facts: readonly RollbackExecutionFact[]): readonly RollbackExecutionFact[] => {
      const sorted = [...facts].sort((left, right) => stableCompare(
        left.executionId,
        right.executionId,
      ));
      for (let index = 0; index < sorted.length; index += 1) {
        const fact = sorted[index] as RollbackExecutionFact;
        if (
          fact.receiptId !== receiptId
          || fact.receiptBatchId !== fact.occurrenceBatchId
          || fact.occurrenceExecutionId !== fact.executionId
          || fact.headExecutionId !== fact.executionId
          || fact.currentExecutionId !== fact.executionId
          || fact.headVersionId !== fact.currentVersionId
          || (fact.isVoid !== 0 && fact.isVoid !== 1)
          || (fact.hasOtherActiveReceipt !== 0 && fact.hasOtherActiveReceipt !== 1)
        ) {
          throw new Error("Import rollback execution facts crossed an exact binder.");
        }
        if (index > 0 && sorted[index - 1]?.executionId === fact.executionId) {
          throw new Error("Import rollback execution facts returned a duplicate execution.");
        }
      }
      return sorted;
    };
    const primary = validate(primaryRows.map((row) => ({
      receiptId: requireText(row, "receipt_id"),
      receiptBatchId: requireText(row, "receipt_batch_id"),
      occurrenceBatchId: requireText(row, "occurrence_batch_id"),
      occurrenceExecutionId: requireText(row, "occurrence_execution_id"),
      executionId: requireText(row, "execution_id"),
      headExecutionId: requireText(row, "head_execution_id"),
      headVersionId: requireText(row, "head_version_id"),
      currentExecutionId: requireText(row, "current_execution_id"),
      currentVersionId: requireText(row, "current_version_id"),
      versionNumber: requireSafeInteger(row, "version_number"),
      side: requireText(row, "side"),
      positionEffect: requireText(row, "position_effect"),
      quantityText: requireText(row, "quantity_text"),
      priceText: requireText(row, "price_text"),
      quoteCurrencyCode: requireText(row, "quote_currency_code"),
      executedAtUs: requireText(row, "executed_at_us_text"),
      versionSha256: requireText(row, "version_sha256"),
      isVoid: requireSafeInteger(row, "is_void"),
      hasOtherActiveReceipt: requireSafeInteger(row, "has_other_active_receipt"),
    })));
    const independent = validate(independentRows.map((row) => {
      const executionId = requireText(row, "linked_execution");
      return {
        receiptId: requireText(row, "owner_id"),
        receiptBatchId: requireText(row, "owner_batch"),
        occurrenceBatchId: requireText(row, "linked_batch"),
        occurrenceExecutionId: executionId,
        executionId,
        headExecutionId: requireText(row, "pointer_execution"),
        headVersionId: requireText(row, "pointer_version"),
        currentExecutionId: requireText(row, "version_execution"),
        currentVersionId: requireText(row, "version_id"),
        versionNumber: requireSafeInteger(row, "payload_version"),
        side: requireText(row, "payload_side"),
        positionEffect: requireText(row, "payload_position_effect"),
        quantityText: requireText(row, "payload_quantity"),
        priceText: requireText(row, "payload_price"),
        quoteCurrencyCode: requireText(row, "payload_currency"),
        executedAtUs: requireText(row, "payload_executed_at"),
        versionSha256: requireText(row, "payload_sha256"),
        isVoid: requireSafeInteger(row, "payload_is_void"),
        hasOtherActiveReceipt: requireSafeInteger(row, "overlapping_active_receipt"),
      };
    }));
    if (canonicalJson(primary) !== canonicalJson(independent)) {
      throw new Error("Import rollback execution facts failed independent exact rebinding.");
    }
    // Paired result sets can still omit the same execution. Bind their
    // cardinality to the exact committed receipt/batch in SQLite through a
    // logically inert write, so returned-row and aggregate-result faults
    // cannot manufacture a complete set. The receipt must exist in this
    // workspace even when the reported set is empty, and the statement must
    // affect exactly that one workspace row. SqlDatabase transaction execution
    // and its run-result cardinality are the trusted internal adapter boundary;
    // a driver that coherently lies about both requires a broader store design.
    const cardinalityBound = await this.database.run(
      `UPDATE workspaces /* rollback-cardinality-sentinel */
          SET updated_at_ms = updated_at_ms
        WHERE id = ?
          AND EXISTS (
            SELECT 1
              FROM import_receipts AS exact_receipt
              JOIN import_batches AS exact_batch
                ON exact_batch.id = exact_receipt.batch_id
             WHERE exact_receipt.id = ?
               AND exact_receipt.outcome = 'committed'
               AND exact_batch.workspace_id = ?
               AND exact_batch.workspace_id = workspaces.id
               AND (
                 SELECT COUNT(DISTINCT exact_link.execution_id)
                   FROM import_execution_occurrences AS exact_link
                  WHERE exact_link.import_batch_id = exact_batch.id
                    AND exact_link.workspace_id = exact_batch.workspace_id
               ) = ?
          )`,
      [WORKSPACE_ID, receiptId, WORKSPACE_ID, primary.length],
    );
    if (cardinalityBound.changes !== 1) {
      throw new Error("Import rollback execution facts failed database-side cardinality binding.");
    }
    // The two bridge reads agreeing is necessary but not authoritative: a
    // coordinated result fault could make both tell the same lie. Ground each
    // canonical fact in SQLite itself. This self-assignment is logically inert,
    // while changes===1 proves the exact receipt/link/head/current payload and
    // the reported positive or negative coverage class against stored state.
    for (const fact of primary) {
      const bound = await this.database.run(
        `UPDATE workspaces
            SET updated_at_ms = updated_at_ms
          WHERE id = ?
            AND EXISTS (
              SELECT 1
                FROM import_receipts AS exact_receipt
                JOIN import_execution_occurrences AS exact_link
                  ON exact_link.import_batch_id = exact_receipt.batch_id
                JOIN executions AS exact_execution
                  ON exact_execution.id = exact_link.execution_id
                JOIN execution_heads AS exact_head
                  ON exact_head.execution_id = exact_execution.id
                JOIN execution_versions AS exact_current
                  ON exact_current.id = exact_head.execution_version_id
                 AND exact_current.execution_id = exact_head.execution_id
               WHERE exact_receipt.id = ?
                 AND exact_receipt.outcome = 'committed'
                 AND exact_receipt.batch_id = ?
                 AND exact_link.import_batch_id = ?
                 AND exact_link.execution_id = ?
                 AND exact_execution.id = ?
                 AND exact_execution.workspace_id = workspaces.id
                 AND exact_head.execution_id = ?
                 AND exact_head.workspace_id = workspaces.id
                 AND exact_head.execution_version_id = ?
                 AND exact_current.execution_id = ?
                 AND exact_current.workspace_id = workspaces.id
                 AND exact_current.id = ?
                 AND exact_current.version_number = ?
                 AND exact_current.side = ?
                 AND exact_current.position_effect = ?
                 AND exact_current.quantity_text = ?
                 AND exact_current.price_text = ?
                 AND exact_current.quote_currency_code = ?
                 AND CAST(exact_current.executed_at_us AS TEXT) = ?
                 AND exact_current.version_sha256 = ?
                 AND exact_current.is_void = ?
                 AND (
                   (? = 1 AND EXISTS (
                     SELECT 1
                       FROM import_receipts AS covering_receipt
                       JOIN import_execution_occurrences AS covering_link
                         ON covering_link.import_batch_id = covering_receipt.batch_id
                       LEFT JOIN import_rollbacks AS covering_rollback
                         ON covering_rollback.import_receipt_id = covering_receipt.id
                      WHERE covering_link.execution_id = exact_execution.id
                        AND covering_receipt.id <> exact_receipt.id
                        AND covering_receipt.outcome = 'committed'
                        AND covering_rollback.id IS NULL
                   ))
                   OR
                   (? = 0 AND NOT EXISTS (
                     SELECT 1
                       FROM import_receipts AS covering_receipt
                       JOIN import_execution_occurrences AS covering_link
                         ON covering_link.import_batch_id = covering_receipt.batch_id
                       LEFT JOIN import_rollbacks AS covering_rollback
                         ON covering_rollback.import_receipt_id = covering_receipt.id
                      WHERE covering_link.execution_id = exact_execution.id
                        AND covering_receipt.id <> exact_receipt.id
                        AND covering_receipt.outcome = 'committed'
                        AND covering_rollback.id IS NULL
                   ))
                 )
            )`,
        [
          WORKSPACE_ID,
          receiptId,
          fact.receiptBatchId,
          fact.occurrenceBatchId,
          fact.occurrenceExecutionId,
          fact.executionId,
          fact.headExecutionId,
          fact.headVersionId,
          fact.currentExecutionId,
          fact.currentVersionId,
          fact.versionNumber,
          fact.side,
          fact.positionEffect,
          fact.quantityText,
          fact.priceText,
          fact.quoteCurrencyCode,
          fact.executedAtUs,
          fact.versionSha256,
          fact.isVoid,
          fact.hasOtherActiveReceipt,
          fact.hasOtherActiveReceipt,
        ],
      );
      if (bound.changes !== 1) {
        throw new Error("Import rollback execution facts failed database-side exact binding.");
      }
    }
    return primary;
  }

  /**
   * Terminal proof is a fresh dual read plus a third database-side predicate.
   * For every exact linked execution, current.is_void is true exactly when no
   * other active committed receipt covers that execution.
   */
  private async rollbackTerminalCoverageHolds(
    receiptId: string,
    terminal: {
      readonly rollbackId: string;
      readonly rollbackAtMs: string;
      readonly rollbackReason: string;
    },
  ): Promise<boolean> {
    // Query results may present a coherent terminal tuple that does not exist.
    // Ground that tuple first through the trusted SqlDatabase write boundary:
    // exactly one committed receipt in this workspace must own exactly one
    // rollback row with the supplied immutable ID, time, and first reason.
    const terminalTupleBound = await this.database.run(
      `UPDATE workspaces /* rollback-terminal-tuple-sentinel */
          SET updated_at_ms = updated_at_ms
        WHERE id = ?
          AND (
            SELECT COUNT(*)
              FROM import_receipts AS exact_receipt
              JOIN import_batches AS exact_batch
                ON exact_batch.id = exact_receipt.batch_id
              JOIN import_rollbacks AS exact_rollback
                ON exact_rollback.import_receipt_id = exact_receipt.id
             WHERE exact_receipt.id = ?
               AND exact_receipt.outcome = 'committed'
               AND exact_batch.workspace_id = ?
               AND exact_batch.workspace_id = workspaces.id
               AND exact_rollback.id = ?
               AND CAST(exact_rollback.recorded_at_ms AS TEXT) = ?
               AND exact_rollback.reason = ?
          ) = 1`,
      [
        WORKSPACE_ID,
        receiptId,
        WORKSPACE_ID,
        terminal.rollbackId,
        terminal.rollbackAtMs,
        terminal.rollbackReason,
      ],
    );
    if (terminalTupleBound.changes !== 1) return false;
    let facts: readonly RollbackExecutionFact[];
    try {
      facts = await this.readAndBindRollbackExecutionFacts(receiptId);
    } catch (error) {
      if (
        error instanceof Error
        && error.message.startsWith("Import rollback execution facts")
      ) {
        return false;
      }
      throw error;
    }
    const summaryRows = await this.database.query<SqlRow>(
      `SELECT /* exact-terminal-predicate */
              (
                SELECT COUNT(*)
                  FROM import_receipts AS terminal_receipt
                  JOIN import_rollbacks AS terminal_rollback
                    ON terminal_rollback.import_receipt_id = terminal_receipt.id
                 WHERE terminal_receipt.id = ?
                   AND terminal_receipt.outcome = 'committed'
                   AND terminal_rollback.id = ?
                   AND CAST(terminal_rollback.recorded_at_ms AS TEXT) = ?
                   AND terminal_rollback.reason = ?
              ) AS terminal_count,
              (
                SELECT COUNT(DISTINCT linked.execution_id)
                  FROM import_receipts AS exact_receipt
                  JOIN import_execution_occurrences AS linked
                    ON linked.import_batch_id = exact_receipt.batch_id
                 WHERE exact_receipt.id = ?
                   AND exact_receipt.outcome = 'committed'
              ) AS linked_count,
              (
                SELECT COUNT(DISTINCT linked.execution_id)
                  FROM import_receipts AS exact_receipt
                  JOIN import_execution_occurrences AS linked
                    ON linked.import_batch_id = exact_receipt.batch_id
                 WHERE exact_receipt.id = ?
                   AND exact_receipt.outcome = 'committed'
                   AND NOT EXISTS (
                     SELECT 1
                       FROM execution_heads AS exact_head
                       JOIN execution_versions AS exact_current
                         ON exact_current.id = exact_head.execution_version_id
                        AND exact_current.execution_id = exact_head.execution_id
                      WHERE exact_head.execution_id = linked.execution_id
                        AND exact_current.is_void = CASE WHEN EXISTS (
                          SELECT 1
                            FROM import_receipts AS other_receipt
                            JOIN import_execution_occurrences AS other_link
                              ON other_link.import_batch_id = other_receipt.batch_id
                            LEFT JOIN import_rollbacks AS other_rollback
                              ON other_rollback.import_receipt_id = other_receipt.id
                           WHERE other_link.execution_id = linked.execution_id
                             AND other_receipt.id <> exact_receipt.id
                             AND other_receipt.outcome = 'committed'
                             AND other_rollback.id IS NULL
                        ) THEN 0 ELSE 1 END
                   )
              ) AS violation_count`,
      [
        receiptId,
        terminal.rollbackId,
        terminal.rollbackAtMs,
        terminal.rollbackReason,
        receiptId,
        receiptId,
      ],
    );
    if (summaryRows.length !== 1 || facts.length === 0) return false;
    const summary = summaryRows[0] as SqlRow;
    return requireSafeInteger(summary, "terminal_count") === 1
      && requireSafeInteger(summary, "linked_count") === facts.length
      && requireSafeInteger(summary, "violation_count") === 0
      && facts.every((fact) => (
        fact.isVoid === (fact.hasOtherActiveReceipt === 1 ? 0 : 1)
      ));
  }

  async loadImportRollbackEvidence(
    receiptId: string,
  ): Promise<JournalImportRollbackEvidence | null> {
    return this.withRegularStoreOperation(async () => {
      this.assertOpen();
      await this.verifySchema();
      return this.database.transaction(async () => {
        const rows = await this.database.query<SqlRow>(
          `SELECT receipt.id, batch.account_id, account.name AS account_name,
                  batch.source_name,
                  CAST(receipt.recorded_at_ms AS TEXT) AS recorded_at_ms_text,
                  receipt.source_row_count, receipt.accepted_row_count,
                  receipt.rejected_row_count, receipt.skipped_row_count,
                  receipt.warning_count, receipt.execution_version_count,
                  rollback.id AS rollback_id,
                  CAST(rollback.recorded_at_ms AS TEXT) AS rollback_at_ms_text,
                  rollback.reason AS rollback_reason
             FROM import_receipts AS receipt
             JOIN import_batches AS batch ON batch.id = receipt.batch_id
             JOIN accounts AS account ON account.id = batch.account_id
             LEFT JOIN import_rollbacks AS rollback ON rollback.import_receipt_id = receipt.id
            WHERE receipt.id = ? AND receipt.outcome = 'committed'
            LIMIT 1`,
          [receiptId],
        );
        if (rows.length !== 1) return null;
        const row = rows[0] as SqlRow;
        const rollbackId = requireNullableText(row, "rollback_id");
        const rollbackMs = requireNullableText(row, "rollback_at_ms_text");
        const rollbackReason = requireNullableText(row, "rollback_reason");
        const terminalParts = [rollbackId, rollbackMs, rollbackReason].filter(
          (part) => part !== null,
        ).length;
        if (terminalParts !== 0 && terminalParts !== 3) return null;
        const rolledBack = terminalParts === 3;
        const receipt: JournalImportReceipt = {
          id: requireText(row, "id"),
          accountId: requireText(row, "account_id"),
          accountName: requireText(row, "account_name"),
          sourceName: requireText(row, "source_name"),
          importedAtUs: `${requireText(row, "recorded_at_ms_text")}000`,
          sourceRows: requireSafeInteger(row, "source_row_count"),
          acceptedRows: requireSafeInteger(row, "accepted_row_count"),
          rejectedRows: requireSafeInteger(row, "rejected_row_count"),
          skippedRows: requireSafeInteger(row, "skipped_row_count"),
          warningCount: requireSafeInteger(row, "warning_count"),
          executionCount: requireSafeInteger(row, "execution_version_count"),
          rolledBackAtUs: rollbackMs === null ? null : `${rollbackMs}000`,
        };
        const ledger = await this.loadWithinConnection();
        const projected = ledger.imports.filter(
          (candidate) => candidate.id === receiptId,
        );
        if (
          projected.length !== 1
          || canonicalJson(projected[0]) !== canonicalJson(receipt)
        ) {
          return null;
        }
        if (rolledBack && !(await this.rollbackTerminalCoverageHolds(receiptId, {
          rollbackId: rollbackId as string,
          rollbackAtMs: rollbackMs as string,
          rollbackReason: rollbackReason as string,
        }))) {
          return null;
        }
        return Object.freeze({
          state: rolledBack ? "rolled-back" as const : "active" as const,
          receiptId,
          reason: rolledBack ? rollbackReason : null,
          ledger,
        });
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.closePromise !== null) return this.closePromise;
    this.closeRequested = true;
    const closePromise = this.enqueueStoreOperation(async () => {
      await this.database.close();
      this.closed = true;
    });
    this.closePromise = closePromise;
    try {
      await closePromise;
    } catch (error) {
      this.closeRequested = false;
      this.closePromise = null;
      throw error;
    }
  }

  private async recordImportOccurrence(input: {
    readonly batchId: string;
    readonly sourceRowId: string;
    readonly accountId: string;
    readonly executionId: string;
    readonly executionVersionId: string;
    readonly occurrenceKind: "created" | "restored" | "duplicate";
    readonly nowMs: number;
  }): Promise<void> {
    await this.database.run(
      `INSERT INTO import_execution_occurrences (
        id, import_batch_id, import_source_row_id, workspace_id, account_id,
        execution_id, execution_version_id, occurrence_kind, recorded_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        this.runtime.newId("import-occurrence"),
        input.batchId,
        input.sourceRowId,
        WORKSPACE_ID,
        input.accountId,
        input.executionId,
        input.executionVersionId,
        input.occurrenceKind,
        input.nowMs,
      ],
    );
  }

  private async nextExecutionSequenceStart(): Promise<number> {
    const rows = await this.database.query<SqlRow>(
      "SELECT COALESCE(MAX(ledger_sequence), 0) AS max_sequence FROM executions",
    );
    const maximum = rows[0] === undefined ? 0 : requireSafeInteger(rows[0], "max_sequence");
    if (maximum >= Number.MAX_SAFE_INTEGER) {
      throw new Error("The journal exhausted its stable execution ordering range.");
    }
    return maximum + 1;
  }

  private async ensureReviewTerm(
    category: JournalReviewTermCategory,
    name: string,
    nowMs: number,
  ): Promise<string> {
    const normalizedName = normalizedReviewName(name);
    const rows = await this.database.query<SqlRow>(
      `SELECT id, name
         FROM review_terms
        WHERE workspace_id = ? AND category = ? AND normalized_name = ?
        LIMIT 1`,
      [WORKSPACE_ID, category, normalizedName],
    );
    if (rows[0] !== undefined) return requireText(rows[0], "id");
    const id = this.runtime.newId("review-term");
    await this.database.run(
      `INSERT INTO review_terms (
        id, workspace_id, category, name, normalized_name, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, WORKSPACE_ID, category, name, normalizedName, nowMs],
    );
    return id;
  }

  private async ensureReviewPlaybook(
    playbook: PreparedTradeReview["playbook"],
    nowMs: number,
  ): Promise<{
    readonly id: string;
    readonly rules: readonly {
      readonly id: string;
      readonly name: string;
      readonly outcome: JournalReviewRuleOutcome;
    }[];
  } | null> {
    if (playbook === null) return null;
    const normalizedName = normalizedReviewName(playbook.name);
    const rows = await this.database.query<SqlRow>(
      `SELECT id FROM playbooks
        WHERE workspace_id = ? AND normalized_name = ? LIMIT 1`,
      [WORKSPACE_ID, normalizedName],
    );
    let id: string;
    if (rows[0] === undefined) {
      id = this.runtime.newId("playbook");
      await this.database.run(
        `INSERT INTO playbooks (
          id, workspace_id, name, normalized_name, created_at_ms
        ) VALUES (?, ?, ?, ?, ?)`,
        [id, WORKSPACE_ID, playbook.name, normalizedName, nowMs],
      );
    } else {
      id = requireText(rows[0], "id");
    }
    const rules: {
      id: string;
      name: string;
      outcome: JournalReviewRuleOutcome;
    }[] = [];
    for (const rule of playbook.rules) {
      const normalizedRule = normalizedReviewName(rule.name);
      const existing = await this.database.query<SqlRow>(
        `SELECT id, rule_text FROM playbook_rules
          WHERE workspace_id = ? AND playbook_id = ? AND normalized_rule_text = ?
          LIMIT 1`,
        [WORKSPACE_ID, id, normalizedRule],
      );
      let ruleId: string;
      let ruleName: string;
      if (existing[0] === undefined) {
        ruleId = this.runtime.newId("playbook-rule");
        ruleName = rule.name;
        await this.database.run(
          `INSERT INTO playbook_rules (
            id, workspace_id, playbook_id, rule_text,
            normalized_rule_text, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [ruleId, WORKSPACE_ID, id, rule.name, normalizedRule, nowMs],
        );
      } else {
        ruleId = requireText(existing[0], "id");
        ruleName = requireText(existing[0], "rule_text");
      }
      rules.push({ id: ruleId, name: ruleName, outcome: rule.outcome });
    }
    return { id, rules };
  }

  private async validateReviewPlaybookDefinition(
    playbook: PreparedTradeReview["playbook"],
  ): Promise<ReviewPlaybookDefinitionReference | null> {
    if (playbook === null || playbook.definition === null) return null;
    const definition = playbook.definition;
    const rows = await this.database.query<SqlRow>(
      `SELECT version.playbook_id, version.revision_sha256, version.name_snapshot
         FROM playbook_definition_versions AS version
         JOIN playbook_definitions AS identity
           ON identity.id = version.playbook_id
          AND identity.workspace_id = version.workspace_id
        WHERE version.workspace_id = ? AND version.playbook_id = ?
          AND version.id = ?
        LIMIT 1`,
      [WORKSPACE_ID, definition.id, definition.versionId],
    );
    const row = rows[0];
    if (
      row === undefined
      || requireText(row, "playbook_id") !== definition.id
      || requireText(row, "revision_sha256") !== definition.revision
      || requireText(row, "name_snapshot") !== playbook.name
    ) {
      throw new JournalTradeReviewError({
        code: "review_changed",
        message: "The selected playbook revision no longer matches this review draft.",
      });
    }
    const rules = await this.loadPlaybookDefinitionRuleTexts(definition.versionId);
    if (
      rules.length !== playbook.rules.length
      || rules.some((text, index) => text !== playbook.rules[index]?.name)
    ) {
      throw new JournalTradeReviewError({
        code: "review_changed",
        message: "The selected playbook rules no longer match this review draft.",
      });
    }
    return definition;
  }

  private async assertReviewPlaybookDefinitionLink(
    reviewVersionId: string,
    expected: ReviewPlaybookDefinitionReference | null,
  ): Promise<void> {
    const rows = await this.database.query<SqlRow>(
      `SELECT playbook_id, definition_version_id, revision_sha256
         FROM trade_review_playbook_definition_links
        WHERE workspace_id = ? AND review_version_id = ?`,
      [WORKSPACE_ID, reviewVersionId],
    );
    const matches = expected === null
      ? rows.length === 0
      : rows.length === 1
        && rows[0] !== undefined
        && requireText(rows[0], "playbook_id") === expected.id
        && requireText(rows[0], "definition_version_id") === expected.versionId
        && requireText(rows[0], "revision_sha256") === expected.revision;
    if (!matches) {
      throw new JournalTradeReviewError({
        code: "review_changed",
        message: "The saved review lost its exact playbook definition link.",
      });
    }
  }

  private async verifySqliteRestoreSource(
    source: DecodedSqliteJournalRestoreArchive,
  ): Promise<VerifiedSqliteRestoreEvidence> {
    await assertSqliteRestoreDatabaseHealthy(this.database);
    const durable = await readSqliteJournalArchive(this.database);
    if (
      durable.stateSha256 !== source.stateSha256
      || !sqlitePortableTablesEqual(durable.tables, source.tables)
    ) {
      throw new Error("The staged journal does not exactly match the validated archive tables.");
    }
    const ledger = await this.loadWithinConnection();
    workspaceSnapshotFromLedger(ledger);
    const reportSha256 = journalArchiveReportSha256(ledger);
    const summary = journalArchiveSummary(ledger, {
      executionVersions: sqliteArchiveTable(durable, "execution_versions").rowCount,
      importReceipts: sqliteArchiveTable(durable, "import_receipts").rowCount,
      rolledBackImports: sqliteArchiveTable(durable, "import_rollbacks").rowCount,
      reviewVersions: sqliteArchiveTable(durable, "trade_review_versions").rowCount,
      reviewTerms: sqliteArchiveTable(durable, "review_terms").rowCount,
      playbooks: String(
        BigInt(sqliteArchiveTable(durable, "playbooks").rowCount)
        + BigInt(sqliteArchiveTable(durable, "playbook_definitions").rowCount),
      ),
    });
    if (reportSha256 !== source.claimedReportSha256) {
      throw new Error("The restored journal report digest does not match the selected archive.");
    }
    if (restoreSummaryJson(summary) !== restoreSummaryJson(source.summary)) {
      throw new Error("The restored journal summary does not match the selected archive.");
    }
    return Object.freeze({
      ledger,
      stateSha256: durable.stateSha256,
      reportSha256,
      summary,
    });
  }

  private withExclusiveRestore<Result>(
    operation: () => Promise<Result>,
  ): Promise<Result> {
    if (this.closed) throw new Error("The journal store is closed.");
    if (this.closeRequested) {
      throw new Error(
        "The journal store is closing and cannot start restore verification.",
      );
    }
    return this.enqueueStoreOperation(operation);
  }

  private withRegularStoreOperation<Result>(
    operation: () => Promise<Result>,
  ): Promise<Result> {
    this.assertOpen();
    if (this.closeRequested) throw new Error("The journal store is closing.");
    return this.enqueueStoreOperation(operation);
  }

  private enqueueStoreOperation<Result>(
    operation: () => Promise<Result>,
  ): Promise<Result> {
    const result = this.operationTail.then(operation);
    this.operationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("The journal store is closed.");
  }

  private async verifySchema(): Promise<void> {
    if (this.schemaVerified) return;
    const userVersionRows = await this.database.query<SqlRow>("PRAGMA user_version");
    const expectedUserVersion = MOBILE_SCHEMA_MIGRATIONS.at(-1)?.toVersion ?? 0;
    if (
      userVersionRows[0] === undefined
      || requireSafeInteger(userVersionRows[0], "user_version") !== expectedUserVersion
    ) {
      throw new Error("The journal database user_version does not match this app build.");
    }
    const rows = await this.database.query<SqlRow>(
      "SELECT version, name, checksum_sha256 FROM schema_migrations ORDER BY version",
    );
    if (rows.length !== MOBILE_SCHEMA_MIGRATIONS.length) {
      throw new Error("The journal database migration history is incomplete.");
    }
    rows.forEach((row, index) => {
      const expected = MOBILE_SCHEMA_MIGRATIONS[index];
      if (
        expected === undefined
        || requireSafeInteger(row, "version") !== expected.toVersion
        || requireText(row, "name") !== expected.name
        || requireText(row, "checksum_sha256") !== expected.checksumSha256
      ) {
        throw new Error("The journal database migration checksum does not match this app build.");
      }
    });
    const metricRows = await this.database.query<SqlRow>(
      `SELECT metric_id, version, fraction_digits, rounding_mode
         FROM metric_definitions
        ORDER BY metric_id, version`,
    );
    const metricContract = metricRows.map((row) => ({
      id: requireText(row, "metric_id"),
      version: requireSafeInteger(row, "version"),
      fractionDigits: requireSafeInteger(row, "fraction_digits"),
      rounding: requireText(row, "rounding_mode"),
    }));
    if (canonicalJson(metricContract) !== canonicalJson([
      {
        id: "percent-return",
        version: 1,
        fractionDigits: 12,
        rounding: "half_away_from_zero",
      },
      {
        id: "result-r",
        version: 1,
        fractionDigits: 12,
        rounding: "half_away_from_zero",
      },
    ])) {
      throw new Error("The journal metric-definition registry does not match this app build.");
    }
    this.schemaVerified = true;
  }

  private async ensureWorkspace(
    command: { readonly timeZone: string },
    currency: string,
    minorUnit: number,
    nowMs: number,
    source: "import" | "manual" = "import",
  ): Promise<void> {
    await this.database.run(
      `INSERT INTO currencies (code, minor_unit_exponent, display_name)
       VALUES (?, ?, ?) ON CONFLICT(code) DO NOTHING`,
      [currency, minorUnit, currency],
    );
    const currencyRows = await this.database.query<SqlRow>(
      "SELECT minor_unit_exponent FROM currencies WHERE code = ?",
      [currency],
    );
    if (
      currencyRows.length !== 1
      || requireSafeInteger(currencyRows[0] as SqlRow, "minor_unit_exponent") !== minorUnit
    ) {
      if (source === "manual") {
        throw new JournalManualExecutionError({
          code: "submission_changed",
          message: "This execution conflicts with the ledger's currency metadata.",
        });
      }
      throw new JournalImportError({
        code: "preview_changed",
        message: "This import conflicts with the ledger's currency metadata.",
      });
    }
    const rows = await this.database.query<SqlRow>(
      "SELECT default_currency_code, time_zone_id, archived_at_ms FROM workspaces WHERE id = ?",
      [WORKSPACE_ID],
    );
    if (rows[0] === undefined) {
      await this.database.run(
        `INSERT INTO workspaces (
          id, name, default_currency_code, time_zone_id, created_at_ms, updated_at_ms
        ) VALUES (?, 'My Journal', ?, ?, ?, ?)`,
        [WORKSPACE_ID, currency, command.timeZone, nowMs, nowMs],
      );
      return;
    }
    if (source === "manual" && !isNullableIntegerNull(rows[0], "archived_at_ms")) {
      throw new JournalManualExecutionError({
        code: "submission_changed",
        message: "This execution cannot use the journal's archived workspace.",
      });
    }
    if (
      requireText(rows[0], "default_currency_code") !== currency
      || requireText(rows[0], "time_zone_id") !== command.timeZone
    ) {
      if (source === "manual") {
        throw new JournalManualExecutionError({
          code: "submission_changed",
          message: "This execution must use the journal's existing currency and time zone.",
        });
      }
      throw new JournalImportError({
        code: "preview_changed",
        message: "This import must use the journal's existing currency and time zone.",
      });
    }
  }

  private async ensureAccount(
    name: string,
    currency: string,
    nowMs: number,
    source: "import" | "manual" = "import",
  ): Promise<string> {
    const rows = await this.database.query<SqlRow>(
      "SELECT id, base_currency_code, archived_at_ms FROM accounts WHERE workspace_id = ? AND name = ?",
      [WORKSPACE_ID, name],
    );
    if (rows.length > 1) throw new Error("The journal account identity is not unique.");
    if (
      source === "manual"
      && rows[0] !== undefined
      && !isNullableIntegerNull(rows[0], "archived_at_ms")
    ) {
      throw new JournalManualExecutionError({
        code: "submission_changed",
        message: "The selected account is archived in this journal.",
      });
    }
    if (rows[0] !== undefined) {
      if (requireText(rows[0], "base_currency_code") !== currency) {
        if (source === "manual") {
          throw new JournalManualExecutionError({
            code: "submission_changed",
            message: "The selected account uses a different journal currency.",
          });
        }
        throw new JournalImportError({
          code: "preview_changed",
          message: "Existing account currency does not match the import.",
        });
      }
      return requireText(rows[0], "id");
    }
    const id = this.runtime.newId("account");
    await this.database.run(
      `INSERT INTO accounts (
        id, workspace_id, name, account_kind, base_currency_code, created_at_ms
      ) VALUES (?, ?, ?, 'brokerage', ?, ?)`,
      [id, WORKSPACE_ID, name, currency, nowMs],
    );
    return id;
  }

  private async ensureInstrument(
    symbol: string,
    currency: string,
    assetClass: "stock" | "etf",
    nowMs: number,
    source: "import" | "manual" = "import",
  ): Promise<string> {
    // Canonical stock/ETF identity carries no derivative metadata; a structurally
    // allowed noncanonical row never shadows or conflicts with it.
    const rows = await this.database.query<SqlRow>(
      `SELECT id, quote_currency_code, multiplier_text
         FROM instruments
        WHERE workspace_id = ? AND symbol = ? AND asset_class = ?
          AND expires_on IS NULL AND strike_price_text IS NULL AND option_right IS NULL`,
      [WORKSPACE_ID, symbol, assetClass],
    );
    if (rows.length > 1) {
      throw new Error(`Instrument ${symbol} ledger identity is not unique.`);
    }
    if (rows[0] !== undefined) {
      if (
        requireText(rows[0], "quote_currency_code") !== currency
        || requireText(rows[0], "multiplier_text") !== "1"
      ) {
        const message = `Instrument ${symbol} conflicts with its existing ledger metadata.`;
        if (source === "manual") {
          throw new JournalManualExecutionError({ code: "submission_changed", message });
        }
        throw new JournalImportError({ code: "preview_changed", message });
      }
      return requireText(rows[0], "id");
    }
    if (source === "manual") {
      // The uniqueness slot uses COALESCE(expires_on, ''): a schema-valid
      // empty-string expiry occupies the canonical slot and would make the
      // NULL insert fail. Surface that as one deterministic typed conflict.
      const collisionRows = await this.database.query<SqlRow>(
        `SELECT id, expires_on, strike_price_text, option_right
           FROM instruments
          WHERE workspace_id = ? AND symbol = ? AND asset_class = ?
            AND COALESCE(expires_on, '') = ''`,
        [WORKSPACE_ID, symbol, assetClass],
      );
      if (collisionRows.length > 0) {
        throw new JournalManualExecutionError({
          code: "submission_changed",
          message: `Instrument ${symbol} conflicts with its existing ledger metadata.`,
        });
      }
    }
    const id = this.runtime.newId("instrument");
    await this.database.run(
      `INSERT INTO instruments (
        id, workspace_id, symbol, asset_class, quote_currency_code,
        multiplier_text, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, '1', ?)`,
      [id, WORKSPACE_ID, symbol, assetClass, currency, nowMs],
    );
    return id;
  }

  private async loadActiveExecutions(): Promise<LoadedExecutions> {
    const rows = await this.database.query<ActiveExecutionRow>(
      `SELECT execution.id AS execution_id, version.id AS execution_version_id,
              execution.account_id, execution.instrument_id, version.side,
              version.position_effect, version.quantity_text, version.price_text,
              version.quote_currency_code,
              CAST(version.executed_at_us AS TEXT) AS executed_at_us_text,
              CAST(execution.ledger_sequence AS TEXT) AS ledger_sequence_text,
              instrument.multiplier_text
         FROM executions AS execution
         JOIN execution_heads AS head ON head.execution_id = execution.id
         JOIN execution_versions AS version ON version.id = head.execution_version_id
         JOIN instruments AS instrument ON instrument.id = execution.instrument_id
        WHERE execution.workspace_id = ? AND version.is_void = 0
        ORDER BY version.executed_at_us, execution.ledger_sequence, execution.id`,
      [WORKSPACE_ID],
    );
    const feeRows = await this.database.query<ActiveFeeRow>(
      `SELECT fee.execution_version_id, fee.category, fee.currency_code,
              CAST(fee.cost_minor AS TEXT) AS cost_minor_text,
              currency.minor_unit_exponent
         FROM execution_fee_components AS fee
         JOIN execution_heads AS head ON head.execution_version_id = fee.execution_version_id
         JOIN currencies AS currency ON currency.code = fee.currency_code
        WHERE head.workspace_id = ?
        ORDER BY fee.execution_version_id, fee.component_ordinal`,
      [WORKSPACE_ID],
    );
    const feesByVersion = new Map<string, ExecutionFee[]>();
    for (const row of feeRows) {
      const versionId = requireText(row, "execution_version_id");
      const fees = feesByVersion.get(versionId) ?? [];
      fees.push({
        category: feeCategory(requireText(row, "category")),
        currency: requireText(row, "currency_code"),
        costMinor: requireText(row, "cost_minor_text"),
        minorUnit: requireSafeInteger(row, "minor_unit_exponent"),
      });
      feesByVersion.set(versionId, fees);
    }

    const versionIdByExecutionId = new Map<string, string>();
    const executions = rows.map((row): LedgerExecution => {
      const executionId = requireText(row, "execution_id");
      const versionId = requireText(row, "execution_version_id");
      versionIdByExecutionId.set(executionId, versionId);
      const side = requireText(row, "side");
      const effect = requireText(row, "position_effect");
      if (side !== "buy" && side !== "sell") throw new Error("SQLite returned an invalid execution side.");
      if (effect !== "auto" && effect !== "open" && effect !== "close") {
        throw new Error("SQLite returned an invalid position effect.");
      }
      return {
        id: executionId,
        accountId: requireText(row, "account_id"),
        instrumentId: requireText(row, "instrument_id"),
        occurredAtUs: requireText(row, "executed_at_us_text"),
        ledgerSequence: requireText(row, "ledger_sequence_text"),
        side: side === "buy" ? "BUY" : "SELL",
        positionEffect: effect === "auto" ? "AUTO" : effect === "open" ? "OPEN" : "CLOSE",
        quantity: requireText(row, "quantity_text"),
        price: requireText(row, "price_text"),
        quoteCurrency: requireText(row, "quote_currency_code"),
        multiplier: requireText(row, "multiplier_text"),
        fees: feesByVersion.get(versionId) ?? [],
      };
    });
    return { executions, versionIdByExecutionId };
  }

  private async persistProjection(
    projection: TradeNormalizationResult,
    versionIdByExecutionId: ReadonlyMap<string, string>,
    reason: "import" | "edit" | "rollback",
    nowMs: number,
  ): Promise<string> {
    const inputHeads = projection.executions
      .map((execution) => {
        const versionId = versionIdByExecutionId.get(execution.id);
        if (versionId === undefined) {
          throw new Error("A projection input lost its active immutable execution version.");
        }
        return { executionId: execution.id, executionVersionId: versionId };
      })
      .sort((left, right) => stableCompare(left.executionId, right.executionId));
    const inputHash = sha256Hex(canonicalJson(inputHeads));
    const outputHash = sha256Hex(canonicalJson({
      trades: projection.trades,
      allocations: projection.allocations,
      lotMatches: projection.lotMatches,
      moneyTotals: projection.moneyTotals,
    }));
    const runId = this.runtime.newId("projection-run");
    await this.database.run(
      `INSERT INTO projection_rebuild_runs (
        id, workspace_id, reason, algorithm_version, status, input_heads_sha256,
        output_sha256, started_at_ms, completed_at_ms
      ) VALUES (?, ?, ?, 1, 'succeeded', ?, ?, ?, ?)`,
      [runId, WORKSPACE_ID, reason, inputHash, outputHash, nowMs, nowMs],
    );

    const allocationsByTradeId = new Map<string, TradeAllocation[]>();
    for (const allocation of projection.allocations) {
      const tradeAllocations = allocationsByTradeId.get(allocation.tradeId) ?? [];
      tradeAllocations.push(allocation);
      allocationsByTradeId.set(allocation.tradeId, tradeAllocations);
    }
    const subjectIdByTradeId = new Map<string, string>();
    for (const trade of projection.trades) {
      const tradeAllocations = allocationsByTradeId.get(trade.id) ?? [];
      const stableHash = stableTradeSubjectHash(trade, projection.allocations);
      const existing = await this.database.query<SqlRow>(
        "SELECT id FROM trade_subjects WHERE workspace_id = ? AND stable_key_sha256 = ? LIMIT 1",
        [WORKSPACE_ID, stableHash],
      );
      const subjectId = existing[0] === undefined
        ? this.runtime.newId("trade")
        : requireText(existing[0], "id");
      if (existing[0] === undefined) {
        await this.database.run(
          `INSERT INTO trade_subjects (
            id, workspace_id, account_id, instrument_id, stable_key_sha256, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [subjectId, WORKSPACE_ID, trade.accountId, trade.instrumentId, stableHash, nowMs],
        );
      }
      subjectIdByTradeId.set(trade.id, subjectId);
      const executionCount = new Set(
        tradeAllocations.map((allocation) => allocation.executionId),
      ).size;
      await this.database.run(
        `INSERT INTO trade_projections (
          rebuild_run_id, trade_subject_id, workspace_id, direction, status,
          quote_currency_code, multiplier_text, opened_at_us, closed_at_us,
          entered_quantity_text, exited_quantity_text, remaining_quantity_text,
          entry_notional_text, exit_notional_text, execution_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          runId,
          subjectId,
          WORKSPACE_ID,
          trade.direction.toLocaleLowerCase("en-US"),
          trade.status.toLocaleLowerCase("en-US"),
          trade.quoteCurrency,
          trade.multiplier,
          trade.openedAtUs,
          trade.closedAtUs,
          trade.enteredQuantity,
          trade.exitedQuantity,
          trade.remainingQuantity,
          trade.entryNotional,
          trade.exitNotional,
          executionCount,
        ],
      );
    }

    const allocationIdMap = new Map<string, string>();
    for (const allocation of projection.allocations) {
      const subjectId = subjectIdByTradeId.get(allocation.tradeId);
      const versionId = versionIdByExecutionId.get(allocation.executionId);
      if (subjectId === undefined || versionId === undefined) {
        throw new Error("A derived allocation lost its source execution or trade.");
      }
      const allocationId = this.runtime.newId("trade-allocation");
      allocationIdMap.set(allocation.id, allocationId);
      await this.database.run(
        `INSERT INTO trade_execution_allocations (
          id, rebuild_run_id, trade_subject_id, workspace_id, execution_version_id,
          fragment_index, effect, side, occurred_at_us, quantity_text, price_text
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          allocationId,
          runId,
          subjectId,
          WORKSPACE_ID,
          versionId,
          allocation.fragmentIndex,
          allocation.effect.toLocaleLowerCase("en-US"),
          allocation.side.toLocaleLowerCase("en-US"),
          allocation.occurredAtUs,
          allocation.quantity,
          allocation.price,
        ],
      );
    }

    for (const match of projection.lotMatches) {
      const subjectId = subjectIdByTradeId.get(match.tradeId);
      const entryId = allocationIdMap.get(match.entryAllocationId);
      const exitId = allocationIdMap.get(match.exitAllocationId);
      if (subjectId === undefined || entryId === undefined || exitId === undefined) {
        throw new Error("A derived FIFO match lost an allocation.");
      }
      await this.database.run(
        `INSERT INTO trade_lot_matches (
          id, rebuild_run_id, trade_subject_id, entry_allocation_id,
          exit_allocation_id, quantity_text, pnl_currency_code, gross_pnl_text
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          this.runtime.newId("lot-match"),
          runId,
          subjectId,
          entryId,
          exitId,
          match.quantity,
          match.pnlCurrency,
          match.grossPnl,
        ],
      );
    }

    for (const trade of projection.trades) {
      const subjectId = subjectIdByTradeId.get(trade.id);
      if (subjectId === undefined) throw new Error("A derived trade lost its subject.");
      for (const total of trade.moneyTotals) {
        await this.database.run(
          `INSERT INTO trade_money_totals (
            rebuild_run_id, trade_subject_id, currency_code,
            gross_pnl_text, fee_cost_text, net_pnl_text
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            runId,
            subjectId,
            total.currency,
            total.grossPnl,
            total.feeCost,
            total.netPnl,
          ],
        );
      }
    }

    await this.database.run(
      `INSERT INTO projection_active_state (
        workspace_id, active_rebuild_run_id, generation,
        execution_heads_sha256, activated_at_ms
      ) VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET
        active_rebuild_run_id = excluded.active_rebuild_run_id,
        generation = projection_active_state.generation + 1,
        execution_heads_sha256 = excluded.execution_heads_sha256,
        activated_at_ms = excluded.activated_at_ms`,
      [WORKSPACE_ID, runId, inputHash, nowMs],
    );
    return outputHash;
  }

  private async loadWithinConnection(): Promise<JournalLedgerSnapshot> {
    const workspaceRows = await this.database.query<SqlRow>(
      `SELECT id, name, default_currency_code, time_zone_id
         FROM workspaces WHERE archived_at_ms IS NULL ORDER BY created_at_ms LIMIT 2`,
    );
    if (workspaceRows.length === 0) return emptyLedger();
    if (workspaceRows.length !== 1) throw new Error("Hermes currently supports one local journal workspace.");
    const workspaceRow = workspaceRows[0];
    if (workspaceRow === undefined) return emptyLedger();
    const workspace: JournalWorkspaceRecord = {
      id: requireText(workspaceRow, "id"),
      name: requireText(workspaceRow, "name"),
      defaultCurrency: requireText(workspaceRow, "default_currency_code"),
      timeZone: requireText(workspaceRow, "time_zone_id"),
    };
    const accountRows = await this.database.query<SqlRow>(
      `SELECT id, name, base_currency_code
         FROM accounts WHERE workspace_id = ? AND archived_at_ms IS NULL ORDER BY name`,
      [workspace.id],
    );
    const accounts: JournalAccountRecord[] = accountRows.map((row) => ({
      id: requireText(row, "id"),
      name: requireText(row, "name"),
      baseCurrency: requireText(row, "base_currency_code"),
    }));
    const instrumentRows = await this.database.query<SqlRow>(
      `SELECT id, symbol, asset_class, quote_currency_code, multiplier_text
         FROM instruments WHERE workspace_id = ? ORDER BY symbol, asset_class, id`,
      [workspace.id],
    );
    const instruments: JournalInstrumentRecord[] = instrumentRows.map((row) => {
      const assetClass = requireText(row, "asset_class");
      if (![
        "stock", "etf", "option", "future", "forex", "crypto", "other",
      ].includes(assetClass)) throw new Error("SQLite returned an invalid asset class.");
      return {
        id: requireText(row, "id"),
        symbol: requireText(row, "symbol"),
        assetClass: assetClass as JournalInstrumentRecord["assetClass"],
        quoteCurrency: requireText(row, "quote_currency_code"),
        multiplier: requireText(row, "multiplier_text"),
      };
    });
    const loaded = await this.loadActiveExecutions();
    const projection = normalizeTrades(loaded.executions);
    const tradeSubjects = await this.loadTradeSubjects(projection);
    const reviewState = await this.loadReviewState();
    const dailyEntryState = await this.loadDailyEntryState();
    const receiptRows = await this.database.query<SqlRow>(
      `SELECT receipt.id, batch.account_id, account.name AS account_name, batch.source_name,
              CAST(receipt.recorded_at_ms AS TEXT) AS recorded_at_ms_text,
              receipt.source_row_count, receipt.accepted_row_count,
              receipt.rejected_row_count, receipt.skipped_row_count,
              receipt.warning_count, receipt.execution_version_count,
              CAST(rollback.recorded_at_ms AS TEXT) AS rollback_at_ms_text
         FROM import_receipts AS receipt
         JOIN import_batches AS batch ON batch.id = receipt.batch_id
         JOIN accounts AS account ON account.id = batch.account_id
         LEFT JOIN import_rollbacks AS rollback ON rollback.import_receipt_id = receipt.id
        WHERE batch.workspace_id = ?
        ORDER BY receipt.recorded_at_ms DESC, receipt.id DESC`,
      [workspace.id],
    );
    const imports: JournalImportReceipt[] = receiptRows.map((row) => {
      const rollbackMs = nullableText(row, "rollback_at_ms_text");
      return {
        id: requireText(row, "id"),
        accountId: requireText(row, "account_id"),
        accountName: requireText(row, "account_name"),
        sourceName: requireText(row, "source_name"),
        importedAtUs: `${requireText(row, "recorded_at_ms_text")}000`,
        sourceRows: requireSafeInteger(row, "source_row_count"),
        acceptedRows: requireSafeInteger(row, "accepted_row_count"),
        rejectedRows: requireSafeInteger(row, "rejected_row_count"),
        skippedRows: requireSafeInteger(row, "skipped_row_count"),
        warningCount: requireSafeInteger(row, "warning_count"),
        executionCount: requireSafeInteger(row, "execution_version_count"),
        rolledBackAtUs: rollbackMs === null ? null : `${rollbackMs}000`,
      };
    });
    return {
      workspace,
      accounts,
      instruments,
      executions: loaded.executions,
      projection,
      tradeSubjects,
      tradeReviews: reviewState.tradeReviews,
      dailyEntries: dailyEntryState.dailyEntries,
      reviewTerms: reviewState.reviewTerms,
      playbooks: reviewState.playbooks,
      imports,
    };
  }

  private async loadDailyEntryState(): Promise<LoadedDailyEntryState> {
    const versionRows = await this.database.query<SqlRow>(
      `SELECT version.id, version.journal_date, version.version_number,
              version.revision_sha256, version.state, version.title_text,
              version.note_text, version.process_score_pct,
              CAST(version.recorded_at_ms AS TEXT) AS recorded_at_ms_text,
              CAST(version.completed_at_ms AS TEXT) AS completed_at_ms_text
         FROM daily_journal_entry_heads AS head
         JOIN daily_journal_entry_versions AS version
           ON version.id = head.entry_version_id
          AND version.workspace_id = head.workspace_id
          AND version.journal_date = head.journal_date
        WHERE head.workspace_id = ?
        ORDER BY version.journal_date DESC, version.id`,
      [WORKSPACE_ID],
    );
    const assignmentRows = versionRows.length === 0
      ? []
      : await this.database.query<SqlRow>(
        `SELECT assignment.entry_version_id, assignment.category,
                assignment.ordinal, term.name
           FROM daily_journal_entry_term_assignments AS assignment
           JOIN daily_journal_entry_heads AS head
             ON head.entry_version_id = assignment.entry_version_id
            AND head.workspace_id = assignment.workspace_id
            AND head.journal_date = assignment.journal_date
           JOIN review_terms AS term
             ON term.id = assignment.term_id
            AND term.workspace_id = assignment.workspace_id
            AND term.category = assignment.category
          WHERE assignment.workspace_id = ?
          ORDER BY assignment.entry_version_id,
                   assignment.category, assignment.ordinal`,
        [WORKSPACE_ID],
      );
    const termsByEntry = new Map<string, {
      emotion: string | null;
      tags: string[];
    }>();
    for (const row of assignmentRows) {
      const entryVersionId = requireText(row, "entry_version_id");
      const category = requireText(row, "category");
      const value = requireText(row, "name");
      const terms = termsByEntry.get(entryVersionId) ?? { emotion: null, tags: [] };
      if (category === "emotion") {
        if (terms.emotion !== null) {
          throw new Error("A daily reflection has more than one emotion.");
        }
        terms.emotion = value;
      } else if (category === "tag") {
        terms.tags.push(value);
      } else {
        throw new Error("SQLite returned an invalid daily-reflection term category.");
      }
      termsByEntry.set(entryVersionId, terms);
    }

    const dailyEntries: JournalDailyEntryRecord[] = versionRows.map((row) => {
      const id = requireText(row, "id");
      const state = requireText(row, "state");
      if (state !== "draft" && state !== "completed") {
        throw new Error("SQLite returned an invalid daily-reflection state.");
      }
      const rawScore = row["process_score_pct"];
      const processScorePct = rawScore === null || rawScore === undefined
        ? null
        : requireSafeInteger(row, "process_score_pct");
      const completedMs = nullableText(row, "completed_at_ms_text");
      const terms = termsByEntry.get(id) ?? { emotion: null, tags: [] };
      return {
        id,
        isoDate: requireText(row, "journal_date"),
        version: requireSafeInteger(row, "version_number"),
        state,
        revision: requireText(row, "revision_sha256"),
        title: nullableText(row, "title_text"),
        note: requireText(row, "note_text"),
        emotion: terms.emotion,
        processScorePct,
        tags: terms.tags,
        recordedAtUs: `${requireText(row, "recorded_at_ms_text")}000`,
        completedAtUs: completedMs === null ? null : `${completedMs}000`,
      };
    });
    return { dailyEntries };
  }

  private async loadPlaybookDefinitionRuleTexts(
    definitionVersionId: string,
  ): Promise<readonly string[]> {
    const rows = await this.database.query<SqlRow>(
      `SELECT ordinal, rule_text_snapshot
         FROM playbook_definition_rules
        WHERE workspace_id = ? AND definition_version_id = ?
        ORDER BY ordinal`,
      [WORKSPACE_ID, definitionVersionId],
    );
    return rows.map((row, index) => {
      if (requireSafeInteger(row, "ordinal") !== index) {
        throw new Error("A playbook definition has non-contiguous rule ordering.");
      }
      return requireText(row, "rule_text_snapshot");
    });
  }

  private async loadPlaybookDefinitionVersionWithinConnection(
    playbookId: string,
    versionId: string,
  ): Promise<LoadedPlaybookDefinitionHead | null> {
    const rows = await this.database.query<SqlRow>(
      `SELECT id, playbook_id, version_number, revision_sha256,
              name_snapshot, state,
              CAST(recorded_at_ms AS TEXT) AS recorded_at_ms_text
         FROM playbook_definition_versions
        WHERE workspace_id = ? AND playbook_id = ? AND id = ?
        LIMIT 1`,
      [WORKSPACE_ID, playbookId, versionId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const state = requireText(row, "state");
    if (state !== "active" && state !== "archived") {
      throw new Error("SQLite returned an invalid playbook definition state.");
    }
    if (
      requireText(row, "id") !== versionId
      || requireText(row, "playbook_id") !== playbookId
    ) {
      throw new Error("SQLite returned the wrong immutable playbook definition version.");
    }
    return {
      id: playbookId,
      versionId,
      version: requireSafeInteger(row, "version_number"),
      revision: requireText(row, "revision_sha256"),
      name: requireText(row, "name_snapshot"),
      state,
      rules: await this.loadPlaybookDefinitionRuleTexts(versionId),
      recordedAtUs: `${requireText(row, "recorded_at_ms_text")}000`,
    };
  }

  private async loadPlaybookLibraryWithinConnection(): Promise<
    readonly LoadedPlaybookDefinitionHead[]
  > {
    const rows = await this.database.query<SqlRow>(
      `SELECT definition.id, head.definition_version_id,
              head.normalized_current_name, head.current_state,
              version.version_number, version.revision_sha256,
              version.name_snapshot, version.normalized_name, version.state,
              CAST(version.recorded_at_ms AS TEXT) AS recorded_at_ms_text
         FROM playbook_definition_heads AS head
         JOIN playbook_definitions AS definition
           ON definition.id = head.playbook_id
          AND definition.workspace_id = head.workspace_id
         JOIN playbook_definition_versions AS version
           ON version.id = head.definition_version_id
          AND version.workspace_id = head.workspace_id
          AND version.playbook_id = head.playbook_id
        WHERE head.workspace_id = ?
        ORDER BY head.normalized_current_name, definition.id`,
      [WORKSPACE_ID],
    );
    const library: LoadedPlaybookDefinitionHead[] = [];
    for (const row of rows) {
      const state = requireText(row, "state");
      if (state !== "active" && state !== "archived") {
        throw new Error("SQLite returned an invalid playbook definition state.");
      }
      if (
        requireText(row, "current_state") !== state
        || requireText(row, "normalized_current_name")
          !== requireText(row, "normalized_name")
      ) {
        throw new Error("A playbook definition head does not match its immutable version.");
      }
      const versionId = requireText(row, "definition_version_id");
      library.push({
        id: requireText(row, "id"),
        versionId,
        version: requireSafeInteger(row, "version_number"),
        revision: requireText(row, "revision_sha256"),
        name: requireText(row, "name_snapshot"),
        state,
        rules: await this.loadPlaybookDefinitionRuleTexts(versionId),
        recordedAtUs: `${requireText(row, "recorded_at_ms_text")}000`,
      });
    }
    return library;
  }

  private async loadReviewState(): Promise<LoadedReviewState> {
    const termRows = await this.database.query<SqlRow>(
      `SELECT id, category, name
         FROM review_terms
        WHERE workspace_id = ?
        ORDER BY category, normalized_name, id`,
      [WORKSPACE_ID],
    );
    const reviewTerms: JournalReviewTermRecord[] = termRows.map((row) => {
      const category = requireText(row, "category");
      if (!["setup", "mistake", "emotion", "tag"].includes(category)) {
        throw new Error("SQLite returned an invalid review-term category.");
      }
      return {
        id: requireText(row, "id"),
        category: category as JournalReviewTermCategory,
        name: requireText(row, "name"),
      };
    });

    const playbookRows = await this.database.query<SqlRow>(
      `SELECT id, name
         FROM playbooks
        WHERE workspace_id = ?
        ORDER BY normalized_name, id`,
      [WORKSPACE_ID],
    );
    const playbookRuleRows = await this.database.query<SqlRow>(
      `SELECT id, playbook_id, rule_text
         FROM playbook_rules
        WHERE workspace_id = ?
        ORDER BY playbook_id, created_at_ms, id`,
      [WORKSPACE_ID],
    );
    const rulesByPlaybook = new Map<string, JournalPlaybookRecord["rules"][number][]>();
    for (const row of playbookRuleRows) {
      const playbookId = requireText(row, "playbook_id");
      const rules = rulesByPlaybook.get(playbookId) ?? [];
      rules.push({
        id: requireText(row, "id"),
        playbookId,
        text: requireText(row, "rule_text"),
      });
      rulesByPlaybook.set(playbookId, rules);
    }
    const playbooks: JournalPlaybookRecord[] = playbookRows.map((row) => {
      const id = requireText(row, "id");
      return { id, name: requireText(row, "name"), rules: rulesByPlaybook.get(id) ?? [] };
    });

    const reviewRows = await this.database.query<SqlRow>(
      `SELECT version.id, version.trade_subject_id, version.version_number,
              version.revision_sha256, version.state, version.note_text,
              version.playbook_id, playbook.name AS playbook_name,
              link.playbook_id AS definition_playbook_id,
              link.definition_version_id AS definition_version_id,
              link.revision_sha256 AS definition_revision_sha256,
              definition.name_snapshot AS definition_name_snapshot,
              version.initial_risk_amount_text, version.risk_currency_code,
              version.planned_stop_price_text, version.result_r_metric_id,
              version.result_r_metric_version, version.percent_return_metric_id,
              version.percent_return_metric_version,
              CAST(version.recorded_at_ms AS TEXT) AS recorded_at_ms_text,
              CAST(version.completed_at_ms AS TEXT) AS completed_at_ms_text
         FROM trade_review_heads AS head
         JOIN trade_review_versions AS version
           ON version.id = head.review_version_id
          AND version.workspace_id = head.workspace_id
          AND version.trade_subject_id = head.trade_subject_id
         LEFT JOIN playbooks AS playbook ON playbook.id = version.playbook_id
         LEFT JOIN trade_review_playbook_definition_links AS link
           ON link.review_version_id = version.id
          AND link.workspace_id = version.workspace_id
          AND link.trade_subject_id = version.trade_subject_id
         LEFT JOIN playbook_definition_versions AS definition
           ON definition.id = link.definition_version_id
          AND definition.workspace_id = link.workspace_id
          AND definition.playbook_id = link.playbook_id
        WHERE head.workspace_id = ?
        ORDER BY version.recorded_at_ms, version.id`,
      [WORKSPACE_ID],
    );
    const currentReviewIds = reviewRows.map((row) => requireText(row, "id"));
    const assignmentRows = currentReviewIds.length === 0
      ? []
      : await this.database.query<SqlRow>(
        `SELECT assignment.review_version_id, assignment.category, assignment.ordinal,
                term.name
           FROM trade_review_term_assignments AS assignment
           JOIN trade_review_heads AS head
             ON head.review_version_id = assignment.review_version_id
            AND head.workspace_id = assignment.workspace_id
            AND head.trade_subject_id = assignment.trade_subject_id
           JOIN review_terms AS term ON term.id = assignment.term_id
          WHERE assignment.workspace_id = ?
          ORDER BY assignment.review_version_id, assignment.category, assignment.ordinal`,
        [WORKSPACE_ID],
      );
    const termsByReview = new Map<string, {
      setup: string | null;
      mistakes: string[];
      emotion: string | null;
      tags: string[];
    }>();
    for (const row of assignmentRows) {
      const reviewId = requireText(row, "review_version_id");
      const category = requireText(row, "category");
      const value = requireText(row, "name");
      const terms = termsByReview.get(reviewId) ?? {
        setup: null,
        mistakes: [],
        emotion: null,
        tags: [],
      };
      if (category === "setup") {
        if (terms.setup !== null) throw new Error("A review has more than one setup.");
        terms.setup = value;
      } else if (category === "emotion") {
        if (terms.emotion !== null) throw new Error("A review has more than one emotion.");
        terms.emotion = value;
      } else if (category === "mistake") {
        terms.mistakes.push(value);
      } else if (category === "tag") {
        terms.tags.push(value);
      } else {
        throw new Error("SQLite returned an invalid review assignment category.");
      }
      termsByReview.set(reviewId, terms);
    }

    const ruleRows = currentReviewIds.length === 0
      ? []
      : await this.database.query<SqlRow>(
        `SELECT result.review_version_id, result.playbook_rule_id,
                result.rule_name_snapshot, result.outcome,
                link.definition_version_id AS linked_definition_version_id,
                definition_rule.rule_text_snapshot AS definition_rule_text_snapshot
           FROM trade_review_rule_results AS result
           JOIN trade_review_heads AS head
             ON head.review_version_id = result.review_version_id
            AND head.workspace_id = result.workspace_id
            AND head.trade_subject_id = result.trade_subject_id
           LEFT JOIN trade_review_playbook_definition_links AS link
             ON link.review_version_id = result.review_version_id
            AND link.workspace_id = result.workspace_id
            AND link.trade_subject_id = result.trade_subject_id
           LEFT JOIN playbook_definition_rules AS definition_rule
             ON definition_rule.definition_version_id = link.definition_version_id
            AND definition_rule.workspace_id = link.workspace_id
            AND definition_rule.playbook_id = link.playbook_id
            AND definition_rule.ordinal = result.ordinal
          WHERE result.workspace_id = ?
          ORDER BY result.review_version_id, result.ordinal`,
        [WORKSPACE_ID],
      );
    const rulesByReview = new Map<string, JournalTradeReviewRecord["rules"][number][]>();
    for (const row of ruleRows) {
      const outcome = requireText(row, "outcome");
      if (!["followed", "broken", "not_applicable", "unreviewed"].includes(outcome)) {
        throw new Error("SQLite returned an invalid rule-review outcome.");
      }
      const reviewId = requireText(row, "review_version_id");
      const linkedDefinitionVersionId = nullableText(
        row,
        "linked_definition_version_id",
      );
      const definitionRuleText = nullableText(row, "definition_rule_text_snapshot");
      if ((linkedDefinitionVersionId === null) !== (definitionRuleText === null)) {
        throw new Error("A linked review rule lost its exact definition snapshot.");
      }
      const rules = rulesByReview.get(reviewId) ?? [];
      rules.push({
        ruleId: requireText(row, "playbook_rule_id"),
        text: definitionRuleText ?? requireText(row, "rule_name_snapshot"),
        outcome: outcome as JournalReviewRuleOutcome,
      });
      rulesByReview.set(reviewId, rules);
    }

    const tradeReviews: JournalTradeReviewRecord[] = reviewRows.map((row) => {
      const id = requireText(row, "id");
      const state = requireText(row, "state");
      if (state !== "draft" && state !== "completed") {
        throw new Error("SQLite returned an invalid trade-review state.");
      }
      const resultRMetricId = requireText(row, "result_r_metric_id");
      const percentReturnMetricId = requireText(row, "percent_return_metric_id");
      const resultRMetricVersion = requireSafeInteger(row, "result_r_metric_version");
      const percentReturnMetricVersion = requireSafeInteger(row, "percent_return_metric_version");
      if (
        resultRMetricId !== "result-r"
        || resultRMetricVersion !== 1
        || percentReturnMetricId !== "percent-return"
        || percentReturnMetricVersion !== 1
      ) {
        throw new Error("A trade review references an unsupported metric definition.");
      }
      const riskAmount = nullableText(row, "initial_risk_amount_text");
      const riskCurrency = nullableText(row, "risk_currency_code");
      if ((riskAmount === null) !== (riskCurrency === null)) {
        throw new Error("A trade review has an incomplete initial-risk basis.");
      }
      const definitionId = nullableText(row, "definition_playbook_id");
      const definitionVersionId = nullableText(row, "definition_version_id");
      const definitionRevision = nullableText(row, "definition_revision_sha256");
      const definitionName = nullableText(row, "definition_name_snapshot");
      if (
        (definitionId === null) !== (definitionVersionId === null)
        || (definitionId === null) !== (definitionRevision === null)
        || (definitionId === null) !== (definitionName === null)
      ) {
        throw new Error("A trade review has an incomplete playbook definition link.");
      }
      const playbookDefinition = definitionId === null
        || definitionVersionId === null
        || definitionRevision === null
        ? null
        : {
          id: definitionId,
          versionId: definitionVersionId,
          revision: definitionRevision,
        };

      const terms = termsByReview.get(id) ?? {
        setup: null,
        mistakes: [],
        emotion: null,
        tags: [],
      };
      const completedMs = nullableText(row, "completed_at_ms_text");
      return {
        id,
        tradeSubjectId: requireText(row, "trade_subject_id"),
        version: requireSafeInteger(row, "version_number"),
        state,
        revision: requireText(row, "revision_sha256"),
        note: requireText(row, "note_text"),
        setup: terms.setup,
        mistakes: terms.mistakes,
        emotion: terms.emotion,
        tags: terms.tags,
        playbookId: nullableText(row, "playbook_id"),
        playbookName: definitionName === null
          ? nullableText(row, "playbook_name")
          : definitionName,
        playbookDefinition,
        rules: rulesByReview.get(id) ?? [],
        initialRisk: riskAmount === null || riskCurrency === null
          ? null
          : { amount: riskAmount, currency: riskCurrency },
        plannedStop: nullableText(row, "planned_stop_price_text"),
        resultRMetricId: "result-r",
        resultRMetricVersion: 1,
        percentReturnMetricId: "percent-return",
        percentReturnMetricVersion: 1,
        recordedAtUs: `${requireText(row, "recorded_at_ms_text")}000`,
        completedAtUs: completedMs === null ? null : `${completedMs}000`,
      };
    });
    return { tradeReviews, reviewTerms, playbooks };
  }

  private async loadTradeSubjects(
    projection: TradeNormalizationResult,
  ): Promise<readonly JournalTradeSubjectRecord[]> {
    const rows = await this.database.query<SqlRow>(
      `SELECT subject.id AS trade_subject_id, subject.stable_key_sha256
         FROM projection_active_state AS active
         JOIN trade_projections AS trade
           ON trade.rebuild_run_id = active.active_rebuild_run_id
          AND trade.workspace_id = active.workspace_id
         JOIN trade_subjects AS subject
           ON subject.id = trade.trade_subject_id
          AND subject.workspace_id = trade.workspace_id
        WHERE active.workspace_id = ?`,
      [WORKSPACE_ID],
    );
    const subjectByHash = new Map<string, string>();
    for (const row of rows) {
      const stableHash = requireText(row, "stable_key_sha256");
      if (subjectByHash.has(stableHash)) {
        throw new Error("The active projection contains a duplicate stable trade subject.");
      }
      subjectByHash.set(stableHash, requireText(row, "trade_subject_id"));
    }
    const mapped = projection.trades.map((trade) => {
      const stableHash = stableTradeSubjectHash(trade, projection.allocations);
      const tradeSubjectId = subjectByHash.get(stableHash);
      if (tradeSubjectId === undefined) {
        throw new Error(`The active projection lost durable subject identity for trade ${trade.id}.`);
      }
      return { projectionTradeId: trade.id, tradeSubjectId };
    });
    if (mapped.length !== rows.length) {
      throw new Error("The active projection trade count does not match the deterministic ledger.");
    }
    return mapped;
  }
}
