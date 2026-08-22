import { describe, expect, it } from "vitest";

import { deriveTradeMetricsV1 } from "../core/trade-metrics";
import type { JournalWorkspaceSnapshot, TradePreview } from "../core/types";
import { DEMO_WORKSPACE } from "../data/demo";
import {
  bindSymbolPerformanceView,
  SYMBOL_BREAKDOWN_EVIDENCE_PAGE_SIZE,
  SYMBOL_BREAKDOWN_GROUP_PAGE_SIZE,
  symbolPerformanceSection,
} from "./symbol-performance-view";

function demoTrade(symbol: string): TradePreview {
  const trade = DEMO_WORKSPACE.trades.find((candidate) => candidate.symbol === symbol);
  if (trade === undefined) throw new Error(`Missing demo trade ${symbol}.`);
  return trade;
}

function cloneTrade(
  source: TradePreview,
  suffix: string,
  overrides: Partial<TradePreview> = {},
): TradePreview {
  return {
    ...source,
    id: `${source.id}-${suffix}`,
    tradeSubjectId: `${source.tradeSubjectId}-${suffix}`,
    reviewId: source.reviewId === null ? null : `${source.reviewId}-${suffix}`,
    ...overrides,
  };
}

function workspaceWithEscapingAndExclusions(): JournalWorkspaceSnapshot {
  const aapl = demoTrade("AAPL");
  const noRealizedMetrics = deriveTradeMetricsV1({
    assetClass: "stock",
    netRealizedPnl: null,
    initialRisk: aapl.initialRisk,
    fullEntryNotional: { amount: "100", currency: "USD" },
    isPartial: false,
  });
  const escaped = cloneTrade(aapl, "escaped", {
    tradeSubjectId: `subject-" onclick="<hostile>&'`,
    symbol: `<AAPL & "friends">`,
    sessionLabel: `<Jul 1 & "morning">`,
    accountLabel: `<Broker & "One">`,
  });
  const open = cloneTrade(aapl, "open", { status: "open" });
  const missing = cloneTrade(aapl, "missing", {
    resultPnl: null,
    resultPnlExact: null,
    resultR: null,
    percentReturn: null,
    resultRMetric: noRealizedMetrics.resultR,
    percentReturnMetric: noRealizedMetrics.percentReturn,
  });
  return {
    ...DEMO_WORKSPACE,
    provenance: "local",
    provenanceLabel: "ON-DEVICE JOURNAL",
    periodLabel: `<all & "history">`,
    timeZone: `<UTC & "local">`,
    accountLabel: `<all accounts & "scope">`,
    trades: [
      escaped,
      ...DEMO_WORKSPACE.trades.slice(1),
      open,
      missing,
    ],
  };
}

function workspaceWithManyContributors(count: number): JournalWorkspaceSnapshot {
  const aapl = demoTrade("AAPL");
  return {
    ...DEMO_WORKSPACE,
    trades: Array.from({ length: count }, (_, index) => {
      const suffix = `bulk-${String(index).padStart(2, "0")}`;
      return cloneTrade(aapl, suffix, {
        tradedOn: "2026-07-10",
        sessionLabel: `Bulk ${String(index).padStart(2, "0")}`,
      });
    }),
  };
}

function workspaceWithManySymbolGroups(count: number): JournalWorkspaceSnapshot {
  const aapl = demoTrade("AAPL");
  return {
    ...DEMO_WORKSPACE,
    trades: Array.from({ length: count }, (_, index) => {
      const suffix = `group-${String(index).padStart(2, "0")}`;
      return cloneTrade(aapl, suffix, {
        symbol: `SYMBOL-${String(index).padStart(2, "0")}`,
      });
    }),
  };
}

describe("symbol-performance presentation", () => {
  it("renders exact demo groups, governed metadata, bounded evidence, and disclosure", () => {
    const html = symbolPerformanceSection(DEMO_WORKSPACE);

    expect(html).toContain(
      '<section class="card plan-check-card symbol-performance-card" aria-labelledby="symbol-performance-title" data-symbol-performance>',
    );
    expect(html).toContain('<h2 id="symbol-performance-title">Symbol breakdown</h2>');
    expect(html).toContain("FICTIONAL DEMO");
    expect(html).toContain("symbol-performance-report-v1");
    expect(html).toContain(
      "171cebb9fcb6de1352eca186309928c0a617eeb1c0d79409f9e213a3ffcf7d1d",
    );
    expect(html).toContain("Closed trades with exact realized P&amp;L");
    expect(html).toContain("8 of 8 trades");
    expect(html).toContain("0 open or partial · 0 without realized P&amp;L");
    expect(SYMBOL_BREAKDOWN_GROUP_PAGE_SIZE).toBe(5);
    expect(html.match(/data-symbol-performance-group-index=/g)).toHaveLength(5);
    expect(html.match(/data-symbol-performance-trade=/g)).toHaveLength(5);
    expect(html).toContain("Showing 5 of 8 symbol groups");
    expect(html).toContain(
      'data-symbol-performance-groups-more aria-controls="symbol-performance-groups">Show 3 more symbol groups</button>',
    );

    const labels = Array.from(
      html.matchAll(/symbol-performance-group[^>]*>[\s\S]*?<strong>([^<]+)<\/strong>/g),
      (match) => match[1],
    );
    expect(labels).toEqual(["AAPL", "AMD", "META", "MSFT", "NVDA"]);
    for (const expected of [
      "+180 USD expectancy",
      "+90 USD expectancy",
      "+140 USD expectancy",
      "-100 USD expectancy",
      "+220 USD expectancy",
    ]) {
      expect(html).toContain(expected);
    }
    expect(html).not.toContain("<strong>QQQ</strong><span>1 closed trade</span>");
    expect(html).toContain("whole workspace");
    expect(html).toContain("zero is not a win");
    expect(html).toContain("strict replay-validated");
    expect(html).toContain("round half away from zero to 12 decimal places");
    expect(html).toContain("never performance rank");
    expect(html).toContain("do not rescope this v1 report");
    expect(html).toContain("do not establish cause");
    expect(html).toContain("investment advice");
  });

  it("escapes hostile evidence and metadata while showing every exclusion", () => {
    const html = symbolPerformanceSection(workspaceWithEscapingAndExclusions());

    expect(html).toContain("&lt;AAPL &amp; &quot;friends&quot;&gt;");
    expect(html).toContain("&lt;Jul 1 &amp; &quot;morning&quot;&gt;");
    expect(html).toContain("&lt;Broker &amp; &quot;One&quot;&gt;");
    expect(html).toContain("&lt;all &amp; &quot;history&quot;&gt;");
    expect(html).toContain("&lt;UTC &amp; &quot;local&quot;&gt;");
    expect(html).toContain("&lt;all accounts &amp; &quot;scope&quot;&gt;");
    expect(html).toContain(
      'data-symbol-performance-trade="subject-&quot; onclick=&quot;&lt;hostile&gt;&amp;&#039;"',
    );
    expect(html).not.toContain(`<AAPL & "friends">`);
    expect(html).not.toContain(`<Broker & "One">`);
    expect(html).toContain("8 of 10 trades");
    expect(html).toContain("1 open or partial · 1 without realized P&amp;L");
    expect(html).not.toContain('data-symbol-performance-trade="demo-subject-aapl-open"');
    expect(html).not.toContain('data-symbol-performance-trade="demo-subject-aapl-missing"');
  });

  it("renders a neutral empty cohort without group disclosure controls", () => {
    const html = symbolPerformanceSection({
      ...DEMO_WORKSPACE,
      provenance: "empty",
      provenanceLabel: "EMPTY JOURNAL",
      trades: [],
    });

    expect(html).toContain('<h2 id="symbol-performance-title">Symbol breakdown</h2>');
    expect(html).toContain("NEW");
    expect(html).toContain("0 of 0 trades");
    expect(html).toContain("0 open or partial · 0 without realized P&amp;L");
    expect(html).toContain("No closed trades with exact realized P&amp;L are available.");
    expect(html).not.toContain("data-symbol-performance-group-index=");
    expect(html).not.toContain("data-symbol-performance-trade=");
    expect(html).not.toContain("data-symbol-performance-more=");
    expect(bindSymbolPerformanceView).toBeTypeOf("function");
  });

  it("bounds group pages and focuses each newly revealed group", () => {
    const snapshot = workspaceWithManySymbolGroups(12);
    const html = symbolPerformanceSection(snapshot);

    expect(SYMBOL_BREAKDOWN_GROUP_PAGE_SIZE).toBe(5);
    expect(html.match(/data-symbol-performance-group-index=/g)).toHaveLength(5);
    expect(html.match(/data-symbol-performance-trade=/g)).toHaveLength(5);
    expect(html).toContain("Showing 5 of 12 symbol groups");
    expect(html).toContain(
      'data-symbol-performance-groups-more aria-controls="symbol-performance-groups">Show 5 more symbol groups</button>',
    );
    expect(html).toContain("<strong>SYMBOL-00</strong>");
    expect(html).toContain("<strong>SYMBOL-04</strong>");
    expect(html).not.toContain("<strong>SYMBOL-05</strong>");

    const inserted: string[] = [];
    const clicks: Array<() => void> = [];
    const focusedGroupSelectors: string[] = [];
    const groups = {
      insertAdjacentHTML(position: string, appendedHtml: string): void {
        expect(position).toBe("beforeend");
        inserted.push(appendedHtml);
      },
      querySelector(selector: string): { focus(options: FocusOptions): void } {
        return {
          focus(options: FocusOptions): void {
            expect(options).toEqual({ preventScroll: true });
            focusedGroupSelectors.push(selector);
          },
        };
      },
    };
    const groupStatus = {
      textContent: "Showing 5 of 12 symbol groups",
      focus(): never {
        throw new Error("Group status must not take focus from revealed content.");
      },
    };
    const groupButton = {
      hidden: false,
      textContent: "Show 5 more symbol groups",
      addEventListener(event: string, listener: () => void): void {
        expect(event).toBe("click");
        clicks.push(listener);
      },
    };
    const completeControls = {
      list: { insertAdjacentHTML: (): never => { throw new Error("Unexpected evidence append."); } },
      status: { textContent: "", focus: (): never => { throw new Error("Unexpected evidence focus."); } },
      button: {
        hidden: true,
        textContent: "All contributors shown",
        addEventListener: (): never => { throw new Error("Unexpected evidence listener."); },
      },
    };
    const controls = new Map<string, unknown>([
      ["[data-symbol-performance-groups]", groups],
      ["[data-symbol-performance-groups-showing]", groupStatus],
      ["[data-symbol-performance-groups-more]", groupButton],
    ]);
    for (let index = 0; index < 12; index += 1) {
      controls.set(`[data-symbol-performance-evidence-list="${index}"]`, completeControls.list);
      controls.set(`[data-symbol-performance-showing="${index}"]`, completeControls.status);
      controls.set(`[data-symbol-performance-more="${index}"]`, completeControls.button);
    }
    const section = {
      querySelector(selector: string): unknown {
        return controls.get(selector) ?? null;
      },
    };
    const root = {
      querySelector(selector: string): unknown {
        expect(selector).toBe("[data-symbol-performance]");
        return section;
      },
    };

    bindSymbolPerformanceView(root as unknown as HTMLElement, snapshot);
    expect(clicks).toHaveLength(1);
    const click = clicks[0];
    if (click === undefined) throw new Error("Missing group disclosure listener.");

    click();
    expect(inserted[0]?.match(/data-symbol-performance-group-index=/g)).toHaveLength(5);
    expect(inserted[0]?.match(/data-symbol-performance-trade=/g)).toHaveLength(5);
    expect(inserted[0]).toContain('data-symbol-performance-group-index="5"');
    expect(inserted[0]).toContain('data-symbol-performance-group-index="9"');
    expect(inserted[0]).not.toContain('data-symbol-performance-group-index="10"');
    expect(groupStatus.textContent).toBe("Showing 10 of 12 symbol groups");
    expect(groupButton.textContent).toBe("Show 2 more symbol groups");
    expect(groupButton.hidden).toBe(false);
    expect(focusedGroupSelectors).toEqual([
      '[data-symbol-performance-group-index="5"] > summary',
    ]);

    click();
    expect(inserted[1]?.match(/data-symbol-performance-group-index=/g)).toHaveLength(2);
    expect(inserted[1]?.match(/data-symbol-performance-trade=/g)).toHaveLength(2);
    expect(inserted[1]).toContain('data-symbol-performance-group-index="10"');
    expect(inserted[1]).toContain('data-symbol-performance-group-index="11"');
    expect(groupStatus.textContent).toBe("Showing 12 of 12 symbol groups");
    expect(groupButton.hidden).toBe(true);
    expect(focusedGroupSelectors).toEqual([
      '[data-symbol-performance-group-index="5"] > summary',
      '[data-symbol-performance-group-index="10"] > summary',
    ]);
  });

  it("reveals contributors in bounded pages and focuses status at completion", () => {
    const snapshot = workspaceWithManyContributors(56);
    const html = symbolPerformanceSection(snapshot);

    expect(SYMBOL_BREAKDOWN_EVIDENCE_PAGE_SIZE).toBe(25);
    expect(html.match(/data-symbol-performance-trade=/g)).toHaveLength(25);
    expect(html).toContain("Showing 25 of 56 contributing trades");
    expect(html).toContain(
      'data-symbol-performance-more="0" aria-controls="symbol-performance-evidence-0">Show 25 more</button>',
    );
    expect(html).toContain('data-symbol-performance-trade="demo-subject-aapl-bulk-00"');
    expect(html).toContain('data-symbol-performance-trade="demo-subject-aapl-bulk-24"');
    expect(html).not.toContain('data-symbol-performance-trade="demo-subject-aapl-bulk-25"');

    const inserted: string[] = [];
    const clicks: Array<() => void> = [];
    let statusFocused = false;
    const list = {
      insertAdjacentHTML(position: string, appendedHtml: string): void {
        expect(position).toBe("beforeend");
        inserted.push(appendedHtml);
      },
    };
    const status = {
      textContent: "Showing 25 of 56 contributing trades",
      focus(options: FocusOptions): void {
        expect(options).toEqual({ preventScroll: true });
        statusFocused = true;
      },
    };
    const button = {
      hidden: false,
      textContent: "Show 25 more",
      addEventListener(event: string, listener: () => void): void {
        expect(event).toBe("click");
        clicks.push(listener);
      },
    };
    const controls = new Map<string, unknown>([
      ['[data-symbol-performance-evidence-list="0"]', list],
      ['[data-symbol-performance-showing="0"]', status],
      ['[data-symbol-performance-more="0"]', button],
    ]);
    const section = {
      querySelector(selector: string): unknown {
        return controls.get(selector) ?? null;
      },
    };
    const root = {
      querySelector(selector: string): unknown {
        expect(selector).toBe("[data-symbol-performance]");
        return section;
      },
    };

    bindSymbolPerformanceView(root as unknown as HTMLElement, snapshot);
    expect(clicks).toHaveLength(1);
    const click = clicks[0];
    if (click === undefined) throw new Error("Missing progressive disclosure listener.");

    click();
    expect(inserted[0]?.match(/data-symbol-performance-trade=/g)).toHaveLength(25);
    expect(inserted[0]).toContain('data-symbol-performance-trade="demo-subject-aapl-bulk-25"');
    expect(inserted[0]).toContain('data-symbol-performance-trade="demo-subject-aapl-bulk-49"');
    expect(inserted[0]).not.toContain('data-symbol-performance-trade="demo-subject-aapl-bulk-50"');
    expect(status.textContent).toBe("Showing 50 of 56 contributing trades");
    expect(button.textContent).toBe("Show 6 more");
    expect(button.hidden).toBe(false);
    expect(statusFocused).toBe(false);

    click();
    expect(inserted[1]?.match(/data-symbol-performance-trade=/g)).toHaveLength(6);
    expect(inserted[1]).toContain('data-symbol-performance-trade="demo-subject-aapl-bulk-50"');
    expect(inserted[1]).toContain('data-symbol-performance-trade="demo-subject-aapl-bulk-55"');
    expect(status.textContent).toBe("Showing 56 of 56 contributing trades");
    expect(button.hidden).toBe(true);
    expect(statusFocused).toBe(true);
  });
});
