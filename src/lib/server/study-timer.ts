/**
 * The study timer's server side (owner, 2026-11-22), shared by POST /api/study-timer and the
 * connector's `study_timer` (v0.8): start one (refused while one runs), stop the running one and
 * record its time (a timer under a minute is dropped: nothing to count), or discard it unrecorded.
 * Only these write `study_timers`.
 */
import { type RateVerdict, rateLimit } from "@/lib/server/rate-limit";
import { ownsCourse } from "@/lib/server/student";
import { timerEnd, type StudyTimer } from "@/lib/study-timer";
import type { OrcaSupabase } from "@/lib/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = "id, course_id, exam_id, started_at, ended_at";

const timerOf = (r: { id: string; course_id: string; exam_id: string | null; started_at: string; ended_at: string | null }): StudyTimer => ({
  id: r.id,
  courseId: r.course_id,
  examId: r.exam_id,
  startedAt: r.started_at,
  endedAt: r.ended_at,
});

export type TimerAction = "start" | "stop" | "discard";

export type TimerOutcome =
  | { ok: true; running: StudyTimer | null; recorded?: StudyTimer; /** Stopped under a minute, or discarded: deleted unrecorded. */ dropped?: StudyTimer }
  | { ok: false; status: 400 | 409; reason: "already-running" | "no-course" | "bad-exam" | "no-exam"; error: string; running?: StudyTimer }
  | { ok: false; status: 429; reason: "rate-limited"; verdict: Extract<RateVerdict, { ok: false }> };

/** The running timer, if any. */
export async function runningTimer(db: OrcaSupabase, ownerId: string): Promise<StudyTimer | null> {
  const { data, error } = await db.from("study_timers").select(COLUMNS).eq("owner_id", ownerId).is("ended_at", null).maybeSingle();
  if (error) throw new Error(`Couldn't read the timer: ${error.message}`);
  return data ? timerOf(data) : null;
}

export async function timerAction(db: OrcaSupabase, ownerId: string, action: TimerAction, target: { courseId?: unknown; examId?: unknown }, now: Date): Promise<TimerOutcome> {
  const verdict = await rateLimit(db, ownerId, "timer");
  if (!verdict.ok) return { ok: false, status: 429, reason: "rate-limited", verdict };
  const running = await runningTimer(db, ownerId);

  if (action === "start") {
    if (running) return { ok: false, status: 409, reason: "already-running", error: "A study session is already running. Stop it first.", running };
    const courseId = typeof target.courseId === "string" ? target.courseId : "";
    if (!UUID.test(courseId) || !(await ownsCourse(db, ownerId, courseId))) return { ok: false, status: 400, reason: "no-course", error: "Pick one of your courses." };
    const examId = target.examId === undefined || target.examId === null ? null : String(target.examId);
    if (examId !== null) {
      if (!UUID.test(examId)) return { ok: false, status: 400, reason: "bad-exam", error: "examId is an exam id." };
      const { data: exam, error } = await db.from("exams").select("id").eq("owner_id", ownerId).eq("course_id", courseId).eq("id", examId).maybeSingle();
      if (error) throw new Error(`Couldn't read the exam: ${error.message}`);
      if (!exam) return { ok: false, status: 400, reason: "no-exam", error: "That exam isn't in this course." };
    }
    const { data, error } = await db.from("study_timers").insert({ owner_id: ownerId, course_id: courseId, exam_id: examId }).select(COLUMNS).single();
    // Two starts at once: the one-running index refuses the second.
    if (error?.code === "23505") return { ok: false, status: 409, reason: "already-running", error: "A study session is already running. Stop it first." };
    if (error) throw new Error(`Couldn't start the timer: ${error.message}`);
    return { ok: true, running: timerOf(data) };
  }

  if (!running) return { ok: true, running: null };
  const end = timerEnd(running.startedAt, now);
  if (action === "discard" || end.getTime() - Date.parse(running.startedAt) < 60_000) {
    const { error } = await db.from("study_timers").delete().eq("owner_id", ownerId).eq("id", running.id);
    if (error) throw new Error(`Couldn't drop the timer: ${error.message}`);
    return { ok: true, running: null, dropped: running };
  }
  const { data, error } = await db.from("study_timers").update({ ended_at: end.toISOString() }).eq("owner_id", ownerId).eq("id", running.id).select(COLUMNS).single();
  if (error) throw new Error(`Couldn't stop the timer: ${error.message}`);
  return { ok: true, running: null, recorded: timerOf(data) };
}
