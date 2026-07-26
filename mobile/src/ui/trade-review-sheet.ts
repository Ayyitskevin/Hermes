import {
  TradeReviewCommitStatusUncertainError,
  type JournalApplication,
} from "../application/journal-application";
import {
  TradeReviewPreparationError,
  type TradeReviewRuleInput,
} from "../application/prepare-trade-review";
import {
  JournalTradeReviewError,
  type JournalPlaybookDefinitionRecord,
  type PreparedTradeReviewBatch,
  type TradeReviewCommitResult,
} from "../application/journal-store";
import {
  buildReviewQueue,
  firstReviewQueueTrade,
} from "../application/review-queue";
import { escapeHtml } from "../core/html";
import { buildSymbolBreakdownReport } from "../core/symbol-breakdown-report";
import type { TradeMetricEvidence } from "../core/trade-metrics";
import type { JournalWorkspaceSnapshot, TradePreview } from "../core/types";
import { focusChromeSafeElement } from "./focus-chrome-safe";
import {
  captureVisibleGovernedReportReviewActions,
  isGovernedReportReviewOrigin,
  matchesRegisteredGovernedReportReviewAction,
  registerVisibleGovernedReportReviewActions,
} from "./report-review-action-integrity";

const METRIC_REASON: Readonly<Record<NonNullable<TradeMetricEvidence["nullReason"]>, string>> = {
  no_realized_exit: "No realized exit exists yet.",
  missing_initial_risk: "Add user-confirmed initial risk to calculate R.",
  currency_mismatch: "The numerator and denominator use different currencies.",
  unsupported_asset: "This formula supports stock and ETF trades only.",
  invalid_denominator: "The metric denominator must be positive.",
};

function assetClassLabel(trade: TradePreview): "Stock" | "ETF" {
  return trade.assetClass === "etf" ? "ETF" : "Stock";
}

function countNoun(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export type TradeReviewDisplayOrigin =
  | "dashboard-review-progress"
  | "manual-capture-review"
  | "import-receipt-review"
  | "quick-review";

export function reviewTradeAction(
  trade: TradePreview,
  label?: string,
  origin?: TradeReviewDisplayOrigin,
): string {
  const action = label ?? (trade.reviewStatus === "pending" ? "Review trade" : "Edit review");
  const accessibleName = `${action} for ${trade.symbol} ${assetClassLabel(trade)}, ${trade.accountLabel}, ${trade.sessionLabel}`;
  const originAttribute = origin === undefined ? "" : ` data-trade-review-origin="${origin}"`;
  return `<button class="secondary-button" type="button" data-review-trade="${escapeHtml(trade.tradeSubjectId)}"${originAttribute} aria-haspopup="dialog" aria-label="${escapeHtml(accessibleName)}">${escapeHtml(action)}</button>`;
}

export type TradeReviewReportSource =
  | "plan-check"
  | "direction-mix"
  | "symbol-breakdown"
  | "opening-weekday-mix"
  | "weekly-review"
  | "review-session-coverage"
  | "mistake-patterns"
  | "emotion-patterns"
  | "tag-patterns"
  | "setup-performance";

const TRADE_REVIEW_REPORT_SOURCE_METADATA = Object.freeze({
  "plan-check": Object.freeze({ label: "Plan check", targetId: "plan-check-title" }),
  "direction-mix": Object.freeze({
    label: "Direction mix",
    targetId: "direction-mix-title",
  }),
  "symbol-breakdown": Object.freeze({
    label: "Symbol breakdown",
    targetId: "symbol-breakdown-title",
  }),
  "opening-weekday-mix": Object.freeze({
    label: "Opening weekday mix",
    targetId: "opening-weekday-mix-title",
  }),
  "weekly-review": Object.freeze({
    label: "Weekly review",
    targetId: "weekly-review-title",
  }),
  "review-session-coverage": Object.freeze({
    label: "Review session coverage",
    targetId: "review-session-coverage-title",
  }),
  "mistake-patterns": Object.freeze({
    label: "Mistake patterns",
    targetId: "mistake-patterns-title",
  }),
  "emotion-patterns": Object.freeze({
    label: "Emotion patterns",
    targetId: "emotion-patterns-title",
  }),
  "tag-patterns": Object.freeze({
    label: "Tag patterns",
    targetId: "tag-patterns-title",
  }),
  "setup-performance": Object.freeze({
    label: "Setup breakdown",
    targetId: "setup-performance-title",
  }),
}) satisfies Readonly<Record<TradeReviewReportSource, Readonly<{
  label: string;
  targetId: string;
}>>>;

function reportSourceLabel(source: TradeReviewReportSource): string {
  return TRADE_REVIEW_REPORT_SOURCE_METADATA[source].label;
}

export function reportTradeAction(
  snapshot: JournalWorkspaceSnapshot,
  tradeSubjectId: string,
  source: TradeReviewReportSource,
  accessibleContext?: string,
): string {
  const matches = snapshot.trades.filter((trade) => (
    trade.tradeSubjectId === tradeSubjectId
  ));
  if (matches.length !== 1) {
    throw new Error(
      `The ${reportSourceLabel(source)} contributor must resolve to exactly one trade.`,
    );
  }
  const trade = matches[0];
  if (trade === undefined) {
    throw new Error(`The ${reportSourceLabel(source)} contributor trade is missing.`);
  }
  const context = accessibleContext === undefined ? "" : ` for ${accessibleContext}`;
  const accessibleName = `Open ${trade.symbol} trade${context} — ${assetClassLabel(trade)}, ${trade.accountLabel}, ${trade.sessionLabel}`;
  return `<button class="secondary-button report-trade-action" type="button" data-review-trade="${escapeHtml(trade.tradeSubjectId)}" data-trade-review-report-source="${source}" aria-haspopup="dialog" aria-label="${escapeHtml(accessibleName)}">Open trade</button>`;
}

interface SymbolBreakdownReviewActionIdentity {
  readonly tradeSubjectId: string;
  readonly groupIndex: number;
  readonly evidenceIndex: number;
  readonly evidenceRow: HTMLElement;
}

const symbolBreakdownReviewActionIdentities = new WeakMap<
  HTMLButtonElement,
  SymbolBreakdownReviewActionIdentity
>();

const SYMBOL_BREAKDOWN_ORIGIN_SELECTOR = [
  "[data-symbol-breakdown]",
  "[data-symbol-breakdown-trade]",
  "[data-symbol-breakdown-group-index]",
  "[data-symbol-breakdown-evidence-list]",
  ".symbol-breakdown-card",
  ".symbol-breakdown-group",
  ".symbol-breakdown-evidence-list",
  ".symbol-breakdown-evidence",
].join(", ");

export function registerSymbolBreakdownReviewAction(
  trigger: HTMLButtonElement,
  evidenceRow: HTMLElement,
  tradeSubjectId: string,
  groupIndex: number,
  evidenceIndex: number,
): void {
  if (
    tradeSubjectId.length === 0
    || !Number.isSafeInteger(groupIndex)
    || groupIndex < 0
    || !Number.isSafeInteger(evidenceIndex)
    || evidenceIndex < 0
  ) {
    throw new Error("Symbol-breakdown review identity is invalid.");
  }
  const existing = symbolBreakdownReviewActionIdentities.get(trigger);
  if (
    existing !== undefined
    && (
      existing.tradeSubjectId !== tradeSubjectId
      || existing.groupIndex !== groupIndex
      || existing.evidenceIndex !== evidenceIndex
      || existing.evidenceRow !== evidenceRow
    )
  ) {
    throw new Error("A symbol-breakdown review action changed identity.");
  }
  symbolBreakdownReviewActionIdentities.set(trigger, Object.freeze({
    tradeSubjectId,
    groupIndex,
    evidenceIndex,
    evidenceRow,
  }));
}

export function parseReviewList(value: string): readonly string[] {
  return value
    .split(/[\n,]/u)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function reviewOutcomeLabel(
  outcome: TradePreview["rules"][number]["outcome"],
): string {
  if (outcome === "followed") return "Followed";
  if (outcome === "broken") return "Broken";
  if (outcome === "not_applicable") return "Not applicable";
  return "Not reviewed";
}

export function tradeReviewLatestVersionTemplate(trade: TradePreview): string {
  if (
    trade.reviewStatus === "pending"
    || trade.reviewId === null
    || trade.reviewVersion === null
    || !Number.isSafeInteger(trade.reviewVersion)
    || trade.reviewVersion < 1
  ) {
    throw new Error("Trade review comparison evidence requires a coherent saved version.");
  }
  const setup = trade.hasClassifiedSetup ? trade.setup : "Not recorded";
  const mistakes = trade.mistakes.length === 0 ? "None" : trade.mistakes.join(", ");
  const emotion = trade.emotion ?? "Not recorded";
  const tags = trade.tags.length === 0 ? "None" : trade.tags.join(", ");
  const playbook = trade.playbook ?? "Not recorded";
  const rules = trade.rules.length === 0
    ? "None"
    : trade.rules.map((rule) => (
        `${rule.text} — ${reviewOutcomeLabel(rule.outcome)}`
      )).join("\n");
  const risk = trade.initialRisk === null
    ? "Not recorded"
    : `${trade.initialRisk.amount} ${trade.initialRisk.currency}`;
  const plannedStop = trade.plannedStop ?? "Not recorded";
  return `<h4 id="trade-review-latest-title">Latest saved version</h4>
  <dl class="trade-review-latest-grid" data-trade-review-latest-version="${trade.reviewVersion}">
    <div><dt>Saved version</dt><dd>Version ${trade.reviewVersion} · ${escapeHtml(trade.reviewStatus)}</dd></div>
    <div><dt>Trade</dt><dd>${escapeHtml(trade.symbol)} · ${escapeHtml(trade.sessionLabel)}</dd></div>
    <div><dt>Account</dt><dd>${escapeHtml(trade.accountLabel)}</dd></div>
    <div><dt>Setup</dt><dd>${escapeHtml(setup)}</dd></div>
    <div><dt>Reflection</dt><dd class="trade-review-latest-note">${escapeHtml(trade.note)}</dd></div>
    <div><dt>Mistakes</dt><dd>${escapeHtml(mistakes)}</dd></div>
    <div><dt>Emotion</dt><dd>${escapeHtml(emotion)}</dd></div>
    <div><dt>Tags</dt><dd>${escapeHtml(tags)}</dd></div>
    <div><dt>Playbook</dt><dd>${escapeHtml(playbook)}</dd></div>
    <div><dt>Rule outcomes</dt><dd class="trade-review-latest-note">${escapeHtml(rules)}</dd></div>
    <div><dt>Initial risk</dt><dd>${escapeHtml(risk)}</dd></div>
    <div><dt>Planned stop</dt><dd>${escapeHtml(plannedStop)}</dd></div>
    <div><dt>Execution allocations</dt><dd>${trade.executions.length}</dd></div>
    <div><dt>Result R</dt><dd>${escapeHtml(metricValue(trade.resultRMetric))}</dd></div>
    <div><dt>Percent return</dt><dd>${escapeHtml(metricValue(trade.percentReturnMetric))}</dd></div>
  </dl>`;
}

export function tradeReviewReconciliationHead(
  snapshot: JournalWorkspaceSnapshot,
  tradeSubjectId: string,
  expectedPreviousReviewId: string | null,
  expectedPreviousVersion: number,
): TradePreview | null {
  if (
    snapshot.provenance !== "local"
    || !Number.isSafeInteger(expectedPreviousVersion)
    || expectedPreviousVersion < 0
  ) return null;
  const candidates = snapshot.trades.filter((trade) => (
    trade.tradeSubjectId === tradeSubjectId
  ));
  if (candidates.length !== 1) return null;
  const latest = candidates[0];
  if (
    latest === undefined
    || latest.reviewStatus === "pending"
    || latest.reviewId === null
    || latest.reviewVersion === null
    || !Number.isSafeInteger(latest.reviewVersion)
    || latest.reviewVersion < 1
    || latest.reviewId === expectedPreviousReviewId
    || latest.reviewVersion <= expectedPreviousVersion
  ) return null;
  return latest;
}

export function tradeReviewSaveFailureKind(
  error: unknown,
): "uncertain" | "stale" | "blocked" | "retryable" {
  if (error instanceof TradeReviewCommitStatusUncertainError) return "uncertain";
  if (
    error instanceof JournalTradeReviewError
    && error.conflict.code === "review_changed"
  ) return "stale";
  if (error instanceof JournalTradeReviewError) return "blocked";
  return "retryable";
}

function metricValue(metric: TradeMetricEvidence): string {
  if (metric.value === null) return METRIC_REASON[metric.nullReason];
  return metric.metric === "result-r" ? `${metric.value}R` : `${metric.value}%`;
}

function metricEvidenceTemplate(metric: TradeMetricEvidence): string {
  const label = metric.metric === "result-r" ? "Result R" : "Percent return";
  const numerator = metric.numerator === null
    ? "No realized P&L"
    : `${metric.numerator.amount} ${metric.numerator.currency}`;
  const denominator = metric.denominator === null
    ? "Not available"
    : `${metric.denominator.amount} ${metric.denominator.currency}`;
  const scale = metric.scaleFactor === "100" ? " × 100" : "";
  return `<article class="review-metric ${metric.value === null ? "unavailable" : ""}">
    <p class="card-label">${escapeHtml(label.toLocaleUpperCase("en-US"))}</p>
    <strong>${escapeHtml(metricValue(metric))}</strong>
    <span>${escapeHtml(numerator)} ÷ ${escapeHtml(denominator)}${scale}</span>
    <small>${escapeHtml(metric.definitionVersion)} · ${metric.fractionDigits} digits · ${escapeHtml(metric.roundingMode)}${metric.isPartial ? " · partial exit" : ""}</small>
  </article>`;
}

function tradePnlCurrency(
  trade: TradePreview,
  snapshot: JournalWorkspaceSnapshot,
): string {
  return trade.resultRMetric.numerator?.currency
    ?? trade.percentReturnMetric.numerator?.currency
    ?? trade.percentReturnMetric.denominator?.currency
    ?? trade.initialRisk?.currency
    ?? snapshot.currencyCode;
}

function savedRiskCurrency(
  trade: TradePreview,
  snapshot: JournalWorkspaceSnapshot,
): string {
  return trade.initialRisk?.currency
    ?? trade.resultRMetric.denominator?.currency
    ?? tradePnlCurrency(trade, snapshot);
}

function currencyOptions(current: string, pnlCurrency: string): string {
  return [...new Set([current, pnlCurrency])]
    .map((currency) => `<option value="${escapeHtml(currency)}"${selected(current, currency)}>${escapeHtml(currency)}</option>`)
    .join("");
}

function executionTemplate(trade: TradePreview): string {
  if (trade.executions.length === 0) {
    return `<p class="helper-text">No execution allocations are available for inspection.</p>`;
  }
  return `<div class="review-execution-list">
    ${trade.executions.map((execution) => `<article class="review-execution-row">
      <div><span class="status-chip">${escapeHtml(execution.effect)}</span><strong>${escapeHtml(execution.side.toLocaleUpperCase("en-US"))} ${escapeHtml(execution.quantity)}</strong></div>
      <div class="numeric"><strong>${escapeHtml(execution.price)} ${escapeHtml(execution.currency)}</strong><span>${escapeHtml(execution.occurredAt)}</span></div>
      <small>Fee ${escapeHtml(execution.fee)} ${escapeHtml(execution.currency)} · immutable allocation ${escapeHtml(execution.allocationId.slice(0, 12))}</small>
    </article>`).join("")}
  </div>`;
}

function selected(value: string, candidate: string): string {
  return value === candidate ? " selected" : "";
}

function ruleRow(
  name: string,
  outcome: TradePreview["rules"][number]["outcome"] = "unreviewed",
  disabled = false,
): string {
  const ruleLabel = name.trim().length === 0 ? "new rule" : name;
  const removeLabel = "Remove " + ruleLabel + " rule";
  return `<div class="review-rule-row" data-review-rule-row>
    <label>Rule<input name="review-rule-name" type="text" maxlength="500" value="${escapeHtml(name)}" placeholder="e.g. Wait for confirmation" ${disabled ? "disabled" : ""} /></label>
    <label>Outcome<select name="review-rule-outcome" aria-label="${escapeHtml("Outcome for " + ruleLabel)}" ${disabled ? "disabled" : ""}>
      <option value="unreviewed"${selected(outcome, "unreviewed")}>Not reviewed</option>
      <option value="followed"${selected(outcome, "followed")}>Followed</option>
      <option value="broken"${selected(outcome, "broken")}>Broken</option>
      <option value="not_applicable"${selected(outcome, "not_applicable")}>Not applicable</option>
    </select></label>
    ${disabled ? "" : `<button class="icon-button" type="button" data-review-rule-remove aria-label="${escapeHtml(removeLabel)}">×</button>`}
  </div>`;
}

function initialRules(trade: TradePreview, snapshot: JournalWorkspaceSnapshot): string {
  if (trade.rules.length > 0) {
    return trade.rules.map((rule) => ruleRow(
      rule.text,
      rule.outcome,
      snapshot.provenance === "demo",
    )).join("");
  }
  const configured = snapshot.reviewOptions.playbooks.find((playbook) => (
    playbook.name === trade.playbook
  ));
  return (configured?.rules ?? []).map((rule) => ruleRow(
    rule,
    "unreviewed",
    snapshot.provenance === "demo",
  )).join("");
}

function options(values: readonly string[]): string {
  return values.map((value) => `<option value="${escapeHtml(value)}"></option>`).join("");
}

const QUICK_REVIEW_CHOICE_LIMIT = 6;

interface QuickReviewQueueContext {
  readonly queue: ReturnType<typeof buildReviewQueue>;
  readonly trade: TradePreview;
}

function quickReviewQueueContext(
  snapshot: JournalWorkspaceSnapshot,
  tradeSubjectId?: string,
): QuickReviewQueueContext | null {
  if (snapshot.provenance !== "local") return null;
  const queue = buildReviewQueue(snapshot);
  if (queue.waitingTradeCount === 0) return null;
  const trade = firstReviewQueueTrade(queue);
  if (trade === null) {
    throw new Error("A nonempty review queue must have one exact next trade.");
  }
  if (tradeSubjectId !== undefined && trade.tradeSubjectId !== tradeSubjectId) {
    return null;
  }
  return Object.freeze({ queue, trade });
}

function quickReviewChoiceGroup(
  targetId: "review-setup" | "review-emotion",
  label: string,
  values: readonly string[],
  current: string,
): string {
  const seen = new Set<string>();
  const choices = values.filter((value) => {
    const key = value.trim().toLocaleLowerCase("en-US");
    if (key.length === 0 || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, QUICK_REVIEW_CHOICE_LIMIT);
  if (choices.length === 0) return "";
  return `<div class="quick-review-choices" role="group" aria-label="${escapeHtml(label)} quick choices">
    ${choices.map((choice) => `<button class="quick-review-choice" type="button" data-quick-review-choice data-quick-review-target="${targetId}" data-quick-review-value="${escapeHtml(choice)}" aria-label="${escapeHtml(`Use ${label.toLocaleLowerCase("en-US")} ${choice}`)}" aria-pressed="${choice.toLocaleLowerCase("en-US") === current.toLocaleLowerCase("en-US")}">${escapeHtml(choice)}</button>`).join("")}
  </div>`;
}

export function tradeReviewSheetTemplate(
  trade: TradePreview,
  snapshot: JournalWorkspaceSnapshot,
  reportSource?: TradeReviewReportSource,
  displayOrigin?: TradeReviewDisplayOrigin,
  library: readonly JournalPlaybookDefinitionRecord[] = [],
): string {
  const demoReadOnly = snapshot.provenance === "demo";
  const quickReview = displayOrigin === "quick-review"
    ? quickReviewQueueContext(snapshot, trade.tradeSubjectId)
    : null;
  if (displayOrigin === "quick-review" && quickReview === null) {
    throw new Error("Quick review must open the exact first waiting trade.");
  }

  const reportContext = reportSource === undefined
    ? ""
    : `<p class="helper-text trade-review-report-context" data-trade-review-report-context="${reportSource}">Opened from ${reportSourceLabel(reportSource)}. This full-workspace report does not use or change your Trades filters.</p>`;
  const invalidReviewIdentity = trade.reviewStatus === "pending"
    ? trade.reviewId !== null || trade.reviewVersion !== null
    : trade.reviewId === null
      || trade.reviewVersion === null
      || !Number.isSafeInteger(trade.reviewVersion)
      || trade.reviewVersion < 1;
  const readOnly = demoReadOnly || invalidReviewIdentity;
  const disabled = readOnly ? "disabled" : "";
  const activeDefinitions = snapshot.provenance === "local"
    ? library.filter((definition) => definition.state === "active")
    : [];
  const selectedDefinition = activeDefinitions.find((definition) => (
    definition.id === trade.playbookDefinition?.id
    && definition.versionId === trade.playbookDefinition.versionId
    && definition.revision === trade.playbookDefinition.revision
  ));
  const libraryDisabled = readOnly || activeDefinitions.length === 0;
  const setup = trade.hasClassifiedSetup ? trade.setup : "";
  const note = trade.note === "No journal note added." ? "" : trade.note;
  const pnlCurrency = tradePnlCurrency(trade, snapshot);
  const riskCurrency = savedRiskCurrency(trade, snapshot);
  const reviewLabel = invalidReviewIdentity
    ? "REVIEW STATE · VERSION UNAVAILABLE"
    : trade.reviewStatus === "completed"
      ? `REVIEWED · VERSION ${trade.reviewVersion}`
    : trade.reviewStatus === "draft" ? "DRAFT REVIEW" : "REVIEW PENDING";
  const hasSavedReview = trade.reviewStatus !== "pending" && !invalidReviewIdentity;
  const executionInspection = `<section aria-labelledby="execution-inspection-title"><div class="section-title"><h3 id="execution-inspection-title">Execution inspection</h3><span>${trade.executions.length} allocations</span></div>${executionTemplate(trade)}</section>`;
  const metricInspection = `<section aria-labelledby="metric-evidence-title"><div class="section-title"><h3 id="metric-evidence-title">${hasSavedReview ? "Saved" : "Current"} metric evidence</h3><span>${invalidReviewIdentity ? "Version unavailable" : trade.reviewVersion === null ? "No saved review" : `Review version ${trade.reviewVersion}`}</span></div><p class="helper-text">These values reflect immutable executions and the ${hasSavedReview ? "saved review" : "current journal"} state from when this editor opened. Unsaved risk changes are not included.</p><div class="review-metric-grid">${metricEvidenceTemplate(trade.resultRMetric)}${metricEvidenceTemplate(trade.percentReturnMetric)}</div></section>`;
  const inspection = quickReview === null
    ? `${executionInspection}${metricInspection}`
    : `<details class="quick-review-evidence" data-quick-review-evidence><summary>Outcome and execution evidence</summary><p class="helper-text">Open this only when you want the immutable fills and current result metrics. Reflection stays editable either way.</p>${executionInspection}${metricInspection}</details>`;
  const setupField = `<label>Setup<input id="review-setup" type="text" maxlength="120" list="review-setup-options" value="${escapeHtml(setup)}" placeholder="e.g. Opening-range breakout" ${disabled} /></label>`;
  const emotionField = `<label>Emotion<input id="review-emotion" type="text" maxlength="120" list="review-emotion-options" value="${escapeHtml(trade.emotion ?? "")}" placeholder="e.g. Focused" ${disabled} /></label>`;
  const mistakesField = `<label>Mistakes<textarea id="review-mistakes" rows="2" placeholder="Comma or line separated" ${disabled}>${escapeHtml(trade.mistakes.join(", "))}</textarea></label>`;
  const tagsField = `<label>Tags<textarea id="review-tags" rows="2" placeholder="Comma or line separated" ${disabled}>${escapeHtml(trade.tags.join(", "))}</textarea></label>`;
  const riskField = `<label>Initial risk (${escapeHtml(riskCurrency)})<input id="review-risk" type="text" inputmode="decimal" value="${escapeHtml(trade.initialRisk?.amount ?? "")}" placeholder="User-confirmed amount" ${disabled} /></label>`;
  const riskCurrencyField = `<label>Risk currency<select id="review-risk-currency" ${disabled}>${currencyOptions(riskCurrency, pnlCurrency)}</select></label>`;
  const stopField = `<label>Planned stop<input id="review-stop" type="text" inputmode="decimal" value="${escapeHtml(trade.plannedStop ?? "")}" placeholder="Optional exact price" ${disabled} /></label>`;
  const playbookField = `<label>Playbook<input id="review-playbook" type="text" maxlength="120" list="review-playbook-options" value="${escapeHtml(trade.playbook ?? "")}" placeholder="Optional playbook" ${disabled} /></label>`;
  const libraryField = `<section class="review-playbook-library" aria-labelledby="review-playbook-library-title">
    <label id="review-playbook-library-title">Saved playbook revision<select id="review-playbook-library" ${libraryDisabled ? "disabled" : ""}>
      <option value="">Choose a saved playbook</option>
      ${activeDefinitions.map((definition) => `<option value="${escapeHtml(definition.id)}" data-playbook-version="${escapeHtml(definition.versionId)}" data-playbook-revision="${escapeHtml(definition.revision)}"${selectedDefinition?.id === definition.id ? " selected" : ""}>${escapeHtml(definition.name)} · v${definition.version}</option>`).join("")}
    </select></label>
    <button class="secondary-button" id="review-playbook-apply" type="button" ${libraryDisabled ? "disabled" : ""}>Apply selected revision</button>
    <p class="helper-text" id="review-playbook-application-status" role="status">${trade.playbookDefinition === null || trade.playbookDefinition === undefined ? "No saved revision is linked. Free-text playbook work remains ad hoc." : "This review already links one exact immutable saved revision."}</p>
  </section>`;
  const setupChoices = quickReviewChoiceGroup("review-setup", "Setup", snapshot.reviewOptions.setups, setup);
  const emotionChoices = quickReviewChoiceGroup("review-emotion", "Emotion", snapshot.reviewOptions.emotions, trade.emotion ?? "");
  const riskCopy = `<p class="helper-text">Initial risk must be a positive amount you confirm in the trade's P&amp;L currency (${escapeHtml(pnlCurrency)}). Hermes preserves saved currency provenance and never copies risk from the position-size tool.</p>`;
  const standardFields = `<div class="field-grid review-fields">${setupField}${emotionField}${mistakesField}${tagsField}${riskField}${riskCurrencyField}${stopField}${playbookField}${libraryField}</div>${riskCopy}`;
  const quickFields = `<section class="quick-review-essential" aria-labelledby="quick-review-essential-title"><h3 id="quick-review-essential-title">Quick reflection</h3><p class="helper-text">Name the process before you inspect the outcome. Custom values stay available in every field.</p><div class="field-grid review-fields quick-review-fields"><div class="quick-review-field">${setupField}${setupChoices}</div><div class="quick-review-field">${emotionField}${emotionChoices}</div>${mistakesField}${playbookField}${libraryField}</div></section><details class="quick-review-more"><summary>More context</summary><div class="field-grid review-fields">${tagsField}${riskField}${riskCurrencyField}${stopField}</div>${riskCopy}</details>`;
  const reviewFields = quickReview === null
    ? standardFields
    : quickFields;
  const quickReviewProgress = quickReview === null
    ? ""
    : `<div class="quick-review-progress" data-quick-review-progress><strong>${countNoun(quickReview.queue.waitingTradeCount, "review")} left</strong><span>${quickReview.queue.draftTradeCount > 0 ? "Drafts stay first." : "Not-started reviews are ready."} Complete to continue; save a draft to pause.</span></div>`;
  const quickReviewAttribute = quickReview === null
    ? ""
    : ` data-quick-review-sheet="${escapeHtml(trade.tradeSubjectId)}"`;
  const completedAction = quickReview === null
    ? "Mark reviewed"
    : quickReview.queue.waitingTradeCount === 1
      ? "Finish quick review"
      : "Mark reviewed &amp; next";
  const saveActions = trade.reviewStatus === "completed"
    ? `<button class="primary-button" type="submit" data-review-state="completed">Save review changes</button>`
    : `<button class="secondary-button" type="submit" data-review-state="draft">${quickReview === null ? "Save draft" : "Save draft &amp; pause"}</button><button class="primary-button" type="submit" data-review-state="completed">${completedAction}</button>`;
  return `<div class="sheet-backdrop trade-review-backdrop" id="trade-review" data-trade-review-backdrop${quickReviewAttribute}>
    <section class="settings-sheet trade-review-sheet" role="dialog" aria-modal="true" aria-labelledby="trade-review-title" tabindex="-1">
      <div class="sheet-handle" aria-hidden="true"></div>
      <div class="sheet-heading">
        <div><p class="eyebrow">${escapeHtml(reviewLabel)}</p><h2 id="trade-review-title" tabindex="-1">${escapeHtml(trade.symbol)} trade review · ${assetClassLabel(trade)} · ${escapeHtml(trade.accountLabel)} · ${escapeHtml(trade.sessionLabel)}</h2></div>
        <button class="icon-button" type="button" data-trade-review-close aria-label="Close trade review">×</button>
      </div>
      ${reportContext}
      ${quickReviewProgress}
      ${demoReadOnly
        ? `<p class="helper-text">This fictional demo review is read-only. Return to your local journal to save reviews.</p>`
        : invalidReviewIdentity
          ? `<p class="form-error" role="alert">This review state has no coherent immutable version identity. Saving is blocked until the journal is reloaded or repaired.</p>`
          : `<p class="helper-text">Review metadata creates a new immutable version. It never changes an execution or sends an order.</p>`}
      ${inspection}
      <form id="trade-review-form" novalidate>
        <datalist id="review-setup-options">${options(snapshot.reviewOptions.setups)}</datalist>
        <datalist id="review-emotion-options">${options(snapshot.reviewOptions.emotions)}</datalist>
        <datalist id="review-playbook-options">${options(snapshot.reviewOptions.playbooks.map((playbook) => playbook.name))}</datalist>
        ${reviewFields}
        <fieldset class="review-rules" ${disabled}>
          <legend>Rule adherence</legend>
          <div id="review-rule-rows">${initialRules(trade, snapshot)}</div>
          ${readOnly ? "" : `<button class="text-button" id="review-rule-add" type="button">Add rule</button>`}
        </fieldset>
        <label class="review-note-label">Reflection<textarea id="review-note" rows="5" maxlength="5000" placeholder="What happened, what did you do well, and what changes next time?" ${disabled}>${escapeHtml(note)}</textarea></label>
        <p class="form-error" id="trade-review-error" role="alert" tabindex="-1" hidden></p>
        <p class="sr-only" id="trade-review-status" role="status" aria-live="polite"></p>
        <button class="secondary-button" id="trade-review-reconcile" type="button" hidden>Retry this exact save</button>
        <section class="trade-review-conflict" id="trade-review-conflict" aria-labelledby="trade-review-conflict-title" hidden>
          <h3 id="trade-review-conflict-title" tabindex="-1">Review the saved version before continuing</h3>
          <p id="trade-review-conflict-copy">Hermes rejected the prepared save. Your unsaved review remains in the form, and nothing was overwritten. Review the latest saved version before choosing whether to use this entire form as its successor. Hermes does not merge fields; a saved value absent from your form will be replaced.</p>
          <div id="trade-review-latest" role="region" aria-labelledby="trade-review-latest-title" tabindex="0" hidden></div>
          <p class="privacy-copy" id="trade-review-rebase-status" hidden></p>
          <div class="quick-actions trade-review-conflict-actions">
            <button class="secondary-button" id="trade-review-review-latest" type="button">Review latest saved version</button>
            <button class="primary-button" id="trade-review-accept-latest" type="button" hidden>Continue with my unsaved review</button>
          </div>
        </section>
        <div class="quick-actions">
          <button class="secondary-button" type="button" data-trade-review-close>${readOnly ? "Close" : "Cancel"}</button>
          ${readOnly ? "" : saveActions}
        </div>
      </form>
    </section>
  </div>`;
}

function trapFocus(container: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const focusable = Array.from(container.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )).filter((element) => !element.hidden && element.getClientRects().length > 0);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (first === undefined || last === undefined) {
    event.preventDefault();
    container.focus({ preventScroll: true });
    return;
  }
  const active = document.activeElement;
  const activeIsInTabOrder = active instanceof HTMLElement && focusable.includes(active);
  if (!container.contains(active) || !activeIsInTabOrder) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function formFingerprint(form: HTMLFormElement): string {
  return JSON.stringify(Array.from(
    form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      "input, textarea, select",
    ),
    (element, index) => [
      element.id || element.name || String(index),
      element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")
        ? element.checked
        : element.value,
    ],
  ));
}

function value(form: HTMLFormElement, id: string): string {
  return form.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    `#${id}`,
  )?.value ?? "";
}

function bindRuleRemoval(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>("[data-review-rule-remove]").forEach((button) => {
    if (button.dataset.bound === "true") return;
    button.dataset.bound = "true";
    const row = button.closest<HTMLElement>("[data-review-rule-row]");
    const input = row?.querySelector<HTMLInputElement>('input[name="review-rule-name"]');
    const outcome = row?.querySelector<HTMLSelectElement>('select[name="review-rule-outcome"]');
    input?.addEventListener("input", () => {
      const name = input.value.trim();
      const ruleLabel = name.length === 0 ? "new rule" : name;
      button.setAttribute("aria-label", "Remove " + ruleLabel + " rule");
      outcome?.setAttribute("aria-label", "Outcome for " + ruleLabel);
    });
    button.addEventListener("click", () => {
      if (row === null) return;
      const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-review-rule-row]"));
      const index = rows.indexOf(row);
      const focusRow = rows[index + 1] ?? rows[index - 1];
      row.remove();
      const destination = focusRow?.querySelector<HTMLElement>(
        'input[name="review-rule-name"], [data-review-rule-remove]',
      ) ?? container.closest("fieldset")?.querySelector<HTMLElement>("#review-rule-add");
      destination?.focus();
    });
  });
}

function bindQuickReviewChoices(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>("[data-quick-review-choice]")
    .forEach((button) => {
      const targetId = button.dataset.quickReviewTarget;
      const choice = button.dataset.quickReviewValue;
      if (
        (targetId !== "review-setup" && targetId !== "review-emotion")
        || choice === undefined
      ) {
        button.disabled = true;
        return;
      }
      const input = container.querySelector<HTMLInputElement>(`#${targetId}`);
      if (input === null) { button.disabled = true; return; }
      const syncPressed = () => {
        const normalized = input.value.trim().toLocaleLowerCase("en-US");
        button.setAttribute("aria-pressed", String(normalized === choice.toLocaleLowerCase("en-US")));
      };
      input.addEventListener("input", syncPressed);
      button.addEventListener("click", () => {
        input.value = choice;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      syncPressed();
    });
}

const tradeReviewActionBindings = new WeakMap<HTMLElement, AbortController>();

function tradeReviewReportSource(
  trigger: HTMLButtonElement,
): TradeReviewReportSource | null | undefined {
  const source = trigger.dataset.tradeReviewReportSource;
  if (source === undefined) {
    return trigger.classList.contains("report-trade-action") ? null : undefined;
  }
  if (Object.hasOwn(TRADE_REVIEW_REPORT_SOURCE_METADATA, source)) {
    return source as TradeReviewReportSource;
  }
  return null;
}
const DASHBOARD_REVIEW_PROGRESS_ORIGIN: TradeReviewDisplayOrigin =
  "dashboard-review-progress";
const MANUAL_CAPTURE_REVIEW_ORIGIN: TradeReviewDisplayOrigin =
  "manual-capture-review";
const IMPORT_RECEIPT_REVIEW_ORIGIN: TradeReviewDisplayOrigin =
  "import-receipt-review";

const QUICK_REVIEW_ORIGIN: TradeReviewDisplayOrigin = "quick-review";

interface QuickReviewActionContext {
  readonly card: HTMLElement;
  readonly heading: HTMLElement;
  readonly action: HTMLButtonElement;
  readonly trade: TradePreview;
}

function quickReviewActionContext(
  root: HTMLElement,
  snapshot: JournalWorkspaceSnapshot,
): QuickReviewActionContext | null {
  const expected = quickReviewQueueContext(snapshot);
  if (expected === null) return null;
  const queues = Array.from(root.querySelectorAll<HTMLElement>("[data-review-queue]"));
  const queueHeadings = Array.from(root.querySelectorAll<HTMLElement>("#review-queue-title"));
  const cards = Array.from(root.querySelectorAll<HTMLElement>("[data-quick-review]"));
  const headings = Array.from(root.querySelectorAll<HTMLElement>("#quick-review-title"));
  const actions = Array.from(root.querySelectorAll<HTMLButtonElement>(
    `button[data-trade-review-origin="${QUICK_REVIEW_ORIGIN}"]`,
  ));
  const queue = queues[0];
  const queueHeading = queueHeadings[0];
  const card = cards[0];
  const heading = headings[0];
  const action = actions[0];
  if (
    queues.length !== 1
    || queueHeadings.length !== 1
    || cards.length !== 1
    || headings.length !== 1
    || actions.length !== 1
    || queue === undefined
    || queueHeading === undefined
    || card === undefined
    || heading === undefined
    || action === undefined
    || card.parentElement !== queue
    || queue.firstElementChild?.contains(queueHeading) !== true
    || queue.firstElementChild?.nextElementSibling !== card
    || card.dataset.quickReviewSubject !== expected.trade.tradeSubjectId
    || card.getAttribute("aria-labelledby") !== heading.id
    || !card.contains(heading)
    || !card.contains(action)
    || card.closest("[data-review-queue-group]") !== null
    || action.disabled
    || action.dataset.reviewTrade !== expected.trade.tradeSubjectId
  ) return null;
  return Object.freeze({ card, heading, action, trade: expected.trade });
}

function quickReviewOrigin(
  root: HTMLElement,
  trigger: HTMLButtonElement,
  snapshot: JournalWorkspaceSnapshot,
): boolean | null {
  const origin = trigger.dataset.tradeReviewOrigin;
  if (origin === undefined) {
    return trigger.closest("[data-quick-review]") === null
      ? false : null;
  }
  if (origin !== QUICK_REVIEW_ORIGIN) {
    return (
      origin === DASHBOARD_REVIEW_PROGRESS_ORIGIN
      || origin === MANUAL_CAPTURE_REVIEW_ORIGIN
      || origin === IMPORT_RECEIPT_REVIEW_ORIGIN
    ) ? false : null;
  }
  return quickReviewActionContext(root, snapshot)?.action === trigger ? true : null;
}

interface DashboardReviewProgressContext {
  readonly heading: HTMLElement;
  readonly action: HTMLButtonElement | null;
}

function dashboardReviewProgressContext(
  root: HTMLElement,
): DashboardReviewProgressContext | null {
  const containers = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-dashboard-review-progress]",
  ));
  const headings = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-dashboard-review-progress-title]",
  ));
  const actions = Array.from(root.querySelectorAll<HTMLButtonElement>(
    `button[data-trade-review-origin="${DASHBOARD_REVIEW_PROGRESS_ORIGIN}"]`,
  ));
  const container = containers[0];
  const heading = headings[0];
  if (
    containers.length !== 1
    || headings.length !== 1
    || container === undefined
    || heading === undefined
    || !container.contains(heading)
    || heading.id !== "dashboard-review-progress-title"
  ) {
    return null;
  }

  const state = container.dataset.dashboardReviewProgress;
  const headingState = heading.dataset.dashboardReviewProgressTitle;
  const containerSubject = container.dataset.dashboardReviewSubject;
  const headingSubject = heading.dataset.dashboardReviewSubject;
  if (state === "clear") {
    if (
      headingState !== "clear"
      || containerSubject !== undefined
      || headingSubject !== undefined
      || actions.length !== 0
    ) {
      return null;
    }
    return { heading, action: null };
  }
  const action = actions[0];
  if (
    state !== "waiting"
    || headingState !== "waiting"
    || containerSubject === undefined
    || containerSubject.length === 0
    || headingSubject !== containerSubject
    || actions.length !== 1
    || action === undefined
    || !container.contains(action)
    || action.dataset.reviewTrade !== containerSubject
  ) {
    return null;
  }
  return { heading, action };
}

function dashboardReviewProgressOrigin(
  root: HTMLElement,
  trigger: HTMLButtonElement,
): boolean | null {
  const origin = trigger.dataset.tradeReviewOrigin;
  if (origin === undefined) {
    return trigger.closest(".review-progress-card, [data-dashboard-review-progress]") === null
      ? false : null;
  }
  if (origin !== DASHBOARD_REVIEW_PROGRESS_ORIGIN) {
    return origin === MANUAL_CAPTURE_REVIEW_ORIGIN
      || origin === IMPORT_RECEIPT_REVIEW_ORIGIN
      || origin === QUICK_REVIEW_ORIGIN ? false : null;
  }
  return dashboardReviewProgressContext(root)?.action === trigger ? true : null;
}

function manualCaptureReviewOrigin(
  root: HTMLElement,
  trigger: HTMLButtonElement,
): boolean | null {
  const origin = trigger.dataset.tradeReviewOrigin;
  const section = trigger.closest<HTMLElement>(
    "[data-manual-capture-review-continuation]",
  );
  if (origin === undefined) return section === null ? false : null;
  if (origin !== MANUAL_CAPTURE_REVIEW_ORIGIN) {
    return origin === DASHBOARD_REVIEW_PROGRESS_ORIGIN
      || origin === IMPORT_RECEIPT_REVIEW_ORIGIN
      || origin === QUICK_REVIEW_ORIGIN ? false : null;
  }
  const sections = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-manual-capture-review-continuation]",
  ));
  return section !== null
    && sections.length === 1
    && sections[0] === section
    && root.contains(section)
    && section.contains(trigger)
    ? true
    : null;
}

function importReceiptReviewOrigin(
  root: HTMLElement,
  trigger: HTMLButtonElement,
): boolean | null {
  const origin = trigger.dataset.tradeReviewOrigin;
  const section = trigger.closest<HTMLElement>(
    "[data-import-receipt-review-continuation]",
  );
  if (origin === undefined) return section === null ? false : null;
  if (origin !== IMPORT_RECEIPT_REVIEW_ORIGIN) {
    return origin === DASHBOARD_REVIEW_PROGRESS_ORIGIN
      || origin === MANUAL_CAPTURE_REVIEW_ORIGIN
      || origin === QUICK_REVIEW_ORIGIN ? false : null;
  }
  const sections = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-import-receipt-review-continuation]",
  ));
  return section !== null
    && sections.length === 1
    && sections[0] === section
    && root.contains(section)
    && section.contains(trigger)
    ? true
    : null;
}

function showTradeReviewOpenError(
  root: HTMLElement,
  trigger: HTMLButtonElement,
): void {
  root.querySelector("[data-trade-review-open-error]")?.remove();
  const error = document.createElement("p");
  error.className = "form-error trade-review-open-error";
  error.dataset.tradeReviewOpenError = "true";
  error.setAttribute("role", "alert");
  error.tabIndex = -1;
  error.textContent = "Hermes could not open this exact trade because its stable local identity is unavailable.";
  const dashboardCard = trigger.closest<HTMLElement>(".review-progress-card");
  if (dashboardCard !== null && root.contains(dashboardCard)) {
    dashboardCard.append(error);
  } else {
    trigger.insertAdjacentElement("afterend", error);
  }
  focusChromeSafeElement(root, error, "nearest");
}

function showQuickReviewContinuationError(
  root: HTMLElement,
): void {
  root.querySelector("[data-trade-review-open-error]")?.remove();
  const error = document.createElement("p");
  error.className = "form-error trade-review-open-error";
  error.dataset.tradeReviewOpenError = "true";
  error.dataset.quickReviewContinuationError = "true";
  error.setAttribute("role", "alert");
  error.tabIndex = -1;
  error.textContent = "Review saved, but Hermes could not open the exact next queued trade. Start Quick Review again.";
  const queue = root.querySelector<HTMLElement>("[data-review-queue]");
  if (queue === null) root.append(error);
  else {
    const title = queue.querySelector<HTMLElement>(".section-title");
    if (title === null) queue.prepend(error); else title.insertAdjacentElement("afterend", error);
  }
  focusChromeSafeElement(root, error, "nearest");
}

function focusAfterTradeReviewRefresh(
  root: HTMLElement,
  reportSource: TradeReviewReportSource | undefined,
  reviewQueueOrigin: boolean,
  quickReviewDisplayOrigin: boolean,
  dashboardReviewOrigin: boolean,
  manualCaptureOrigin: boolean,
  importReceiptOrigin: boolean,
  tradeSubjectId: string,
): void {
  let target: HTMLElement | null = null;
  if (reportSource !== undefined) {
    const targetId = TRADE_REVIEW_REPORT_SOURCE_METADATA[reportSource].targetId;
    target = root.querySelector<HTMLElement>(`#${targetId}`);
  } else if (quickReviewDisplayOrigin) {
    target = root.querySelector<HTMLElement>("#review-queue-clear-title")
      ?? root.querySelector<HTMLElement>("#quick-review-title")
      ?? root.querySelector<HTMLElement>("[data-review-queue-group-title]")
      ?? root.querySelector<HTMLElement>("#review-queue-title");
  } else if (reviewQueueOrigin) {
    target = root.querySelector<HTMLElement>("[data-review-queue-group-title]")
      ?? root.querySelector<HTMLElement>("#review-queue-title");
  } else if (dashboardReviewOrigin) {
    target = dashboardReviewProgressContext(root)?.heading ?? null;
  } else if (manualCaptureOrigin) {
    const manualCaptureHeadings = Array.from(root.querySelectorAll<HTMLElement>(
      "[data-manual-capture-review-title]",
    ));
    target = manualCaptureHeadings.length === 1
      ? manualCaptureHeadings[0] ?? null
      : null;
  } else if (importReceiptOrigin) {
    const sections = Array.from(root.querySelectorAll<HTMLElement>(
      "[data-import-receipt-review-continuation]",
    ));
    const matchingActions = sections.length === 1
      ? Array.from(sections[0]!.querySelectorAll<HTMLButtonElement>(
        "button[data-review-trade]",
      )).filter((button) => button.dataset.reviewTrade === tradeSubjectId)
      : [];
    target = matchingActions.length === 1
      ? matchingActions[0] ?? null
      : sections.length === 1
        ? sections[0]!.querySelector<HTMLElement>("[data-import-receipt-review-title]")
        : null;
  }
  if (target !== null) {
    focusChromeSafeElement(root, target);
    return;
  }
  root.querySelector<HTMLElement>("#screen")?.focus({ preventScroll: true });
}

function resolveTradeReviewTrigger(
  snapshot: JournalWorkspaceSnapshot,
  trigger: HTMLButtonElement,
): TradePreview | null {
  const tradeSubjectId = trigger.dataset.reviewTrade;
  if (tradeSubjectId === undefined || tradeSubjectId.length === 0) return null;
  const candidates = snapshot.trades.filter((candidate) => (
    candidate.tradeSubjectId === tradeSubjectId
  ));
  return candidates.length === 1 ? candidates[0] ?? null : null;
}

function matchesSymbolBreakdownEvidence(
  root: HTMLElement,
  snapshot: JournalWorkspaceSnapshot,
  trigger: HTMLButtonElement,
  trade: TradePreview,
): boolean {
  const sections = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-symbol-breakdown]",
  ));
  const section = trigger.closest<HTMLElement>("[data-symbol-breakdown]");
  const group = trigger.closest<HTMLElement>(
    "[data-symbol-breakdown-group-index]",
  );
  const evidence = trigger.closest<HTMLElement>(
    "[data-symbol-breakdown-trade]",
  );
  if (
    sections.length !== 1
    || section === null
    || section !== sections[0]
    || group === null
    || evidence === null
    || !section.contains(group)
    || !group.contains(evidence)
    || !evidence.contains(trigger)
  ) {
    return false;
  }

  const groupIndexText = group.dataset.symbolBreakdownGroupIndex;
  if (
    groupIndexText === undefined
    || !/^(?:0|[1-9][0-9]*)$/u.test(groupIndexText)
  ) {
    return false;
  }
  const groupIndex = Number(groupIndexText);
  if (!Number.isSafeInteger(groupIndex)) return false;

  const registeredIdentity = symbolBreakdownReviewActionIdentities.get(trigger);
  if (
    registeredIdentity === undefined
    || registeredIdentity.groupIndex !== groupIndex
  ) {
    return false;
  }
  const expectedGroup = buildSymbolBreakdownReport(snapshot).groups[groupIndex];
  if (expectedGroup === undefined) return false;
  const groupRows = Array.from(group.querySelectorAll<HTMLElement>(
    "[data-symbol-breakdown-trade]",
  ));
  const evidenceIndex = groupRows.indexOf(evidence);
  const expectedEvidence = expectedGroup.evidence[registeredIdentity.evidenceIndex];
  const matchingRows = Array.from(section.querySelectorAll<HTMLElement>(
    "[data-symbol-breakdown-trade]",
  )).filter((row) => (
    row.dataset.symbolBreakdownTrade === trade.tradeSubjectId
  ));
  const matchingActions = Array.from(section.querySelectorAll<HTMLButtonElement>(
    'button[data-trade-review-report-source="symbol-breakdown"]',
  )).filter((action) => (
    action.dataset.reviewTrade === trade.tradeSubjectId
  ));

  return registeredIdentity.tradeSubjectId === trade.tradeSubjectId
    && registeredIdentity.evidenceIndex === evidenceIndex
    && registeredIdentity.evidenceRow === evidence
    && expectedEvidence !== undefined
    && expectedEvidence.tradeSubjectId === trade.tradeSubjectId
    && expectedEvidence.symbol === trade.symbol
    && expectedEvidence.assetClass === trade.assetClass
    && group.dataset.symbolBreakdownSymbol === expectedGroup.symbol
    && group.dataset.symbolBreakdownAssetClass === expectedGroup.assetClass
    && evidence.dataset.symbolBreakdownTrade === trade.tradeSubjectId
    && groupRows.length <= expectedGroup.evidence.length
    && groupRows[registeredIdentity.evidenceIndex]
      === registeredIdentity.evidenceRow
    && matchingRows.length === 1
    && matchingRows[0] === evidence
    && matchingActions.length === 1
    && matchingActions[0] === trigger;
}

export function bindTradeReviewActions(
  root: HTMLElement,
  application: JournalApplication,
  snapshot: JournalWorkspaceSnapshot,
  setBackgroundInert: (inert: boolean) => void,
  refresh: (announcement: string) => Promise<JournalWorkspaceSnapshot>,
  library: readonly JournalPlaybookDefinitionRecord[] = [],
): void {
  tradeReviewActionBindings.get(root)?.abort();
  const binding = new AbortController();
  tradeReviewActionBindings.set(root, binding);
  captureVisibleGovernedReportReviewActions(root, snapshot);
  root.addEventListener("click", (event) => {
      const eventTarget = event.target;
      if (eventTarget instanceof Element) {
        registerVisibleGovernedReportReviewActions(root, snapshot, eventTarget);
      }
      const trigger = eventTarget instanceof Element
        ? eventTarget.closest<HTMLButtonElement>("button[data-review-trade]")
        : null;
      if (trigger === null || !root.contains(trigger)) return;
      const reportSource = tradeReviewReportSource(trigger);
      const trade = resolveTradeReviewTrigger(snapshot, trigger);
      const symbolBreakdownOrigin = (
        symbolBreakdownReviewActionIdentities.has(trigger)
        || trigger.closest(SYMBOL_BREAKDOWN_ORIGIN_SELECTOR) !== null
      );
      const governedReportOrigin = isGovernedReportReviewOrigin(trigger);
      const reportEvidenceMatches = reportSource === undefined
        ? !symbolBreakdownOrigin && !governedReportOrigin
        : reportSource === null
          ? false
          : reportSource === "symbol-breakdown"
            ? symbolBreakdownOrigin
              && !governedReportOrigin
              && trade !== null
              && matchesSymbolBreakdownEvidence(root, snapshot, trigger, trade)
            : !symbolBreakdownOrigin
              && governedReportOrigin
              && trade !== null
              && matchesRegisteredGovernedReportReviewAction(
                root,
                snapshot,
                trigger,
                reportSource,
                trade.tradeSubjectId,
              );
      const reviewQueueOrigin = trigger.closest("[data-review-queue-group]") !== null;
      const dashboardReviewOrigin = dashboardReviewProgressOrigin(
        root,
        trigger,
      );
      const manualCaptureOrigin = manualCaptureReviewOrigin(root, trigger);
      const importReceiptOrigin = importReceiptReviewOrigin(root, trigger);
      const quickReviewDisplayOrigin = quickReviewOrigin(root, trigger, snapshot);
      const originCount = [
        reportSource !== undefined,
        reviewQueueOrigin,
        quickReviewDisplayOrigin === true,
        dashboardReviewOrigin === true,
        manualCaptureOrigin === true,
        importReceiptOrigin === true,
      ].filter(Boolean).length;
      if (
        reportSource === null
        || trade === null
        || !reportEvidenceMatches
        || dashboardReviewOrigin === null
        || quickReviewDisplayOrigin === null
        || manualCaptureOrigin === null
        || importReceiptOrigin === null
        || originCount > 1
      ) {
        showTradeReviewOpenError(root, trigger);
        return;
      }
      root.querySelector("[data-trade-review-open-error]")?.remove();
      root.querySelector("#trade-review")?.remove();
      (root.querySelector(".app-shell") ?? root).insertAdjacentHTML(
        "beforeend",
        tradeReviewSheetTemplate(trade, snapshot, reportSource, quickReviewDisplayOrigin === true ? QUICK_REVIEW_ORIGIN : undefined, library),
      );
      const backdrop = root.querySelector<HTMLElement>("#trade-review");
      const sheet = backdrop?.querySelector<HTMLElement>(".trade-review-sheet");
      const form = backdrop?.querySelector<HTMLFormElement>("#trade-review-form");
      const error = backdrop?.querySelector<HTMLElement>("#trade-review-error");
      const status = backdrop?.querySelector<HTMLElement>("#trade-review-status");
      const reconcile = backdrop?.querySelector<HTMLButtonElement>("#trade-review-reconcile");
      const conflict = backdrop?.querySelector<HTMLElement>("#trade-review-conflict");
      const conflictHeading = backdrop?.querySelector<HTMLElement>(
        "#trade-review-conflict-title",
      );
      const latestEvidence = backdrop?.querySelector<HTMLElement>("#trade-review-latest");
      const rebaseStatus = backdrop?.querySelector<HTMLElement>("#trade-review-rebase-status");
      const reviewLatest = backdrop?.querySelector<HTMLButtonElement>(
        "#trade-review-review-latest",
      );
      const acceptLatest = backdrop?.querySelector<HTMLButtonElement>(
        "#trade-review-accept-latest",
      );
      const ruleRows = backdrop?.querySelector<HTMLElement>("#review-rule-rows");
      if (
        !backdrop || !sheet || !form || !error || !status || !reconcile
        || !conflict || !conflictHeading || !latestEvidence || !rebaseStatus
        || !reviewLatest || !acceptLatest || !ruleRows
      ) {
        backdrop?.remove();
        return;
      }
      setBackgroundInert(true);
      const returnFocus = trigger;
      const initialFingerprint = formFingerprint(form);
      const invalidReviewIdentity = trade.reviewStatus === "pending"
        ? trade.reviewId !== null || trade.reviewVersion !== null
        : trade.reviewId === null
          || trade.reviewVersion === null
          || !Number.isSafeInteger(trade.reviewVersion)
          || trade.reviewVersion < 1;
      let submissionId = snapshot.provenance === "demo" || invalidReviewIdentity
        ? null
        : application.createReviewSubmissionId();
      let expectedPreviousReviewId = trade.reviewId;
      let expectedPreviousVersion = trade.reviewVersion ?? 0;
      let currentSnapshot = snapshot;
      let baseTrade = trade;
      let saving = false;
      let uncertain = false;
      let committed = false;
      let conflictPending = false;
      let saveBlocked = false;
      let reopenRefreshPending = false;
      let reconciledDraftPending = false;
      let latestCandidate: TradePreview | null = null;
      let completedBase = trade.reviewStatus === "completed";
      let uncertainPrepared: PreparedTradeReviewBatch | null = null;
      let attemptedState: "draft" | "completed" = trade.reviewStatus === "completed"
        ? "completed"
        : "draft";
      type ReviewControl =
        | HTMLButtonElement
        | HTMLInputElement
        | HTMLTextAreaElement
        | HTMLSelectElement;
      const currentControls = () => Array.from(
        sheet.querySelectorAll<ReviewControl>("button, input, textarea, select"),
      );
      const initiallyDisabled = new Map<ReviewControl, boolean>(
        currentControls().map((control) => [control, control.disabled] as const),
      );
      const submitButtons = Array.from(form.querySelectorAll<HTMLButtonElement>(
        "button[type=submit][data-review-state]",
      ));

      const setPersistenceBusy = (busy: boolean) => {
        saving = busy;
        sheet.setAttribute("aria-busy", String(busy));
        currentControls().forEach((control) => {
          if (!initiallyDisabled.has(control)) {
            initiallyDisabled.set(control, control.disabled);
          }
          control.disabled = busy || (initiallyDisabled.get(control) ?? false);
        });
        if (!busy && (saveBlocked || conflictPending)) {
          submitButtons.forEach((button) => { button.disabled = true; });
        }
        if (reopenRefreshPending) {
          backdrop.querySelectorAll<HTMLButtonElement>("[data-trade-review-close]")
            .forEach((button) => { button.disabled = true; });
        }
      };
      const showUncertainSave = (message: string) => {
        committed = false;
        reopenRefreshPending = false;
        uncertain = true;
        saving = false;
        sheet.setAttribute("aria-busy", "false");
        reconcile.textContent = "Retry this exact save";
        reconcile.hidden = false;
        reconcile.disabled = false;
        error.hidden = false;
        error.textContent = message;
        status.textContent = "Trade review save status is still uncertain";
        error.focus({ preventScroll: true });
      };
      const showCommittedRefreshFailure = () => {
        committed = true;
        reopenRefreshPending = false;
        uncertain = true;
        uncertainPrepared = null;
        saving = false;
        sheet.setAttribute("aria-busy", "false");
        reconcile.textContent = "Retry journal refresh";
        reconcile.hidden = false;
        reconcile.disabled = false;
        error.hidden = false;
        error.textContent = "This trade review is saved on this device, but the journal screen could not refresh. Do not save it again. Retry the journal refresh or restart Hermes before editing this trade.";
        status.textContent = "Trade review saved but journal refresh still failed";
        error.focus({ preventScroll: true });
      };
      const showStaleConflict = () => {
        committed = false;
        uncertain = false;
        uncertainPrepared = null;
        conflictPending = true;
        saveBlocked = false;
        reconciledDraftPending = false;
        latestCandidate = null;
        reopenRefreshPending = true;
        latestEvidence.replaceChildren();
        latestEvidence.hidden = true;
        rebaseStatus.hidden = true;
        reviewLatest.hidden = false;
        acceptLatest.hidden = true;
        conflict.hidden = false;
        reconcile.hidden = true;
        setPersistenceBusy(false);
        error.hidden = false;
        error.textContent = "Hermes did not apply this exact save because its expected saved review no longer matches. Nothing was overwritten, and your unsaved changes are still here. Review the latest saved version before saving again.";
        status.textContent = "Prepared trade review no longer matches; review the latest saved version";
        error.focus({ preventScroll: true });
      };
      const showBlockedSave = () => {
        committed = false;
        uncertain = false;
        uncertainPrepared = null;
        conflictPending = false;
        saveBlocked = true;
        reconciledDraftPending = false;
        latestCandidate = null;
        reopenRefreshPending = true;
        conflict.hidden = true;
        reconcile.textContent = "Refresh journal before reopening";
        reconcile.hidden = false;
        setPersistenceBusy(false);
        reconcile.disabled = false;
        error.hidden = false;
        error.textContent = "Hermes could not safely apply this prepared review to the current journal. Your unsaved changes are still here. Refresh the journal before reopening this trade.";
        status.textContent = "Trade review was not saved; refresh before reopening";
        error.focus({ preventScroll: true });
      };
      const finishAfterSuccessfulRefresh = (
        freshSnapshot: JournalWorkspaceSnapshot,
      ) => {
        saving = false;
        uncertain = false;
        backdrop.remove();
        setBackgroundInert(false);
        if (
          quickReviewDisplayOrigin === true
          && attemptedState === "completed"
        ) {
          try {
            if (freshSnapshot.provenance !== "local") throw new Error("Quick review left the local journal.");
            const freshQueue = buildReviewQueue(freshSnapshot);
            const nextTrade = firstReviewQueueTrade(freshQueue);
            if (nextTrade === null) {
              const clearTitles = Array.from(root.querySelectorAll<HTMLElement>("#review-queue-clear-title"));
              const quickCards = root.querySelectorAll("[data-quick-review]");
              const quickActions = root.querySelectorAll(
                `button[data-trade-review-origin="${QUICK_REVIEW_ORIGIN}"]`,
              );
              const clearTitle = clearTitles[0];
              if (
                clearTitles.length !== 1
                || clearTitle === undefined
                || quickCards.length !== 0
                || quickActions.length !== 0
                || clearTitle.closest("[data-review-queue]") === null
              ) throw new Error("The cleared review queue is not coherent.");
              focusChromeSafeElement(root, clearTitle);
              return;
            }
            if (nextTrade.tradeSubjectId === trade.tradeSubjectId) {
              throw new Error("The completed trade remained first in the review queue.");
            }
            const continuation = quickReviewActionContext(root, freshSnapshot);
            if (
              continuation === null
              || continuation.trade.tradeSubjectId !== nextTrade.tradeSubjectId
            ) throw new Error("The next Quick Review action is not coherent.");
            continuation.action.click();
            const continuedSheets = Array.from(root.querySelectorAll<HTMLElement>(
              "[data-quick-review-sheet]",
            ));
            const continuedSheet = continuedSheets[0];
            if (
              continuedSheets.length !== 1
              || continuedSheet === undefined
              || continuedSheet.dataset.quickReviewSheet !== nextTrade.tradeSubjectId
              || !continuedSheet.matches("#trade-review[data-trade-review-backdrop]")
              || continuedSheet.querySelectorAll(".trade-review-sheet").length !== 1
            ) throw new Error("The exact next Quick Review sheet did not open.");
            return;
          } catch {
            showQuickReviewContinuationError(root);
            return;
          }
        }
        focusAfterTradeReviewRefresh(
          root,
          reportSource,
          reviewQueueOrigin,
          quickReviewDisplayOrigin,
          dashboardReviewOrigin,
          manualCaptureOrigin,
          importReceiptOrigin,
          trade.tradeSubjectId,
        );
      };

      const refreshAfterConfirmedSave = async (
        result: TradeReviewCommitResult,
        exactReplay: boolean,
      ) => {
        status.textContent = exactReplay
          ? "Exact trade review save confirmed; refreshing journal"
          : "Trade review saved; refreshing journal";
        const announcement = result.outcome === "duplicate"
          ? "This trade review was already saved; no duplicate version was created."
          : attemptedState === "completed"
            ? `${trade.symbol} review completed.`
            : `${trade.symbol} review draft saved.`;
        let freshSnapshot: JournalWorkspaceSnapshot;
        try {
          freshSnapshot = await refresh(announcement);
        } catch {
          showCommittedRefreshFailure();
          return;
        }
        finishAfterSuccessfulRefresh(freshSnapshot);
      };

      const close = (force = false) => {
        if (saving || uncertain || reopenRefreshPending) return;
        const dirty = formFingerprint(form) !== initialFingerprint
          || conflictPending
          || saveBlocked
          || reconciledDraftPending;
        if (!force && dirty && !window.confirm("Discard the unsaved trade review?")) return;
        backdrop.remove();
        setBackgroundInert(false);
        if (returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
        else focusAfterTradeReviewRefresh(
          root,
          reportSource,
          reviewQueueOrigin,
          quickReviewDisplayOrigin,
          dashboardReviewOrigin,
          manualCaptureOrigin,
          importReceiptOrigin,
          trade.tradeSubjectId,
        );
      };
      backdrop.querySelectorAll<HTMLButtonElement>("[data-trade-review-close]").forEach((button) => {
        button.addEventListener("click", () => close());
      });
      reconcile.addEventListener("click", async () => {
        if (saving) return;
        sheet.focus({ preventScroll: true });
        setPersistenceBusy(true);
        error.hidden = true;
        if (reopenRefreshPending) {
          status.textContent = "Refreshing the journal before this trade is reopened";
          try {
            await refresh("Journal refreshed after rejecting an obsolete trade review save.");
            reopenRefreshPending = false;
            reconcile.hidden = true;
            setPersistenceBusy(false);
            error.hidden = false;
            error.textContent = "The journal is refreshed. Nothing was overwritten, and your unsaved changes are still here. Cancel discards this draft; then reopen the trade to review the latest saved version.";
            status.textContent = "Journal refreshed; the obsolete review remains unsaved";
            error.focus({ preventScroll: true });
          } catch {
            setPersistenceBusy(false);
            reconcile.textContent = "Refresh journal before reopening";
            reconcile.hidden = false;
            reconcile.disabled = false;
            error.hidden = false;
            error.textContent = "Hermes could not refresh the journal. Your unsaved changes are still here and saving remains blocked. Retry the journal refresh before reopening this trade.";
            status.textContent = "Journal refresh failed; trade review remains unsaved";
            error.focus({ preventScroll: true });
          }
          return;
        }
        if (committed) {
          status.textContent = "Reloading the confirmed saved trade review";
          try {
            const freshSnapshot = await refresh("Journal reloaded after the saved trade review could not refresh.");
            finishAfterSuccessfulRefresh(freshSnapshot);
          } catch {
            showCommittedRefreshFailure();
          }
          return;
        }

        const prepared = uncertainPrepared;
        if (prepared === null) {
          saving = false;
          sheet.setAttribute("aria-busy", "false");
          reconcile.disabled = true;
          error.hidden = false;
          error.textContent = "Hermes cannot safely retry this review because its exact prepared command is unavailable. Your draft remains frozen here. Keep this sheet open and do not re-enter this review.";
          status.textContent = "Exact trade review save command is unavailable";
          error.focus({ preventScroll: true });
          return;
        }

        status.textContent = "Retrying the exact trade review save on device";
        try {
          const result = await application.commitReviewsSafely(prepared);
          committed = true;
          uncertain = false;
          uncertainPrepared = null;
          await refreshAfterConfirmedSave(result, true);
        } catch (caught) {
          const failureKind = tradeReviewSaveFailureKind(caught);
          if (failureKind === "stale") {
            showStaleConflict();
            return;
          }
          showUncertainSave(failureKind === "blocked"
            ? "Hermes could not safely prove whether this exact review save committed. The form remains locked and the outcome is still unknown. Keep this sheet open and retry the same save when the device is ready."
            : "Hermes still could not confirm this exact review save. The form remains locked and the outcome is still unknown. Keep this sheet open and retry the same save when the device is ready.");
        }
      });
      backdrop.addEventListener("click", (event) => {
        if (event.target === backdrop) close();
      });
      sheet.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          close();
          return;
        }
        trapFocus(sheet, event);
      });

      let acceptedPlaybookName = trade.playbook ?? "";
      let appliedDefinition: NonNullable<TradePreview["playbookDefinition"]> | null =
        trade.playbookDefinition ?? null;
      const playbookInput = backdrop.querySelector<HTMLInputElement>("#review-playbook");
      const librarySelect = backdrop.querySelector<HTMLSelectElement>("#review-playbook-library");
      const libraryApply = backdrop.querySelector<HTMLButtonElement>("#review-playbook-apply");
      const libraryStatus = backdrop.querySelector<HTMLElement>(
        "#review-playbook-application-status",
      );
      const visibleLibrary = snapshot.provenance === "local"
        ? library.filter((definition) => definition.state === "active")
        : [];
      const clearAppliedDefinition = (message: string) => {
        if (appliedDefinition === null) return;
        appliedDefinition = null;
        if (librarySelect !== null) librarySelect.value = "";
        if (libraryStatus !== null) libraryStatus.textContent = message;
      };
      ruleRows.addEventListener("input", (event) => {
        const target = event.target;
        if (
          target instanceof HTMLInputElement
          && target.name === "review-rule-name"
        ) {
          clearAppliedDefinition(
            "Rule text changed. This review is ad hoc until you explicitly apply a saved revision again.",
          );
        }
      });
      ruleRows.addEventListener("click", (event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("[data-review-rule-remove]") !== null) {
          clearAppliedDefinition(
            "A rule was removed. This review is ad hoc until you explicitly apply a saved revision again.",
          );
        }
      });
      bindRuleRemoval(ruleRows);
      bindQuickReviewChoices(backdrop);
      backdrop.querySelector("#review-rule-add")?.addEventListener("click", () => {
        clearAppliedDefinition(
          "A rule was added. This review is ad hoc until you explicitly apply a saved revision again.",
        );
        ruleRows.insertAdjacentHTML("beforeend", ruleRow(""));
        bindRuleRemoval(ruleRows);
        ruleRows.querySelectorAll<HTMLInputElement>('input[name="review-rule-name"]')
          .item(ruleRows.querySelectorAll('input[name="review-rule-name"]').length - 1)
          ?.focus();
      });
      playbookInput?.addEventListener("change", (event) => {
        const input = event.currentTarget;
        if (!(input instanceof HTMLInputElement)) return;
        const nextName = input.value.trim();
        if (
          nextName.toLocaleLowerCase("en-US")
          === acceptedPlaybookName.trim().toLocaleLowerCase("en-US")
        ) {
          if (nextName !== acceptedPlaybookName.trim()) {
            clearAppliedDefinition(
              "Playbook text changed. This review is ad hoc until you explicitly apply a saved revision again.",
            );
          }
          acceptedPlaybookName = nextName;
          input.value = nextName;
          return;
        }
        const configured = currentSnapshot.reviewOptions.playbooks.find((playbook) => (
          playbook.name.toLocaleLowerCase("en-US") === nextName.toLocaleLowerCase("en-US")
        ));
        if (
          ruleRows.querySelector("[data-review-rule-row]") !== null
          && !window.confirm("Changing the playbook will clear or replace the current rule work. Continue?")
        ) {
          input.value = acceptedPlaybookName;
          return;
        }
        clearAppliedDefinition(
          "Playbook text or rules changed. This review is ad hoc until you explicitly apply a saved revision again.",
        );
        ruleRows.innerHTML = configured?.rules.map((rule) => ruleRow(rule)).join("") ?? "";
        acceptedPlaybookName = nextName;
        input.value = nextName;
        bindRuleRemoval(ruleRows);
      });
      libraryApply?.addEventListener("click", () => {
        if (librarySelect === null || playbookInput === null || libraryStatus === null) return;
        const matches = visibleLibrary.filter((definition) => (
          definition.id === librarySelect.value
        ));
        const definition = matches.length === 1 ? matches[0] : undefined;
        const option = librarySelect.selectedOptions.item(0);
        if (
          definition === undefined
          || option === null
          || option.value !== definition.id
          || option.dataset.playbookVersion !== definition.versionId
          || option.dataset.playbookRevision !== definition.revision
        ) {
          libraryStatus.textContent = "Choose one current saved revision before applying it.";
          return;
        }
        const currentRules = Array.from(
          ruleRows.querySelectorAll<HTMLInputElement>('input[name="review-rule-name"]'),
          (input) => input.value.trim(),
        ).filter((rule) => rule.length > 0);
        const exactCurrent = appliedDefinition?.id === definition.id
          && appliedDefinition.versionId === definition.versionId
          && appliedDefinition.revision === definition.revision
          && playbookInput.value.trim() === definition.name
          && currentRules.length === definition.rules.length
          && currentRules.every((rule, index) => rule === definition.rules[index]);
        if (exactCurrent) {
          libraryStatus.textContent = `${definition.name} version ${definition.version} is already applied exactly.`;
          return;
        }
        if (
          (playbookInput.value.trim().length > 0 || currentRules.length > 0)
          && !window.confirm("Apply this saved revision and replace the current playbook name and rule work?")
        ) return;
        playbookInput.value = definition.name;
        acceptedPlaybookName = definition.name;
        ruleRows.innerHTML = definition.rules.map((rule) => ruleRow(rule)).join("");
        bindRuleRemoval(ruleRows);
        appliedDefinition = Object.freeze({
          id: definition.id,
          versionId: definition.versionId,
          revision: definition.revision,
        });
        libraryStatus.textContent = `${definition.name} version ${definition.version} applied. Saving will link this exact immutable revision.`;
      });

      reviewLatest.addEventListener("click", async () => {
        if (!conflictPending || uncertain || saving) return;
        const preservedValues = new Map([
          "review-setup",
          "review-emotion",
          "review-mistakes",
          "review-tags",
          "review-risk",
          "review-risk-currency",
          "review-stop",
          "review-playbook",
          "review-note",
        ].map((id) => [id, value(form, id)] as const));
        const preservedRules = Array.from(
          ruleRows.querySelectorAll<HTMLElement>("[data-review-rule-row]"),
        ).map((row) => ({
          name: row.querySelector<HTMLInputElement>('input[name="review-rule-name"]')
            ?.value ?? "",
          outcome: row.querySelector<HTMLSelectElement>('select[name="review-rule-outcome"]')
            ?.value ?? "unreviewed",
        }));
        const restorePreservedDraft = () => {
          preservedValues.forEach((preserved, id) => {
            const control = form.querySelector<
              HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
            >(`#${id}`);
            if (control === null) return;
            control.value = preserved;
            control.dispatchEvent(new Event("input"));
          });
          ruleRows.innerHTML = preservedRules.map((rule) => {
            const outcome = rule.outcome === "followed" || rule.outcome === "broken"
              || rule.outcome === "not_applicable" ? rule.outcome : "unreviewed";
            return ruleRow(rule.name, outcome);
          }).join("");
          bindRuleRemoval(ruleRows);
          acceptedPlaybookName = value(form, "review-playbook").trim();
        };

        conflictHeading.focus({ preventScroll: true });
        setPersistenceBusy(true);
        status.textContent = "Loading the latest saved trade review for comparison";
        error.hidden = true;
        try {
          const fresh = await refresh(
            "Journal refreshed; checking the latest saved trade review.",
          );
          restorePreservedDraft();
          const latest = tradeReviewReconciliationHead(
            fresh,
            trade.tradeSubjectId,
            expectedPreviousReviewId,
            expectedPreviousVersion,
          );
          if (latest === null) {
            throw new Error("A different newer local review head was not available.");
          }
          latestEvidence.innerHTML = tradeReviewLatestVersionTemplate(latest);
          latestEvidence.hidden = false;
          latestCandidate = latest;
          currentSnapshot = fresh;
          baseTrade = latest;
          reviewLatest.hidden = true;
          acceptLatest.hidden = false;
          rebaseStatus.hidden = true;
          reopenRefreshPending = false;
          setPersistenceBusy(false);
          status.textContent = `Latest saved review version ${latest.reviewVersion} loaded; your complete unsaved form is unchanged`;
          latestEvidence.focus({ preventScroll: true });
        } catch {
          restorePreservedDraft();
          latestCandidate = null;
          latestEvidence.replaceChildren();
          latestEvidence.hidden = true;
          reviewLatest.hidden = false;
          acceptLatest.hidden = true;
          setPersistenceBusy(false);
          error.hidden = false;
          error.textContent = "Hermes could not prove one different newer saved review for this trade. Your complete unsaved form is still here. Keep this sheet open and retry the review. Once the journal refresh succeeds, Cancel can discard this form.";
          status.textContent = "Latest saved trade review could not be verified";
          error.focus({ preventScroll: true });
        }
      });
      acceptLatest.addEventListener("click", () => {
        const candidate = latestCandidate;
        if (
          !conflictPending
          || candidate === null
          || candidate.reviewId === null
          || candidate.reviewVersion === null
          || saving
          || uncertain
        ) return;
        expectedPreviousReviewId = candidate.reviewId;
        expectedPreviousVersion = candidate.reviewVersion;
        submissionId = application.createReviewSubmissionId();
        conflictPending = false;
        reconciledDraftPending = true;
        completedBase = completedBase || candidate.reviewStatus === "completed";
        if (completedBase) {
          attemptedState = "completed";
          const draftSubmit = submitButtons.find((button) => (
            button.dataset.reviewState === "draft"
          ));
          if (draftSubmit !== undefined) {
            draftSubmit.hidden = true;
            draftSubmit.disabled = true;
            initiallyDisabled.set(draftSubmit, true);
          }
          const completedSubmit = submitButtons.find((button) => (
            button.dataset.reviewState === "completed"
          ));
          if (completedSubmit !== undefined) completedSubmit.textContent = "Save review changes";
        }
        reviewLatest.hidden = true;
        acceptLatest.hidden = true;
        rebaseStatus.hidden = false;
        rebaseStatus.textContent = `Version ${expectedPreviousVersion} is now the base. This entire form—not a field merge—will become version ${expectedPreviousVersion + 1} if you save.${completedBase ? " The saved base is completed, so its successor will remain completed." : ""}`;
        error.hidden = true;
        setPersistenceBusy(false);
        status.textContent = `Latest saved review version ${expectedPreviousVersion} accepted as the base; choose a save action`;
        const intendedSubmit = submitButtons.find((button) => (
          button.dataset.reviewState === attemptedState
        ));
        intendedSubmit?.focus({ preventScroll: true });
      });

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (
          submissionId === null
          || saving
          || uncertain
          || conflictPending
          || saveBlocked
        ) return;
        const submitter = (event as SubmitEvent).submitter;
        const requestedState = submitter instanceof HTMLButtonElement
          && submitter.dataset.reviewState === "completed" ? "completed" : "draft";
        const state = completedBase ? "completed" : requestedState;
        attemptedState = state;
        error.hidden = true;
        uncertainPrepared = null;
        const playbookName = value(form, "review-playbook").trim();
        if (
          appliedDefinition !== null
          && playbookName !== acceptedPlaybookName.trim()
        ) {
          clearAppliedDefinition("Edited playbook text will save as ad hoc review work.");
        }
        const rules: TradeReviewRuleInput[] = Array.from(
          ruleRows.querySelectorAll<HTMLElement>("[data-review-rule-row]"),
        )
          .flatMap((row) => {
            const name = row.querySelector<HTMLInputElement>('input[name="review-rule-name"]')
              ?.value.trim() ?? "";
            const rawOutcome = row.querySelector<HTMLSelectElement>('select[name="review-rule-outcome"]')
              ?.value ?? "unreviewed";
            const outcome = rawOutcome === "followed" || rawOutcome === "broken"
              || rawOutcome === "not_applicable" ? rawOutcome : "unreviewed";
            return name.length === 0 ? [] : [{ name, outcome }];
          });
        try {
          const riskAmount = value(form, "review-risk").trim();
          const prepared = application.prepareReview({
            submissionId,
            tradeSubjectId: trade.tradeSubjectId,
            expectedPreviousReviewId,
            state,
            note: value(form, "review-note"),
            setup: value(form, "review-setup"),
            mistakes: parseReviewList(value(form, "review-mistakes")),
            tags: parseReviewList(value(form, "review-tags")),
            emotion: value(form, "review-emotion"),
            playbook: playbookName.length === 0 ? null : {
              name: playbookName,
              rules,
              definition: appliedDefinition,
            },
            initialRisk: riskAmount.length === 0
              ? null
              : {
                  amount: riskAmount,
                  currency: value(form, "review-risk-currency").trim()
                    || tradePnlCurrency(baseTrade, currentSnapshot),
                },
            plannedStop: value(form, "review-stop"),
          });
          const batch = application.prepareReviewBatch([prepared]);
          uncertainPrepared = batch;
          sheet.focus({ preventScroll: true });
          setPersistenceBusy(true);
          status.textContent = state === "completed" ? "Saving completed review" : "Saving draft";
          const result = await application.commitReviewsSafely(batch);
          committed = true;
          uncertain = false;
          uncertainPrepared = null;
          reconciledDraftPending = false;
          await refreshAfterConfirmedSave(result, false);
        } catch (caught) {
          const failureKind = tradeReviewSaveFailureKind(caught);
          if (failureKind === "uncertain") {
            showUncertainSave(caught instanceof TradeReviewCommitStatusUncertainError
              ? caught.message
              : "Hermes could not confirm whether this exact review save committed. The form is locked here. Retry this exact save to reuse the same review identity.");
            return;
          }
          if (failureKind === "stale") {
            showStaleConflict();
            return;
          }
          if (failureKind === "blocked") {
            showBlockedSave();
            return;
          }
          uncertainPrepared = null;
          setPersistenceBusy(false);
          error.hidden = false;
          error.textContent = caught instanceof TradeReviewPreparationError
            ? caught.message
            : "Hermes could not prepare or save this trade review. Your unsaved changes are still here. Review the form and try again.";
          status.textContent = "Trade review was not saved";
          error.focus({ preventScroll: true });
        }
      });
      backdrop.querySelector<HTMLElement>("#trade-review-title")?.focus();
  }, { signal: binding.signal });
}
