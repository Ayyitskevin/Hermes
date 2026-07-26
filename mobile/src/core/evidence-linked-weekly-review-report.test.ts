import { describe, expect, it } from "vitest";

import { sha256Hex } from "../adapters/sqlite/schema/checksum";
import { DEMO_WORKSPACE } from "../data/demo";
import {
  EVIDENCE_LINKED_WEEKLY_REVIEW_GROUP_ORDER,
  EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION,
  EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_CANONICAL_JSON,
  EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256,
  EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION,
  WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS,
  WEEKLY_REVIEW_SESSION_WINDOW_SIZE,
  buildEvidenceLinkedWeeklyReviewReport,
  evidenceLinkedWeeklyReviewEvidenceIdentity,
} from "./evidence-linked-weekly-review-report";
import type {
  CalendarSession,
  DailyJournalPreview,
  JournalWorkspaceSnapshot,
  TradePreview,
} from "./types";

function baseTrade(): TradePreview {
  const source = DEMO_WORKSPACE.trades[0];
  if (source === undefined) throw new Error("The demo has no source trade.");
  return source;
}

function trade(
  suffix: string,
  sessionDates: readonly string[],
  overrides: Partial<TradePreview> = {},
): TradePreview {
  const source = baseTrade();
  return {
    ...source,
    id: `trade-${suffix}`,
    tradeSubjectId: `subject-${suffix}`,
    symbol: suffix.toUpperCase(),
    reviewId: `review-${suffix}`,
    reviewVersion: 1,
    reviewStatus: "completed",
    reviewSessionDates: [...sessionDates],
    ...overrides,
  };
}

function session(
  isoDate: string,
  contributors: readonly TradePreview[],
): CalendarSession {
  return {
    isoDate,
    dayLabel: `Day ${isoDate}`,
    dateLabel: isoDate,
    pnlExact: "999999",
    pnl: 999999,
    tradeCount: contributors.length,
    allocationCount: contributors.length,
    contributions: contributors.map((item) => ({
      tradeSubjectId: item.tradeSubjectId,
      pnlExact: "999999",
      pnl: 999999,
      allocationCount: 1,
    })),
  };
}

function reflection(
  isoDate: string,
  state: DailyJournalPreview["state"],
  suffix = isoDate,
): DailyJournalPreview {
  return {
    isoDate,
    dateLabel: isoDate,
    entryVersionId: `daily-${suffix}`,
    version: 1,
    state,
    revision: (state === "completed" ? "a" : "b").repeat(64),
    title: "Authored title is outside the report",
    note: "Authored note is outside the report",
    emotion: "Authored emotion is outside the report",
    processScorePct: 100,
    tags: ["authored-tag"],
    recordedAtUs: "1000000",
    completedAtUs: state === "completed" ? "1000000" : null,
  };
}

function workspace(
  trades: readonly TradePreview[],
  calendar: readonly CalendarSession[],
  dailyJournal: readonly DailyJournalPreview[] = [],
): JournalWorkspaceSnapshot {
  const tradesBySubjectId = new Map(
    trades.map((item) => [item.tradeSubjectId, item]),
  );
  const reviewedDates = calendar.map((item) => item.contributions.some(
    (contribution) => {
      const itemTrade = tradesBySubjectId.get(contribution.tradeSubjectId);
      return itemTrade !== undefined
        && itemTrade.reviewStatus !== "pending"
        && itemTrade.reviewSessionDates.includes(item.isoDate);
    },
  ));
  let streakSessions = 0;
  for (let index = reviewedDates.length - 1; index >= 0; index -= 1) {
    if (reviewedDates[index] !== true) break;
    streakSessions += 1;
  }
  return {
    ...DEMO_WORKSPACE,
    trades: [...trades],
    calendar: [...calendar],
    dailyJournal: [...dailyJournal],
    reviewProgress: {
      pendingTrades: trades.filter((item) => item.reviewStatus === "pending").length,
      draftTrades: trades.filter((item) => item.reviewStatus === "draft").length,
      completedTrades: trades.filter(
        (item) => item.reviewStatus === "completed",
      ).length,
      tradingSessions: calendar.length,
      reviewedSessions: reviewedDates.filter(Boolean).length,
      streakSessions,
    },
  };
}

function datedWorkspace(
  count: number,
  dailyJournal: readonly DailyJournalPreview[] = [],
): JournalWorkspaceSnapshot {
  const dates = Array.from(
    { length: count },
    (_, index) => `2026-01-${String(index + 1).padStart(2, "0")}`,
  );
  const trades = dates.map((date, index) => trade(String(index + 1), [date]));
  return workspace(
    trades,
    dates.map((date, index) => session(date, [trades[index]!])),
    dailyJournal,
  );
}

describe("evidence-linked weekly review report", () => {
  it("pins a deep-frozen, derived-only process definition", () => {
    expect(EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION).toBe(
      "evidence-linked-weekly-review-v1",
    );
    expect(WEEKLY_REVIEW_SESSION_WINDOW_SIZE).toBe(5);
    expect(WEEKLY_REVIEW_REQUIRED_COMPARISON_SESSIONS).toBe(10);
    expect(EVIDENCE_LINKED_WEEKLY_REVIEW_GROUP_ORDER).toEqual([
      "newest_five",
      "prior_five",
    ]);
    expect(
      sha256Hex(
        EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_CANONICAL_JSON,
      ),
    ).toBe(EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256);
    expect(EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION.inputs.pnlAndCurrency)
      .toBe("not-consumed");
    expect(
      EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION.inputs
        .authoredReflectionFields,
    ).toContain("not-consumed");
    expect(
      EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION.migration.archiveShapeChange,
    ).toBe(false);
    expect(Object.isFrozen(EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION))
      .toBe(true);
    expect(Object.isFrozen(
      EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION.inputs,
    )).toBe(true);
  });

  it("renders both fixed groups and discloses insufficient demo history", () => {
    const report = buildEvidenceLinkedWeeklyReviewReport(DEMO_WORKSPACE);
    expect(report.metadata).toMatchObject({
      version: EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_VERSION,
      definitionSha256:
        EVIDENCE_LINKED_WEEKLY_REVIEW_REPORT_DEFINITION_SHA256,
      totalSessionCount: 6,
      includedSessionCount: 6,
      olderSessionCount: 0,
      dailyHeadCount: 2,
      includedSessionHeadCount: 2,
      olderSessionHeadCount: 0,
      noTradeDailyHeadCount: 0,
    });
    expect(report.comparison).toEqual({
      status: "insufficient_history",
      requiredSessionCount: 10,
      availableSessionCount: 6,
      missingSessionCount: 4,
    });
    expect(report.groups.map((group) => group.classification)).toEqual([
      "newest_five",
      "prior_five",
    ]);
    expect(report.groups[0]).toMatchObject({
      sessionCount: 5,
      savedReviewSessionCount: 5,
      completedReviewSessionCount: 5,
      incompleteReviewSessionCount: 0,
      reflectionCounts: { missing: 3, draft: 0, completed: 2 },
    });
    expect(report.groups[1]).toMatchObject({
      sessionCount: 1,
      savedReviewSessionCount: 1,
      completedReviewSessionCount: 1,
      incompleteReviewSessionCount: 0,
      reflectionCounts: { missing: 1, draft: 0, completed: 0 },
    });
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.groups)).toBe(true);
    expect(Object.isFrozen(report.groups[0]?.evidence)).toBe(true);
  });

  it.each([
    [0, [], []],
    [1, ["2026-01-01"], []],
    [4, ["2026-01-04", "2026-01-03", "2026-01-02", "2026-01-01"], []],
    [5, ["2026-01-05", "2026-01-04", "2026-01-03", "2026-01-02", "2026-01-01"], []],
    [6, ["2026-01-06", "2026-01-05", "2026-01-04", "2026-01-03", "2026-01-02"], ["2026-01-01"]],
    [9, ["2026-01-09", "2026-01-08", "2026-01-07", "2026-01-06", "2026-01-05"], ["2026-01-04", "2026-01-03", "2026-01-02", "2026-01-01"]],
    [10, ["2026-01-10", "2026-01-09", "2026-01-08", "2026-01-07", "2026-01-06"], ["2026-01-05", "2026-01-04", "2026-01-03", "2026-01-02", "2026-01-01"]],
    [11, ["2026-01-11", "2026-01-10", "2026-01-09", "2026-01-08", "2026-01-07"], ["2026-01-06", "2026-01-05", "2026-01-04", "2026-01-03", "2026-01-02"]],
  ])(
    "selects exact ordinal trading-session windows for %i retained sessions",
    (count, newest, prior) => {
      const report = buildEvidenceLinkedWeeklyReviewReport(
        datedWorkspace(count),
      );
      expect(report.groups[0]?.sessionDates).toEqual(newest);
      expect(report.groups[1]?.sessionDates).toEqual(prior);
      expect(report.metadata.olderSessionCount).toBe(Math.max(0, count - 10));
      expect(report.comparison.status).toBe(
        count >= 10 ? "ready" : "insufficient_history",
      );
    },
  );

  it("keeps repeated trade subjects as exact date-scoped assignments", () => {
    const dates = Array.from(
      { length: 10 },
      (_, index) => `2026-02-${String(index + 1).padStart(2, "0")}`,
    );
    const shared = trade("shared", dates);
    const report = buildEvidenceLinkedWeeklyReviewReport(workspace(
      [shared],
      dates.map((date) => session(date, [shared])),
    ));
    expect(report.metadata.totalAssignmentCount).toBe(10);
    expect(report.groups.flatMap((group) => group.evidence)).toHaveLength(10);
    expect(new Set(
      report.groups.flatMap((group) => (
        group.evidence.map(evidenceLinkedWeeklyReviewEvidenceIdentity)
      )),
    ).size).toBe(10);
  });

  it("keeps saved coverage, fully completed reviews, and reflections separate", () => {
    const isoDate = "2026-03-03";
    const completed = trade("completed", [isoDate]);
    const draft = trade("draft", [isoDate], {
      reviewStatus: "draft",
    });
    const report = buildEvidenceLinkedWeeklyReviewReport(workspace(
      [completed, draft],
      [session(isoDate, [completed, draft])],
      [reflection(isoDate, "draft")],
    ));
    expect(report.groups[0]).toMatchObject({
      sessionCount: 1,
      assignmentCount: 2,
      savedReviewSessionCount: 1,
      completedReviewSessionCount: 0,
      incompleteReviewSessionCount: 1,
      reflectionCounts: { missing: 0, draft: 1, completed: 0 },
    });
    expect(report.groups[0]?.evidence.map((item) => item.coverageStatus))
      .toEqual(["completed", "draft"]);
    expect(report.groups[0]?.evidence.every(
      (item) => item.reflectionStatus === "draft",
    )).toBe(true);
  });

  it("counts older and no-trade daily heads without admitting them to a window", () => {
    const dailyJournal = [
      reflection("2026-01-11", "completed", "included"),
      reflection("2026-01-01", "draft", "older"),
      reflection("2026-02-01", "completed", "no-trade"),
    ];
    const report = buildEvidenceLinkedWeeklyReviewReport(
      datedWorkspace(11, dailyJournal),
    );
    expect(report.metadata).toMatchObject({
      dailyHeadCount: 3,
      includedSessionHeadCount: 1,
      olderSessionHeadCount: 1,
      noTradeDailyHeadCount: 1,
    });
    expect(report.groups.flatMap((group) => group.sessionDates))
      .not.toContain("2026-02-01");
  });

  it("ignores P&L, outcomes, authored reflection text, and process score", () => {
    const source = datedWorkspace(
      1,
      [reflection("2026-01-01", "completed")],
    );
    const baseline = buildEvidenceLinkedWeeklyReviewReport(source);
    const calendar = source.calendar.map((item) => ({
      ...item,
      pnlExact: "-123456789.123",
      pnl: -123456789.123,
      contributions: item.contributions.map((contribution) => ({
        ...contribution,
        pnlExact: "-987654321.987",
        pnl: -987654321.987,
        allocationCount: 99,
      })),
    }));
    const trades = source.trades.map((item) => ({
      ...item,
      resultPnlExact: "-999999",
      resultPnl: -999999,
      followedPlan: !item.followedPlan,
      note: "Changed authored trade reflection",
    }));
    const dailyJournal = source.dailyJournal.map((entry) => ({
      ...entry,
      title: "Changed title",
      note: "Changed note",
      emotion: "Changed emotion",
      processScorePct: 1,
      tags: ["changed"],
      recordedAtUs: "9999999",
    }));
    expect(buildEvidenceLinkedWeeklyReviewReport({
      ...source,
      calendar,
      trades,
      dailyJournal,
    })).toEqual(baseline);
  });

  it("fails closed on calendar order and incoherent daily heads", () => {
    const source = datedWorkspace(
      2,
      [reflection("2026-01-02", "completed")],
    );
    expect(() => buildEvidenceLinkedWeeklyReviewReport({
      ...source,
      calendar: [...source.calendar].reverse(),
    })).toThrow(/strictly ascending/u);
    expect(() => buildEvidenceLinkedWeeklyReviewReport({
      ...source,
      dailyJournal: [
        reflection("2026-01-02", "completed", "one"),
        reflection("2026-01-02", "draft", "two"),
      ],
    })).toThrow(/more than once/u);
    expect(() => buildEvidenceLinkedWeeklyReviewReport({
      ...source,
      dailyJournal: [{
        ...reflection("2026-01-02", "completed"),
        revision: "A".repeat(64),
      }],
    })).toThrow(/lowercase SHA-256/u);
    expect(() => buildEvidenceLinkedWeeklyReviewReport({
      ...source,
      dailyJournal: [{
        ...reflection("2026-01-02", "draft"),
        completedAtUs: "1000000",
      }],
    })).toThrow(/incoherent completion/u);
    expect(() => buildEvidenceLinkedWeeklyReviewReport({
      ...source,
      dailyJournal: [{
        ...reflection("2026-01-02", "completed"),
        entryVersionId: " daily ",
      }],
    })).toThrow(/stable current head identity/u);
    expect(() => buildEvidenceLinkedWeeklyReviewReport({
      ...source,
      dailyJournal: [
        reflection("2026-01-01", "completed", "shared"),
        reflection("2026-01-02", "draft", "shared"),
      ],
    })).toThrow(/unique across dates/u);
  });
});
