/**
 * The connector's `study_timer` (v0.8): the app's study timer (`timerAction`, shared with
 * POST /api/study-timer), with each timer's minutes for the chat to say.
 */
import type { TimerResult } from "@/lib/connector/mcp";
import { logEvent } from "@/lib/server/log";
import { runningTimer, timerAction } from "@/lib/server/study-timer";
import { timerLine } from "@/lib/study-timer";
import type { OrcaSupabase } from "@/lib/supabase/server";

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
  logEvent("info", "study-timer.record", { ...logged, courseId: out.recorded?.courseId ?? out.running?.courseId ?? out.dropped?.courseId ?? null, data: { action } });
  const note = out.dropped && action === "stop" ? "It ran under a minute: nothing recorded." : !out.dropped && !out.recorded && action !== "start" ? "No timer was running." : undefined;
  return {
    running: out.running ? timerLine(out.running, now) : null,
    ...(out.recorded ? { recorded: timerLine(out.recorded, now) } : {}),
    ...(note ? { note } : {}),
  };
}
