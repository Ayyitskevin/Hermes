import {
  REVIEW_SESSION_COVERAGE_REPORT_DEFINITION_SHA256,
  REVIEW_SESSION_COVERAGE_REPORT_VERSION,
  buildReviewSessionCoverageReport,
  type ReviewSessionCoverageEvidence,
} from "./review-session-coverage-report";
import type {
  DailyJournalPreview,
  JournalWorkspaceSnapshot,
  TradePreview,
} from "./types";

export const EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION =
  "evidence-linked-weekly-review-v1" as const;

export const WEEKLY_REVIEW_SESSION_WINDOW_SIZE = 5 as const;
export const WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS =
  WEEKLY_REVIEW_SESSION_WINDOW_SIZE * 2;

export const EVIDENCE_LINKED_WEEKLY_REVIEW_GROUP_ORDER = Object.freeze([
  "newest_five",
  "prior_five",
] as const);

export type EvidenceLinkedWeeklyReviewGroupKey =
  (typeof EVIDENCE_LINKED_WEEKLY_REVIEW_GROUP_ORDER)[number];

export type EvidenceLinkedWeeklyReviewReflectionStatus =
  | "missing"
  | "draft"
  | "completed";

/**
 * Canonical process-only report contract. Property and array order are
 * checksum input; changing any semantic requires a new report version.
 */
export const EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION = Object.freeze({
  version: EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION,
  dependency: Object.freeze({
    report: REVIEW_SESSION_COVERAGE_REPORT_VERSION,
    definitionSha256: REVIEW_SESSION_COVERAGE_REPORT_DEFINITION_SHA256,
    purpose:
      "validated-session+session-trade-assignment+current-review-coverage-source",
  }),
  inputs: Object.freeze({
    sessions:
      "snapshot.calendar:strictly-ascending-current-full-workspace-canonical-trading-session-dates",
    assignments:
      "review-session-coverage-report:one-current-session-trade-assignment-per-calendar-contribution",
    reviews:
      "review-session-coverage-report:current-review-status+exact-date-coverage-status",
    reflections:
      "snapshot.dailyJournal:exact-current-head-identity+missing-draft-completed-state-by-session-date",
    evidenceFields: Object.freeze([
      "isoDate",
      "dayLabel",
      "dateLabel",
      "tradeSubjectId",
      "symbol",
      "assetClass",
      "accountLabel",
      "sessionLabel",
      "reviewStatus",
      "coverageStatus",
      "reflectionStatus",
      "reflectionEntryVersionId",
      "reflectionVersion",
      "reflectionRevision",
    ] as const),
    pnlAndCurrency: "not-consumed",
    outcomeFields: "not-consumed",
    authoredReflectionFields:
      "not-consumed:title+note+emotion+processScorePct+tags+recordedAtUs",
    tradeBrowserScope: "not-consumed",
    runtimeClock: "not-consumed",
  }),
  cohort: Object.freeze({
    newestFive:
      "newest-zero-through-five-recorded-trading-sessions-by-canonical-session-date",
    priorFive:
      "zero-through-five-recorded-trading-sessions-immediately-preceding-newest-five",
    olderSessions: "explicitly-counted-excluded-recorded-trading-sessions",
    assignment:
      "one-evidence-row-for-each-included-calendar-date+tradeSubjectId-contribution",
    noTradeReflectionHeads:
      "explicitly-counted-excluded-daily-heads-whose-date-is-not-a-recorded-trading-session",
    comparison:
      "available-only-when-both-fixed-groups-contain-exactly-five-recorded-trading-sessions",
  }),
  validation: Object.freeze({
    calendarOrder: "unique+strictly-ascending-canonical-session-dates",
    dailyHeadIdentity:
      "isoDate-unique+entryVersionId-stable-and-unique+positive-safe-version+lowercase-hex-sha256-revision",
    dailyHeadState:
      "draft=>completedAtUs-null;completed=>completedAtUs-canonical-unsigned-integer",
    reviewCoverage:
      "dependency-version+checksum-match+every-calendar-assignment-resolves-exactly-once",
    evidenceIdentity:
      "isoDate+tradeSubjectId+reviewStatus+coverageStatus+reflectionStatus+exact-reflection-head-identity",
    invalidInput: "throw;never-repair-drop-or-default",
  }),
  groupOrder:
    "fixed:newest_five-then-prior_five;both-groups-always-present",
  evidenceOrder: Object.freeze([
    "isoDate:descending",
    "tradeSubjectId:ascending",
  ] as const),
  counting: Object.freeze({
    savedReviewSession:
      "at-least-one-session-assignment-has-draft-or-completed-exact-date-coverage",
    completedReviewSession:
      "every-session-assignment-has-completed-exact-date-coverage",
    reflectionCounts:
      "one-session-count-in-exactly-one-of-missing+draft+completed",
    sessionConservation:
      "metadata.totalSessionCount=sum(group.sessionCount)+metadata.olderSessionCount",
    assignmentConservation:
      "metadata.totalAssignmentCount=sum(group.assignmentCount)+metadata.olderAssignmentCount",
    dailyHeadConservation:
      "metadata.dailyHeadCount=metadata.includedSessionHeadCount+metadata.olderSessionHeadCount+metadata.noTradeDailyHeadCount",
    ratesScoresRecommendationsAndCausalClaims: "not-calculated",
  }),
  migration: Object.freeze({
    decision: "derived-only-recompute",
    archiveShapeChange: false,
    exportCompatibility:
      "existing-archives-retain-calendar+current-review+daily-head-inputs;current-runtime-recomputes",
  }),
});

export const EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_CANONICAL_JSON =
  JSON.stringify(EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION);

/** Pinned SHA-256 of the canonical definition JSON. */
export const EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256 =
  "aa22d3477dde427be1e7db2a61a540f671c13020bcab60863155cef442a220c9" as const;

export interface EvidenceLinkedWeeklyReviewEvidence {
  readonly isoDate: string;
  readonly dayLabel: string;
  readonly dateLabel: string;
  readonly tradeSubjectId: string;
  readonly symbol: string;
  readonly assetClass: TradePreview["assetClass"];
  readonly accountLabel: string;
  readonly sessionLabel: string;
  readonly reviewStatus: TradePreview["reviewStatus"];
  readonly coverageStatus: ReviewSessionCoverageEvidence["coverageStatus"];
  readonly reflectionStatus: EvidenceLinkedWeeklyReviewReflectionStatus;
  readonly reflectionEntryVersionId: string | null;
  readonly reflectionVersion: number | null;
  readonly reflectionRevision: string | null;
}

export interface EvidenceLinkedWeeklyReviewReflectionCounts {
  readonly missing: number;
  readonly draft: number;
  readonly completed: number;
}

export interface EvidenceLinkedWeeklyReviewGroup {
  readonly classification: EvidenceLinkedWeeklyReviewGroupKey;
  readonly sessionCount: number;
  readonly assignmentCount: number;
  readonly sessionDates: readonly string[];
  readonly savedReviewSessionCount: number;
  readonly completedReviewSessionCount: number;
  readonly incompleteReviewSessionCount: number;
  readonly reflectionCounts: EvidenceLinkedWeeklyReviewReflectionCounts;
  readonly evidence: readonly EvidenceLinkedWeeklyReviewEvidence[];
}

export interface EvidenceLinkedWeeklyReviewComparison {
  readonly status: "ready" | "insufficient_history";
  readonly requiredSessionCount:
    typeof WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS;
  readonly availableSessionCount: number;
  readonly missingSessionCount: number;
}

export interface EvidenceLinkedWeeklyReviewReportMetadata {
  readonly version: typeof EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION;
  readonly definitionSha256:
    typeof EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256;
  readonly timeZone: string;
  readonly accountLabel: string;
  readonly periodLabel: string;
  readonly totalSessionCount: number;
  readonly totalAssignmentCount: number;
  readonly includedSessionCount: number;
  readonly includedAssignmentCount: number;
  readonly olderSessionCount: number;
  readonly olderAssignmentCount: number;
  readonly dailyHeadCount: number;
  readonly includedSessionHeadCount: number;
  readonly olderSessionHeadCount: number;
  readonly noTradeDailyHeadCount: number;
}

export interface EvidenceLinkedWeeklyReviewReport {
  readonly metadata: EvidenceLinkedWeeklyReviewReportMetadata;
  readonly comparison: EvidenceLinkedWeeklyReviewComparison;
  readonly groups: readonly EvidenceLinkedWeeklyReviewGroup[];
}

interface ValidatedDailyHead {
  readonly status: Exclude<
    EvidenceLinkedWeeklyReviewReflectionStatus,
    "missing"
  >;
  readonly entryVersionId: string;
  readonly version: number;
  readonly revision: string;
}

interface WeeklyReviewSession {
  readonly isoDate: string;
  readonly evidence: readonly EvidenceLinkedWeeklyReviewEvidence[];
  readonly hasSavedReviewCoverage: boolean;
  readonly hasCompletedReviewCoverage: boolean;
  readonly reflectionStatus: EvidenceLinkedWeeklyReviewReflectionStatus;
}

function stableCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined
      && (codePoint < 32 || (codePoint >= 127 && codePoint <= 159));
  });
}

function isValidStableIdentifier(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.trim() === value
    && [...value].length <= 256
    && !hasControlCharacter(value);
}

function canonicalDate(value: unknown, label: string): string {
  if (
    typeof value !== "string"
    || !/^(?:19[7-9][0-9]|[2-9][0-9]{3})-[0-9]{2}-[0-9]{2}$/.test(value)
  ) {
    throw new Error(
      `${label} must be canonical YYYY-MM-DD from 1970 through 9999.`,
    );
  }
  const date = new Date(`${value}T12:00:00.000Z`);
  if (
    !Number.isFinite(date.getTime())
    || date.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`${label} must be a real Gregorian date.`);
  }
  return value;
}

function canonicalUnsignedInteger(value: unknown, label: string): string {
  if (
    typeof value !== "string"
    || !/^(?:0|[1-9][0-9]*)$/.test(value)
  ) {
    throw new Error(`${label} must be a canonical unsigned integer.`);
  }
  return value;
}

function assignmentIdentity(isoDate: string, tradeSubjectId: string): string {
  return `${isoDate}\u0000${tradeSubjectId}`;
}

function validatedDailyHeads(
  dailyJournal: readonly DailyJournalPreview[],
): ReadonlyMap<string, ValidatedDailyHead> {
  if (!Array.isArray(dailyJournal)) {
    throw new Error("Weekly review daily journal must be an array.");
  }
  const byDate = new Map<string, ValidatedDailyHead>();
  const entryVersionIds = new Set<string>();
  for (const entry of dailyJournal) {
    const isoDate = canonicalDate(entry.isoDate, "Daily reflection date");
    if (byDate.has(isoDate)) {
      throw new Error(`Daily reflection date ${isoDate} appears more than once.`);
    }
    if (
      !isValidStableIdentifier(entry.entryVersionId)
      || entryVersionIds.has(entry.entryVersionId)
    ) {
      throw new Error(
        `Daily reflection ${isoDate} requires a stable current head identity that is unique across dates.`,
      );
    }
    entryVersionIds.add(entry.entryVersionId);
    if (!Number.isSafeInteger(entry.version) || entry.version < 1) {
      throw new Error(
        `Daily reflection ${isoDate} requires a positive safe version.`,
      );
    }
    if (
      typeof entry.revision !== "string"
      || !/^[0-9a-f]{64}$/.test(entry.revision)
    ) {
      throw new Error(
        `Daily reflection ${isoDate} requires a lowercase SHA-256 revision.`,
      );
    }
    if (entry.state !== "draft" && entry.state !== "completed") {
      throw new Error(
        `Daily reflection ${isoDate} state must be draft or completed.`,
      );
    }
    if (entry.state === "draft" && entry.completedAtUs !== null) {
      throw new Error(
        `Daily reflection ${isoDate} has incoherent completion state.`,
      );
    }
    if (entry.state === "completed") {
      if (entry.completedAtUs === null) {
        throw new Error(
          `Daily reflection ${isoDate} has incoherent completion state.`,
        );
      }
      canonicalUnsignedInteger(
        entry.completedAtUs,
        `Daily reflection ${isoDate} completion time`,
      );
    }
    byDate.set(isoDate, Object.freeze({
      status: entry.state,
      entryVersionId: entry.entryVersionId,
      version: entry.version,
      revision: entry.revision,
    }));
  }
  return byDate;
}

function evidenceCompare(
  left: EvidenceLinkedWeeklyReviewEvidence,
  right: EvidenceLinkedWeeklyReviewEvidence,
): number {
  return stableCompare(right.isoDate, left.isoDate)
    || stableCompare(left.tradeSubjectId, right.tradeSubjectId);
}

export function evidenceLinkedWeeklyReviewEvidenceIdentity(
  evidence: EvidenceLinkedWeeklyReviewEvidence,
): string {
  return JSON.stringify([
    evidence.isoDate,
    evidence.tradeSubjectId,
    evidence.reviewStatus,
    evidence.coverageStatus,
    evidence.reflectionStatus,
    evidence.reflectionEntryVersionId,
    evidence.reflectionVersion,
    evidence.reflectionRevision,
  ]);
}

function reflectionEvidence(
  head: ValidatedDailyHead | undefined,
): Pick<
  EvidenceLinkedWeeklyReviewEvidence,
  | "reflectionStatus"
  | "reflectionEntryVersionId"
  | "reflectionVersion"
  | "reflectionRevision"
> {
  return head === undefined
    ? Object.freeze({
      reflectionStatus: "missing",
      reflectionEntryVersionId: null,
      reflectionVersion: null,
      reflectionRevision: null,
    })
    : Object.freeze({
      reflectionStatus: head.status,
      reflectionEntryVersionId: head.entryVersionId,
      reflectionVersion: head.version,
      reflectionRevision: head.revision,
    });
}

function buildGroup(
  classification: EvidenceLinkedWeeklyReviewGroupKey,
  sessions: readonly WeeklyReviewSession[],
): EvidenceLinkedWeeklyReviewGroup {
  const orderedSessions = [...sessions].sort((left, right) => (
    stableCompare(right.isoDate, left.isoDate)
  ));
  const reflectionCounts: Record<
    EvidenceLinkedWeeklyReviewReflectionStatus,
    number
  > = {
    missing: 0,
    draft: 0,
    completed: 0,
  };
  for (const session of orderedSessions) {
    reflectionCounts[session.reflectionStatus] += 1;
  }
  const evidence = Object.freeze(
    orderedSessions
      .flatMap((session) => session.evidence)
      .sort(evidenceCompare),
  );
  const completedReviewSessionCount = orderedSessions.filter(
    (session) => session.hasCompletedReviewCoverage,
  ).length;
  return Object.freeze({
    classification,
    sessionCount: orderedSessions.length,
    assignmentCount: evidence.length,
    sessionDates: Object.freeze(
      orderedSessions.map((session) => session.isoDate),
    ),
    savedReviewSessionCount: orderedSessions.filter(
      (session) => session.hasSavedReviewCoverage,
    ).length,
    completedReviewSessionCount,
    incompleteReviewSessionCount:
      orderedSessions.length - completedReviewSessionCount,
    reflectionCounts: Object.freeze(reflectionCounts),
    evidence,
  });
}

export function buildEvidenceLinkedWeeklyReviewReport(
  snapshot: JournalWorkspaceSnapshot,
): EvidenceLinkedWeeklyReviewReport {
  const coverage = buildReviewSessionCoverageReport(snapshot);
  if (
    coverage.metadata.version !== REVIEW_SESSION_COVERAGE_REPORT_VERSION
    || coverage.metadata.definitionSha256
      !== REVIEW_SESSION_COVERAGE_REPORT_DEFINITION_SHA256
  ) {
    throw new Error(
      "Weekly review requires the pinned review-session coverage definition.",
    );
  }

  const coverageByAssignment = new Map<
    string,
    ReviewSessionCoverageEvidence
  >();
  for (const group of coverage.groups) {
    for (const evidence of group.evidence) {
      const identity = assignmentIdentity(
        evidence.isoDate,
        evidence.tradeSubjectId,
      );
      if (coverageByAssignment.has(identity)) {
        throw new Error(
          "Weekly review dependency repeats a session-trade assignment.",
        );
      }
      coverageByAssignment.set(identity, evidence);
    }
  }
  if (
    coverageByAssignment.size !== coverage.metadata.totalAssignmentCount
  ) {
    throw new Error(
      "Weekly review dependency does not conserve session-trade assignments.",
    );
  }

  const dailyHeads = validatedDailyHeads(snapshot.dailyJournal);
  const allSessionDates = new Set<string>();
  const sessionsAscending: WeeklyReviewSession[] = [];
  let previousSessionDate: string | null = null;

  for (const session of snapshot.calendar) {
    const isoDate = canonicalDate(session.isoDate, "Weekly review session date");
    if (
      allSessionDates.has(isoDate)
      || (
        previousSessionDate !== null
        && stableCompare(previousSessionDate, isoDate) >= 0
      )
    ) {
      throw new Error(
        "Weekly review session dates must be unique and strictly ascending.",
      );
    }
    allSessionDates.add(isoDate);
    previousSessionDate = isoDate;
    const head = dailyHeads.get(isoDate);
    const reflection = reflectionEvidence(head);
    const evidence = Object.freeze(session.contributions.map((contribution) => {
      const covered = coverageByAssignment.get(
        assignmentIdentity(isoDate, contribution.tradeSubjectId),
      );
      if (covered === undefined) {
        throw new Error(
          `Weekly review session ${isoDate} lost trade assignment ${contribution.tradeSubjectId}.`,
        );
      }
      return Object.freeze({
        ...covered,
        ...reflection,
      });
    }).sort(evidenceCompare));
    sessionsAscending.push(Object.freeze({
      isoDate,
      evidence,
      hasSavedReviewCoverage: evidence.some(
        (item) => item.coverageStatus !== "none",
      ),
      hasCompletedReviewCoverage: evidence.every(
        (item) => item.coverageStatus === "completed",
      ),
      reflectionStatus: reflection.reflectionStatus,
    }));
  }

  const sessionsDescending = [...sessionsAscending].reverse();
  const newestFive = sessionsDescending.slice(
    0,
    WEEKLY_REVIEW_SESSION_WINDOW_SIZE,
  );
  const priorFive = sessionsDescending.slice(
    WEEKLY_REVIEW_SESSION_WINDOW_SIZE,
    WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS,
  );
  const olderSessions = sessionsDescending.slice(
    WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS,
  );
  const sessionsByGroup: Readonly<
    Record<EvidenceLinkedWeeklyReviewGroupKey, readonly WeeklyReviewSession[]>
  > = {
    newest_five: newestFive,
    prior_five: priorFive,
  };
  const groups = Object.freeze(
    EVIDENCE_LINKED_WEEKLY_REVIEW_GROUP_ORDER.map((classification) => (
      buildGroup(classification, sessionsByGroup[classification])
    )),
  );

  const includedSessionDates = new Set(
    [...newestFive, ...priorFive].map((session) => session.isoDate),
  );
  const olderSessionDates = new Set(
    olderSessions.map((session) => session.isoDate),
  );
  let includedSessionHeadCount = 0;
  let olderSessionHeadCount = 0;
  let noTradeDailyHeadCount = 0;
  for (const date of dailyHeads.keys()) {
    if (includedSessionDates.has(date)) includedSessionHeadCount += 1;
    else if (olderSessionDates.has(date)) olderSessionHeadCount += 1;
    else noTradeDailyHeadCount += 1;
  }

  const includedSessionCount = groups.reduce(
    (total, group) => total + group.sessionCount,
    0,
  );
  const includedAssignmentCount = groups.reduce(
    (total, group) => total + group.assignmentCount,
    0,
  );
  const olderAssignmentCount = olderSessions.reduce(
    (total, session) => total + session.evidence.length,
    0,
  );
  if (
    includedSessionCount + olderSessions.length
      !== coverage.metadata.totalSessionCount
    || includedAssignmentCount + olderAssignmentCount
      !== coverage.metadata.totalAssignmentCount
    || includedSessionHeadCount + olderSessionHeadCount
      + noTradeDailyHeadCount !== dailyHeads.size
  ) {
    throw new Error(
      "Weekly review does not conserve sessions, assignments, and daily heads.",
    );
  }

  const missingSessionCount = Math.max(
    0,
    WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS
      - coverage.metadata.totalSessionCount,
  );
  const comparison: EvidenceLinkedWeeklyReviewComparison = Object.freeze({
    status: missingSessionCount === 0 ? "ready" : "insufficient_history",
    requiredSessionCount: WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS,
    availableSessionCount: coverage.metadata.totalSessionCount,
    missingSessionCount,
  });
  const metadata: EvidenceLinkedWeeklyReviewReportMetadata = Object.freeze({
    version: EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION,
    definitionSha256:
      EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256,
    timeZone: coverage.metadata.timeZone,
    accountLabel: coverage.metadata.accountLabel,
    periodLabel: coverage.metadata.periodLabel,
    totalSessionCount: coverage.metadata.totalSessionCount,
    totalAssignmentCount: coverage.metadata.totalAssignmentCount,
    includedSessionCount,
    includedAssignmentCount,
    olderSessionCount: olderSessions.length,
    olderAssignmentCount,
    dailyHeadCount: dailyHeads.size,
    includedSessionHeadCount,
    olderSessionHeadCount,
    noTradeDailyHeadCount,
  });
  return Object.freeze({
    metadata,
    comparison,
    groups,
  });
}
