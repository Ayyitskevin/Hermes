import type { JournalWorkspaceSnapshot } from "../core/types";
import { buildDailyReflectionRhythm } from "./daily-reflection-rhythm";
import {
  resolveDailyReflectionRhythmContinuation,
  type DailyReflectionRhythmContinuation,
} from "./daily-reflection-rhythm-continuation";
import { validateDailyJournalIsoDate } from "./prepare-daily-journal";
import {
  buildReviewClearPlanCheckContinuation,
  type ReviewClearPlanCheckContinuation,
} from "./review-clear-plan-check-continuation";

export type SessionCloseoutOrigin = "dashboard" | "journal";

export type SessionCloseoutContinuation =
  | {
    readonly kind: "reflection";
    readonly origin: SessionCloseoutOrigin;
    readonly completedTradeCount: number;
    readonly reflection: Readonly<DailyReflectionRhythmContinuation>;
  }
  | {
    readonly kind: "plan-check";
    readonly origin: SessionCloseoutOrigin;
    readonly completedTradeCount: number;
    readonly latestSessionIsoDate: string;
    readonly planCheck: Readonly<ReviewClearPlanCheckContinuation>;
  };

/**
 * Derives one explicit closeout step after the local review queue clears.
 *
 * Only a nonfuture row in the bounded Daily Reflection Rhythm is actionable.
 * Missing and draft rows retain their exact reflection identity; a completed
 * row exposes the existing Plan Check continuation without changing reports.
 */
export function buildSessionCloseoutContinuation(
  snapshot: JournalWorkspaceSnapshot,
  origin: SessionCloseoutOrigin,
  maximumIsoDate: string,
): Readonly<SessionCloseoutContinuation> | null {
  const planCheck = buildReviewClearPlanCheckContinuation(snapshot, origin);
  if (planCheck === null) return null;

  const maximumDate = validateDailyJournalIsoDate(maximumIsoDate);
  const rhythm = buildDailyReflectionRhythm(snapshot);
  let latestNonfutureSession = null;
  for (let index = rhythm.recentSessions.length - 1; index >= 0; index -= 1) {
    const session = rhythm.recentSessions[index];
    if (session !== undefined && session.isoDate <= maximumDate) {
      latestNonfutureSession = session;
      break;
    }
  }
  if (latestNonfutureSession === null) return null;

  if (latestNonfutureSession.status === "completed") {
    return Object.freeze({
      kind: "plan-check",
      origin,
      completedTradeCount: planCheck.completedTradeCount,
      latestSessionIsoDate: latestNonfutureSession.isoDate,
      planCheck,
    });
  }

  const reflection = resolveDailyReflectionRhythmContinuation(
    snapshot,
    latestNonfutureSession.isoDate,
    maximumDate,
  );
  return Object.freeze({
    kind: "reflection",
    origin,
    completedTradeCount: planCheck.completedTradeCount,
    reflection,
  });
}
