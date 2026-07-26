import {
  EVIDENCE_LINKED_WEEKLY_REVIEW_GROUP_ORDER,
  EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256,
  EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION,
  WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS,
  WEEKLY_REVIEW_SESSION_WINDOW_SIZE,
  buildEvidenceLinkedWeeklyReviewReport,
  evidenceLinkedWeeklyReviewEvidenceIdentity,
  type EvidenceLinkedWeeklyReviewEvidence,
  type EvidenceLinkedWeeklyReviewGroup,
  type EvidenceLinkedWeeklyReviewGroupKey,
  type EvidenceLinkedWeeklyReviewReflectionStatus,
  type EvidenceLinkedWeeklyReviewReport,
} from "../core/evidence-linked-weekly-review-report";
import { escapeHtml } from "../core/html";
import type { JournalWorkspaceSnapshot } from "../core/types";
import { reportTradeAction } from "./trade-review-sheet";

export const WEEKLY_REVIEW_EVIDENCE_PAGE_SIZE = 25 as const;

const GROUP_PRESENTATION = Object.freeze({
  newest_five: Object.freeze({
    label: "Newest 5 trading sessions",
    empty: "No recorded trading sessions are available yet.",
    actionContext: "the newest five recorded trading sessions",
  }),
  prior_five: Object.freeze({
    label: "Prior 5 trading sessions",
    empty: "No earlier recorded trading sessions are available.",
    actionContext: "the prior five recorded trading sessions",
  }),
}) satisfies Readonly<Record<EvidenceLinkedWeeklyReviewGroupKey, Readonly<{
  label: string;
  empty: string;
  actionContext: string;
}>>>;

function countNoun(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function modeLabel(snapshot: JournalWorkspaceSnapshot): string {
  if (snapshot.provenance === "demo") return "FICTIONAL DEMO";
  if (snapshot.provenance === "empty") return "NEW";
  return "LOCAL";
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

function isStableIdentifier(value: unknown): value is string {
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

function safeCount(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`${label} must be a non-negative safe integer.`);
  }
  return value as number;
}

function evidenceCompare(
  left: EvidenceLinkedWeeklyReviewEvidence,
  right: EvidenceLinkedWeeklyReviewEvidence,
): number {
  return stableCompare(right.isoDate, left.isoDate)
    || stableCompare(left.tradeSubjectId, right.tradeSubjectId);
}

function validateReflectionIdentity(
  evidence: EvidenceLinkedWeeklyReviewEvidence,
): void {
  const status = evidence.reflectionStatus;
  if (
    status !== "missing"
    && status !== "draft"
    && status !== "completed"
  ) {
    throw new Error("Weekly review has an unsupported reflection state.");
  }
  if (status === "missing") {
    if (
      evidence.reflectionEntryVersionId !== null
      || evidence.reflectionVersion !== null
      || evidence.reflectionRevision !== null
    ) {
      throw new Error(
        "Missing weekly-review reflections cannot claim a saved head.",
      );
    }
    return;
  }
  if (
    !isStableIdentifier(evidence.reflectionEntryVersionId)
    || evidence.reflectionVersion === null
    || !Number.isSafeInteger(evidence.reflectionVersion)
    || evidence.reflectionVersion < 1
    || typeof evidence.reflectionRevision !== "string"
    || !/^[0-9a-f]{64}$/.test(evidence.reflectionRevision)
  ) {
    throw new Error(
      "Saved weekly-review reflections require a coherent exact head identity.",
    );
  }
}

function validateEvidenceFields(
  evidence: EvidenceLinkedWeeklyReviewEvidence,
): void {
  if (!isStableIdentifier(evidence.tradeSubjectId)) {
    throw new Error("Weekly review has an invalid trade subject identity.");
  }
  if (
    typeof evidence.dayLabel !== "string"
    || typeof evidence.dateLabel !== "string"
    || typeof evidence.symbol !== "string"
    || typeof evidence.accountLabel !== "string"
    || typeof evidence.sessionLabel !== "string"
  ) {
    throw new Error("Weekly review evidence labels must be text.");
  }
  if (evidence.assetClass !== "stock" && evidence.assetClass !== "etf") {
    throw new Error("Weekly review has an unsupported asset class.");
  }
  if (
    evidence.reviewStatus !== "pending"
    && evidence.reviewStatus !== "draft"
    && evidence.reviewStatus !== "completed"
  ) {
    throw new Error("Weekly review has an unsupported review state.");
  }
  if (
    evidence.coverageStatus !== "none"
    && evidence.coverageStatus !== "draft"
    && evidence.coverageStatus !== "completed"
  ) {
    throw new Error("Weekly review has an unsupported review-coverage state.");
  }
  if (
    evidence.coverageStatus !== "none"
    && evidence.coverageStatus !== evidence.reviewStatus
  ) {
    throw new Error(
      "Weekly review coverage conflicts with the current review state.",
    );
  }
  validateReflectionIdentity(evidence);
}

function incrementReflectionCount(
  counts: Record<EvidenceLinkedWeeklyReviewReflectionStatus, number>,
  status: EvidenceLinkedWeeklyReviewReflectionStatus,
): void {
  counts[status] += 1;
}

function validatedReport(
  report: EvidenceLinkedWeeklyReviewReport,
): EvidenceLinkedWeeklyReviewReport {
  if (
    report.metadata.version
      !== EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION
    || report.metadata.definitionSha256
      !== EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256
  ) {
    throw new Error("The weekly-review report definition is unsupported.");
  }
  if (
    typeof report.metadata.periodLabel !== "string"
    || typeof report.metadata.timeZone !== "string"
    || typeof report.metadata.accountLabel !== "string"
  ) {
    throw new Error("Weekly-review metadata labels must be text.");
  }
  const totalSessionCount = safeCount(
    report.metadata.totalSessionCount,
    "Weekly-review total sessions",
  );
  const totalAssignmentCount = safeCount(
    report.metadata.totalAssignmentCount,
    "Weekly-review total assignments",
  );
  const includedSessionCount = safeCount(
    report.metadata.includedSessionCount,
    "Weekly-review included sessions",
  );
  const includedAssignmentCount = safeCount(
    report.metadata.includedAssignmentCount,
    "Weekly-review included assignments",
  );
  const olderSessionCount = safeCount(
    report.metadata.olderSessionCount,
    "Weekly-review older sessions",
  );
  const olderAssignmentCount = safeCount(
    report.metadata.olderAssignmentCount,
    "Weekly-review older assignments",
  );
  const dailyHeadCount = safeCount(
    report.metadata.dailyHeadCount,
    "Weekly-review daily heads",
  );
  const includedSessionHeadCount = safeCount(
    report.metadata.includedSessionHeadCount,
    "Weekly-review included-session daily heads",
  );
  const olderSessionHeadCount = safeCount(
    report.metadata.olderSessionHeadCount,
    "Weekly-review older-session daily heads",
  );
  const noTradeDailyHeadCount = safeCount(
    report.metadata.noTradeDailyHeadCount,
    "Weekly-review no-trade daily heads",
  );
  if (
    !Array.isArray(report.groups)
    || report.groups.length
      !== EVIDENCE_LINKED_WEEKLY_REVIEW_GROUP_ORDER.length
    || report.groups.some((group, index) => (
      group.classification
        !== EVIDENCE_LINKED_WEEKLY_REVIEW_GROUP_ORDER[index]
    ))
  ) {
    throw new Error(
      "Weekly-review groups must use fixed newest-five then prior-five order.",
    );
  }

  const allDates = new Set<string>();
  const allAssignments = new Set<string>();
  let groupedSessions = 0;
  let groupedAssignments = 0;
  for (const group of report.groups) {
    const sessionCount = safeCount(
      group.sessionCount,
      `Weekly-review ${group.classification} sessions`,
    );
    const assignmentCount = safeCount(
      group.assignmentCount,
      `Weekly-review ${group.classification} assignments`,
    );
    const savedReviewSessionCount = safeCount(
      group.savedReviewSessionCount,
      `Weekly-review ${group.classification} saved-review sessions`,
    );
    const completedReviewSessionCount = safeCount(
      group.completedReviewSessionCount,
      `Weekly-review ${group.classification} completed-review sessions`,
    );
    const incompleteReviewSessionCount = safeCount(
      group.incompleteReviewSessionCount,
      `Weekly-review ${group.classification} incomplete-review sessions`,
    );
    if (
      sessionCount > WEEKLY_REVIEW_SESSION_WINDOW_SIZE
      || !Array.isArray(group.sessionDates)
      || group.sessionDates.length !== sessionCount
      || !Array.isArray(group.evidence)
      || group.evidence.length !== assignmentCount
      || completedReviewSessionCount + incompleteReviewSessionCount
        !== sessionCount
      || savedReviewSessionCount > sessionCount
      || completedReviewSessionCount > savedReviewSessionCount
    ) {
      throw new Error("Weekly-review group counts are inconsistent.");
    }
    const reflectionCounts = {
      missing: safeCount(
        group.reflectionCounts.missing,
        `Weekly-review ${group.classification} missing reflections`,
      ),
      draft: safeCount(
        group.reflectionCounts.draft,
        `Weekly-review ${group.classification} draft reflections`,
      ),
      completed: safeCount(
        group.reflectionCounts.completed,
        `Weekly-review ${group.classification} completed reflections`,
      ),
    };
    if (
      reflectionCounts.missing + reflectionCounts.draft
        + reflectionCounts.completed !== sessionCount
    ) {
      throw new Error(
        "Weekly-review reflection counts must conserve group sessions.",
      );
    }

    const groupDates = new Set<string>();
    let previousDate: string | null = null;
    for (const rawDate of group.sessionDates) {
      const date = canonicalDate(rawDate, "Weekly-review group date");
      if (
        groupDates.has(date)
        || allDates.has(date)
        || (
          previousDate !== null
          && stableCompare(previousDate, date) <= 0
        )
      ) {
        throw new Error(
          "Weekly-review group dates must be unique, disjoint, and descending.",
        );
      }
      groupDates.add(date);
      allDates.add(date);
      previousDate = date;
    }

    const evidenceByDate = new Map<
      string,
      EvidenceLinkedWeeklyReviewEvidence[]
    >();
    let previousEvidence: EvidenceLinkedWeeklyReviewEvidence | null = null;
    for (const evidence of group.evidence) {
      validateEvidenceFields(evidence);
      const isoDate = canonicalDate(
        evidence.isoDate,
        "Weekly-review evidence date",
      );
      if (!groupDates.has(isoDate)) {
        throw new Error(
          "Weekly-review evidence is assigned to the wrong group date.",
        );
      }
      const assignmentIdentity = JSON.stringify([
        isoDate,
        evidence.tradeSubjectId,
      ]);
      if (allAssignments.has(assignmentIdentity)) {
        throw new Error(
          "Weekly-review evidence repeats an exact session-trade assignment.",
        );
      }
      if (
        previousEvidence !== null
        && evidenceCompare(previousEvidence, evidence) > 0
      ) {
        throw new Error("Weekly-review evidence order is inconsistent.");
      }
      const dateEvidence = evidenceByDate.get(isoDate) ?? [];
      dateEvidence.push(evidence);
      evidenceByDate.set(isoDate, dateEvidence);
      allAssignments.add(assignmentIdentity);
      previousEvidence = evidence;
    }

    const derivedReflections = {
      missing: 0,
      draft: 0,
      completed: 0,
    };
    let derivedSavedReviewSessions = 0;
    let derivedCompletedReviewSessions = 0;
    for (const date of groupDates) {
      const dateEvidence = evidenceByDate.get(date);
      if (dateEvidence === undefined || dateEvidence.length === 0) {
        throw new Error(
          "Every weekly-review session requires contributor evidence.",
        );
      }
      const first = dateEvidence[0];
      if (first === undefined) {
        throw new Error("Weekly-review session evidence is missing.");
      }
      const reflectionIdentity = JSON.stringify([
        first.reflectionStatus,
        first.reflectionEntryVersionId,
        first.reflectionVersion,
        first.reflectionRevision,
      ]);
      if (dateEvidence.some((item) => JSON.stringify([
        item.reflectionStatus,
        item.reflectionEntryVersionId,
        item.reflectionVersion,
        item.reflectionRevision,
      ]) !== reflectionIdentity)) {
        throw new Error(
          "A weekly-review session cannot reference multiple reflection heads.",
        );
      }
      incrementReflectionCount(derivedReflections, first.reflectionStatus);
      if (dateEvidence.some((item) => item.coverageStatus !== "none")) {
        derivedSavedReviewSessions += 1;
      }
      if (dateEvidence.every((item) => item.coverageStatus === "completed")) {
        derivedCompletedReviewSessions += 1;
      }
    }
    if (
      derivedSavedReviewSessions !== savedReviewSessionCount
      || derivedCompletedReviewSessions !== completedReviewSessionCount
      || derivedReflections.missing !== reflectionCounts.missing
      || derivedReflections.draft !== reflectionCounts.draft
      || derivedReflections.completed !== reflectionCounts.completed
    ) {
      throw new Error(
        "Weekly-review workflow counts do not match exact session evidence.",
      );
    }
    groupedSessions += sessionCount;
    groupedAssignments += assignmentCount;
  }

  const comparisonReady =
    totalSessionCount >= WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS;
  if (
    report.comparison.requiredSessionCount
      !== WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS
    || report.comparison.availableSessionCount !== totalSessionCount
    || report.comparison.missingSessionCount !== Math.max(
      0,
      WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS - totalSessionCount,
    )
    || report.comparison.status
      !== (comparisonReady ? "ready" : "insufficient_history")
    || groupedSessions !== includedSessionCount
    || groupedAssignments !== includedAssignmentCount
    || includedSessionCount + olderSessionCount !== totalSessionCount
    || includedAssignmentCount + olderAssignmentCount
      !== totalAssignmentCount
    || includedSessionHeadCount + olderSessionHeadCount
      + noTradeDailyHeadCount !== dailyHeadCount
  ) {
    throw new Error(
      "Weekly review does not conserve its comparison, sessions, assignments, and daily heads.",
    );
  }
  return report;
}

function assetClassLabel(
  assetClass: EvidenceLinkedWeeklyReviewEvidence["assetClass"],
): "Stock" | "ETF" {
  return assetClass === "etf" ? "ETF" : "Stock";
}

function reviewCoverageLabel(
  status: EvidenceLinkedWeeklyReviewEvidence["coverageStatus"],
): string {
  if (status === "completed") return "Completed review covers this date";
  if (status === "draft") return "Draft review covers this date";
  return "No saved review covers this date";
}

function reflectionLabel(
  evidence: EvidenceLinkedWeeklyReviewEvidence,
): string {
  if (evidence.reflectionStatus === "missing") {
    return "No daily reflection saved for this session";
  }
  const state = evidence.reflectionStatus === "completed"
    ? "Completed"
    : "Draft";
  return `${state} daily reflection · version ${evidence.reflectionVersion}`;
}

function evidenceTemplate(
  evidence: EvidenceLinkedWeeklyReviewEvidence,
  classification: EvidenceLinkedWeeklyReviewGroupKey,
  snapshot: JournalWorkspaceSnapshot,
): string {
  const presentation = GROUP_PRESENTATION[classification];
  const identity = evidenceLinkedWeeklyReviewEvidenceIdentity(evidence);
  return `<article class="plan-check-evidence weekly-review-evidence" data-weekly-review-trade="${escapeHtml(evidence.tradeSubjectId)}" data-weekly-review-evidence="${escapeHtml(identity)}">
    <div class="plan-check-evidence-heading">
      <div><strong>${escapeHtml(evidence.symbol)}</strong><span>${assetClassLabel(evidence.assetClass)} · ${escapeHtml(evidence.accountLabel)}</span></div>
      <strong><time datetime="${escapeHtml(evidence.isoDate)}">${escapeHtml(evidence.dateLabel)}</time></strong>
    </div>
    <p>${escapeHtml(evidence.dayLabel)} recorded trading session · ${escapeHtml(evidence.sessionLabel)}</p>
    <ul class="issue-list">
      <li>${escapeHtml(reviewCoverageLabel(evidence.coverageStatus))}; current trade-review state ${escapeHtml(evidence.reviewStatus)}</li>
      <li>${escapeHtml(reflectionLabel(evidence))}</li>
    </ul>
    ${reportTradeAction(
      snapshot,
      evidence.tradeSubjectId,
      "weekly-review",
      `${presentation.actionContext} on ${evidence.isoDate}`,
    )}
  </article>`;
}

function evidenceShowingText(shown: number, total: number): string {
  return `Showing ${shown} of ${total} session–trade assignments`;
}

function showMoreEvidenceText(shown: number, total: number): string {
  return `Show ${Math.min(
    WEEKLY_REVIEW_EVIDENCE_PAGE_SIZE,
    total - shown,
  )} more`;
}

function sessionDateText(group: EvidenceLinkedWeeklyReviewGroup): string {
  return group.sessionDates.length === 0
    ? "No recorded trading-session dates in this block."
    : `Recorded dates, newest first: ${group.sessionDates.join(", ")}.`;
}

function groupTemplate(
  group: EvidenceLinkedWeeklyReviewGroup,
  snapshot: JournalWorkspaceSnapshot,
  groupIndex: number,
): string {
  const presentation = GROUP_PRESENTATION[group.classification];
  const initialCount = Math.min(
    WEEKLY_REVIEW_EVIDENCE_PAGE_SIZE,
    group.evidence.length,
  );
  const evidence = group.evidence.slice(0, initialCount)
    .map((item) => evidenceTemplate(item, group.classification, snapshot))
    .join("");
  const reflections = group.reflectionCounts;
  return `<details class="plan-check-group weekly-review-group" data-weekly-review-group="${group.classification}" data-weekly-review-group-index="${groupIndex}">
    <summary>
      <span class="plan-check-summary-label"><strong>${presentation.label}</strong><span>${countNoun(group.sessionCount, "session")} · ${countNoun(group.assignmentCount, "assignment")}</span></span>
      <span class="plan-check-summary-value">Reviews ${group.completedReviewSessionCount}/${group.sessionCount} complete</span>
    </summary>
    <div class="plan-check-group-body">
      <div class="plan-check-metrics">
        <div class="plan-check-metric"><span>Fully completed trade-review sessions</span><strong>${group.completedReviewSessionCount} of ${group.sessionCount}</strong></div>
        <div class="plan-check-metric"><span>Sessions with any saved review coverage</span><strong>${group.savedReviewSessionCount} of ${group.sessionCount}</strong></div>
        <div class="plan-check-metric"><span>Completed daily reflections</span><strong>${reflections.completed} of ${group.sessionCount}</strong></div>
        <div class="plan-check-metric"><span>Draft · missing reflections</span><strong>${reflections.draft} · ${reflections.missing}</strong></div>
      </div>
      <p class="helper-text">${escapeHtml(sessionDateText(group))}</p>
      <div class="plan-check-evidence-list weekly-review-evidence-list" id="weekly-review-evidence-${groupIndex}" data-weekly-review-evidence-list="${groupIndex}">
        ${evidence || `<p>${presentation.empty}</p>`}
      </div>
      <p class="plan-check-showing" data-weekly-review-showing="${groupIndex}" role="status" aria-live="polite" tabindex="-1">${evidenceShowingText(initialCount, group.evidence.length)}</p>
      <button class="secondary-button plan-check-more" type="button" data-weekly-review-more="${groupIndex}" aria-controls="weekly-review-evidence-${groupIndex}"${initialCount >= group.evidence.length ? " hidden" : ""}>${initialCount >= group.evidence.length ? "All assignments shown" : showMoreEvidenceText(initialCount, group.evidence.length)}</button>
    </div>
  </details>`;
}

function comparisonCopy(report: EvidenceLinkedWeeklyReviewReport): string {
  if (report.comparison.status === "ready") {
    return "Two adjacent five-session blocks are available. Compare the separate workflow counts below; Hermes does not calculate a performance score, causal conclusion, or recommendation.";
  }
  return `A 5-versus-5 comparison requires ${report.comparison.requiredSessionCount} retained trading sessions. Hermes currently has ${report.comparison.availableSessionCount}. No comparison is shown, and Hermes does not ask you to trade more to create one.`;
}

export function evidenceLinkedWeeklyReviewSection(
  snapshot: JournalWorkspaceSnapshot,
): string {
  const report = validatedReport(
    buildEvidenceLinkedWeeklyReviewReport(snapshot),
  );
  const groups = report.groups
    .map((group, index) => groupTemplate(group, snapshot, index))
    .join("");
  return `<section class="card plan-check-card weekly-review-card" aria-labelledby="weekly-review-title" data-weekly-review>
    <div class="section-title"><div><p class="card-label">EVIDENCE-LINKED REVIEW</p><h2 id="weekly-review-title" class="report-target" tabindex="-1">Weekly review</h2></div><div class="report-section-actions"><span>${modeLabel(snapshot)}</span><a class="report-menu-link" href="#reports-navigation-title" data-report-target="reports-navigation-title">Back to report menu</a></div></div>
    <p>Review the newest five recorded trading sessions beside the prior five. These are ordinal trading-session blocks, not calendar weeks; weekends and no-trade gaps do not change membership.</p>
    <p class="helper-text" data-weekly-review-comparison="${report.comparison.status}">${escapeHtml(comparisonCopy(report))}</p>
    <dl class="plan-check-meta weekly-review-meta">
      <div><dt>Definition</dt><dd>${escapeHtml(report.metadata.version)}</dd></div>
      <div><dt>Definition checksum</dt><dd>${escapeHtml(report.metadata.definitionSha256)}</dd></div>
      <div><dt>Period</dt><dd>${escapeHtml(report.metadata.periodLabel)}</dd></div>
      <div><dt>Time zone</dt><dd>${escapeHtml(report.metadata.timeZone)}</dd></div>
      <div><dt>Account scope</dt><dd>${escapeHtml(report.metadata.accountLabel)}</dd></div>
      <div><dt>Included sessions</dt><dd>${countNoun(report.metadata.includedSessionCount, "trading session")}</dd></div>
      <div><dt>Included assignments</dt><dd>${countNoun(report.metadata.includedAssignmentCount, "session–trade assignment")}</dd></div>
      <div><dt>Older sessions outside both blocks</dt><dd>${countNoun(report.metadata.olderSessionCount, "trading session")}</dd></div>
      <div><dt>Older assignments outside both blocks</dt><dd>${countNoun(report.metadata.olderAssignmentCount, "assignment")}</dd></div>
      <div><dt>No-trade reflections excluded</dt><dd>${countNoun(report.metadata.noTradeDailyHeadCount, "daily reflection")}</dd></div>
    </dl>
    <div class="plan-check-groups weekly-review-groups" id="weekly-review-groups" data-weekly-review-groups>${groups}</div>
    <details class="plan-check-disclosure weekly-review-disclosure">
      <summary>How this review works</summary>
      <p>The newest block contains the newest zero through five retained trading sessions. The prior block contains the zero through five sessions immediately before it. Both blocks remain visible when history is partial.</p>
      <p>A session has fully completed trade-review coverage only when every exact trade assigned to that date has a completed current review covering that date. Any saved draft or completed contributor is shown separately as saved coverage.</p>
      <p>A completed reflection means the current saved entry was completed. Hermes does not grade its quality or use its title, note, emotion, tags, or process score as performance evidence.</p>
      <p>Every included session–trade contribution appears once as exact evidence. A multi-session trade can appear on several dates and in both blocks.</p>
      <p>No P&amp;L, outcome, rate, score, prediction, or recommendation is calculated here. Later imports, rollbacks, review revisions, or reflection revisions can change this current local projection.</p>
    </details>
  </section>`;
}

function bindEvidenceGroup(
  section: HTMLElement,
  group: EvidenceLinkedWeeklyReviewGroup,
  groupIndex: number,
  snapshot: JournalWorkspaceSnapshot,
): void {
  let shown = Math.min(
    WEEKLY_REVIEW_EVIDENCE_PAGE_SIZE,
    group.evidence.length,
  );
  const list = section.querySelector<HTMLElement>(
    `[data-weekly-review-evidence-list="${groupIndex}"]`,
  );
  const status = section.querySelector<HTMLElement>(
    `[data-weekly-review-showing="${groupIndex}"]`,
  );
  const button = section.querySelector<HTMLButtonElement>(
    `[data-weekly-review-more="${groupIndex}"]`,
  );
  if (list === null || status === null || button === null) {
    throw new Error(
      `Weekly-review controls are incomplete for group ${groupIndex}.`,
    );
  }
  if (shown >= group.evidence.length) return;
  button.addEventListener("click", () => {
    const next = Math.min(
      shown + WEEKLY_REVIEW_EVIDENCE_PAGE_SIZE,
      group.evidence.length,
    );
    list.insertAdjacentHTML(
      "beforeend",
      group.evidence.slice(shown, next)
        .map((item) => evidenceTemplate(item, group.classification, snapshot))
        .join(""),
    );
    shown = next;
    status.textContent = evidenceShowingText(shown, group.evidence.length);
    if (shown >= group.evidence.length) {
      button.hidden = true;
      status.focus({ preventScroll: true });
    } else {
      button.textContent = showMoreEvidenceText(shown, group.evidence.length);
    }
  });
}

export function bindEvidenceLinkedWeeklyReviewView(
  root: HTMLElement,
  snapshot: JournalWorkspaceSnapshot,
): void {
  const section = root.querySelector<HTMLElement>("[data-weekly-review]");
  if (section === null) return;
  const report = validatedReport(
    buildEvidenceLinkedWeeklyReviewReport(snapshot),
  );
  report.groups.forEach((group, index) => {
    bindEvidenceGroup(section, group, index, snapshot);
  });
}
