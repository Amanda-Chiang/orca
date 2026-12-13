/**
 * A display number for an objective's mastery (Figma: 04a/04b quiz feedback "60% → 52% mastered",
 * the Concept Atlas panel "60% mastered"). It is read off the derived state, never stored, and it
 * is not what the mastery rule decides on (`objective-state.ts` does that): before mastery it shows
 * progress toward the credit bar; from mastery on it shows FSRS's predicted recall. Fading (a check
 * due, or one just missed) stays under the mastery line: right after any answer, a wrong one too,
 * FSRS's recall is back near 100%, so a miss would otherwise read as a rise (99% → 100%). Pure.
 */
import { MASTERY_RULES } from "./objective-state.ts";
import type { ObjectiveState } from "./types.ts";

/** The most a fading objective shows (the same ceiling as learning). */
const FADING_CAP = 0.8;

/** 0–100; null when the adaptive rules have no judged progress yet (shown as "—", never as 0%). */
export function masteryPercent(state: ObjectiveState | undefined): number | null {
  if (state?.learningProgress !== undefined) return state.learningProgress;
  if (!state || state.status === "unseen") return 0;
  if (state.status === "mastered" || state.status === "retired") {
    return state.recall === null ? 100 : Math.round(Math.max(0, Math.min(1, state.recall)) * 100);
  }
  if (state.status === "fading") {
    // Needs its check: at most the learning cap, and lower when recall has dropped further.
    return Math.round(Math.max(0, Math.min(FADING_CAP, state.recall ?? FADING_CAP)) * 100);
  }
  // Learning (or mixed up): the share of the credit bar reached, capped under the mastery line.
  const progress = Math.max(0, Math.min(1, state.credit / MASTERY_RULES.requiredCredit));
  const cap = state.status === "mixed-up" ? 40 : 80;
  return Math.round(progress * cap);
}

/** "60%", or "—" when progress isn't judged yet. */
export function percentText(p: number | null): string {
  return p === null ? "—" : `${p}%`;
}

/** Confirmed under the adaptive rules: every required part shown unaided (rule, grader, chat or the student's mark). */
export function isConfirmed(state: ObjectiveState | undefined): boolean {
  return state?.learningProgress === 100 && state.confirmationPending === false && state.assessmentPending === false && (state.status === "mastered" || state.status === "verified" || state.status === "retired");
}

/** What the percent alone doesn't say: 100% isn't mastery until an unaided demonstration confirms it, and a dropped assessment is pending. */
export function progressNote(state: ObjectiveState | undefined): "Confirmation needed" | "Assessment pending" | null {
  if (state?.assessmentPending) return "Assessment pending";
  if (state?.confirmationPending && state.learningProgress === 100) return "Confirmation needed";
  return null;
}

/** "back in review tomorrow" / "in 3 days", from the next spaced check; a weak point not mastered, or due now, waits for the next quick review (never the same day); unflagged objectives aren't scheduled. */
export function reviewPhrase(state: ObjectiveState | undefined, now: Date, dayKey: (iso: string) => string): string {
  // Weak points first: only objectives in rotation are scheduled.
  if (!state || state.status === "unseen") return "not flagged, so Orca won't schedule it";
  if (state.status === "verified") return "answered right, so Orca won't schedule it";
  if (state.status === "check-due") return "comes up once in your next quick review";
  if (state.status === "mixed-up") return "comes back in your next quick review to untangle it";
  if (!state.dueAt || state.status !== "mastered") return "comes back in your next quick review";
  const today = dayKey(now.toISOString());
  const due = dayKey(state.dueAt);
  if (due <= today) return "comes back in your next quick review";
  const days = Math.round((new Date(due).getTime() - new Date(today).getTime()) / 86_400_000);
  if (days === 1) return "back in review tomorrow";
  return `back in review in ${days} days`;
}
