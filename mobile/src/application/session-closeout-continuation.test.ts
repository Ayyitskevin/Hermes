import { describe, expect, it } from "vitest";

import type {
  CalendarSession,
  DailyJournalPreview,
  JournalWorkspaceSnapshot,
  TradePreview,
} from "../core/types";
import { DEMO_WORKSPACE } from "../data/demo";
import { buildSessionCloseoutContinuation } from "./session-closeout-continuation";

function localWorkspace(
  overrides: Partial<JournalWorkspaceSnapshot> = {},
): JournalWorkspaceSnapshot {
  return {
    ...DEMO_WORKSPACE,
    provenance: "local",
    provenanceLabel: "ON-DEVICE JOURNAL",
    ...overrides,
  };
}

function draftEntry(): DailyJournalPreview {
  return {
    ...DEMO_WORKSPACE.dailyJournal[0]!,
    entryVersionId: "daily-2026-07-09-v2",
    version: 2,
    state: "draft",
    revision: "d".repeat(64),
    completedAtUs: null,
  };
}

function waitingWorkspace(): JournalWorkspaceSnapshot {
  const pending: TradePreview = {
    ...DEMO_WORKSPACE.trades[0]!,
    reviewStatus: "pending",
    reviewId: null,
    reviewVersion: null,
    reviewSessionDates: [],
  };
  return localWorkspace({
    trades: [pending, ...DEMO_WORKSPACE.trades.slice(1)],
    reviewProgress: {
      ...DEMO_WORKSPACE.reviewProgress,
      pendingTrades: 1,
      completedTrades: DEMO_WORKSPACE.reviewProgress.completedTrades - 1,
    },
  });
}

function eightSessions(): readonly CalendarSession[] {
  const base = DEMO_WORKSPACE.calendar[0]!;
  return Array.from({ length: 8 }, (_, index) => ({
    ...base,
    isoDate: `2026-07-${String(index + 1).padStart(2, "0")}`,
  }));
}

describe("session closeout continuation", () => {
  it("routes missing and exact draft heads to a frozen reflection continuation", () => {
    const missing = buildSessionCloseoutContinuation(localWorkspace({
      dailyJournal: [DEMO_WORKSPACE.dailyJournal[1]!],
    }), "dashboard", "2026-07-09");
    const draft = buildSessionCloseoutContinuation(localWorkspace({
      dailyJournal: [draftEntry(), DEMO_WORKSPACE.dailyJournal[1]!],
    }), "journal", "2026-07-09");

    expect(missing).toEqual({
      kind: "reflection",
      origin: "dashboard",
      completedTradeCount: DEMO_WORKSPACE.reviewProgress.completedTrades,
      reflection: {
        isoDate: "2026-07-09",
        status: "missing",
        entry: null,
      },
    });
    expect(draft).toMatchObject({
      kind: "reflection",
      origin: "journal",
      completedTradeCount: DEMO_WORKSPACE.reviewProgress.completedTrades,
      reflection: {
        isoDate: "2026-07-09",
        status: "draft",
        entry: {
          entryVersionId: "daily-2026-07-09-v2",
          version: 2,
          revision: "d".repeat(64),
          state: "draft",
        },
      },
    });
    expect(Object.isFrozen(missing)).toBe(true);
    expect(Object.isFrozen(missing?.kind === "reflection" && missing.reflection)).toBe(true);
    expect(Object.isFrozen(draft)).toBe(true);
    expect(Object.isFrozen(draft?.kind === "reflection" && draft.reflection)).toBe(true);
    expect(Object.isFrozen(
      draft?.kind === "reflection" && draft.reflection.entry,
    )).toBe(true);
  });

  it("routes completed Dashboard and Journal sessions to the frozen Plan Check continuation", () => {
    for (const origin of ["dashboard", "journal"] as const) {
      const continuation = buildSessionCloseoutContinuation(
        localWorkspace(),
        origin,
        "2026-07-09",
      );

      expect(continuation).toEqual({
        kind: "plan-check",
        origin,
        completedTradeCount: DEMO_WORKSPACE.reviewProgress.completedTrades,
        latestSessionIsoDate: "2026-07-09",
        planCheck: {
          origin,
          completedTradeCount: DEMO_WORKSPACE.reviewProgress.completedTrades,
          reportTargetId: "plan-check-title",
        },
      });
      expect(Object.isFrozen(continuation)).toBe(true);
      expect(Object.isFrozen(
        continuation?.kind === "plan-check" && continuation.planCheck,
      )).toBe(true);
    }
  });

  it("delegates waiting, nonlocal, and no-completed-trade eligibility to Review Queue", () => {
    expect(buildSessionCloseoutContinuation(
      waitingWorkspace(),
      "dashboard",
      "2026-07-09",
    )).toBeNull();
    expect(buildSessionCloseoutContinuation(
      DEMO_WORKSPACE,
      "journal",
      "2026-07-09",
    )).toBeNull();
    expect(buildSessionCloseoutContinuation(localWorkspace({
      trades: [],
      reviewProgress: {
        pendingTrades: 0,
        draftTrades: 0,
        completedTrades: 0,
        streakSessions: 0,
        reviewedSessions: 0,
        tradingSessions: 0,
      },
    }), "dashboard", "2026-07-09")).toBeNull();
  });

  it("ignores future sessions and fails closed when no nonfuture row remains visible", () => {
    const futureSession: CalendarSession = {
      ...DEMO_WORKSPACE.calendar.at(-1)!,
      isoDate: "2026-07-10",
    };
    const withFuture = buildSessionCloseoutContinuation(localWorkspace({
      calendar: [...DEMO_WORKSPACE.calendar, futureSession],
    }), "dashboard", "2026-07-09");

    expect(withFuture?.kind).toBe("plan-check");
    expect(buildSessionCloseoutContinuation(localWorkspace({
      calendar: eightSessions(),
      dailyJournal: [],
    }), "journal", "2026-07-01")).toBeNull();
  });

  it("rejects invalid maximum dates and incoherent daily heads", () => {
    expect(() => buildSessionCloseoutContinuation(
      localWorkspace(),
      "dashboard",
      "2026-7-9",
    )).toThrow(/YYYY-MM-DD/u);
    expect(() => buildSessionCloseoutContinuation(localWorkspace({
      dailyJournal: [
        DEMO_WORKSPACE.dailyJournal[0]!,
        DEMO_WORKSPACE.dailyJournal[0]!,
      ],
    }), "journal", "2026-07-09")).toThrow(/more than one current head/u);
    expect(() => buildSessionCloseoutContinuation(localWorkspace({
      dailyJournal: [{
        ...draftEntry(),
        version: 0,
      }],
    }), "dashboard", "2026-07-09")).toThrow(/positive safe integer/u);
  });
});
