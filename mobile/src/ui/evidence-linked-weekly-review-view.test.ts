import { describe, expect, it } from "vitest";

import {
  EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256,
} from "../core/evidence-linked-weekly-review-report";
import type {
  CalendarSession,
  DailyJournalPreview,
  JournalWorkspaceSnapshot,
  TradePreview,
} from "../core/types";
import { DEMO_WORKSPACE } from "../data/demo";
import {
  WEEKLY_REVIEW_EVIDENCE_PAGE_SIZE,
  bindEvidenceLinkedWeeklyReviewView,
  evidenceLinkedWeeklyReviewSection,
} from "./evidence-linked-weekly-review-view";

function demoTrade(symbol = "AAPL"): TradePreview {
  const source = DEMO_WORKSPACE.trades.find((trade) => trade.symbol === symbol);
  if (source === undefined) throw new Error(`Missing demo trade ${symbol}.`);
  return source;
}

function cloneTrade(
  source: TradePreview,
  suffix: string,
  isoDate: string,
  overrides: Partial<TradePreview> = {},
): TradePreview {
  return {
    ...source,
    id: `${source.id}-${suffix}`,
    tradeSubjectId: `${source.tradeSubjectId}-${suffix}`,
    reviewId: `review-${suffix}`,
    reviewVersion: 1,
    reviewStatus: "completed",
    tradedOn: isoDate,
    reviewSessionDates: [isoDate],
    sessionLabel: `${isoDate} · ${suffix}`,
    ...overrides,
  };
}

function session(
  isoDate: string,
  trades: readonly TradePreview[],
  labels: Readonly<{ dayLabel?: string; dateLabel?: string }> = {},
): CalendarSession {
  return {
    isoDate,
    dayLabel: labels.dayLabel ?? "Recorded day",
    dateLabel: labels.dateLabel ?? isoDate,
    pnlExact: "777777",
    pnl: 777777,
    tradeCount: trades.length,
    allocationCount: trades.length,
    contributions: trades.map((trade) => ({
      tradeSubjectId: trade.tradeSubjectId,
      pnlExact: "777777",
      pnl: 777777,
      allocationCount: 1,
    })),
  };
}

function reflection(
  isoDate: string,
  state: "draft" | "completed",
): DailyJournalPreview {
  return {
    isoDate,
    dateLabel: isoDate,
    entryVersionId: `daily-${isoDate}`,
    version: 2,
    state,
    revision: "c".repeat(64),
    title: "Authored title",
    note: "Authored note",
    emotion: "Authored emotion",
    processScorePct: 99,
    tags: ["authored"],
    recordedAtUs: "1000000",
    completedAtUs: state === "completed" ? "1000000" : null,
  };
}

function workspace(
  trades: readonly TradePreview[],
  calendar: readonly CalendarSession[],
  dailyJournal: readonly DailyJournalPreview[] = [],
): JournalWorkspaceSnapshot {
  const bySubject = new Map(trades.map((trade) => [
    trade.tradeSubjectId,
    trade,
  ]));
  const reviewed = calendar.map((item) => item.contributions.some(
    (contribution) => {
      const trade = bySubject.get(contribution.tradeSubjectId);
      return trade !== undefined
        && trade.reviewStatus !== "pending"
        && trade.reviewSessionDates.includes(item.isoDate);
    },
  ));
  let streakSessions = 0;
  for (let index = reviewed.length - 1; index >= 0; index -= 1) {
    if (reviewed[index] !== true) break;
    streakSessions += 1;
  }
  return {
    ...DEMO_WORKSPACE,
    trades,
    calendar,
    dailyJournal,
    reviewProgress: {
      pendingTrades: trades.filter((trade) => trade.reviewStatus === "pending").length,
      draftTrades: trades.filter((trade) => trade.reviewStatus === "draft").length,
      completedTrades: trades.filter(
        (trade) => trade.reviewStatus === "completed",
      ).length,
      tradingSessions: calendar.length,
      reviewedSessions: reviewed.filter(Boolean).length,
      streakSessions,
    },
  };
}

function manyAssignments(count: number): JournalWorkspaceSnapshot {
  const isoDate = "2026-07-10";
  const trades = Array.from({ length: count }, (_, index) => (
    cloneTrade(
      demoTrade(),
      `bulk-${String(index).padStart(2, "0")}`,
      isoDate,
    )
  ));
  return workspace(trades, [session(isoDate, trades)]);
}

function tenSessionWorkspace(): JournalWorkspaceSnapshot {
  const dates = Array.from(
    { length: 10 },
    (_, index) => `2026-06-${String(index + 1).padStart(2, "0")}`,
  );
  const trades = dates.map((date, index) => (
    cloneTrade(demoTrade(), `ready-${index}`, date)
  ));
  return workspace(
    trades,
    dates.map((date, index) => session(date, [trades[index]!])),
    [
      reflection("2026-06-10", "completed"),
      reflection("2026-06-05", "draft"),
    ],
  );
}

describe("evidence-linked weekly review presentation", () => {
  it("renders the demo as exact newest-five and prior-five process blocks", () => {
    const html = evidenceLinkedWeeklyReviewSection(DEMO_WORKSPACE);

    expect(html).toContain(
      '<section class="card plan-check-card weekly-review-card" aria-labelledby="weekly-review-title" data-weekly-review>',
    );
    expect(html).toContain(
      '<h2 id="weekly-review-title" class="report-target" tabindex="-1">Weekly review</h2>',
    );
    expect(html).toContain("FICTIONAL DEMO");
    expect(html).toContain("evidence-linked-weekly-review-v1");
    expect(html).toContain(
      EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256,
    );
    expect(html).toContain(
      "<strong>Newest 5 trading sessions</strong><span>5 sessions · 6 assignments</span>",
    );
    expect(html).toContain(
      "<strong>Prior 5 trading sessions</strong><span>1 session · 2 assignments</span>",
    );
    expect(html).toContain('data-weekly-review-comparison="insufficient_history"');
    expect(html).toContain(
      "A 5-versus-5 comparison requires 10 retained trading sessions. Hermes currently has 6.",
    );
    expect(html).toContain(
      "No comparison is shown, and Hermes does not ask you to trade more to create one.",
    );
    expect(html.match(/data-weekly-review-evidence=/g)).toHaveLength(8);
    expect(
      html.match(/data-trade-review-report-source="weekly-review"/g),
    ).toHaveLength(8);
    expect(html).toContain(
      "Open AAPL trade for the prior five recorded trading sessions on 2026-07-01",
    );
    expect(html).toContain("0 · 3");
    expect(html).toContain(
      "Hermes does not grade its quality or use its title, note, emotion, tags, or process score as performance evidence.",
    );
  });

  it("keeps both blocks present for an empty journal", () => {
    const html = evidenceLinkedWeeklyReviewSection(workspace([], []));

    expect(html.match(/data-weekly-review-group=/g)).toHaveLength(2);
    expect(html).toContain("No recorded trading sessions are available yet.");
    expect(html).toContain(
      "No earlier recorded trading sessions are available.",
    );
    expect(html).toContain("Hermes currently has 0");
    expect(html).not.toContain("data-weekly-review-evidence=");
    expect(html).not.toContain("data-review-trade=");
  });

  it("names complete adjacent blocks without calculating an outcome claim", () => {
    const html = evidenceLinkedWeeklyReviewSection(tenSessionWorkspace());

    expect(html).toContain('data-weekly-review-comparison="ready"');
    expect(html).toContain(
      "Two adjacent five-session blocks are available.",
    );
    expect(html).toContain(
      "Hermes does not calculate a performance score, causal conclusion, or recommendation.",
    );
    expect(html).toContain(
      "Recorded dates, newest first: 2026-06-10, 2026-06-09, 2026-06-08, 2026-06-07, 2026-06-06.",
    );
    expect(html).toContain(
      "Recorded dates, newest first: 2026-06-05, 2026-06-04, 2026-06-03, 2026-06-02, 2026-06-01.",
    );
    expect(html).toContain("Completed daily reflection · version 2");
    expect(html).toContain("Draft daily reflection · version 2");
  });

  it("distinguishes any saved coverage from fully completed trade reviews", () => {
    const isoDate = "2026-07-10";
    const completed = cloneTrade(demoTrade(), "completed", isoDate);
    const draft = cloneTrade(demoTrade("MSFT"), "draft", isoDate, {
      reviewStatus: "draft",
    });
    const html = evidenceLinkedWeeklyReviewSection(workspace(
      [completed, draft],
      [session(isoDate, [completed, draft])],
      [reflection(isoDate, "draft")],
    ));

    expect(html).toContain(
      "<span>Fully completed trade-review sessions</span><strong>0 of 1</strong>",
    );
    expect(html).toContain(
      "<span>Sessions with any saved review coverage</span><strong>1 of 1</strong>",
    );
    expect(html).toContain("Completed review covers this date");
    expect(html).toContain("Draft review covers this date");
    expect(html).toContain("Draft daily reflection · version 2");
  });

  it("escapes exact evidence identities, metadata, and display labels", () => {
    const isoDate = "2026-07-10";
    const hostile = cloneTrade(demoTrade(), "hostile", isoDate, {
      tradeSubjectId: `subject-" onclick="<bad>&'`,
      symbol: `<AAPL & "friends">`,
      accountLabel: `<Broker & "One">`,
      sessionLabel: `<Session & "One">`,
    });
    const html = evidenceLinkedWeeklyReviewSection({
      ...workspace(
        [hostile],
        [session(isoDate, [hostile], {
          dayLabel: `<Day & "One">`,
          dateLabel: `<Date & "One">`,
        })],
      ),
      provenance: "local",
      periodLabel: `<period & "all">`,
      timeZone: `<zone & "local">`,
      accountLabel: `<scope & "all">`,
    });

    expect(html).toContain("&lt;AAPL &amp; &quot;friends&quot;&gt;");
    expect(html).toContain("&lt;Broker &amp; &quot;One&quot;&gt;");
    expect(html).toContain("&lt;Session &amp; &quot;One&quot;&gt;");
    expect(html).toContain("&lt;Day &amp; &quot;One&quot;&gt;");
    expect(html).toContain("&lt;Date &amp; &quot;One&quot;&gt;");
    expect(html).toContain("&lt;period &amp; &quot;all&quot;&gt;");
    expect(html).toContain("&lt;zone &amp; &quot;local&quot;&gt;");
    expect(html).toContain("&lt;scope &amp; &quot;all&quot;&gt;");
    expect(html).toContain(
      "data-weekly-review-evidence=\"[&quot;2026-07-10&quot;,&quot;subject-\\&quot; onclick=\\&quot;&lt;bad&gt;&amp;&#039;&quot;,&quot;completed&quot;,&quot;completed&quot;,&quot;missing&quot;,null,null,null]\"",
    );
    expect(html).not.toContain(`<AAPL & "friends">`);
  });

  it("reveals exact evidence in bounded pages and focuses final status", () => {
    const snapshot = manyAssignments(56);
    const html = evidenceLinkedWeeklyReviewSection(snapshot);
    expect(WEEKLY_REVIEW_EVIDENCE_PAGE_SIZE).toBe(25);
    expect(html.match(/data-weekly-review-evidence=/g)).toHaveLength(25);
    expect(html).toContain("Showing 25 of 56 session–trade assignments");
    expect(html).toContain("Show 25 more");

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
      textContent: "",
      focus(options: FocusOptions): void {
        expect(options).toEqual({ preventScroll: true });
        statusFocused = true;
      },
    };
    const button = {
      hidden: false,
      textContent: "",
      addEventListener(event: string, listener: () => void): void {
        expect(event).toBe("click");
        clicks.push(listener);
      },
    };
    const complete = {
      list: { insertAdjacentHTML: (): never => { throw new Error("Unexpected append."); } },
      status: { textContent: "", focus: (): never => { throw new Error("Unexpected focus."); } },
      button: {
        hidden: true,
        textContent: "",
        addEventListener: (): never => { throw new Error("Unexpected listener."); },
      },
    };
    const controls = new Map<string, unknown>([
      ['[data-weekly-review-evidence-list="0"]', list],
      ['[data-weekly-review-showing="0"]', status],
      ['[data-weekly-review-more="0"]', button],
      ['[data-weekly-review-evidence-list="1"]', complete.list],
      ['[data-weekly-review-showing="1"]', complete.status],
      ['[data-weekly-review-more="1"]', complete.button],
    ]);
    const section = {
      querySelector: (selector: string): unknown => controls.get(selector) ?? null,
    };
    const root = {
      querySelector(selector: string): unknown {
        expect(selector).toBe("[data-weekly-review]");
        return section;
      },
    };

    bindEvidenceLinkedWeeklyReviewView(
      root as unknown as HTMLElement,
      snapshot,
    );
    expect(clicks).toHaveLength(1);
    clicks[0]?.();
    expect(inserted[0]?.match(/data-weekly-review-evidence=/g))
      .toHaveLength(25);
    expect(status.textContent).toBe("Showing 50 of 56 session–trade assignments");
    expect(button.textContent).toBe("Show 6 more");
    expect(statusFocused).toBe(false);

    clicks[0]?.();
    expect(inserted[1]?.match(/data-weekly-review-evidence=/g))
      .toHaveLength(6);
    expect(status.textContent).toBe("Showing 56 of 56 session–trade assignments");
    expect(button.hidden).toBe(true);
    expect(statusFocused).toBe(true);
  });

  it("fails closed for malformed source state or incomplete controls", () => {
    const source = tenSessionWorkspace();
    expect(() => evidenceLinkedWeeklyReviewSection({
      ...source,
      calendar: [...source.calendar].reverse(),
    })).toThrow(/strictly ascending/u);

    const snapshot = manyAssignments(26);
    const root = {
      querySelector: (): unknown => ({
        querySelector(selector: string): unknown {
          if (selector === '[data-weekly-review-evidence-list="0"]') return {};
          if (selector === '[data-weekly-review-more="0"]') return {};
          return null;
        },
      }),
    };
    expect(() => bindEvidenceLinkedWeeklyReviewView(
      root as unknown as HTMLElement,
      snapshot,
    )).toThrow("Weekly-review controls are incomplete for group 0.");
  });

  it("omits financial outputs, rankings, predictions, and advice", () => {
    const html = evidenceLinkedWeeklyReviewSection(DEMO_WORKSPACE);

    expect(html).toContain("Back to report menu");
    expect(html).not.toContain("<dt>Currency</dt>");
    expect(html).not.toContain("Net P&amp;L");
    expect(html).not.toContain("Win rate");
    expect(html).not.toContain("Average R");
    expect(html).not.toContain("Expectancy");
    expect(html).not.toContain("ranking");
    expect(html).not.toContain("prediction result");
    expect(html).not.toContain("trading advice");
    expect(() => bindEvidenceLinkedWeeklyReviewView({
      querySelector: () => null,
    } as unknown as HTMLElement, DEMO_WORKSPACE)).not.toThrow();
  });
});
