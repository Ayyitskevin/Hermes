import { describe, expect, it } from "vitest";

import { TradeReviewCommitStatusUncertainError } from "../application/journal-application";
import {
  JournalTradeReviewError,
  type JournalPlaybookDefinitionRecord,
} from "../application/journal-store";
import { deriveTradeMetricsV1 } from "../core/trade-metrics";
import type { JournalWorkspaceSnapshot, TradePreview } from "../core/types";
import { DEMO_WORKSPACE } from "../data/demo";
import {
  parseReviewList,
  reportTradeAction,
  reviewTradeAction,
  tradeReviewLatestVersionTemplate,
  tradeReviewReconciliationHead,
  tradeReviewSaveFailureKind,
  tradeReviewSheetTemplate,
} from "./trade-review-sheet";

function trade(): TradePreview {
  const metrics = deriveTradeMetricsV1({
    assetClass: "stock",
    netRealizedPnl: { amount: "19.8", currency: "USD" },
    initialRisk: { amount: "10", currency: "USD" },
    fullEntryNotional: { amount: "200", currency: "USD" },
    isPartial: false,
  });
  return {
    ...DEMO_WORKSPACE.trades[0]!,
    id: "subject-1",
    tradeSubjectId: "subject-1",
    symbol: "<AAPL>",
    resultPnl: 19.8,
    resultPnlExact: "19.8",
    resultR: 1.98,
    percentReturn: 9.9,
    resultRMetric: metrics.resultR,
    percentReturnMetric: metrics.percentReturn,
    note: "<reflect>",
    reviewId: "review-1",
    reviewVersion: 2,
    executions: [{
      allocationId: "allocation-123456789",
      executionId: "execution-1",
      effect: "entry",
      side: "buy",
      occurredAt: "Jul 1, 2026 · 9:30 AM",
      quantity: "2",
      price: "100",
      fee: "0.1",
      currency: "USD",
    }],
  };
}

function localWorkspace(): JournalWorkspaceSnapshot {
  return {
    ...DEMO_WORKSPACE,
    provenance: "local",
    provenanceLabel: "ON-DEVICE JOURNAL",
    trades: [trade()],
  };
}

function quickReviewWorkspace(
  reviewStatus: "pending" | "draft" = "pending",
) {
  const queued = {
    ...trade(),
    reviewStatus,
    reviewId: reviewStatus === "pending" ? null : "review-quick-1",
    reviewVersion: reviewStatus === "pending" ? null : 1,
  } satisfies TradePreview;
  const snapshot = {
    ...localWorkspace(),
    provenance: "local" as const,
    trades: [queued],
    reviewProgress: {
      ...DEMO_WORKSPACE.reviewProgress,
      pendingTrades: 1,
      draftTrades: reviewStatus === "draft" ? 1 : 0,
      completedTrades: 0,
    },
  } satisfies JournalWorkspaceSnapshot;
  return { queued, snapshot };
}

describe("trade review sheet", () => {
  it("renders escaped execution facts, exact metric evidence, and versioned review inputs", () => {
    const html = tradeReviewSheetTemplate(trade(), localWorkspace());
    expect(html).toContain("&lt;AAPL&gt; trade review · Stock");
    expect(html).not.toContain("<AAPL>");
    expect(html).toContain("19.8 USD ÷ 10 USD");
    expect(html).toContain("1.98R");
    expect(html).toContain("result-r-v1");
    expect(html).toContain("19.8 USD ÷ 200 USD × 100");
    expect(html).toContain("percent-return-v1");
    expect(html).toContain("Saved metric evidence");
    expect(html).toContain("Unsaved risk changes are not included.");
    expect(html).toContain("Review version 2");
    expect(html).toContain("immutable allocation allocation-1");
    expect(html).toContain("Save review changes");
    expect(html).not.toContain("Save draft");
    expect(html).not.toContain("Mark reviewed");
    expect(html).toContain("User-confirmed amount");
    expect(html).toContain('id="trade-review-reconcile"');
    expect(html).toMatch(/id="trade-review-reconcile"[^>]*hidden/u);
    expect(html).toContain("Retry this exact save");
    expect(html).toContain('id="trade-review-conflict"');
    expect(html).toContain("Hermes does not merge fields");
    expect(html).toContain('id="trade-review-status" role="status"');
    expect(html).toMatch(/class="settings-sheet trade-review-sheet"[^>]*tabindex="-1"/u);
    expect(html).not.toContain("Reload journal and reconcile");
    expect(html).not.toMatch(/place order|execute trade|send order/iu);
    expect(html).not.toContain("data-quick-review-sheet");
    expect(html).not.toContain("data-quick-review-evidence");
  });

  it("renders a compact, escaped Quick Review without changing the underlying form", () => {
    const { queued, snapshot } = quickReviewWorkspace();
    const vocabulary = {
      ...snapshot,
      reviewOptions: {
        ...snapshot.reviewOptions,
        setups: ["Opening range", "opening RANGE", "<Breakout>"],
        emotions: ["Focused", "FOCUSED", "<Calm>"],
      },
    } satisfies JournalWorkspaceSnapshot;
    const html = tradeReviewSheetTemplate(queued, vocabulary, undefined, "quick-review");
    expect(html).toContain('data-quick-review-sheet="subject-1"');
    expect(html).toMatch(/<details class="quick-review-evidence" data-quick-review-evidence><summary>/u);
    expect(html).not.toMatch(/data-quick-review-evidence[^>]*\sopen(?:\s|>)/u);
    expect(html).toContain("Execution inspection");
    expect(html).toContain("Current metric evidence");
    expect(html).toContain("Quick reflection");
    expect(html).toContain("More context");
    expect(html).toContain("Save draft &amp; pause");
    expect(html).toContain("Finish quick review");
    expect(html).toContain("1 review left");
    expect(html.match(/data-quick-review-choice/g)).toHaveLength(4);
    expect(html).toContain('aria-label="Use setup &lt;Breakout&gt;"');
    expect(html).toContain('aria-label="Use emotion &lt;Calm&gt;"');
    [
      "review-setup",
      "review-emotion",
      "review-mistakes",
      "review-tags",
      "review-risk",
      "review-risk-currency",
      "review-stop",
      "review-playbook",
      "review-note",
    ].forEach((id) => { expect(html).toContain(`id="${id}"`); });
  });

  it("starts only from the canonical draft-first trade and labels continuation", () => {
    const { queued, snapshot } = quickReviewWorkspace("draft");
    const pending = {
      ...queued,
      id: "subject-2",
      tradeSubjectId: "subject-2",
      reviewStatus: "pending" as const,
      reviewId: null,
      reviewVersion: null,
    } satisfies TradePreview;
    const multiSnapshot = {
      ...snapshot,
      trades: [pending, queued],
      reviewProgress: {
        ...snapshot.reviewProgress,
        pendingTrades: 2,
        draftTrades: 1,
        completedTrades: 0,
      },
    } satisfies JournalWorkspaceSnapshot;
    expect(() => tradeReviewSheetTemplate(
      pending, multiSnapshot, undefined, "quick-review",
    )).toThrow(/exact first waiting trade/u);
    const draftHtml = tradeReviewSheetTemplate(queued, multiSnapshot, undefined, "quick-review");
    expect(draftHtml).toContain("2 reviews left");
    expect(draftHtml).toContain("Mark reviewed &amp; next");
  });

  it("labels exact report origins without changing the trade or browser scope", () => {
    const directionHtml = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      "direction-mix",
    );
    const openingWeekdayHtml = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      "opening-weekday-mix",
    );
    const weeklyReviewHtml = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      "weekly-review",
    );
    const symbolHtml = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      "symbol-breakdown",
    );
    const reviewSessionCoverageHtml = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      "review-session-coverage",
    );
    const html = tradeReviewSheetTemplate(trade(), localWorkspace(), "plan-check");
    const mistakeHtml = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      "mistake-patterns",
    );
    const emotionHtml = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      "emotion-patterns",
    );
    const tagHtml = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      "tag-patterns",
    );

    expect(directionHtml).toContain(
      'data-trade-review-report-context="direction-mix"',
    );
    expect(directionHtml).toContain("Opened from Direction mix.");
    expect(symbolHtml).toContain(
      'data-trade-review-report-context="symbol-breakdown"',
    );
    expect(symbolHtml).toContain("Opened from Symbol breakdown.");
    expect(openingWeekdayHtml).toContain(
      'data-trade-review-report-context="opening-weekday-mix"',
    );
    expect(openingWeekdayHtml).toContain("Opened from Opening weekday mix.");
    expect(weeklyReviewHtml).toContain(
      'data-trade-review-report-context="weekly-review"',
    );
    expect(weeklyReviewHtml).toContain("Opened from Weekly review.");
    expect(reviewSessionCoverageHtml).toContain(
      'data-trade-review-report-context="review-session-coverage"',
    );
    expect(reviewSessionCoverageHtml).toContain(
      "Opened from Review session coverage.",
    );
    expect(html).toContain(
      "&lt;AAPL&gt; trade review · Stock · Demo Brokerage · Jul 1 · Morning",
    );
    expect(html).toContain('data-trade-review-report-context="plan-check"');
    expect(html).toContain("Opened from Plan check.");
    expect(html).toContain(
      "This full-workspace report does not use or change your Trades filters.",
    );
    expect(mistakeHtml).toContain(
      'data-trade-review-report-context="mistake-patterns"',
    );
    expect(mistakeHtml).toContain("Opened from Mistake patterns.");
    expect(emotionHtml).toContain(
      'data-trade-review-report-context="emotion-patterns"',
    );
    expect(emotionHtml).toContain("Opened from Emotion patterns.");
    expect(tagHtml).toContain(
      'data-trade-review-report-context="tag-patterns"',
    );
    expect(tagHtml).toContain("Opened from Tag patterns.");
  });

  it("marks receipt-guide review actions with their exact display origin", () => {
    const html = reviewTradeAction(
      trade(),
      "Continue draft · 2 of 4",
      "import-receipt-review",
    );

    expect(html).toContain('data-review-trade="subject-1"');
    expect(html).toContain('data-trade-review-origin="import-receipt-review"');
    expect(html).toContain("Continue draft · 2 of 4");
  });

  it("renders complete escaped evidence for one coherent saved review", () => {
    const latest = {
      ...trade(),
      accountLabel: "<Primary & account>",
      sessionLabel: "<Morning>",
      setup: "<script>setup</script>",
      hasClassifiedSetup: true,
      note: "<img src=x onerror=alert(1)>",
      mistakes: ["<mistake>"],
      emotion: "<emotion>",
      tags: ["<tag>"],
      playbook: "<playbook>",
      rules: [{
        ruleId: "rule-1",
        text: "<rule>",
        outcome: "broken" as const,
      }],
      initialRisk: { amount: "<100>", currency: "<USD>" },
      plannedStop: "<95>",
      reviewStatus: "completed" as const,
      reviewId: "opaque-review-id-should-not-render",
      reviewVersion: 3,
    } satisfies TradePreview;

    const html = tradeReviewLatestVersionTemplate(latest);

    expect(html).toContain('data-trade-review-latest-version="3"');
    expect(html).toContain("Version 3 · completed");
    expect(html).toContain("&lt;Primary &amp; account&gt;");
    expect(html).toContain("&lt;script&gt;setup&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;rule&gt; — Broken");
    expect(html).toContain("&lt;100&gt; &lt;USD&gt;");
    expect(html).toContain("<div><dt>Execution allocations</dt><dd>1</dd></div>");
    expect(html).toContain("<div><dt>Result R</dt><dd>1.98R</dd></div>");
    expect(html).toContain("<div><dt>Percent return</dt><dd>9.9%</dd></div>");
    expect(html).not.toContain("opaque-review-id-should-not-render");
    expect(html).not.toContain("<script>setup</script>");
    expect(html).not.toContain("<img src=x");
  });

  it("selects only the sole coherent different newer local review head", () => {
    const latest = trade();
    const workspace = { ...localWorkspace(), trades: [latest] };

    expect(tradeReviewReconciliationHead(
      workspace,
      latest.tradeSubjectId,
      "review-previous",
      1,
    )).toBe(latest);
    expect(tradeReviewReconciliationHead(
      { ...workspace, provenance: "demo" },
      latest.tradeSubjectId,
      "review-previous",
      1,
    )).toBeNull();
    expect(tradeReviewReconciliationHead(
      workspace,
      latest.tradeSubjectId,
      latest.reviewId,
      1,
    )).toBeNull();
    expect(tradeReviewReconciliationHead(
      workspace,
      latest.tradeSubjectId,
      "review-previous",
      latest.reviewVersion ?? 0,
    )).toBeNull();
    expect(tradeReviewReconciliationHead(
      { ...workspace, trades: [] },
      latest.tradeSubjectId,
      "review-previous",
      1,
    )).toBeNull();
    expect(tradeReviewReconciliationHead(
      { ...workspace, trades: [latest, { ...latest }] },
      latest.tradeSubjectId,
      "review-previous",
      1,
    )).toBeNull();
    expect(tradeReviewReconciliationHead(
      {
        ...workspace,
        trades: [{
          ...latest,
          reviewStatus: "pending",
          reviewId: null,
          reviewVersion: null,
        }],
      },
      latest.tradeSubjectId,
      "review-previous",
      1,
    )).toBeNull();
    expect(tradeReviewReconciliationHead(
      workspace,
      latest.tradeSubjectId,
      "review-previous",
      -1,
    )).toBeNull();
  });

  it("refuses to render comparison evidence without a coherent saved identity", () => {
    expect(() => tradeReviewLatestVersionTemplate({
      ...trade(),
      reviewStatus: "pending",
      reviewId: null,
      reviewVersion: null,
    })).toThrow(/coherent saved version/u);
  });

  it("keeps saved Unclassified text editable while blanking an absent setup", () => {
    const savedLabel = {
      ...trade(),
      setup: "Unclassified",
      hasClassifiedSetup: true,
    } satisfies TradePreview;
    const absentSetup = {
      ...savedLabel,
      hasClassifiedSetup: false,
    } satisfies TradePreview;

    const savedHtml = tradeReviewSheetTemplate(savedLabel, {
      ...localWorkspace(),
      trades: [savedLabel],
    });
    const absentHtml = tradeReviewSheetTemplate(absentSetup, {
      ...localWorkspace(),
      trades: [absentSetup],
    });

    expect(savedHtml).toMatch(/id="review-setup"[^>]*value="Unclassified"/u);
    expect(absentHtml).toMatch(/id="review-setup"[^>]*value=""/u);
  });

  it("makes demo reviews explicitly read-only", () => {
    const html = tradeReviewSheetTemplate(DEMO_WORKSPACE.trades[0]!, DEMO_WORKSPACE);
    expect(html).toContain("fictional demo review is read-only");
    expect(html).not.toContain("Save draft");
    expect(html).not.toContain("Mark reviewed");
    expect(html).toContain("disabled");
  });

  it("allows pending reviews to be saved as a draft or completed", () => {
    const pending = {
      ...trade(),
      reviewStatus: "pending" as const,
      reviewId: null,
      reviewVersion: null,
    };
    const html = tradeReviewSheetTemplate(pending, {
      ...localWorkspace(),
      trades: [pending],
    });
    expect(html).toContain("Save draft");
    expect(html).toContain("Mark reviewed");
    expect(html).not.toContain("Save review changes");
  });

  it("preserves a saved risk currency and exposes the trade currency for correction", () => {
    const metrics = deriveTradeMetricsV1({
      assetClass: "stock",
      netRealizedPnl: { amount: "19.8", currency: "USD" },
      initialRisk: { amount: "10", currency: "EUR" },
      fullEntryNotional: { amount: "200", currency: "USD" },
      isPartial: false,
    });
    const mismatch = {
      ...trade(),
      initialRisk: { amount: "10", currency: "EUR" },
      resultR: null,
      resultRMetric: metrics.resultR,
    } satisfies TradePreview;

    const html = tradeReviewSheetTemplate(mismatch, {
      ...localWorkspace(),
      trades: [mismatch],
    });

    expect(html).toContain("Initial risk (EUR)");
    expect(html).toContain('<option value="EUR" selected>EUR</option>');
    expect(html).toContain('<option value="USD">USD</option>');
    expect(html).toContain("different currencies");
  });

  it.each([
    {
      label: "completed version zero",
      reviewStatus: "completed" as const,
      reviewId: "review-invalid",
      reviewVersion: 0,
    },
    {
      label: "draft without a version",
      reviewStatus: "draft" as const,
      reviewId: "review-invalid",
      reviewVersion: null,
    },
    {
      label: "pending state with a saved identity",
      reviewStatus: "pending" as const,
      reviewId: "review-invalid",
      reviewVersion: 1,
    },
  ])("fails closed for an incoherent $label identity", (identity) => {
    const invalid = { ...trade(), ...identity } satisfies TradePreview;
    const html = tradeReviewSheetTemplate(invalid, {
      ...localWorkspace(),
      trades: [invalid],
    });

    expect(html).toContain("REVIEW STATE · VERSION UNAVAILABLE");
    expect(html).toContain("Version unavailable");
    expect(html).toContain("Saving is blocked");
    expect(html).not.toContain("Save review changes");
    expect(html).not.toContain("Save draft");
    expect(html).not.toContain("Mark reviewed");
    expect(html).toContain("disabled");
  });

  it("normalizes list separators and emits stable review triggers", () => {
    expect(parseReviewList(" FOMO, Early entry\nA+ ,, ")).toEqual([
      "FOMO",
      "Early entry",
      "A+",
    ]);
    const action = reviewTradeAction(trade());
    expect(action).toContain('data-review-trade="subject-1"');
    expect(action).toContain('aria-haspopup="dialog"');
    expect(action).not.toContain("data-trade-review-origin");
    expect(action).toContain(
      'aria-label="Edit review for &lt;AAPL&gt; Stock, Demo Brokerage, Jul 1 · Morning"',
    );
    expect(reviewTradeAction(trade(), "Open <review>")).toContain("Open &lt;review&gt;");
    expect(reviewTradeAction(trade(), "Review next trade", "dashboard-review-progress"))
      .toContain('data-trade-review-origin="dashboard-review-progress"');
    expect(tradeReviewSaveFailureKind(new Error("preparation failed"))).toBe("retryable");
    expect(tradeReviewSaveFailureKind(
      new TradeReviewCommitStatusUncertainError(new Error("bridge response lost")),
    )).toBe("uncertain");
    expect(tradeReviewSaveFailureKind(new JournalTradeReviewError({
      code: "review_changed",
      message: "stale",
    }))).toBe("stale");
    expect(tradeReviewSaveFailureKind(new JournalTradeReviewError({
      code: "submission_changed",
      message: "collision",
    }))).toBe("blocked");
    expect(tradeReviewSaveFailureKind(new JournalTradeReviewError({
      code: "trade_changed",
      message: "missing trade",
    }))).toBe("blocked");
  });

  it("renders report actions by one exact stable ID and fails closed otherwise", () => {
    const primary = trade();
    const secondary = {
      ...trade(),
      id: "subject-2",
      tradeSubjectId: "subject-2",
      accountLabel: "Secondary & retirement",
      sessionLabel: "Jul 2 · Afternoon",
    };
    const snapshot = {
      ...localWorkspace(),
      trades: [primary, secondary],
    };
    const action = reportTradeAction(snapshot, "subject-2", "setup-performance");

    expect(action).toContain('data-review-trade="subject-2"');
    expect(action).toContain(
      'data-trade-review-report-source="setup-performance"',
    );
    expect(action).toContain('aria-haspopup="dialog"');
    expect(action).toContain(
      "Open &lt;AAPL&gt; trade — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );
    expect(action).not.toContain('data-review-trade="subject-1"');

    const directionAction = reportTradeAction(
      snapshot,
      "subject-2",
      "direction-mix",
      "the short direction group",
    );
    expect(directionAction).toContain(
      'data-trade-review-report-source="direction-mix"',
    );
    expect(directionAction).toContain(
      "Open &lt;AAPL&gt; trade for the short direction group — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );

    const symbolAction = reportTradeAction(
      snapshot,
      "subject-2",
      "symbol-breakdown",
      "the exact AAPL Stock symbol group",
    );
    expect(symbolAction).toContain(
      'data-trade-review-report-source="symbol-breakdown"',
    );
    expect(symbolAction).toContain(
      "Open &lt;AAPL&gt; trade for the exact AAPL Stock symbol group — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );

    const openingWeekdayAction = reportTradeAction(
      snapshot,
      "subject-2",
      "opening-weekday-mix",
      "the Thursday opening group",
    );
    expect(openingWeekdayAction).toContain(
      'data-trade-review-report-source="opening-weekday-mix"',
    );
    expect(openingWeekdayAction).toContain(
      "Open &lt;AAPL&gt; trade for the Thursday opening group — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );

    const reviewSessionCoverageAction = reportTradeAction(
      snapshot,
      "subject-2",
      "review-session-coverage",
      "the Jul 2 reviewed trading session",
    );
    expect(reviewSessionCoverageAction).toContain(
      'data-trade-review-report-source="review-session-coverage"',
    );
    expect(reviewSessionCoverageAction).toContain(
      "Open &lt;AAPL&gt; trade for the Jul 2 reviewed trading session — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );

    const weeklyReviewAction = reportTradeAction(
      snapshot,
      "subject-2",
      "weekly-review",
      "the newest five recorded trading sessions on 2026-07-02",
    );
    expect(weeklyReviewAction).toContain(
      'data-trade-review-report-source="weekly-review"',
    );
    expect(weeklyReviewAction).toContain(
      "Open &lt;AAPL&gt; trade for the newest five recorded trading sessions on 2026-07-02 — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );

    const mistakeAction = reportTradeAction(
      snapshot,
      "subject-2",
      "mistake-patterns",
      "saved mistake Early entry",
    );
    expect(mistakeAction).toContain(
      'data-trade-review-report-source="mistake-patterns"',
    );
    expect(mistakeAction).toContain(
      "Open &lt;AAPL&gt; trade for saved mistake Early entry — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );

    const emotionAction = reportTradeAction(
      snapshot,
      "subject-2",
      "emotion-patterns",
      "saved emotion Focused",
    );
    expect(emotionAction).toContain(
      'data-trade-review-report-source="emotion-patterns"',
    );
    expect(emotionAction).toContain(
      "Open &lt;AAPL&gt; trade for saved emotion Focused — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );

    const tagAction = reportTradeAction(
      snapshot,
      "subject-2",
      "tag-patterns",
      "saved tag Plan followed",
    );
    expect(tagAction).toContain(
      'data-trade-review-report-source="tag-patterns"',
    );
    expect(tagAction).toContain(
      "Open &lt;AAPL&gt; trade for saved tag Plan followed — Stock, Secondary &amp; retirement, Jul 2 · Afternoon",
    );

    expect(() => reportTradeAction(snapshot, "missing", "plan-check")).toThrow(
      /exactly one trade/u,
    );
    expect(() => reportTradeAction({
      ...snapshot,
      trades: [primary, { ...secondary, tradeSubjectId: "subject-1" }],
    }, "subject-1", "plan-check")).toThrow(/exactly one trade/u);
  });
});

describe("trade review saved playbook application", () => {
  const definition: JournalPlaybookDefinitionRecord = {
    id: "a".repeat(64),
    versionId: "b".repeat(64),
    version: 3,
    revision: "c".repeat(64),
    name: "Opening range",
    state: "active",
    rules: ["Wait for confirmation", "Respect the stop"],
    recordedAtUs: "1782864000000000",
  };

  it("keeps matching free text ad hoc until the user explicitly applies a revision", () => {
    const candidate = {
      ...trade(),
      playbook: definition.name,
      playbookDefinition: null,
      rules: [],
    } satisfies TradePreview;
    const html = tradeReviewSheetTemplate(
      candidate,
      localWorkspace(),
      undefined,
      undefined,
      [definition],
    );

    expect(html).toContain(`value="${definition.id}"`);
    expect(html).toContain("Opening range · v3");
    expect(html).toContain("Apply selected revision");
    expect(html).toContain("Free-text playbook work remains ad hoc");
    expect(html).not.toContain(
      `data-playbook-revision="${definition.revision}" selected`,
    );
  });

  it("reflects only an exact immutable reference and never guesses by name", () => {
    const exact = {
      ...trade(),
      playbook: definition.name,
      playbookDefinition: {
        id: definition.id,
        versionId: definition.versionId,
        revision: definition.revision,
      },
      rules: definition.rules.map((text, index) => ({
        ruleId: `rule-${index}`,
        text,
        outcome: "unreviewed" as const,
      })),
    } satisfies TradePreview;
    const exactHtml = tradeReviewSheetTemplate(
      exact,
      localWorkspace(),
      undefined,
      undefined,
      [definition],
    );
    const staleHtml = tradeReviewSheetTemplate(
      { ...exact, playbookDefinition: { ...exact.playbookDefinition, revision: "d".repeat(64) } },
      localWorkspace(),
      undefined,
      undefined,
      [definition],
    );

    expect(exactHtml).toMatch(new RegExp(
      `data-playbook-revision="${definition.revision}"[^>]* selected`,
      "u",
    ));
    expect(exactHtml).toContain("already links one exact immutable saved revision");
    expect(staleHtml).not.toMatch(/data-playbook-revision="[c]+"[^>]* selected/u);
  });

  it("does not offer archived heads for new application", () => {
    const html = tradeReviewSheetTemplate(
      trade(),
      localWorkspace(),
      undefined,
      undefined,
      [{ ...definition, state: "archived" }],
    );
    expect(html).not.toContain(`value="${definition.id}"`);
    expect(html).toMatch(/id="review-playbook-library" disabled/u);
  });
});
