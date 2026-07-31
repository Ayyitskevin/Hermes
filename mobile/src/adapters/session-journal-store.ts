import type {
  CsvImportCommitResult,
  DailyJournalCommitResult,
  JournalAccountRecord,
  JournalDailyEntryRecord,
  JournalImportReceipt,
  JournalImportReviewEvidence,
  JournalInstrumentRecord,
  JournalLedgerSnapshot,
  JournalPlaybookDefinitionRecord,
  JournalPlaybookRecord,
  PlaybookDefinitionCommitResult,
  JournalReviewTermCategory,
  JournalReviewTermRecord,
  JournalStore,
  JournalTradeReviewRecord,
  JournalWorkspaceRecord,
  CsvImportCommitEvidence,
  ImportRollbackResult,
  JournalImportRollbackEvidence,
  ManualExecutionCommitEvidence,
  ManualExecutionCommitResult,
  PreparedCsvImport,
  PreparedTradeReviewBatch,
  TradeReviewCommitResult,
  UnacknowledgedManualExecution,
  JournalRestoreCommitResult,
} from "../application/journal-store";
import {
  JournalDailyEntryError,
  JournalImportError,
  JournalManualExecutionError,
  JournalPlaybookDefinitionError,
  JournalRestoreError,
  JournalTradeReviewError,
  CsvImportExactEvidenceUnavailableError,
  JournalImportRollbackError,
  ManualExecutionExactEvidenceUnavailableError,
} from "../application/journal-store";
import {
  canonicalJournalArchiveJson,
  createJournalExportArtifact,
  JOURNAL_ARCHIVE_KIND,
  type JournalArchiveJson,
  type JournalExportArtifact,
} from "../application/journal-archive";
import {
  manualExecutionSourcePayloadHash,
  type PreparedManualExecution,
  verifyPreparedManualExecution,
} from "../application/prepare-manual-execution";
import {
  assertPreparedJournalRestoreRevision,
  createPreparedJournalRestore,
  type PreparedJournalRestore,
} from "../application/journal-restore";
import { verifyPreparedCsvImport } from "../application/prepare-csv-import";
import {
  PERCENT_RETURN_METRIC_ID,
  RESULT_R_METRIC_ID,
  tradeReviewBatchRevision,
  type PreparedTradeReview,
  verifyPreparedTradeReview,
} from "../application/prepare-trade-review";
import {
  type PreparedDailyJournalEntry,
  verifyPreparedDailyJournalEntry,
} from "../application/prepare-daily-journal";
import {
  type PreparedPlaybookDefinitionCommand,
  verifyPreparedPlaybookDefinition,
} from "../application/prepare-playbook-definition";
import { currencyMinorUnit } from "../core/currency";
import type {
  LedgerExecution,
  TradeNormalizationResult,
} from "../core/ledger";
import { normalizeTrades } from "../core/normalize-trades";
import {
  epochMicroseconds,
  feeMinor,
  isEmptySessionJournalPayload,
  sessionCsvReceiptAnchorMatches,
  sessionCsvReceiptFactsMatch,
  sessionCsvReceiptFactsSha256,
  sessionJournalLedgerFromPayload,
  sessionJournalPayloadFromState,
  sessionJournalPayloadsEqual,
  sessionJournalReportSha256,
  sessionPlaybookLibraryFromHistory,
  sessionJournalStateSha256,
  sessionJournalSummary,
  SessionRestoreValidationError,
  type SessionJournalState,
  type SessionPlaybookDefinitionIdentity,
  type SessionPlaybookDefinitionSubmission,
  type SessionPlaybookDefinitionVersion,
  verifySessionJournalRestore,
} from "./session-journal-restore";
import { MOBILE_SCHEMA_MIGRATIONS, sha256Hex } from "./sqlite/schema";
import { stableTradeSubjectHash } from "./sqlite/trade-subject";

interface SessionExecution extends LedgerExecution {
  readonly ledgerSequence: string;
  readonly positionEffect: "AUTO" | "OPEN" | "CLOSE";
  readonly fees: readonly NonNullable<LedgerExecution["fees"]>[number][];
  readonly sourceIdentity: string;
  readonly payloadHash: string;
  readonly receiptIds: readonly string[];
}

interface SessionManualSubmission extends UnacknowledgedManualExecution {
  acknowledged: boolean;
  /**
   * Exact prepared-command evidence recorded at commit. Both fields are null
   * for legacy records; a legacy record is never upgraded after the fact.
   */
  revision: string | null;
  command: PreparedManualExecution | null;
}

interface SessionCsvImportBinding {
  /** Exact prepared-command identity owned by one receipt; null for legacy. */
  revision: string | null;
  command: PreparedCsvImport | null;
  /**
   * Durable commit anchor: the receipt ordinal mixed into the receipt ID at
   * commit. Restore and runtime proof recompute the ID from revision, receipt
   * recorded time, and this ordinal instead of trusting mutable index fields.
   */
  receiptOrdinal: number | null;
  /** Digest of the receipt's immutable result facts; null for legacy. */
  receiptFactsSha256: string | null;
}

interface SessionReviewSubmission {
  readonly revision: string;
  readonly reviewId: string;
}

export interface SessionJournalRuntime {
  nowMs(): number;
}

const DEFAULT_RUNTIME: SessionJournalRuntime = { nowMs: () => Date.now() };

function normalizedName(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

function stableCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Order-independent exact equality for frozen prepared commands. Restored
 * payloads pass through key-sorting canonical JSON, so property insertion
 * order is not evidence; every bound field, including the revision, is.
 */
function samePreparedManualExecution(
  left: PreparedManualExecution,
  right: PreparedManualExecution,
): boolean {
  return left.submissionId === right.submissionId
    && left.accountName === right.accountName
    && left.timeZone === right.timeZone
    && left.defaultCurrency === right.defaultCurrency
    && left.symbol === right.symbol
    && left.assetClass === right.assetClass
    && left.side === right.side
    && left.positionEffect === right.positionEffect
    && left.quantity === right.quantity
    && left.price === right.price
    && left.fee === right.fee
    && left.feeMinor === right.feeMinor
    && left.minorUnit === right.minorUnit
    && left.enteredAt === right.enteredAt
    && left.executedAt === right.executedAt
    && left.occurredAtUs === right.occurredAtUs
    && left.revision === right.revision;
}

/**
 * Order-independent exact equality for frozen prepared CSV commands. Restored
 * bindings pass through key-sorting canonical JSON, so property insertion
 * order is not evidence; the complete canonical content is.
 */
function samePreparedCsvImport(
  left: PreparedCsvImport,
  right: PreparedCsvImport,
): boolean {
  return canonicalJournalArchiveJson(left as unknown as JournalArchiveJson)
    === canonicalJournalArchiveJson(right as unknown as JournalArchiveJson);
}

function tradeSubjectsForProjection(
  projection: TradeNormalizationResult,
): JournalLedgerSnapshot["tradeSubjects"] {
  return projection.trades.map((trade) => ({
    projectionTradeId: trade.id,
    tradeSubjectId: `session-trade:${stableTradeSubjectHash(trade, projection.allocations)}`,
  }));
}

function sessionReviewError(
  code: "submission_changed" | "review_changed" | "trade_changed",
  message: string,
): JournalTradeReviewError {
  return new JournalTradeReviewError({ code, message });
}

function sessionDailyEntryError(
  code: "submission_changed" | "entry_changed" | "workspace_changed",
  message: string,
): JournalDailyEntryError {
  return new JournalDailyEntryError({ code, message });
}

function sessionPlaybookDefinitionError(
  code: "submission_changed" | "definition_changed" | "duplicate_name" | "invalid_transition",
  message: string,
): JournalPlaybookDefinitionError {
  return new JournalPlaybookDefinitionError({ code, message });
}

function ensureReviewTerm(
  terms: JournalReviewTermRecord[],
  category: JournalReviewTermCategory,
  value: string,
): JournalReviewTermRecord {
  const key = normalizedName(value);
  const existing = terms.find((term) => (
    term.category === category && normalizedName(term.name) === key
  ));
  if (existing !== undefined) return existing;
  const created: JournalReviewTermRecord = Object.freeze({
    id: `session-review-term:${sha256Hex(JSON.stringify([category, key]))}`,
    category,
    name: value,
  });
  terms.push(created);
  return created;
}

function materializeReviewVocabulary(
  terms: JournalReviewTermRecord[],
  playbooks: JournalPlaybookRecord[],
  review: PreparedTradeReview,
): Pick<
  JournalTradeReviewRecord,
  "setup" | "mistakes" | "emotion" | "tags" | "playbookId" | "playbookName"
  | "playbookDefinition" | "rules"
> {
  const setup = review.setup === null
    ? null
    : ensureReviewTerm(terms, "setup", review.setup).name;
  const mistakes = review.mistakes.map((value) => (
    ensureReviewTerm(terms, "mistake", value).name
  ));
  const emotion = review.emotion === null
    ? null
    : ensureReviewTerm(terms, "emotion", review.emotion).name;
  const tags = review.tags.map((value) => ensureReviewTerm(terms, "tag", value).name);
  if (review.playbook === null) {
    return {
      setup,
      mistakes: Object.freeze(mistakes),
      emotion,
      tags: Object.freeze(tags),
      playbookId: null,
      playbookName: null,
      playbookDefinition: null,
      rules: Object.freeze([]),
    };
  }

  const playbookKey = normalizedName(review.playbook.name);
  let playbookIndex = playbooks.findIndex((candidate) => (
    normalizedName(candidate.name) === playbookKey
  ));
  if (playbookIndex < 0) {
    const playbook: JournalPlaybookRecord = Object.freeze({
      id: `session-playbook:${sha256Hex(playbookKey)}`,
      name: review.playbook.name,
      rules: Object.freeze([]),
    });
    playbooks.push(playbook);
    playbookIndex = playbooks.length - 1;
  }
  let playbook = playbooks[playbookIndex];
  if (playbook === undefined) throw new Error("A session playbook could not be materialized.");
  const playbookId = playbook.id;
  const linkedDefinition = review.playbook.definition !== null;
  const nextRules = [...playbook.rules];
  const reviewRules = review.playbook.rules.map((rule) => {
    const ruleKey = normalizedName(rule.name);
    let storedRule = nextRules.find((candidate) => normalizedName(candidate.text) === ruleKey);
    if (storedRule === undefined) {
      storedRule = Object.freeze({
        id: `session-playbook-rule:${sha256Hex(JSON.stringify([playbookId, ruleKey]))}`,
        playbookId,
        text: rule.name,
      });
      nextRules.push(storedRule);
    }
    return Object.freeze({
      ruleId: storedRule.id,
      text: linkedDefinition ? rule.name : storedRule.text,
      outcome: rule.outcome,
    });
  });
  if (nextRules.length !== playbook.rules.length) {
    playbook = Object.freeze({ ...playbook, rules: Object.freeze(nextRules) });
    playbooks[playbookIndex] = playbook;
  }
  return {
    setup,
    mistakes: Object.freeze(mistakes),
    emotion,
    tags: Object.freeze(tags),
    playbookId: playbook.id,
    playbookName: linkedDefinition ? review.playbook.name : playbook.name,
    playbookDefinition: review.playbook.definition === null
      ? null
      : Object.freeze({ ...review.playbook.definition }),
    rules: Object.freeze(reviewRules),
  };
}

function verifyTradeReviewBatch(command: PreparedTradeReviewBatch): readonly PreparedTradeReview[] {
  try {
    if (!Array.isArray(command.reviews) || command.reviews.length === 0) {
      throw new Error("A trade review batch must contain at least one reviewed command.");
    }
    const verified = command.reviews.map((review) => verifyPreparedTradeReview(review));
    if (tradeReviewBatchRevision(command.batchId, verified) !== command.revision) {
      throw new Error("Trade review batch values changed after review. Review them again.");
    }
    return verified;
  } catch (error) {
    throw sessionReviewError(
      "review_changed",
      error instanceof Error ? error.message : "The trade review batch is invalid.",
    );
  }
}
function verifiedSessionRestore(contents: string) {
  try {
    return verifySessionJournalRestore(contents);
  } catch (error) {
    if (error instanceof SessionRestoreValidationError) {
      throw new JournalRestoreError({ code: error.code, message: error.message });
    }
    throw new JournalRestoreError({
      code: "invalid_payload",
      message: error instanceof Error ? error.message : "The browser restore payload is invalid.",
    });
  }
}

function preparedSessionRestore(
  contents: string,
  candidate: ReturnType<typeof verifySessionJournalRestore>,
  target: "empty" | "already-restored",
): PreparedJournalRestore {
  return createPreparedJournalRestore(contents, {
    archiveSha256: candidate.archive.archiveSha256,
    stateSha256: candidate.stateSha256,
    reportSha256: candidate.reportSha256,
    exportedAtUs: candidate.archive.exportedAtUs,
    payloadKind: "browser-session-state",
    payloadVersion: candidate.sourcePayloadVersion,
    summary: candidate.summary,
    target,
  });
}

export class SessionJournalStore implements JournalStore {
  private workspace: JournalWorkspaceRecord | null = null;
  private accounts: JournalAccountRecord[] = [];
  private instruments: JournalInstrumentRecord[] = [];
  private executions: SessionExecution[] = [];
  private inactiveExecutions = new Map<string, SessionExecution>();
  private receipts: JournalImportReceipt[] = [];
  private receiptByRevision = new Map<string, string>();
  /** Append-only receipt-owned exact import identity; rollback never rewrites it. */
  private csvImportBindings = new Map<string, SessionCsvImportBinding>();
  private manualSubmissions = new Map<string, SessionManualSubmission>();
  /** One entry per rolled-back receipt; null marks a legacy rollback that predates reason persistence. */
  private rollbackReasons = new Map<string, string | null>();
  /** Append-only history; only reviewHeadByTradeSubjectId is projected by load(). */
  private reviewVersions: JournalTradeReviewRecord[] = [];
  private reviewHeadByTradeSubjectId = new Map<string, string>();
  private reviewTerms: JournalReviewTermRecord[] = [];
  private playbooks: JournalPlaybookRecord[] = [];
  /** Stable identities and immutable versions remain separate from review-derived vocabulary. */
  private playbookDefinitionIdentities: SessionPlaybookDefinitionIdentity[] = [];
  private playbookDefinitionVersions: SessionPlaybookDefinitionVersion[] = [];
  private playbookDefinitionHeadById = new Map<string, string>();
  private playbookDefinitionSubmissionById = new Map<
    string,
    SessionPlaybookDefinitionSubmission
  >();
  private reviewSubmissionById = new Map<string, SessionReviewSubmission>();
  /** Append-only history; only dailyEntryHeadByDate is projected by load(). */
  private dailyEntryVersions: JournalDailyEntryRecord[] = [];
  private dailyEntryHeadByDate = new Map<string, string>();
  private dailyEntrySubmissionById = new Map<string, {
    readonly revision: string;
    readonly entryVersionId: string;
  }>();
  private lastReviewRecordedAtMs = -1;
  private lastDailyEntryRecordedAtMs = -1;
  private lastPlaybookDefinitionRecordedAtMs = -1;
  private nextExecutionSequence = 1;
  private nextReceiptOrdinal = 0;
  private closed = false;

  constructor(private readonly runtime: SessionJournalRuntime = DEFAULT_RUNTIME) {}

  private sessionState(): SessionJournalState {
    return {
      workspace: this.workspace,
      accounts: this.accounts,
      instruments: this.instruments,
      executions: this.executions,
      inactiveExecutions: this.inactiveExecutions,
      receipts: this.receipts,
      receiptByRevision: this.receiptByRevision,
      csvImportBindings: this.csvImportBindings,
      manualSubmissions: this.manualSubmissions,
      rollbackReasons: this.rollbackReasons,
      reviewVersions: this.reviewVersions,
      reviewHeads: this.reviewHeadByTradeSubjectId,
      reviewTerms: this.reviewTerms,
      playbooks: this.playbooks,
      playbookDefinitionIdentities: this.playbookDefinitionIdentities,
      playbookDefinitionVersions: this.playbookDefinitionVersions,
      playbookDefinitionHeads: this.playbookDefinitionHeadById,
      playbookDefinitionSubmissions: this.playbookDefinitionSubmissionById,
      reviewSubmissions: this.reviewSubmissionById,
      dailyEntryVersions: this.dailyEntryVersions,
      dailyEntryHeads: this.dailyEntryHeadByDate,
      dailyEntrySubmissions: this.dailyEntrySubmissionById,
      lastReviewRecordedAtMs: this.lastReviewRecordedAtMs,
      lastDailyEntryRecordedAtMs: this.lastDailyEntryRecordedAtMs,
      lastPlaybookDefinitionRecordedAtMs: this.lastPlaybookDefinitionRecordedAtMs,
      nextExecutionSequence: this.nextExecutionSequence,
      nextReceiptOrdinal: this.nextReceiptOrdinal,
    };
  }

  async load(): Promise<JournalLedgerSnapshot> {
    return this.loadSnapshot();
  }

  async loadPlaybookLibrary(): Promise<readonly JournalPlaybookDefinitionRecord[]> {
    this.assertOpen();
    return sessionPlaybookLibraryFromHistory(
      this.playbookDefinitionVersions,
      this.playbookDefinitionHeadById,
    );
  }
  async loadImportReviewEvidence(receiptId: string): Promise<JournalImportReviewEvidence> {
    this.assertOpen();
    const matches = this.receipts.filter((receipt) => receipt.id === receiptId);
    const receipt = matches[0];
    if (matches.length !== 1 || receipt === undefined || receipt.rolledBackAtUs !== null) {
      throw new Error("Import review evidence requires one exact active receipt.");
    }
    const occurrenceExecutionIds = this.executions.flatMap((execution) => {
      const occurrenceCount = execution.receiptIds.filter((id) => id === receiptId).length;
      if (occurrenceCount > 0 && execution.accountId !== receipt.accountId) {
        throw new Error("Import review evidence crosses receipt accounts.");
      }
      return Array.from({ length: occurrenceCount }, () => execution.id);
    });
    const uniqueExecutionCount = new Set(occurrenceExecutionIds).size;
    if (
      occurrenceExecutionIds.length !== receipt.acceptedRows
      || uniqueExecutionCount < receipt.executionCount
      || uniqueExecutionCount > receipt.acceptedRows
    ) {
      throw new Error("Import review occurrence evidence does not reconcile with its receipt.");
    }
    const ledger = this.loadSnapshot();
    const ledgerMatches = ledger.imports.filter((candidate) => candidate.id === receiptId);
    if (ledgerMatches.length !== 1 || ledgerMatches[0] !== receipt) {
      throw new Error("Import review receipt evidence changed during the coherent read.");
    }
    return Object.freeze({
      receipt,
      occurrenceExecutionIds: Object.freeze(occurrenceExecutionIds),
      ledger,
    });
  }

  private loadSnapshot(): JournalLedgerSnapshot {
    this.assertOpen();
    const executions: readonly LedgerExecution[] = this.executions;
    const projection = normalizeTrades(executions);
    const headIds = new Set(this.reviewHeadByTradeSubjectId.values());
    const tradeReviews = this.reviewVersions
      .filter((review) => headIds.has(review.id))
      .sort((left, right) => (
        BigInt(left.recordedAtUs) < BigInt(right.recordedAtUs) ? -1
          : BigInt(left.recordedAtUs) > BigInt(right.recordedAtUs) ? 1
            : stableCompare(left.id, right.id)
      ));
    const dailyHeadIds = new Set(this.dailyEntryHeadByDate.values());
    const dailyEntries = this.dailyEntryVersions
      .filter((entry) => dailyHeadIds.has(entry.id))
      .sort((left, right) => (
        stableCompare(right.isoDate, left.isoDate)
        || stableCompare(left.id, right.id)
      ));
    return {
      workspace: this.workspace,
      accounts: [...this.accounts],
      instruments: [...this.instruments],
      executions,
      projection,
      tradeSubjects: tradeSubjectsForProjection(projection),
      tradeReviews,
      dailyEntries,
      reviewTerms: [...this.reviewTerms].sort((left, right) => (
        stableCompare(left.category, right.category)
        || stableCompare(normalizedName(left.name), normalizedName(right.name))
        || stableCompare(left.id, right.id)
      )),
      playbooks: [...this.playbooks]
        .sort((left, right) => (
          stableCompare(normalizedName(left.name), normalizedName(right.name))
          || stableCompare(left.id, right.id)
        ))
        .map((playbook) => ({ ...playbook, rules: [...playbook.rules] })),
      imports: [...this.receipts],
    };
  }
  async exportUserData(): Promise<JournalExportArtifact> {
    const payloadData = sessionJournalPayloadFromState(this.sessionState());
    const ledger = sessionJournalLedgerFromPayload(payloadData);
    const archiveData = payloadData as unknown as JournalArchiveJson;
    const stateSha256 = sessionJournalStateSha256(payloadData);
    const reportSha256 = sessionJournalReportSha256(ledger);
    const observedNowMs = this.runtime.nowMs();
    if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
      throw new Error("The browser session clock is outside the journal export range.");
    }
    return createJournalExportArtifact({
      kind: JOURNAL_ARCHIVE_KIND,
      formatVersion: 1,
      exportedAtUs: String(BigInt(observedNowMs) * 1_000n),
      source: {
        schemaUserVersion: MOBILE_SCHEMA_MIGRATIONS.at(-1)?.toVersion ?? 0,
        migrations: MOBILE_SCHEMA_MIGRATIONS.map((migration) => ({
          version: migration.toVersion,
          name: migration.name,
          checksumSha256: migration.checksumSha256,
        })),
      },
      payload: {
        kind: "browser-session-state",
        version: 5,
        data: archiveData,
      },
      attachments: { version: 1, entries: [] },
      summary: sessionJournalSummary(payloadData, ledger),
      stateSha256,
      reportSha256,
    });
  }
  async prepareUserDataRestore(contents: string): Promise<PreparedJournalRestore> {
    this.assertOpen();
    const candidate = verifiedSessionRestore(contents);
    const current = sessionJournalPayloadFromState(this.sessionState());
    const target = sessionJournalPayloadsEqual(current, candidate.payload)
      ? "already-restored"
      : isEmptySessionJournalPayload(current) ? "empty" : null;
    if (target === null) {
      throw new JournalRestoreError({
        code: "journal_not_empty",
        message: "Restore never merges or overwrites an existing browser journal.",
      });
    }
    return preparedSessionRestore(contents, candidate, target);
  }

  async commitUserDataRestore(
    command: PreparedJournalRestore,
  ): Promise<JournalRestoreCommitResult> {
    this.assertOpen();
    try {
      assertPreparedJournalRestoreRevision(command);
    } catch (error) {
      throw new JournalRestoreError({
        code: "preview_changed",
        message: error instanceof Error ? error.message : "The restore preview changed.",
      });
    }

    const candidate = verifiedSessionRestore(command.contents);
    const expected = preparedSessionRestore(
      command.contents,
      candidate,
      command.preview.target,
    );
    if (expected.revisionSha256 !== command.revisionSha256) {
      throw new JournalRestoreError({
        code: "preview_changed",
        message: "The selected archive no longer matches its verified preview.",
      });
    }

    const current = sessionJournalPayloadFromState(this.sessionState());
    if (sessionJournalPayloadsEqual(current, candidate.payload)) {
      return {
        outcome: "already-restored",
        ledger: candidate.ledger,
        stateSha256: candidate.stateSha256,
        reportSha256: candidate.reportSha256,
      };
    }
    if (!isEmptySessionJournalPayload(current)) {
      throw new JournalRestoreError({
        code: "journal_not_empty",
        message: "Restore never merges or overwrites an existing browser journal.",
      });
    }
    if (command.preview.target !== "empty") {
      throw new JournalRestoreError({
        code: "preview_changed",
        message: "The destination changed after restore preview.",
      });
    }

    const payload = candidate.payload;
    const nextWorkspace = payload.workspace;
    const nextAccounts = [...payload.accounts];
    const nextInstruments = [...payload.instruments];
    const nextExecutions = [...payload.activeExecutions];
    const nextInactiveExecutions = new Map(payload.inactiveExecutions);
    const nextReceipts = [...payload.receipts];
    const nextReceiptByRevision = new Map(payload.receiptByRevision);
    const nextCsvImportBindings = new Map(payload.csvImportBindings);
    const nextManualSubmissions = new Map(payload.manualSubmissions);
    const nextRollbackReasons = new Map(payload.rollbackReasons);
    const nextReviewVersions = [...payload.reviewVersions];
    const nextReviewHeads = new Map(payload.reviewHeads);
    const nextReviewTerms = [...payload.reviewTerms];
    const nextPlaybooks = payload.playbooks.map((playbook) => ({
      ...playbook,
      rules: [...playbook.rules],
    }));
    const nextPlaybookDefinitionIdentities = [...payload.playbookDefinitionIdentities];
    const nextPlaybookDefinitionVersions = payload.playbookDefinitionVersions.map((version) => ({
      ...version,
      rules: [...version.rules],
    }));
    const nextPlaybookDefinitionHeads = new Map(payload.playbookDefinitionHeads);
    const nextPlaybookDefinitionSubmissions = new Map(payload.playbookDefinitionSubmissions);
    const nextReviewSubmissions = new Map(payload.reviewSubmissions);
    const nextDailyEntryVersions = [...payload.dailyEntryVersions];
    const nextDailyEntryHeads = new Map(payload.dailyEntryHeads);
    const nextDailyEntrySubmissions = new Map(payload.dailyEntrySubmissions);
    const nextLastReviewRecordedAtMs = Number(payload.counters.lastReviewRecordedAtMs);
    const nextLastDailyEntryRecordedAtMs = Number(
      payload.counters.lastDailyEntryRecordedAtMs,
    );
    const nextLastPlaybookDefinitionRecordedAtMs = Number(
      payload.counters.lastPlaybookDefinitionRecordedAtMs,
    );
    const nextExecutionSequence = Number(payload.counters.nextExecutionSequence);
    const nextReceiptOrdinal = Number(payload.counters.nextReceiptOrdinal);

    // No await or user callback occurs across this complete state replacement.
    this.workspace = nextWorkspace;
    this.accounts = nextAccounts;
    this.instruments = nextInstruments;
    this.executions = nextExecutions;
    this.inactiveExecutions = nextInactiveExecutions;
    this.receipts = nextReceipts;
    this.receiptByRevision = nextReceiptByRevision;
    this.csvImportBindings = nextCsvImportBindings;
    this.manualSubmissions = nextManualSubmissions;
    this.rollbackReasons = nextRollbackReasons;
    this.reviewVersions = nextReviewVersions;
    this.reviewHeadByTradeSubjectId = nextReviewHeads;
    this.reviewTerms = nextReviewTerms;
    this.playbooks = nextPlaybooks;
    this.playbookDefinitionIdentities = nextPlaybookDefinitionIdentities;
    this.playbookDefinitionVersions = nextPlaybookDefinitionVersions;
    this.playbookDefinitionHeadById = nextPlaybookDefinitionHeads;
    this.playbookDefinitionSubmissionById = nextPlaybookDefinitionSubmissions;
    this.reviewSubmissionById = nextReviewSubmissions;
    this.dailyEntryVersions = nextDailyEntryVersions;
    this.dailyEntryHeadByDate = nextDailyEntryHeads;
    this.dailyEntrySubmissionById = nextDailyEntrySubmissions;
    this.lastReviewRecordedAtMs = nextLastReviewRecordedAtMs;
    this.lastDailyEntryRecordedAtMs = nextLastDailyEntryRecordedAtMs;
    this.lastPlaybookDefinitionRecordedAtMs = nextLastPlaybookDefinitionRecordedAtMs;
    this.nextExecutionSequence = nextExecutionSequence;
    this.nextReceiptOrdinal = nextReceiptOrdinal;

    return {
      outcome: "committed",
      ledger: candidate.ledger,
      stateSha256: candidate.stateSha256,
      reportSha256: candidate.reportSha256,
    };
  }

  async commitCsvImport(command: PreparedCsvImport): Promise<CsvImportCommitResult> {
    this.assertOpen();
    const verified = verifyPreparedCsvImport(command);
    if (verified.preview.rows.length === 0) {
      throw new JournalImportError({
        code: "preview_changed",
        message: "The CSV has no valid execution rows to import.",
        issues: verified.preview.issues,
      });
    }
    const minorUnit = currencyMinorUnit(verified.defaultCurrency);
    if (minorUnit === null) {
      throw new JournalImportError({
        code: "preview_changed",
        message: `${verified.defaultCurrency} is not yet supported by the execution ledger.`,
      });
    }
    const existingReceiptId = this.receiptByRevision.get(verified.revision);
    if (existingReceiptId !== undefined) {
      const existingReceipt = this.receipts.find((receipt) => receipt.id === existingReceiptId);
      const existingBinding = this.csvImportBindings.get(existingReceiptId);
      if (existingReceipt === undefined || existingBinding === undefined) {
        throw new Error("Session receipt index is inconsistent.");
      }
      if (existingReceipt.rolledBackAtUs === null) {
        // The revision index only nominates; the receipt-owned complete
        // command binding is the exact duplicate proof.
        if (existingBinding.revision === null || existingBinding.command === null) {
          throw new CsvImportExactEvidenceUnavailableError();
        }
        if (
          existingBinding.revision !== verified.revision
          || !samePreparedCsvImport(existingBinding.command, verified)
          || !this.csvReceiptMatchesCommand(existingReceipt, verified)
        ) {
          throw new Error("Session receipt index is inconsistent.");
        }
        return { outcome: "duplicate", receipt: existingReceipt, ledger: await this.load() };
      }
    }

    const nowMs = this.runtime.nowMs();
    const receiptOrdinal = this.nextReceiptOrdinal;
    const receiptId = `session-receipt:${sha256Hex(
      `${verified.revision}:${nowMs}:${receiptOrdinal}`,
    )}`;
    this.nextReceiptOrdinal += 1;
    const nextWorkspace = this.workspace ?? {
      id: "session-workspace",
      name: "My Journal",
      defaultCurrency: verified.defaultCurrency,
      timeZone: verified.timeZone,
    };
    if (
      nextWorkspace.defaultCurrency !== verified.defaultCurrency
      || nextWorkspace.timeZone !== verified.timeZone
    ) {
      throw new JournalImportError({
        code: "preview_changed",
        message: "This import must use the journal's existing currency and time zone.",
      });
    }

    const nextAccounts = [...this.accounts];
    let account = nextAccounts.find((candidate) => candidate.name === verified.accountName);
    if (account === undefined) {
      account = {
        id: `session-account:${sha256Hex(verified.accountName)}`,
        name: verified.accountName,
        baseCurrency: verified.defaultCurrency,
      };
      nextAccounts.push(account);
    }
    const nextInstruments = [...this.instruments];
    const nextExecutions = [...this.executions];
    const nextInactiveExecutions = new Map(this.inactiveExecutions);
    let nextExecutionSequence = this.nextExecutionSequence;
    let inserted = 0;
    const fallbackOccurrences = new Map<string, number>();

    for (const row of verified.preview.rows) {
      let instrument = nextInstruments.find((candidate) => (
        candidate.symbol === row.symbol && candidate.assetClass === "stock"
      ));
      if (instrument === undefined) {
        instrument = {
          id: `session-instrument:${sha256Hex(row.symbol)}`,
          symbol: row.symbol,
          assetClass: "stock",
          quoteCurrency: verified.defaultCurrency,
          multiplier: "1",
        };
        nextInstruments.push(instrument);
      }
      const fallbackIdentity = JSON.stringify({
        executedAt: row.executedAt,
        side: row.side,
        positionEffect: row.positionEffect,
        quantity: row.quantity,
        price: row.price,
      });
      const fallbackHash = sha256Hex(fallbackIdentity);
      const occurrenceKey = `${instrument.id}:${fallbackHash}`;
      const fallbackOrdinal = (fallbackOccurrences.get(occurrenceKey) ?? 0) + 1;
      fallbackOccurrences.set(occurrenceKey, fallbackOrdinal);
      const stableIdentity = row.executionId === null
        ? `fingerprint:${fallbackHash}:${fallbackOrdinal}`
        : `external:${row.executionId}`;
      const sourceIdentity = row.executionId === null
        ? `${account.id}:${instrument.id}:${stableIdentity}`
        : `${account.id}:${stableIdentity}`;
      const payloadHash = sha256Hex(JSON.stringify({
        executionId: row.executionId,
        symbol: row.symbol,
        side: row.side,
        positionEffect: row.positionEffect,
        quantity: row.quantity,
        price: row.price,
        fee: row.fee,
        currency: row.currency,
        executedAt: row.executedAt,
      }));
      const existingIndex = nextExecutions.findIndex((execution) => (
        execution.sourceIdentity === sourceIdentity
      ));
      const existing = nextExecutions[existingIndex];
      if (existing !== undefined) {
        if (existing.payloadHash !== payloadHash) {
          throw new JournalImportError({
            code: "execution_changed",
            message: `Row ${row.source.logicalRow} conflicts with an existing execution from the same source.`,
          });
        }
        nextExecutions[existingIndex] = {
          ...existing,
          receiptIds: [...existing.receiptIds, receiptId],
        };
        continue;
      }
      const inactive = nextInactiveExecutions.get(sourceIdentity);
      if (inactive !== undefined) {
        if (inactive.payloadHash !== payloadHash) {
          throw new JournalImportError({
            code: "execution_changed",
            message: `Row ${row.source.logicalRow} conflicts with a rolled-back execution from the same source.`,
          });
        }
        nextInactiveExecutions.delete(sourceIdentity);
        nextExecutions.push({ ...inactive, receiptIds: [receiptId] });
        inserted += 1;
        continue;
      }
      const costMinor = feeMinor(row.fee, minorUnit);
      nextExecutions.push({
        id: `session-execution:${sha256Hex(`${account.id}:${instrument.id}:${sourceIdentity}`)}`,
        accountId: account.id,
        instrumentId: instrument.id,
        occurredAtUs: epochMicroseconds(row.executedAt),
        ledgerSequence: String(nextExecutionSequence),
        side: row.side === "buy" ? "BUY" : "SELL",
        positionEffect: row.positionEffect === "unspecified"
          ? "AUTO"
          : row.positionEffect === "open" ? "OPEN" : "CLOSE",
        quantity: row.quantity,
        price: row.price,
        quoteCurrency: row.currency,
        multiplier: "1",
        fees: costMinor === "0" ? [] : [{
          category: "COMMISSION",
          currency: row.currency,
          costMinor,
          minorUnit,
        }],
        sourceIdentity,
        payloadHash,
        receiptIds: [receiptId],
      });
      nextExecutionSequence += 1;
      inserted += 1;
    }

    normalizeTrades(nextExecutions);
    const receipt: JournalImportReceipt = {
      id: receiptId,
      accountId: account.id,
      accountName: account.name,
      sourceName: verified.sourceName,
      importedAtUs: `${nowMs}000`,
      sourceRows: verified.preview.totalDataRows,
      acceptedRows: verified.preview.validRows,
      rejectedRows: verified.preview.rejectedRows,
      skippedRows: verified.preview.skippedRows,
      warningCount: verified.preview.issues.filter((issue) => issue.severity === "warning").length
        + (verified.preview.rows.length - inserted),
      executionCount: inserted,
      rolledBackAtUs: null,
    };

    this.workspace = nextWorkspace;
    this.accounts = nextAccounts;
    this.instruments = nextInstruments;
    this.executions = nextExecutions;
    this.inactiveExecutions = nextInactiveExecutions;
    this.nextExecutionSequence = nextExecutionSequence;
    this.receipts = [receipt, ...this.receipts];
    this.receiptByRevision.set(verified.revision, receipt.id);
    this.csvImportBindings.set(receiptId, {
      revision: verified.revision,
      command: verified,
      receiptOrdinal,
      receiptFactsSha256: sessionCsvReceiptFactsSha256(receipt),
    });
    return { outcome: "committed", receipt, ledger: await this.load() };
  }

  /**
   * Independent exact bind between one receipt and the complete verified
   * command: workspace/account identity, row counts, warning formula, and a
   * per-row execution content multiset derived exactly as commit derives it.
   * The revision index may nominate a receipt; it is never proof on its own.
   */
  private csvReceiptMatchesCommand(
    receipt: JournalImportReceipt,
    verified: PreparedCsvImport,
  ): boolean {
    // The receipt-owned complete command binding is the identity proof;
    // everything below is receipt/ledger coherence, never identity inference.
    const binding = this.csvImportBindings.get(receipt.id);
    if (
      binding === undefined
      || binding.revision !== verified.revision
      || binding.command === null
      || !samePreparedCsvImport(binding.command, verified)
      || !sessionCsvReceiptAnchorMatches(receipt, binding)
    ) {
      return false;
    }
    return sessionCsvReceiptFactsMatch(
      {
        workspace: this.workspace,
        accounts: this.accounts,
        instruments: this.instruments,
        activeExecutions: this.executions,
        inactiveExecutions: this.inactiveExecutions,
        receiptCount: this.receipts.length,
      },
      receipt,
      verified,
    );
  }

  async loadCsvImportCommitEvidence(
    command: PreparedCsvImport,
  ): Promise<CsvImportCommitEvidence | null> {
    this.assertOpen();
    const verified = verifyPreparedCsvImport(command);
    if (verified.preview.rows.length === 0) {
      throw new JournalImportError({
        code: "preview_changed",
        message: "The CSV has no valid execution rows to import.",
        issues: verified.preview.issues,
      });
    }
    const activeMatches = this.receipts.filter((receipt) => (
      receipt.rolledBackAtUs === null && this.csvReceiptMatchesCommand(receipt, verified)
    ));
    if (activeMatches.length > 1) return null;
    const active = activeMatches[0];
    if (active !== undefined) {
      const indexedReceiptId = this.receiptByRevision.get(verified.revision);
      // An active exact receipt without its index entry, or an index rebound
      // to another receipt, is incoherent — never proof.
      if (indexedReceiptId !== active.id) return null;
      const ledger = await this.load();
      const ledgerMatches = ledger.imports.filter((candidate) => candidate.id === active.id);
      if (ledgerMatches.length !== 1 || ledgerMatches[0] !== active) return null;
      return Object.freeze({ status: "active" as const, receipt: active, ledger });
    }
    // Several exact historical receipts are legitimate after rollback/reimport
    // cycles: classify the newest coherent one by numeric receipt recorded
    // time — never rollback time, never lexical decimal comparison — then by
    // stable receipt ID. Malformed timestamps fail closed as generic errors.
    const rolledBackMatches = this.receipts
      .filter((receipt) => (
        receipt.rolledBackAtUs !== null && this.csvReceiptMatchesCommand(receipt, verified)
      ))
      .sort((left, right) => {
        const leftMs = BigInt(left.importedAtUs);
        const rightMs = BigInt(right.importedAtUs);
        if (rightMs !== leftMs) return rightMs > leftMs ? 1 : -1;
        return stableCompare(right.id, left.id);
      });
    const rolledBack = rolledBackMatches[0];
    if (rolledBack === undefined) return null;
    const ledger = await this.load();
    const ledgerMatches = ledger.imports.filter((candidate) => candidate.id === rolledBack.id);
    if (ledgerMatches.length !== 1 || ledgerMatches[0] !== rolledBack) return null;
    return Object.freeze({ status: "rolled-back" as const, receipt: rolledBack, ledger });
  }

  async commitManualExecution(
    command: PreparedManualExecution,
  ): Promise<ManualExecutionCommitResult> {
    this.assertOpen();
    const verified = verifyPreparedManualExecution(command);
    const nextWorkspace = this.workspace ?? {
      id: "session-workspace",
      name: "My Journal",
      defaultCurrency: verified.defaultCurrency,
      timeZone: verified.timeZone,
    };
    if (
      nextWorkspace.defaultCurrency !== verified.defaultCurrency
      || nextWorkspace.timeZone !== verified.timeZone
    ) {
      throw new JournalManualExecutionError({
        code: "submission_changed",
        message: "This execution must use the journal's existing currency and time zone.",
      });
    }

    const nextAccounts = [...this.accounts];
    let account = nextAccounts.find((candidate) => candidate.name === verified.accountName);
    if (account === undefined) {
      account = {
        id: `session-account:${sha256Hex(verified.accountName)}`,
        name: verified.accountName,
        baseCurrency: verified.defaultCurrency,
      };
      nextAccounts.push(account);
    } else if (account.baseCurrency !== verified.defaultCurrency) {
      throw new JournalManualExecutionError({
        code: "submission_changed",
        message: "The selected account uses a different journal currency.",
      });
    }

    const nextInstruments = [...this.instruments];
    let instrument = nextInstruments.find((candidate) => (
      candidate.symbol === verified.symbol && candidate.assetClass === verified.assetClass
    ));
    if (instrument === undefined) {
      instrument = {
        id: `session-instrument:${sha256Hex(`${verified.assetClass}:${verified.symbol}`)}`,
        symbol: verified.symbol,
        assetClass: verified.assetClass,
        quoteCurrency: verified.defaultCurrency,
        multiplier: "1",
      };
      nextInstruments.push(instrument);
    } else if (
      instrument.quoteCurrency !== verified.defaultCurrency
      || instrument.multiplier !== "1"
    ) {
      throw new JournalManualExecutionError({
        code: "submission_changed",
        message: `Instrument ${verified.symbol} conflicts with its existing ledger metadata.`,
      });
    }

    const sourceIdentity = `manual:v1:${verified.submissionId}`;
    const payloadHash = manualExecutionSourcePayloadHash(verified, account.id, instrument.id);
    // An equivalent execution payload is not exact proof: the frozen command
    // binds enteredAt/timeZone detail the execution row cannot reconstruct.
    const recordedSubmission = this.manualSubmissions.get(verified.submissionId);
    if (recordedSubmission !== undefined) {
      if (recordedSubmission.revision === null || recordedSubmission.command === null) {
        throw new ManualExecutionExactEvidenceUnavailableError();
      }
      if (
        recordedSubmission.revision !== verified.revision
        || !samePreparedManualExecution(recordedSubmission.command, verified)
      ) {
        throw new JournalManualExecutionError({
          code: "submission_changed",
          message: "This manual submission was already saved with different reviewed values.",
        });
      }
    }
    const existing = this.executions.find((execution) => (
      execution.sourceIdentity === sourceIdentity
    )) ?? this.inactiveExecutions.get(sourceIdentity);
    if (existing !== undefined) {
      if (recordedSubmission === undefined) {
        throw new Error("A committed manual execution lost its submission record.");
      }
      if (existing.payloadHash !== payloadHash) {
        throw new JournalManualExecutionError({
          code: "execution_changed",
          message: "This manual submission was already saved with different execution values.",
        });
      }
      if (this.inactiveExecutions.has(sourceIdentity)) {
        throw new JournalManualExecutionError({
          code: "execution_changed",
          message: "This manual submission was superseded and cannot be replayed.",
        });
      }
      return { outcome: "duplicate", executionId: existing.id, ledger: await this.load() };
    }

    const nextExecutions = [...this.executions, {
      id: `session-execution:${sha256Hex(sourceIdentity)}`,
      accountId: account.id,
      instrumentId: instrument.id,
      occurredAtUs: verified.occurredAtUs,
      ledgerSequence: String(this.nextExecutionSequence),
      side: verified.side,
      positionEffect: verified.positionEffect,
      quantity: verified.quantity,
      price: verified.price,
      quoteCurrency: verified.defaultCurrency,
      multiplier: "1",
      fees: verified.feeMinor === "0" ? [] : [{
        category: "COMMISSION" as const,
        currency: verified.defaultCurrency,
        costMinor: verified.feeMinor,
        minorUnit: verified.minorUnit,
      }],
      sourceIdentity,
      payloadHash,
      receiptIds: [],
    }];
    // A normalization rejection is a deterministic property of the exact
    // command and ledger, never a retryable transport failure.
    try {
      normalizeTrades(nextExecutions);
    } catch (error) {
      throw new JournalManualExecutionError({
        code: "execution_changed",
        message: error instanceof Error ? error.message : "The manual execution is invalid.",
      });
    }
    this.workspace = nextWorkspace;
    this.accounts = nextAccounts;
    this.instruments = nextInstruments;
    this.executions = nextExecutions;
    this.nextExecutionSequence += 1;
    const executionId = nextExecutions.at(-1)?.id;
    if (executionId === undefined) {
      throw new Error("The committed session execution could not be identified.");
    }
    this.manualSubmissions.set(verified.submissionId, {
      submissionId: verified.submissionId,
      executionId,
      symbol: verified.symbol,
      side: verified.side,
      acknowledged: false,
      revision: verified.revision,
      command: verified,
    });
    return {
      outcome: "committed",
      executionId,
      ledger: await this.load(),
    };
  }

  async loadManualExecutionCommitEvidence(
    command: PreparedManualExecution,
  ): Promise<ManualExecutionCommitEvidence | null> {
    this.assertOpen();
    const verified = verifyPreparedManualExecution(command);
    const submission = this.manualSubmissions.get(verified.submissionId);
    if (submission === undefined) return null;
    // Legacy revision-free evidence is never proof of this exact command.
    if (submission.revision === null || submission.command === null) return null;
    if (
      submission.revision !== verified.revision
      || !samePreparedManualExecution(submission.command, verified)
    ) {
      throw new JournalManualExecutionError({
        code: "submission_changed",
        message: "This manual submission was already saved with different reviewed values.",
      });
    }
    const execution = this.executions.find((candidate) => (
      candidate.id === submission.executionId
    ));
    const instrument = execution === undefined
      ? undefined
      : this.instruments.find((candidate) => candidate.id === execution.instrumentId);
    if (
      execution === undefined
      || instrument === undefined
      || execution.sourceIdentity !== `manual:v1:${verified.submissionId}`
      || instrument.multiplier !== "1"
      || execution.multiplier !== "1"
      || execution.payloadHash !== manualExecutionSourcePayloadHash(
        verified,
        execution.accountId,
        execution.instrumentId,
      )
    ) {
      return null;
    }
    return { executionId: execution.id, ledger: await this.load() };
  }

  async commitTradeReviews(command: PreparedTradeReviewBatch): Promise<TradeReviewCommitResult> {
    this.assertOpen();
    const reviews = verifyTradeReviewBatch(command);
    const projection = normalizeTrades(this.executions);
    const activeTradeBySubjectId = new Map(
      tradeSubjectsForProjection(projection).map((subject) => {
        const trade = projection.trades.find((candidate) => (
          candidate.id === subject.projectionTradeId
        ));
        if (trade === undefined) throw new Error("A session trade subject lost its projection.");
        return [subject.tradeSubjectId, trade] as const;
      }),
    );
    const batchSubmissionIds = new Set<string>();
    const batchSubjectIds = new Set<string>();
    const existingReviewIds = new Map<string, string>();
    const newReviews: PreparedTradeReview[] = [];

    for (const review of reviews) {
      if (batchSubmissionIds.has(review.submissionId)) {
        throw sessionReviewError(
          "submission_changed",
          "A trade review submission can appear only once in an atomic batch.",
        );
      }
      batchSubmissionIds.add(review.submissionId);
      if (batchSubjectIds.has(review.tradeSubjectId)) {
        throw sessionReviewError(
          "review_changed",
          "An atomic batch can create only one new head for each trade.",
        );
      }
      batchSubjectIds.add(review.tradeSubjectId);

      const priorSubmission = this.reviewSubmissionById.get(review.submissionId);
      if (priorSubmission !== undefined) {
        if (priorSubmission.revision !== review.revision) {
          throw sessionReviewError(
            "submission_changed",
            "This trade review submission was already saved with different values.",
          );
        }
        existingReviewIds.set(review.submissionId, priorSubmission.reviewId);
        continue;
      }

      const definitionReference = review.playbook?.definition ?? null;
      if (definitionReference !== null) {
        const storedDefinition = this.playbookDefinitionVersions.find((version) => (
          version.versionId === definitionReference.versionId
        ));
        const snapshotRules = review.playbook?.rules.map((rule) => rule.name) ?? [];
        const rulesMatch = storedDefinition !== undefined
          && storedDefinition.rules.length === snapshotRules.length
          && storedDefinition.rules.every((rule, index) => rule === snapshotRules[index]);
        if (
          storedDefinition === undefined
          || storedDefinition.playbookId !== definitionReference.id
          || storedDefinition.revision !== definitionReference.revision
          || storedDefinition.name !== review.playbook?.name
          || !rulesMatch
        ) {
          throw sessionReviewError(
            "review_changed",
            "The selected playbook definition version no longer matches this review draft.",
          );
        }
      }

      const activeTrade = activeTradeBySubjectId.get(review.tradeSubjectId);
      if (activeTrade === undefined) {
        throw sessionReviewError(
          "trade_changed",
          "This trade is no longer part of the active immutable ledger projection.",
        );
      }
      if (
        review.initialRisk !== null
        && review.initialRisk.currency !== activeTrade.quoteCurrency
      ) {
        throw sessionReviewError(
          "trade_changed",
          `Initial risk must use this trade's ${activeTrade.quoteCurrency} P&L currency.`,
        );
      }

      const currentHeadId = this.reviewHeadByTradeSubjectId.get(review.tradeSubjectId) ?? null;
      if (currentHeadId !== review.expectedPreviousReviewId) {
        throw sessionReviewError(
          "review_changed",
          "This trade review changed after it was opened. Reload the latest review before saving.",
        );
      }
      newReviews.push(review);
    }

    if (existingReviewIds.size > 0 && newReviews.length > 0) {
      throw sessionReviewError(
        "submission_changed",
        "An atomic review batch cannot mix saved and unsaved submissions.",
      );
    }
    if (newReviews.length === 0) {
      return {
        outcome: "duplicate",
        reviewIds: reviews.map((review) => {
          const id = existingReviewIds.get(review.submissionId);
          if (id === undefined) throw new Error("A duplicate session review lost its version ID.");
          return id;
        }),
        ledger: await this.load(),
      };
    }

    const observedNowMs = this.runtime.nowMs();
    if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
      throw sessionReviewError(
        "submission_changed",
        "The browser session clock is outside the journal range.",
      );
    }
    const firstRecordedAtMs = Math.max(observedNowMs, this.lastReviewRecordedAtMs + 1);
    if (!Number.isSafeInteger(firstRecordedAtMs + newReviews.length - 1)) {
      throw sessionReviewError(
        "submission_changed",
        "The browser session exhausted the review timestamp range.",
      );
    }

    const nextReviewVersions = [...this.reviewVersions];
    const nextHeads = new Map(this.reviewHeadByTradeSubjectId);
    const nextTerms = [...this.reviewTerms];
    const nextPlaybooks = this.playbooks.map((playbook) => ({
      ...playbook,
      rules: [...playbook.rules],
    }));
    const nextSubmissions = new Map(this.reviewSubmissionById);
    const createdReviewIdBySubmission = new Map<string, string>();

    newReviews.forEach((review, index) => {
      const previousReviewId = nextHeads.get(review.tradeSubjectId) ?? null;
      const previousReview = previousReviewId === null
        ? null
        : nextReviewVersions.find((candidate) => candidate.id === previousReviewId) ?? null;
      if (previousReviewId !== null && previousReview === null) {
        throw new Error("A session trade-review head lost its immutable version.");
      }
      const version = (previousReview?.version ?? 0) + 1;
      if (!Number.isSafeInteger(version)) {
        throw sessionReviewError("review_changed", "This trade exhausted its review version range.");
      }
      const recordedAtMs = firstRecordedAtMs + index;
      const recordedAtUs = `${recordedAtMs}000`;
      const vocabulary = materializeReviewVocabulary(nextTerms, nextPlaybooks, review);
      const reviewId = `session-review:${sha256Hex(JSON.stringify([
        review.tradeSubjectId,
        review.submissionId,
        review.revision,
      ]))}`;
      const created: JournalTradeReviewRecord = Object.freeze({
        id: reviewId,
        tradeSubjectId: review.tradeSubjectId,
        version,
        state: review.state,
        revision: review.revision,
        note: review.note,
        ...vocabulary,
        initialRisk: review.initialRisk === null
          ? null
          : Object.freeze({ amount: review.initialRisk.amount, currency: review.initialRisk.currency }),
        plannedStop: review.plannedStop,
        resultRMetricId: RESULT_R_METRIC_ID,
        resultRMetricVersion: review.resultRVersion,
        percentReturnMetricId: PERCENT_RETURN_METRIC_ID,
        percentReturnMetricVersion: review.percentReturnVersion,
        recordedAtUs,
        completedAtUs: review.state === "completed" ? recordedAtUs : null,
      });
      nextReviewVersions.push(created);
      nextHeads.set(review.tradeSubjectId, reviewId);
      nextSubmissions.set(review.submissionId, {
        revision: review.revision,
        reviewId,
      });
      createdReviewIdBySubmission.set(review.submissionId, reviewId);
    });

    this.reviewVersions = nextReviewVersions;
    this.reviewHeadByTradeSubjectId = nextHeads;
    this.reviewTerms = nextTerms;
    this.playbooks = nextPlaybooks;
    this.reviewSubmissionById = nextSubmissions;
    this.lastReviewRecordedAtMs = firstRecordedAtMs + newReviews.length - 1;
    return {
      outcome: "committed",
      reviewIds: reviews.map((review) => (
        existingReviewIds.get(review.submissionId)
          ?? createdReviewIdBySubmission.get(review.submissionId)
          ?? (() => { throw new Error("A committed session review lost its version ID."); })()
      )),
      ledger: await this.load(),
    };
  }

  async commitPlaybookDefinition(
    command: PreparedPlaybookDefinitionCommand,
  ): Promise<PlaybookDefinitionCommitResult> {
    this.assertOpen();
    let definition: PreparedPlaybookDefinitionCommand;
    try {
      definition = verifyPreparedPlaybookDefinition(command);
    } catch (error) {
      throw sessionPlaybookDefinitionError(
        "definition_changed",
        error instanceof Error ? error.message : "The playbook definition is invalid.",
      );
    }

    const priorSubmission = this.playbookDefinitionSubmissionById.get(
      definition.submissionId,
    );
    if (priorSubmission !== undefined) {
      if (priorSubmission.revision !== definition.revision) {
        throw sessionPlaybookDefinitionError(
          "submission_changed",
          "This playbook submission was already saved with different values.",
        );
      }
      const priorVersion = this.playbookDefinitionVersions.find((version) => (
        version.versionId === priorSubmission.versionId
      ));
      if (priorVersion === undefined) {
        throw new Error("A playbook submission lost its immutable version.");
      }
      const library = await this.loadPlaybookLibrary();
      const submitted = sessionPlaybookLibraryFromHistory(
        this.playbookDefinitionVersions,
        [[priorVersion.playbookId, priorVersion.versionId]],
      )[0];
      if (submitted === undefined) {
        throw new Error("A duplicate playbook submission lost its immutable definition.");
      }
      return Object.freeze({ outcome: "duplicate", definition: submitted, library });
    }

    const identity = this.playbookDefinitionIdentities.find((candidate) => (
      candidate.id === definition.playbookId
    ));
    const currentHeadId = this.playbookDefinitionHeadById.get(definition.playbookId);
    const currentVersion = currentHeadId === undefined
      ? undefined
      : this.playbookDefinitionVersions.find((version) => version.versionId === currentHeadId);
    if (definition.action === "create") {
      if (
        identity !== undefined
        || currentHeadId !== undefined
        || definition.expectedPreviousVersionId !== null
      ) {
        throw sessionPlaybookDefinitionError(
          "definition_changed",
          "This playbook identity already exists. Create it with a new submission.",
        );
      }
    } else if (
      identity === undefined
      || currentHeadId === undefined
      || currentVersion === undefined
      || currentHeadId !== definition.expectedPreviousVersionId
    ) {
      throw sessionPlaybookDefinitionError(
        "definition_changed",
        "This playbook changed after it was opened. Reload the latest definition.",
      );
    }

    if (this.playbookDefinitionVersions.some((version) => (
      version.versionId === definition.versionId
    ))) {
      throw sessionPlaybookDefinitionError(
        "definition_changed",
        "This playbook version identity is already in use.",
      );
    }

    if (currentVersion !== undefined) {
      const sameRules = currentVersion.rules.length === definition.rules.length
        && currentVersion.rules.every((rule, index) => rule === definition.rules[index]?.text);
      const unchangedContent = currentVersion.name === definition.name && sameRules;
      const validTransition = definition.action === "edit"
        ? currentVersion.state === "active" && definition.state === "active"
        : definition.action === "archive"
          ? currentVersion.state === "active"
            && definition.state === "archived"
            && unchangedContent
          : definition.action === "restore"
            && currentVersion.state === "archived"
            && definition.state === "active"
            && unchangedContent;
      if (!validTransition) {
        throw sessionPlaybookDefinitionError(
          "invalid_transition",
          "The requested playbook lifecycle transition is not valid for its current head.",
        );
      }
    }

    const currentLibrary = sessionPlaybookLibraryFromHistory(
      this.playbookDefinitionVersions,
      this.playbookDefinitionHeadById,
    );
    const duplicateName = currentLibrary.find((candidate) => (
      candidate.id !== definition.playbookId
      && normalizedName(candidate.name) === definition.normalizedName
    ));
    if (duplicateName !== undefined) {
      throw sessionPlaybookDefinitionError(
        "duplicate_name",
        "Another active or archived playbook already uses this name.",
      );
    }

    const observedNowMs = this.runtime.nowMs();
    if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
      throw sessionPlaybookDefinitionError(
        "submission_changed",
        "The browser session clock is outside the playbook definition range.",
      );
    }
    const recordedAtMs = Math.max(
      observedNowMs,
      this.lastPlaybookDefinitionRecordedAtMs + 1,
    );
    const versionNumber = (currentVersion?.version ?? 0) + 1;
    if (!Number.isSafeInteger(recordedAtMs) || !Number.isSafeInteger(versionNumber)) {
      throw sessionPlaybookDefinitionError(
        "definition_changed",
        "This playbook exhausted its immutable version range.",
      );
    }
    const recordedAtUs = `${recordedAtMs}000`;
    const createdVersion: SessionPlaybookDefinitionVersion = Object.freeze({
      playbookId: definition.playbookId,
      versionId: definition.versionId,
      version: versionNumber,
      action: definition.action,
      expectedPreviousVersionId: definition.expectedPreviousVersionId,
      revision: definition.revision,
      name: definition.name,
      state: definition.state,
      rules: Object.freeze(definition.rules.map((rule) => rule.text)),
      recordedAtUs,
    });
    const nextIdentities = definition.action === "create"
      ? [...this.playbookDefinitionIdentities, Object.freeze({
          id: definition.playbookId,
          createdAtUs: recordedAtUs,
        })]
      : [...this.playbookDefinitionIdentities];
    const nextVersions = [...this.playbookDefinitionVersions, createdVersion];
    const nextHeads = new Map(this.playbookDefinitionHeadById);
    nextHeads.set(definition.playbookId, definition.versionId);
    const nextSubmissions = new Map(this.playbookDefinitionSubmissionById);
    nextSubmissions.set(definition.submissionId, Object.freeze({
      revision: definition.revision,
      versionId: definition.versionId,
    }));
    const nextLibrary = sessionPlaybookLibraryFromHistory(nextVersions, nextHeads);
    const current = nextLibrary.find((candidate) => candidate.id === definition.playbookId);
    if (current === undefined) {
      throw new Error("The committed playbook definition lost its current head.");
    }

    // Copy-and-swap only after every command, transition, and projection check succeeds.
    this.playbookDefinitionIdentities = nextIdentities;
    this.playbookDefinitionVersions = nextVersions;
    this.playbookDefinitionHeadById = nextHeads;
    this.playbookDefinitionSubmissionById = nextSubmissions;
    this.lastPlaybookDefinitionRecordedAtMs = recordedAtMs;
    return Object.freeze({ outcome: "committed", definition: current, library: nextLibrary });
  }
  async commitDailyJournalEntry(
    command: PreparedDailyJournalEntry,
  ): Promise<DailyJournalCommitResult> {
    this.assertOpen();
    let entry: PreparedDailyJournalEntry;
    try {
      entry = verifyPreparedDailyJournalEntry(command);
    } catch (error) {
      throw sessionDailyEntryError(
        "entry_changed",
        error instanceof Error ? error.message : "The daily reflection is invalid.",
      );
    }
    if (this.workspace === null) {
      throw sessionDailyEntryError(
        "workspace_changed",
        "Add or import an execution before saving a daily reflection.",
      );
    }

    const priorSubmission = this.dailyEntrySubmissionById.get(entry.submissionId);
    if (priorSubmission !== undefined) {
      if (priorSubmission.revision !== entry.revision) {
        throw sessionDailyEntryError(
          "submission_changed",
          "This daily-reflection submission was already saved with different values.",
        );
      }
      return {
        outcome: "duplicate",
        entryVersionId: priorSubmission.entryVersionId,
        ledger: await this.load(),
      };
    }

    const currentHeadId = this.dailyEntryHeadByDate.get(entry.isoDate) ?? null;
    if (currentHeadId !== entry.expectedPreviousEntryId) {
      throw sessionDailyEntryError(
        "entry_changed",
        "This daily reflection changed after it was opened. Reload it before saving.",
      );
    }
    const previous = currentHeadId === null
      ? null
      : this.dailyEntryVersions.find((candidate) => candidate.id === currentHeadId) ?? null;
    if (currentHeadId !== null && previous === null) {
      throw new Error("A session daily-entry head lost its immutable version.");
    }
    const version = (previous?.version ?? 0) + 1;
    if (!Number.isSafeInteger(version)) {
      throw sessionDailyEntryError(
        "entry_changed",
        "This date exhausted its daily-reflection version range.",
      );
    }

    const observedNowMs = this.runtime.nowMs();
    if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
      throw sessionDailyEntryError(
        "submission_changed",
        "The browser session clock is outside the daily-journal range.",
      );
    }
    const recordedAtMs = Math.max(
      observedNowMs,
      this.lastDailyEntryRecordedAtMs + 1,
      previous === null ? 0 : Number(BigInt(previous.recordedAtUs) / 1_000n),
    );
    if (!Number.isSafeInteger(recordedAtMs)) {
      throw sessionDailyEntryError(
        "submission_changed",
        "The browser session exhausted the daily-journal timestamp range.",
      );
    }

    const nextTerms = [...this.reviewTerms];
    const emotion = entry.emotion === null
      ? null
      : ensureReviewTerm(nextTerms, "emotion", entry.emotion).name;
    const tags = entry.tags.map((tag) => ensureReviewTerm(nextTerms, "tag", tag).name);
    const recordedAtUs = `${recordedAtMs}000`;
    const entryVersionId = `session-daily-entry:${sha256Hex(JSON.stringify([
      entry.isoDate,
      entry.submissionId,
      entry.revision,
    ]))}`;
    const created: JournalDailyEntryRecord = Object.freeze({
      id: entryVersionId,
      isoDate: entry.isoDate,
      version,
      state: entry.state,
      revision: entry.revision,
      title: entry.title,
      note: entry.note,
      emotion,
      processScorePct: entry.processScorePct,
      tags: Object.freeze(tags),
      recordedAtUs,
      completedAtUs: entry.state === "completed" ? recordedAtUs : null,
    });

    const nextVersions = [...this.dailyEntryVersions, created];
    const nextHeads = new Map(this.dailyEntryHeadByDate);
    nextHeads.set(entry.isoDate, entryVersionId);
    const nextSubmissions = new Map(this.dailyEntrySubmissionById);
    nextSubmissions.set(entry.submissionId, {
      revision: entry.revision,
      entryVersionId,
    });

    this.reviewTerms = nextTerms;
    this.dailyEntryVersions = nextVersions;
    this.dailyEntryHeadByDate = nextHeads;
    this.dailyEntrySubmissionById = nextSubmissions;
    this.lastDailyEntryRecordedAtMs = recordedAtMs;
    return {
      outcome: "committed",
      entryVersionId,
      ledger: await this.load(),
    };
  }

  async loadUnacknowledgedManualExecutions(): Promise<readonly UnacknowledgedManualExecution[]> {
    this.assertOpen();
    return [...this.manualSubmissions.values()]
      .filter((submission) => !submission.acknowledged)
      .map(({ acknowledged: _acknowledged, revision: _revision, command: _command, ...submission }) => submission);
  }

  async acknowledgeManualExecution(submissionId: string): Promise<void> {
    this.assertOpen();
    const submission = this.manualSubmissions.get(submissionId);
    if (submission === undefined) {
      throw new Error("The manual execution confirmation is missing.");
    }
    this.manualSubmissions.set(submissionId, { ...submission, acknowledged: true });
  }

  async rollbackImport(receiptId: string, reason: string): Promise<ImportRollbackResult> {
    this.assertOpen();
    // receiptId alone is the terminal operation identity: resolve existence
    // and terminal state before validating the proposed reason.
    const receiptIndex = this.receipts.findIndex((receipt) => receipt.id === receiptId);
    const receipt = this.receipts[receiptIndex];
    if (receipt === undefined) {
      throw new JournalImportRollbackError({
        code: "receipt_not_found",
        message: "The import receipt is missing.",
      });
    }
    if (receipt.rolledBackAtUs !== null) {
      // Terminal replay: zero clock, ID, projection, or write effects, and the
      // first stored reason is never compared, replaced, or appended — even
      // when the replay reason differs or is otherwise invalid. The explicit
      // reason entry (a legacy null included) must exist: an incoherent
      // missing entry is never a success.
      if (!this.rollbackReasons.has(receiptId)) {
        throw new Error("The rolled-back receipt is missing its rollback reason entry.");
      }
      return Object.freeze({
        outcome: "already-rolled-back",
        receiptId,
        ledger: await this.load(),
      });
    }
    const normalizedReason = reason.trim();
    if (normalizedReason.length < 3 || normalizedReason.length > 500) {
      throw new JournalImportRollbackError({
        code: "invalid_reason",
        message: "Rollback reason must contain 3-500 characters.",
      });
    }
    const nextInactiveExecutions = new Map(this.inactiveExecutions);
    const nextExecutions = this.executions.flatMap((execution) => {
      if (!execution.receiptIds.includes(receiptId)) return [execution];
      const remainingReceiptIds = execution.receiptIds.filter((id) => id !== receiptId);
      if (remainingReceiptIds.length !== 0) {
        return [{ ...execution, receiptIds: remainingReceiptIds }];
      }
      nextInactiveExecutions.set(execution.sourceIdentity, { ...execution, receiptIds: [] });
      return [];
    });
    normalizeTrades(nextExecutions);
    const observedNowMs = this.runtime.nowMs();
    if (!Number.isSafeInteger(observedNowMs) || observedNowMs < 0) {
      throw new Error("The browser session clock is outside the journal range.");
    }
    const nowUs = String(
      BigInt(observedNowMs) * 1_000n > BigInt(receipt.importedAtUs)
        ? BigInt(observedNowMs) * 1_000n
        : BigInt(receipt.importedAtUs),
    );
    const nextReceipts = [...this.receipts];
    nextReceipts[receiptIndex] = { ...receipt, rolledBackAtUs: nowUs };
    // The first normalized reason is immutable once stored; a later retry with
    // any reason returns already-rolled-back above without touching it. The
    // entry is populated before any live assignment so a thrown Map.set
    // leaves the receipt active and state unchanged, and the swap itself has
    // no callback or await between assignments.
    const nextRollbackReasons = new Map(this.rollbackReasons);
    nextRollbackReasons.set(receiptId, normalizedReason);
    this.executions = nextExecutions;
    this.inactiveExecutions = nextInactiveExecutions;
    this.receipts = nextReceipts;
    this.rollbackReasons = nextRollbackReasons;
    return Object.freeze({
      outcome: "rolled-back",
      receiptId,
      ledger: await this.load(),
    });
  }

  async loadImportRollbackEvidence(
    receiptId: string,
  ): Promise<JournalImportRollbackEvidence | null> {
    this.assertOpen();
    const receipt = this.receipts.find((candidate) => candidate.id === receiptId);
    if (receipt === undefined) return null;
    const rolledBack = receipt.rolledBackAtUs !== null;
    const storedReason = this.rollbackReasons.get(receiptId);
    if (rolledBack && storedReason === undefined) return null;
    if (!rolledBack && storedReason !== undefined) return null;
    const ledger = await this.load();
    const projected = ledger.imports.filter((candidate) => candidate.id === receiptId);
    if (
      projected.length !== 1
      || JSON.stringify(projected[0]) !== JSON.stringify(receipt)
    ) {
      return null;
    }
    return Object.freeze({
      state: rolledBack ? "rolled-back" : "active",
      receiptId,
      reason: rolledBack ? storedReason ?? null : null,
      ledger,
    });
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("The browser session journal is closed.");
  }
}
