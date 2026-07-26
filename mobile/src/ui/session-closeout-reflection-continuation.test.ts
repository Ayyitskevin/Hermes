import { describe, expect, it } from "vitest";

import type { SessionCloseoutContinuation } from "../application/session-closeout-continuation";
import {
  sessionCloseoutReflectionAction,
  sessionCloseoutReflectionFailure,
} from "./session-closeout-reflection-continuation";

function missing(
  origin: "dashboard" | "journal" = "dashboard",
): SessionCloseoutContinuation {
  return Object.freeze({
    kind: "reflection",
    origin,
    completedTradeCount: 1,
    reflection: Object.freeze({
      isoDate: "2026-07-09",
      status: "missing",
      entry: null,
    }),
  });
}

function draft(): SessionCloseoutContinuation {
  return Object.freeze({
    kind: "reflection",
    origin: "journal",
    completedTradeCount: 3,
    reflection: Object.freeze({
      isoDate: "2026-07-09",
      status: "draft",
      entry: Object.freeze({
        entryVersionId: "daily-2026-07-09-v1",
        version: 1,
        revision: "d".repeat(64),
        state: "draft",
      }),
    }),
  });
}

describe("session closeout reflection continuation view", () => {
  it("renders an exact missing-session action without duplicating the write command", () => {
    const html = sessionCloseoutReflectionAction(missing());

    expect(html).toContain('data-session-closeout-reflection="dashboard"');
    expect(html).toContain('data-session-closeout-completed="1"');
    expect(html).toContain('data-session-closeout-date="2026-07-09"');
    expect(html).toContain('data-session-closeout-status="missing"');
    expect(html).toContain(
      'aria-label="Write latest session reflection for July 9, 2026 before Plan Check"',
    );
    expect(html).not.toContain("data-daily-entry-new");
    expect(html).not.toContain("data-route=");
    expect(html).not.toContain("data-session-closeout-entry-id");
  });

  it("binds a draft action to the exact immutable current head", () => {
    const html = sessionCloseoutReflectionAction(draft());

    expect(html).toContain('data-session-closeout-reflection="journal"');
    expect(html).toContain('data-session-closeout-status="draft"');
    expect(html).toContain('data-session-closeout-entry-id="daily-2026-07-09-v1"');
    expect(html).toContain('data-session-closeout-version="1"');
    expect(html).toContain(`data-session-closeout-revision="${"d".repeat(64)}"`);
    expect(html).toContain(
      'aria-label="Continue latest session reflection draft for July 9, 2026 before Plan Check"',
    );
  });

  it("renders one origin-qualified hidden failure target", () => {
    const html = sessionCloseoutReflectionFailure(missing("journal"));

    expect(html).toContain('data-session-closeout-reflection-error="journal"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("hidden");
  });

  it("rejects Plan Check, completed, and malformed draft evidence", () => {
    const exactDraft = draft();
    if (exactDraft.kind !== "reflection") {
      throw new Error("Expected a reflection continuation.");
    }
    expect(() => sessionCloseoutReflectionAction({
      kind: "plan-check",
      origin: "dashboard",
      completedTradeCount: 1,
      latestSessionIsoDate: "2026-07-09",
      planCheck: {
        origin: "dashboard",
        completedTradeCount: 1,
        reportTargetId: "plan-check-title",
      },
    })).toThrow(/invalid/u);
    expect(() => sessionCloseoutReflectionAction({
      ...missing(),
      reflection: { isoDate: "2026-07-09", status: "completed", entry: null },
    } as unknown as SessionCloseoutContinuation)).toThrow(/missing or draft/u);
    expect(() => sessionCloseoutReflectionAction({
      ...exactDraft,
      reflection: {
        ...exactDraft.reflection,
        entry: {
          entryVersionId: "daily-2026-07-09-v1",
          version: 0,
          revision: "d".repeat(64),
          state: "draft",
        },
      },
    } as SessionCloseoutContinuation)).toThrow(/positive safe integer/u);
  });
});
