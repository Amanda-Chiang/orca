import { tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";
import { timerAction } from "@/lib/server/study-timer";

/**
 * The study timer (owner, 2026-11-22). POST { action: "start", courseId, examId? } starts one (409 when
 * one is already running); { action: "stop" } stops the running one and records its time (a timer
 * under a minute is dropped: nothing to count); { action: "discard" } drops the running one unrecorded.
 * Answers { running: StudyTimer | null, recorded?: StudyTimer }. The work is `timerAction`
 * (src/lib/server/study-timer.ts), shared with the connector's study_timer.
 */
export const runtime = "nodejs";

export async function POST(request: Request) {
  return forStudent(request, { event: "study-timer.record", route: "/api/study-timer" }, async (student, db, log) => {
    const body = (await request.json().catch(() => null)) as { action?: unknown; courseId?: unknown; examId?: unknown } | null;
    const action = body?.action;
    if (action !== "start" && action !== "stop" && action !== "discard") {
      log.set({ reason: "bad-action" });
      return reply(400, { error: 'action is "start", "stop" or "discard".' });
    }
    const out = await timerAction(db, student.id, action, { courseId: body?.courseId, examId: body?.examId }, new Date());
    if (out.ok) return reply(200, { running: out.running, ...(out.recorded ? { recorded: out.recorded } : {}) });
    log.set({ reason: out.reason });
    if (out.status === 429) return tooManyRequests(out.verdict);
    return reply(out.status, { error: out.error, ...(out.running ? { running: out.running } : {}) });
  });
}
