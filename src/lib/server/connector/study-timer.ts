/**
 * The connector's `study_timer` (v0.8): the app's study timer (`timerAction`, shared with
 * POST /api/study-timer), with each timer's minutes for the chat to say.
 */
import type { TimerLine, TimerResult } from "@/lib/connector/mcp";
import { logEvent } from "@/lib/server/log";
import { runningTimer, timerAction } from "@/lib/server/study-timer";
import { TIMER_MAX_MINUTES, type StudyTimer } from "@/lib/study-timer";
import type { OrcaSupabase } from "@/lib/supabase/server";

/** A timer with its whole minutes: recorded, or so far (at most the cap). */
export function timerLine(t: StudyTimer, now: Date): TimerLine {
  const end = t.endedAt ? Date.parse(t.endedAt) : now.getTime();
  return { ...t, minutes: Math.min(TIMER_MAX_MINUTES, Math.max(0, Math.floor((end - Date.parse(t.startedAt)) / 60_000))) };
}

export async function studyTimer(db: OrcaSupabase, ownerId: string, action: "start" | "stop" | "discard" | "status", target: { courseId?: string; examId?: string }, now: Date): Promise<TimerResult | { error: string }> {
  if (action === "status") {
    const running = await runningTimer(db, ownerId);
    return { running: running ? timerLine(running, now) : null };
  }
  const logged = { source: "connector", provider: "connector", userId: ownerId, courseId: target.courseId ?? null } as const;
  const out = await timerAction(db, ownerId, action, target, now);
  if (!out.ok) {
    logEvent("warn", "study-timer.record", { ...logged, reason: out.reason, data: { action } });
    if (out.status === 429) return { error: out.verdict.message };
    return { error: out.running ? `${out.error} It has run ${timerLine(out.running, now).minutes} minutes (study_timer status).` : out.error };
  }
  logEvent("info", "study-timer.record", { ...logged, data: { action } });
  const stoppedShort = action === "stop" && !out.recorded;
  return {
    running: out.running ? timerLine(out.running, now) : null,
    ...(out.recorded ? { recorded: timerLine(out.recorded, now) } : {}),
    ...(stoppedShort ? { note: "Nothing was running, or it ran under a minute: nothing recorded." } : {}),
  };
}
