import type {
  CsvHeaderMapping,
  CsvPreviewIssue,
  GenericCsvPreview,
} from "../core/csv";
import type {
  LedgerExecution,
  TradeNormalizationResult,
} from "../core/ledger";
import type { PreparedManualExecution } from "./prepare-manual-execution";
import type { PreparedTradeReview } from "./prepare-trade-review";
import type { PreparedDailyJournalEntry } from "./prepare-daily-journal";
import type { PreparedPlaybookDefinitionCommand } from "./prepare-playbook-definition";
import type { JournalExportArtifact } from "./journal-archive";
import type { PreparedJournalRestore } from "./journal-restore";

export interface JournalWorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly defaultCurrency: string;
  readonly timeZone: string;
}

export interface JournalAccountRecord {
  readonly id: string;
  readonly name: string;
  readonly baseCurrency: string;
}

export interface JournalInstrumentRecord {
  readonly id: string;
  readonly symbol: string;
  readonly assetClass: "stock" | "etf" | "option" | "future" | "forex" | "crypto" | "other";
  readonly quoteCurrency: string;
  readonly multiplier: string;
}

export interface JournalImportReceipt {
  readonly id: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly sourceName: string;
  readonly importedAtUs: string;
  readonly sourceRows: number;
  readonly acceptedRows: number;
  readonly rejectedRows: number;
  readonly skippedRows: number;
  readonly warningCount: number;
  readonly executionCount: number;
  readonly rolledBackAtUs: string | null;
}

export interface JournalTradeSubjectRecord {
  /** Deterministic ID emitted by the pure normalizer for the current projection. */
  readonly projectionTradeId: string;
  /** Durable subject ID retained across projection generations. */
  readonly tradeSubjectId: string;
}

export type JournalReviewTermCategory = "setup" | "mistake" | "emotion" | "tag";

export interface JournalReviewTermRecord {
  readonly id: string;
  readonly category: JournalReviewTermCategory;
  readonly name: string;
}

export type JournalReviewRuleOutcome =
  | "followed"
  | "broken"
  | "not_applicable"
  | "unreviewed";

export interface JournalPlaybookRuleRecord {
  readonly id: string;
  readonly playbookId: string;
  readonly text: string;
}

export interface JournalPlaybookRecord {
  readonly id: string;
  readonly name: string;
  readonly rules: readonly JournalPlaybookRuleRecord[];
}

export type JournalPlaybookDefinitionState = "active" | "archived";

/**
 * The current immutable version for one stable user-authored playbook
 * definition. Historical versions remain adapter-owned and are exported even
 * though this read model projects only the current head.
 */
export interface JournalPlaybookDefinitionRecord {
  readonly id: string;
  readonly versionId: string;
  readonly version: number;
  readonly revision: string;
  readonly name: string;
  readonly state: JournalPlaybookDefinitionState;
  readonly rules: readonly string[];
  readonly recordedAtUs: string;
}

export interface JournalTradeReviewRuleResult {
  readonly ruleId: string;
  readonly text: string;
  readonly outcome: JournalReviewRuleOutcome;
}

export interface JournalTradeReviewRecord {
  readonly id: string;
  readonly tradeSubjectId: string;
  readonly version: number;
  readonly state: "draft" | "completed";
  readonly revision: string;
  readonly note: string;
  readonly setup: string | null;
  readonly mistakes: readonly string[];
  readonly emotion: string | null;
  readonly tags: readonly string[];
  readonly playbookId: string | null;
  readonly playbookName: string | null;
  /**
   * Exact stable-definition/version identity selected explicitly by the user.
   * Legacy free-text review playbooks remain null and are never guessed.
   */
  readonly playbookDefinition: {
    readonly id: string;
    readonly versionId: string;
    readonly revision: string;
  } | null;
  readonly rules: readonly JournalTradeReviewRuleResult[];
  readonly initialRisk: {
    readonly amount: string;
    readonly currency: string;
  } | null;
  readonly plannedStop: string | null;
  readonly resultRMetricId: "result-r";
  readonly resultRMetricVersion: 1;
  readonly percentReturnMetricId: "percent-return";
  readonly percentReturnMetricVersion: 1;
  readonly recordedAtUs: string;
  readonly completedAtUs: string | null;
}

export interface JournalDailyEntryRecord {
  readonly id: string;
  readonly isoDate: string;
  readonly version: number;
  readonly state: "draft" | "completed";
  readonly revision: string;
  readonly title: string | null;
  readonly note: string;
  readonly emotion: string | null;
  /** Optional self-report; never a derived performance or Plan Check metric. */
  readonly processScorePct: number | null;
  readonly tags: readonly string[];
  readonly recordedAtUs: string;
  readonly completedAtUs: string | null;
}

export interface JournalLedgerSnapshot {
  readonly workspace: JournalWorkspaceRecord | null;
  readonly accounts: readonly JournalAccountRecord[];
  readonly instruments: readonly JournalInstrumentRecord[];
  readonly executions: readonly LedgerExecution[];
  readonly projection: TradeNormalizationResult;
  readonly tradeSubjects: readonly JournalTradeSubjectRecord[];
  /** Current head only; immutable prior revisions remain in the store. */
  readonly tradeReviews: readonly JournalTradeReviewRecord[];
  /** Current head only; immutable prior daily-entry revisions remain in the store. */
  readonly dailyEntries: readonly JournalDailyEntryRecord[];
  readonly reviewTerms: readonly JournalReviewTermRecord[];
  readonly playbooks: readonly JournalPlaybookRecord[];
  readonly imports: readonly JournalImportReceipt[];
}

export interface PreparedCsvImport {
  /** Opaque digest of every value displayed in the preview. */
  readonly revision: string;
  readonly sourceName: string;
  readonly accountName: string;
  readonly timeZone: string;
  readonly defaultCurrency: string;
  readonly rawInput: string;
  readonly mapping: CsvHeaderMapping | null;
  readonly preview: GenericCsvPreview;
}

export interface CsvImportCommitResult {
  readonly outcome: "committed" | "duplicate";
  readonly receipt: JournalImportReceipt;
  readonly ledger: JournalLedgerSnapshot;
}

/**
 * Read-only exact proof for one frozen prepared CSV import. "active" requires
 * exactly one coherent active receipt bound to the complete verified command;
 * more than one coherent rolled-back receipt is legitimate after rollback and
 * reimport cycles, so "rolled-back" returns the newest coherent one by numeric
 * receipt recorded time and stable receipt ID. Absent, multiple active, or
 * incoherent matches return null.
 */
export type CsvImportCommitEvidence =
  | Readonly<{
      readonly status: "active";
      readonly receipt: JournalImportReceipt;
      readonly ledger: JournalLedgerSnapshot;
    }>
  | Readonly<{
      readonly status: "rolled-back";
      readonly receipt: JournalImportReceipt;
      readonly ledger: JournalLedgerSnapshot;
    }>;

export interface JournalImportReviewEvidence {
  readonly receipt: JournalImportReceipt;
  /**
   * One stable execution ID per accepted source-row occurrence. Duplicates are
   * meaningful; adapter order is non-semantic and must not drive review order.
   */
  readonly occurrenceExecutionIds: readonly string[];
  /** Coherent current ledger read from the same adapter operation as the receipt evidence. */
  readonly ledger: JournalLedgerSnapshot;
}

export interface ManualExecutionCommitResult {
  readonly outcome: "committed" | "duplicate";
  readonly executionId: string;
  readonly ledger: JournalLedgerSnapshot;
}

/**
 * Read-only exact proof that one frozen prepared manual command committed.
 * Returned only when the store holds the exact submission ID, exact revision,
 * and exact canonical command for an active owned execution.
 */
export interface ManualExecutionCommitEvidence {
  readonly executionId: string;
  readonly ledger: JournalLedgerSnapshot;
}

export interface TradeReviewCommitResult {
  readonly outcome: "committed" | "duplicate";
  readonly reviewIds: readonly string[];
  readonly ledger: JournalLedgerSnapshot;
}

export interface DailyJournalCommitResult {
  readonly outcome: "committed" | "duplicate";
  readonly entryVersionId: string;
  readonly ledger: JournalLedgerSnapshot;
}

export interface PlaybookDefinitionCommitResult {
  readonly outcome: "committed" | "duplicate";
  readonly definition: JournalPlaybookDefinitionRecord;
  readonly library: readonly JournalPlaybookDefinitionRecord[];
}

export interface JournalRestoreCommitResult {
  readonly outcome: "committed" | "already-restored";
  readonly ledger: JournalLedgerSnapshot;
  readonly stateSha256: string;
  readonly reportSha256: string;
}

export interface PreparedTradeReviewBatch {
  readonly batchId: string;
  readonly revision: string;
  readonly reviews: readonly PreparedTradeReview[];
}

export interface UnacknowledgedManualExecution {
  readonly submissionId: string;
  readonly executionId: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
}

export interface ManualExecutionConflict {
  readonly code: "submission_changed" | "execution_changed";
  readonly message: string;
}

export class JournalManualExecutionError extends Error {
  constructor(readonly conflict: ManualExecutionConflict) {
    super(conflict.message);
    this.name = "JournalManualExecutionError";
  }
}

/**
 * The submission is known but predates exact recovery evidence: a legacy
 * revision-free record can never prove or disprove this exact prepared
 * command. It is never backfilled and never returns duplicate success.
 */
export class ManualExecutionExactEvidenceUnavailableError extends Error {
  constructor() {
    super(
      "This manual submission predates exact recovery evidence, so Hermes cannot confirm whether this exact save committed.",
    );
    this.name = "ManualExecutionExactEvidenceUnavailableError";
  }
}

export interface TradeReviewConflict {
  readonly code: "submission_changed" | "review_changed" | "trade_changed";
  readonly message: string;
}

export class JournalTradeReviewError extends Error {
  constructor(readonly conflict: TradeReviewConflict) {
    super(conflict.message);
    this.name = "JournalTradeReviewError";
  }
}

export interface DailyJournalConflict {
  readonly code: "submission_changed" | "entry_changed" | "workspace_changed";
  readonly message: string;
}

export class JournalDailyEntryError extends Error {
  constructor(readonly conflict: DailyJournalConflict) {
    super(conflict.message);
    this.name = "JournalDailyEntryError";
  }
}

export interface PlaybookDefinitionConflict {
  readonly code:
    | "submission_changed"
    | "definition_changed"
    | "duplicate_name"
    | "invalid_transition";
  readonly message: string;
}

export class JournalPlaybookDefinitionError extends Error {
  constructor(readonly conflict: PlaybookDefinitionConflict) {
    super(conflict.message);
    this.name = "JournalPlaybookDefinitionError";
  }
}

/**
 * The receipt is known but predates exact recovery evidence: a legacy record
 * without a receipt-owned command binding can never prove or disprove this
 * exact prepared import. It is never backfilled and never returns duplicate.
 */
export class CsvImportExactEvidenceUnavailableError extends Error {
  constructor() {
    super(
      "This CSV receipt predates exact recovery evidence, so Hermes cannot confirm whether this exact import committed.",
    );
    this.name = "CsvImportExactEvidenceUnavailableError";
  }
}

export interface CsvImportConflict {
  readonly code: "preview_changed" | "execution_changed" | "duplicate_execution";
  readonly message: string;
  readonly issues?: readonly CsvPreviewIssue[];
}

export class JournalImportError extends Error {
  constructor(readonly conflict: CsvImportConflict) {
    super(conflict.message);
    this.name = "JournalImportError";
  }
}

/**
 * The terminal outcome of one exact import rollback operation. receiptId alone
 * is the operation identity: a replay with any reason returns
 * "already-rolled-back" without comparing, replacing, or appending the first
 * stored reason. The ledger is coherent with the returned outcome.
 */
export interface ImportRollbackResult {
  readonly outcome: "rolled-back" | "already-rolled-back";
  readonly receiptId: string;
  readonly ledger: JournalLedgerSnapshot;
}

/**
 * Read-only coherent evidence for one exact receipt identity. Positively
 * distinguishes an active receipt from a terminal rolled-back receipt; a
 * terminal state carries the stored first normalized reason, or explicit null
 * for a legacy rollback that predates reason persistence. null evidence means
 * the receipt is nonexistent or the receipt/ledger projection is incoherent.
 */
export interface JournalImportRollbackEvidence {
  readonly state: "active" | "rolled-back";
  readonly receiptId: string;
  readonly reason: string | null;
  readonly ledger: JournalLedgerSnapshot;
}

export interface ImportRollbackConflict {
  readonly code: "receipt_not_found" | "invalid_reason";
  readonly message: string;
}

export class JournalImportRollbackError extends Error {
  constructor(readonly conflict: ImportRollbackConflict) {
    super(conflict.message);
    this.name = "JournalImportRollbackError";
  }
}

export interface JournalRestoreConflict {
  readonly code:
    | "invalid_archive"
    | "unsupported_payload"
    | "incompatible_schema"
    | "invalid_payload"
    | "preview_changed"
    | "journal_not_empty"
    | "verification_failed";
  readonly message: string;
}

export class JournalRestoreError extends Error {
  constructor(readonly conflict: JournalRestoreConflict) {
    super(conflict.message);
    this.name = "JournalRestoreError";
  }
}

export interface JournalStore {
  load(): Promise<JournalLedgerSnapshot>;
  /** Current heads for stable user-authored definitions, including archived entries. */
  loadPlaybookLibrary(): Promise<readonly JournalPlaybookDefinitionRecord[]>;
  /** Read-only receipt occurrence evidence; never reconstruct this link from display fields. */
  loadImportReviewEvidence(receiptId: string): Promise<JournalImportReviewEvidence>;
  /** Complete archive boundary; unlike load(), this includes immutable history. */
  exportUserData(): Promise<JournalExportArtifact>;
  prepareUserDataRestore(contents: string): Promise<PreparedJournalRestore>;
  commitUserDataRestore(command: PreparedJournalRestore): Promise<JournalRestoreCommitResult>;
  commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult>;
  /**
   * Read-only exact-evidence lookup for one frozen prepared CSV import. Returns
   * null when no exact coherent proof exists (absent, multiple, or incoherent
   * matches); a tampered command is a deterministic JournalImportError.
   */
  loadCsvImportCommitEvidence(
    command: PreparedCsvImport,
  ): Promise<CsvImportCommitEvidence | null>;
  commitManualExecution(command: PreparedManualExecution): Promise<ManualExecutionCommitResult>;
  /**
   * Read-only exact-evidence lookup for one frozen prepared command. Returns
   * null when no exact committed evidence exists (absent, legacy revision-free,
   * pending, or inactive); a stored command that conflicts with the prepared
   * revision is a deterministic JournalManualExecutionError, never a success.
   */
  loadManualExecutionCommitEvidence(
    command: PreparedManualExecution,
  ): Promise<ManualExecutionCommitEvidence | null>;
  commitTradeReviews(command: PreparedTradeReviewBatch): Promise<TradeReviewCommitResult>;
  commitDailyJournalEntry(command: PreparedDailyJournalEntry): Promise<DailyJournalCommitResult>;
  commitPlaybookDefinition(
    command: PreparedPlaybookDefinitionCommand,
  ): Promise<PlaybookDefinitionCommitResult>;
  loadUnacknowledgedManualExecutions(): Promise<readonly UnacknowledgedManualExecution[]>;
  acknowledgeManualExecution(submissionId: string): Promise<void>;
  /**
   * Terminal-operation rollback of one exact receipt. receiptId alone is the
   * operation identity: an existing rollback returns "already-rolled-back"
   * with zero clock, ID, projection, or write effects, even when the replay
   * reason differs or is invalid. A missing receipt is a deterministic
   * JournalImportRollbackError; an invalid reason is only validated for an
   * active first rollback.
   */
  rollbackImport(receiptId: string, reason: string): Promise<ImportRollbackResult>;
  /**
   * Read-only coherent evidence for one exact receipt identity, from one
   * adapter operation/snapshot. Returns null only when the receipt is
   * nonexistent or incoherent; it never writes and never generates IDs.
   */
  loadImportRollbackEvidence(
    receiptId: string,
  ): Promise<JournalImportRollbackEvidence | null>;
  close(): Promise<void>;
}
