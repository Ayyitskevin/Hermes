import type { CsvHeaderMapping } from "../core/csv";
import type { JournalWorkspaceSnapshot } from "../core/types";
import { DEMO_WORKSPACE } from "../data/demo";
import type {
  CsvImportCommitEvidence,
  CsvImportCommitResult,
  DailyJournalCommitResult,
  JournalImportReceipt,
  JournalImportRollbackEvidence,
  JournalLedgerSnapshot,
  JournalPlaybookDefinitionRecord,
  JournalRestoreCommitResult,
  JournalStore,
  JournalTradeReviewRecord,
  ManualExecutionCommitEvidence,
  ManualExecutionCommitResult,
  PlaybookDefinitionCommitResult,
  PreparedCsvImport,
  PreparedTradeReviewBatch,
  TradeReviewCommitResult,
  UnacknowledgedManualExecution,
} from "./journal-store";
import {
  JournalDailyEntryError,
  JournalImportError,
  JournalImportRollbackError,
  JournalManualExecutionError,
  JournalPlaybookDefinitionError,
  JournalRestoreError,
  JournalTradeReviewError,
  CsvImportExactEvidenceUnavailableError,
  ManualExecutionExactEvidenceUnavailableError,
} from "./journal-store";
import type { JournalExportArtifact } from "./journal-archive";
import type { PreparedJournalRestore } from "./journal-restore";
import {
  createManualExecutionSubmissionId,
  prepareManualExecution,
  type ManualExecutionInput,
  type PreparedManualExecution,
} from "./prepare-manual-execution";
import {
  prepareCsvImport,
  type PrepareCsvImportInput,
} from "./prepare-csv-import";
import {
  createTradeReviewSubmissionId,
  prepareTradeReview,
  tradeReviewBatchRevision,
  type PreparedTradeReview,
  type TradeReviewInput,
  verifyPreparedTradeReview,
} from "./prepare-trade-review";
import {
  createDailyJournalSubmissionId,
  prepareDailyJournalEntry,
  type DailyJournalEntryInput,
  type PreparedDailyJournalEntry,
} from "./prepare-daily-journal";
import {
  createPlaybookDefinitionSubmissionId,
  preparePlaybookDefinition,
  type PlaybookDefinitionInput,
  type PreparedPlaybookDefinitionCommand,
} from "./prepare-playbook-definition";
import {
  workspaceSnapshotFromLedger,
} from "./workspace-snapshot";

export interface CsvImportSelection {
  readonly rawInput: string;
  readonly sourceName: string;
  readonly accountName: string;
  readonly timeZone: string;
  readonly defaultCurrency: string;
  readonly mapping?: CsvHeaderMapping;
}

export interface ImportReceiptReviewContext {
  readonly receipt: JournalImportReceipt;
  readonly occurrenceExecutionIds: readonly string[];
  readonly snapshot: JournalWorkspaceSnapshot;
}

export class ManualExecutionCommitStatusUncertainError extends Error {
  constructor(cause: unknown) {
    super(
      "Hermes could not confirm whether this execution was saved. Keep this sheet open and check the same submission again; do not re-enter it.",
      { cause },
    );
    this.name = "ManualExecutionCommitStatusUncertainError";
  }
}

export class CsvImportCommitStatusUncertainError extends Error {
  constructor(cause: unknown) {
    super(
      "Hermes could not confirm whether this exact CSV import committed. Do not choose or prepare the file again; check the status of this exact prepared import.",
      { cause },
    );
    this.name = "CsvImportCommitStatusUncertainError";
  }
}

export class ImportRollbackStatusUncertainError extends Error {
  constructor(cause: unknown) {
    super(
      "Hermes could not confirm whether this import was rolled back. Do not roll it back again; check the status of this exact receipt.",
      { cause },
    );
    this.name = "ImportRollbackStatusUncertainError";
  }
}

/**
 * Coherent evidence proves the exact receipt is still active after an unknown
 * rollback outcome: the rollback is a known non-commit and may be retried.
 */
export class ImportRollbackNotCommittedError extends Error {
  constructor(cause: unknown) {
    super(
      "Hermes confirmed this import was not rolled back. You can retry the rollback of this exact receipt.",
      { cause },
    );
    this.name = "ImportRollbackNotCommittedError";
  }
}

/**
 * Application-level rollback outcome: the store ledger is already mapped to a
 * workspace snapshot here, never in the UI layer.
 */
export interface ImportRollbackApplicationResult {
  readonly outcome: "rolled-back" | "already-rolled-back";
  readonly receiptId: string;
  readonly snapshot: JournalWorkspaceSnapshot;
}

/**
 * Exact-target coherence for rollback results and evidence: the claimed
 * identity must equal the requested receipt and the coherent ledger must
 * contain exactly one import with that ID. Terminal claims additionally
 * require a non-null rolledBackAtUs. Anything else is incoherent and is never
 * a success; only validated data may set the view mode or map to a snapshot.
 */
function terminalRollbackReceipt(
  requestedReceiptId: string,
  claimedReceiptId: string,
  ledger: JournalLedgerSnapshot,
): JournalImportReceipt | null {
  if (claimedReceiptId !== requestedReceiptId) return null;
  const matches = ledger.imports.filter((receipt) => receipt.id === requestedReceiptId);
  if (matches.length !== 1) return null;
  const receipt = matches[0];
  if (receipt === undefined) return null;
  return receipt.rolledBackAtUs === null ? null : receipt;
}

function coherentRollbackEvidence(
  requestedReceiptId: string,
  evidence: JournalImportRollbackEvidence,
): boolean {
  if (evidence.receiptId !== requestedReceiptId) return false;
  const matches = evidence.ledger.imports.filter(
    (receipt) => receipt.id === requestedReceiptId,
  );
  if (matches.length !== 1) return false;
  const receipt = matches[0];
  if (receipt === undefined) return false;
  if (evidence.state === "active") {
    return receipt.rolledBackAtUs === null && evidence.reason === null;
  }
  if (evidence.state === "rolled-back") {
    return receipt.rolledBackAtUs !== null
      && (typeof evidence.reason === "string" || evidence.reason === null);
  }
  return false;
}

/**
 * The exact prepared import already committed and was then rolled back. Its
 * receipt is historical, never an active duplicate continuation.
 */
export class CsvImportRolledBackError extends Error {
  constructor(readonly receipt: JournalImportReceipt) {
    super(
      "This exact CSV import was already rolled back, so its receipt is not active. Start a fresh import only if you want a new receipt.",
    );
    this.name = "CsvImportRolledBackError";
  }
}

export class PlaybookDefinitionCommitStatusUncertainError extends Error {
  constructor(cause: unknown) {
    super(
      "Hermes could not confirm whether this exact playbook change committed. Keep this sheet open and retry the same save.",
      { cause },
    );
    this.name = "PlaybookDefinitionCommitStatusUncertainError";
  }
}

export class TradeReviewCommitStatusUncertainError extends Error {
  constructor(cause: unknown) {
    super(
      "Hermes could not confirm whether this exact trade review save committed. Keep this sheet open and retry the same save; do not reopen or re-enter this review.",
      { cause },
    );
    this.name = "TradeReviewCommitStatusUncertainError";
  }
}

export class DailyJournalCommitStatusUncertainError extends Error {
  constructor(cause: unknown) {
    super(
      "Hermes could not confirm whether this exact daily reflection save committed. Keep this sheet open and retry the same save; do not create another reflection for this date.",
      { cause },
    );
    this.name = "DailyJournalCommitStatusUncertainError";
  }
}

export class JournalRestoreCommitStatusUncertainError extends Error {
  constructor(cause: unknown) {
    super(
      "Hermes could not confirm whether the journal restore committed. Keep the selected file and try the same restore again; do not add new journal data.",
      { cause },
    );
    this.name = "JournalRestoreCommitStatusUncertainError";
  }
}

export class JournalApplication {
  private viewMode: "local" | "demo" = "local";

  constructor(
    private readonly store: JournalStore,
    readonly persistence: "encrypted-device" | "browser-session",
  ) {}

  async loadWorkspace(): Promise<JournalWorkspaceSnapshot> {
    if (this.viewMode === "demo") return DEMO_WORKSPACE;
    return workspaceSnapshotFromLedger(await this.store.load());
  }

  async loadImportReceiptReviewContext(
    receiptId: string,
  ): Promise<ImportReceiptReviewContext> {
    if (this.viewMode !== "local") {
      throw new Error("Return to your local journal before reviewing an import receipt.");
    }
    const evidence = await this.store.loadImportReviewEvidence(receiptId);
    return Object.freeze({
      receipt: evidence.receipt,
      occurrenceExecutionIds: evidence.occurrenceExecutionIds,
      snapshot: workspaceSnapshotFromLedger(evidence.ledger),
    });
  }

  async exportUserData(): Promise<JournalExportArtifact> {
    if (this.viewMode !== "local") {
      throw new Error("Return to your local journal before exporting private data.");
    }
    return this.store.exportUserData();
  }

  async prepareUserDataRestore(contents: string): Promise<PreparedJournalRestore> {
    if (this.viewMode !== "local") {
      throw new Error("Return to your local journal before previewing a private restore.");
    }
    return this.store.prepareUserDataRestore(contents);
  }

  async commitUserDataRestore(
    prepared: PreparedJournalRestore,
  ): Promise<JournalRestoreCommitResult> {
    if (this.viewMode !== "local") {
      throw new Error("Return to your local journal before restoring private data.");
    }
    const result = await this.store.commitUserDataRestore(prepared);
    this.viewMode = "local";
    return result;
  }

  async commitUserDataRestoreSafely(
    prepared: PreparedJournalRestore,
  ): Promise<JournalRestoreCommitResult> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.commitUserDataRestore(prepared);
      } catch (error) {
        if (error instanceof JournalRestoreError) throw error;
        lastError = error;
      }
    }
    throw new JournalRestoreCommitStatusUncertainError(lastError);
  }

  async startJournal(): Promise<JournalWorkspaceSnapshot> {
    this.viewMode = "local";
    return this.loadWorkspace();
  }

  async exploreDemo(): Promise<JournalWorkspaceSnapshot> {
    this.viewMode = "demo";
    return DEMO_WORKSPACE;
  }

  prepareCsv(selection: CsvImportSelection): PreparedCsvImport {
    const input: PrepareCsvImportInput = selection;
    return prepareCsvImport(input);
  }

  async commitCsv(prepared: PreparedCsvImport): Promise<CsvImportCommitResult> {
    const result = await this.store.commitCsvImport(prepared);
    this.viewMode = "local";
    return result;
  }

  async commitCsvSafely(prepared: PreparedCsvImport): Promise<CsvImportCommitResult> {
    let lastError: unknown;
    let hadUnknownCommitError = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.commitCsv(prepared);
      } catch (error) {
        if (error instanceof JournalImportError) {
          if (!hadUnknownCommitError) throw error;
          // After an earlier unknown outcome, a domain error cannot prove the
          // first attempt did not commit. Fall through to exact evidence.
        } else if (error instanceof CsvImportExactEvidenceUnavailableError) {
          // A legacy receipt without a receipt-owned binding is a known
          // condition: typed uncertainty at once, without another attempt.
          throw new CsvImportCommitStatusUncertainError(error);
        } else {
          hadUnknownCommitError = true;
        }
        lastError = error;
      }
    }
    let evidence: CsvImportCommitEvidence | null;
    try {
      evidence = await this.store.loadCsvImportCommitEvidence(prepared);
    } catch (error) {
      // Evidence is only reachable after an unknown commit outcome, so every
      // evidence failure — including a domain error — is typed uncertainty,
      // never false deterministic non-commit. The cause stays private.
      throw new CsvImportCommitStatusUncertainError(error);
    }
    if (evidence === null) {
      throw new CsvImportCommitStatusUncertainError(lastError);
    }
    if (evidence.status === "rolled-back") {
      throw new CsvImportRolledBackError(evidence.receipt);
    }
    this.viewMode = "local";
    return {
      outcome: "duplicate",
      receipt: evidence.receipt,
      ledger: evidence.ledger,
    };
  }

  createManualSubmissionId(): string {
    return createManualExecutionSubmissionId();
  }

  prepareManual(input: ManualExecutionInput): PreparedManualExecution {
    return prepareManualExecution(input);
  }

  async commitManual(
    prepared: PreparedManualExecution,
  ): Promise<ManualExecutionCommitResult> {
    const result = await this.store.commitManualExecution(prepared);
    this.viewMode = "local";
    return result;
  }

  async commitManualSafely(
    prepared: PreparedManualExecution,
  ): Promise<ManualExecutionCommitResult> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.commitManual(prepared);
      } catch (error) {
        // A deterministic conflict is proven, never ambiguous: it escapes after
        // exactly one store call and is never retried or converted to success.
        if (error instanceof JournalManualExecutionError) throw error;
        // A legacy revision-free record is a known condition: it can never
        // prove this exact command, so it becomes typed uncertainty at once.
        if (error instanceof ManualExecutionExactEvidenceUnavailableError) {
          throw new ManualExecutionCommitStatusUncertainError(error);
        }
        lastError = error;
      }
    }
    let evidence: ManualExecutionCommitEvidence | null;
    try {
      evidence = await this.store.loadManualExecutionCommitEvidence(prepared);
    } catch (error) {
      if (error instanceof JournalManualExecutionError) throw error;
      throw new ManualExecutionCommitStatusUncertainError(error);
    }
    if (evidence === null) {
      throw new ManualExecutionCommitStatusUncertainError(lastError);
    }
    this.viewMode = "local";
    return {
      outcome: "duplicate",
      executionId: evidence.executionId,
      ledger: evidence.ledger,
    };
  }

  async loadPlaybookLibrary(): Promise<readonly JournalPlaybookDefinitionRecord[]> {
    if (this.viewMode === "demo") return Object.freeze([]);
    return this.store.loadPlaybookLibrary();
  }

  createPlaybookDefinitionSubmissionId(): string {
    this.assertLocalReviewMode();
    return createPlaybookDefinitionSubmissionId();
  }

  preparePlaybookDefinition(
    input: PlaybookDefinitionInput,
  ): PreparedPlaybookDefinitionCommand {
    this.assertLocalReviewMode();
    return preparePlaybookDefinition(input);
  }

  async commitPlaybookDefinition(
    prepared: PreparedPlaybookDefinitionCommand,
  ): Promise<PlaybookDefinitionCommitResult> {
    this.assertLocalReviewMode();
    const result = await this.store.commitPlaybookDefinition(prepared);
    this.viewMode = "local";
    return result;
  }

  async commitPlaybookDefinitionSafely(
    prepared: PreparedPlaybookDefinitionCommand,
  ): Promise<PlaybookDefinitionCommitResult> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.commitPlaybookDefinition(prepared);
      } catch (error) {
        if (error instanceof JournalPlaybookDefinitionError) throw error;
        lastError = error;
      }
    }
    try {
      const library = await this.store.loadPlaybookLibrary();
      const current = library.find(({ id }) => id === prepared.playbookId);
      if (current?.versionId !== prepared.versionId || current.revision !== prepared.revision) {
        throw new PlaybookDefinitionCommitStatusUncertainError(lastError);
      }
      return {
        outcome: "duplicate",
        definition: current,
        library,
      };
    } catch (error) {
      if (error instanceof PlaybookDefinitionCommitStatusUncertainError) throw error;
      throw new PlaybookDefinitionCommitStatusUncertainError(error);
    }
  }

  createReviewSubmissionId(): string {
    this.assertLocalReviewMode();
    return createTradeReviewSubmissionId();
  }

  prepareReview(input: TradeReviewInput): PreparedTradeReview {
    this.assertLocalReviewMode();
    return prepareTradeReview(input);
  }

  prepareReviewBatch(
    reviews: readonly PreparedTradeReview[],
    batchId?: string,
  ): PreparedTradeReviewBatch {
    this.assertLocalReviewMode();
    if (!Array.isArray(reviews) || reviews.length === 0) {
      throw new Error("Select at least one trade review before saving an atomic batch.");
    }
    const verifiedReviews = reviews.map((review) => verifyPreparedTradeReview(review));
    const tradeSubjectIds = new Set<string>();
    const submissionIds = new Set<string>();
    for (const review of verifiedReviews) {
      if (tradeSubjectIds.has(review.tradeSubjectId)) {
        throw new Error("An atomic batch can revise each trade only once.");
      }
      if (submissionIds.has(review.submissionId)) {
        throw new Error("An atomic batch can use each review submission only once.");
      }
      tradeSubjectIds.add(review.tradeSubjectId);
      submissionIds.add(review.submissionId);
    }
    const resolvedBatchId = batchId ?? createTradeReviewSubmissionId();
    return Object.freeze({
      batchId: resolvedBatchId,
      revision: tradeReviewBatchRevision(resolvedBatchId, verifiedReviews),
      reviews: Object.freeze(verifiedReviews),
    });
  }

  async commitReviews(
    prepared: PreparedTradeReviewBatch,
  ): Promise<TradeReviewCommitResult> {
    this.assertLocalReviewMode();
    const result = await this.store.commitTradeReviews(prepared);
    this.viewMode = "local";
    return result;
  }

  async commitReviewsSafely(
    prepared: PreparedTradeReviewBatch,
  ): Promise<TradeReviewCommitResult> {
    this.assertLocalReviewMode();
    let lastError: unknown;
    let hadUnknownCommitError = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.commitReviews(prepared);
      } catch (error) {
        if (error instanceof JournalTradeReviewError) {
          if (!hadUnknownCommitError) throw error;
          // A domain error does not say whether the adapter checked the exact
          // submission receipt first. After an earlier unknown response, it
          // cannot prove that the prior attempt did not commit. Preserve
          // ambiguity and let the current-head fallback provide positive proof.
        } else {
          hadUnknownCommitError = true;
        }
        lastError = error;
      }
    }

    try {
      const ledger = await this.store.load();
      const reviewBySubjectId = new Map(
        ledger.tradeReviews.map((review) => [review.tradeSubjectId, review] as const),
      );
      const reviewIds = prepared.reviews.map((review) => {
        const current = reviewBySubjectId.get(review.tradeSubjectId);
        if (current?.revision !== review.revision) {
          throw new TradeReviewCommitStatusUncertainError(lastError);
        }
        return current.id;
      });
      this.viewMode = "local";
      return {
        outcome: "duplicate",
        reviewIds,
        ledger,
      };
    } catch (error) {
      if (error instanceof TradeReviewCommitStatusUncertainError) throw error;
      throw new TradeReviewCommitStatusUncertainError(error);
    }
  }

  createDailyJournalSubmissionId(): string {
    this.assertLocalReviewMode();
    return createDailyJournalSubmissionId();
  }

  prepareDailyJournal(input: DailyJournalEntryInput): PreparedDailyJournalEntry {
    this.assertLocalReviewMode();
    return prepareDailyJournalEntry(input);
  }

  async commitDailyJournal(
    prepared: PreparedDailyJournalEntry,
  ): Promise<DailyJournalCommitResult> {
    this.assertLocalReviewMode();
    const result = await this.store.commitDailyJournalEntry(prepared);
    this.viewMode = "local";
    return result;
  }

  async commitDailyJournalSafely(
    prepared: PreparedDailyJournalEntry,
  ): Promise<DailyJournalCommitResult> {
    this.assertLocalReviewMode();
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.commitDailyJournal(prepared);
      } catch (error) {
        if (error instanceof JournalDailyEntryError) throw error;
        lastError = error;
      }
    }
    try {
      const ledger = await this.store.load();
      const current = ledger.dailyEntries.find((entry) => (
        entry.isoDate === prepared.isoDate
      ));
      if (current?.revision !== prepared.revision) {
        throw new DailyJournalCommitStatusUncertainError(lastError);
      }
      this.viewMode = "local";
      return {
        outcome: "duplicate",
        entryVersionId: current.id,
        ledger,
      };
    } catch (error) {
      if (error instanceof DailyJournalCommitStatusUncertainError) throw error;
      throw new DailyJournalCommitStatusUncertainError(error);
    }
  }

  async addTagToTrades(
    tradeSubjectIds: readonly string[],
    tag: string,
  ): Promise<TradeReviewCommitResult> {
    this.assertLocalReviewMode();
    if (!Array.isArray(tradeSubjectIds) || tradeSubjectIds.length === 0) {
      throw new Error("Select at least one active trade before adding a tag.");
    }
    if (new Set(tradeSubjectIds).size !== tradeSubjectIds.length) {
      throw new Error("Each selected trade subject must be unique.");
    }

    const ledger = await this.store.load();
    const activeSubjectIds = new Set(
      ledger.tradeSubjects.map((subject) => subject.tradeSubjectId),
    );
    const reviewBySubjectId = new Map<string, JournalTradeReviewRecord>();
    for (const review of ledger.tradeReviews) {
      if (reviewBySubjectId.has(review.tradeSubjectId)) {
        throw new Error("The journal exposed more than one current review for a trade.");
      }
      reviewBySubjectId.set(review.tradeSubjectId, review);
    }
    for (const tradeSubjectId of tradeSubjectIds) {
      if (!activeSubjectIds.has(tradeSubjectId)) {
        throw new JournalTradeReviewError({
          code: "trade_changed",
          message: "A selected trade is no longer part of the active immutable ledger projection.",
        });
      }
    }

    const reviews = tradeSubjectIds.map((tradeSubjectId) => {
      const current = reviewBySubjectId.get(tradeSubjectId) ?? null;
      if (current?.playbookName === null && current.rules.length > 0) {
        throw new Error("A current trade review has rules without a playbook snapshot.");
      }
      return this.prepareReview({
        submissionId: this.createReviewSubmissionId(),
        tradeSubjectId,
        expectedPreviousReviewId: current?.id ?? null,
        state: current?.state ?? "draft",
        note: current?.note ?? "",
        setup: current?.setup ?? null,
        mistakes: current?.mistakes ?? [],
        tags: [...(current?.tags ?? []), tag],
        emotion: current?.emotion ?? null,
        playbook: current?.playbookName === null || current === null
          ? null
          : {
              name: current.playbookName,
              rules: current.rules.map((rule) => ({
                name: rule.text,
                outcome: rule.outcome,
              })),
              definition: current.playbookDefinition,
            },
        initialRisk: current?.initialRisk ?? null,
        plannedStop: current?.plannedStop ?? null,
      });
    });
    return this.commitReviewsSafely(this.prepareReviewBatch(reviews));
  }

  async loadAccountNames(): Promise<readonly string[]> {
    const ledger = await this.store.load();
    return ledger.accounts
      .map((account) => account.name)
      .sort((left, right) => left.localeCompare(right, "en-US"));
  }

  async loadRecoverableManualExecutions(): Promise<readonly UnacknowledgedManualExecution[]> {
    const recoverable = await this.store.loadUnacknowledgedManualExecutions();
    if (recoverable.length === 0) return recoverable;
    const ledger = await this.store.load();
    const activeExecutionIds = new Set(ledger.executions.map((execution) => execution.id));
    for (const item of recoverable) {
      if (!activeExecutionIds.has(item.executionId)) {
        throw new Error("A committed manual execution could not be reconciled with the ledger.");
      }
    }
    return recoverable;
  }

  async acknowledgeManualExecution(submissionId: string): Promise<void> {
    await this.store.acknowledgeManualExecution(submissionId);
  }

  async rollbackImport(
    receiptId: string,
    reason: string,
  ): Promise<ImportRollbackApplicationResult> {
    const result = await this.store.rollbackImport(receiptId, reason);
    const outcome = result.outcome;
    if (
      (outcome !== "rolled-back" && outcome !== "already-rolled-back")
      || terminalRollbackReceipt(receiptId, result.receiptId, result.ledger) === null
    ) {
      // A mismatched or malformed direct result is an unknown outcome, never
      // a success: the safe path retries and reconciles from exact evidence.
      throw new Error("The journal store returned an incoherent import rollback result.");
    }
    this.viewMode = "local";
    return {
      outcome,
      receiptId,
      snapshot: workspaceSnapshotFromLedger(result.ledger),
    };
  }

  async rollbackImportSafely(
    receiptId: string,
    reason: string,
  ): Promise<ImportRollbackApplicationResult> {
    let lastError: unknown;
    let hadUnknownError = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.rollbackImport(receiptId, reason);
      } catch (error) {
        if (error instanceof JournalImportRollbackError) {
          if (!hadUnknownError) throw error;
          // After an earlier unknown outcome, a domain error cannot prove the
          // first attempt did not roll back. Fall through to exact evidence.
        } else {
          hadUnknownError = true;
        }
        lastError = error;
      }
    }
    let evidence: JournalImportRollbackEvidence | null;
    try {
      evidence = await this.store.loadImportRollbackEvidence(receiptId);
    } catch (error) {
      // Evidence is only reachable after an unknown rollback outcome, so every
      // evidence failure is typed uncertainty, never false success/failure.
      throw new ImportRollbackStatusUncertainError(error);
    }
    if (evidence === null) {
      throw new ImportRollbackStatusUncertainError(lastError);
    }
    if (!coherentRollbackEvidence(receiptId, evidence)) {
      // Mismatched or malformed evidence is typed uncertainty, never a
      // success and never a known non-commit.
      throw new ImportRollbackStatusUncertainError(
        new Error("The journal store returned incoherent import rollback evidence."),
      );
    }
    if (evidence.state === "active") {
      // Proven non-commit: the exact receipt is still active and retryable.
      throw new ImportRollbackNotCommittedError(lastError);
    }
    // Synthesize already-rolled-back only from proven terminal state.
    this.viewMode = "local";
    return {
      outcome: "already-rolled-back",
      receiptId: evidence.receiptId,
      snapshot: workspaceSnapshotFromLedger(evidence.ledger),
    };
  }

  async close(): Promise<void> {
    await this.store.close();
  }

  private assertLocalReviewMode(): void {
    if (this.viewMode !== "local") {
      throw new Error("Demo journal data is read-only. Start a local journal before saving reviews.");
    }
  }
}
