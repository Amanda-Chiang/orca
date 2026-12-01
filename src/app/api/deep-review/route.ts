import { z } from "zod";
import { startDeepReviewJob } from "@/lib/server/jobs/start";
import { deepQuestionCount } from "@/lib/deep-review";
import { forStudent, reply } from "@/lib/server/student";

/**
 * POST { courseId, minutes, objectiveIds } → persist and start a deep-review job. Its targets and
 * duration live on the run, so a reload or navigation can't discard the generation. The browser
 * follows the run by id and opens its saved questions when it finishes.
 */
export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ courseId: z.uuid(), minutes: z.number().int().min(1), objectiveIds: z.array(z.uuid()).min(1) });

export async function POST(request: Request) {
  return forStudent(request, { event: "dive.start", route: "/api/deep-review" }, async (student, db, log) => {
    const parsed = Body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      log.set({ reason: "invalid", fields: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "body")))] });
      return reply(400, { error: "Send the course, the length and the objectives to cover." });
    }
    log.set({ courseId: parsed.data.courseId });
    // No per-hour limit on dives (owner, 2026-10-06); the daily budgets still hold each job.
    const out = await log.step("start", () => startDeepReviewJob(db, student.id, parsed.data));
    if (out.state === "no-model") {
      log.set({ reason: "no-model" });
      return reply(503, { error: "No AI is connected, so Orca can't prepare your dive in." });
    }
    if (out.state === "no-course") {
      log.set({ reason: "no-course" });
      return reply(404, { error: "No such course." });
    }
    log.set({ state: out.state, runId: out.runId });
    if (out.state !== "running") {
      // The request doesn't name a topic: a dive over one topic's objectives (a topic's play button) is a topic dive.
      const { data: rows, error } = await db.from("objectives").select("topic_id").eq("owner_id", student.id).eq("course_id", parsed.data.courseId).in("id", parsed.data.objectiveIds);
      if (error) throw new Error(`Couldn't read the dive's objectives: ${error.message}`);
      log.milestone("dive.start", { scope: new Set(rows.map((r) => r.topic_id)).size === 1 ? "topic" : "course", questionsAsked: deepQuestionCount(parsed.data.minutes) });
    }
    return reply(out.state === "started" ? 202 : 200, out);
  });
}
