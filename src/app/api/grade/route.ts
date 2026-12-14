import { z } from "zod";
import { ANSWER_MAX_CHARS } from "@/lib/grading";
import { gradeAnswer } from "@/lib/server/grade";
import { logEvent } from "@/lib/server/log";
import { forStudent, reply } from "@/lib/server/student";

/**
 * POST { questionId, response, hint?, practice? } → GradeResult, for a signed-in student's own prose question, graded
 * with Orca's key against the rubric stored with the question (`src/lib/server/grade.ts`).
 * 401 signed out; 400 if the body carries a question, rubric or model of its own (the request
 * decides nothing about how it's graded), or isn't an id and an answer; 404 not the student's
 * question; 503 when the server has no model key (the quiz then lets the student self-mark); 429 past
 * the rate limit (retry-after) or a daily budget; 403 { graded: "self" } when model grading is turned
 * off for the student (repeat flagged answers). Integration (decision 13 and 10) lives in grade.ts.
 * A first answer (not `practice`, the second try) is also assessed against its whole objective in the
 * same call; the reply's `gradeId` then goes with the answer to POST /api/evidence, which records the
 * assessment Orca kept (src/lib/server/grade-assessment.ts). `hint`: a hint was opened first.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const Body = z.object({ questionId: z.uuid(), response: z.string().min(1).max(ANSWER_MAX_CHARS * 5), hint: z.boolean().optional(), practice: z.boolean().optional() }).strict();
const NOT_YOURS_TO_SEND = ["question", "rubric", "llm", "model", "apiKey", "provider"];

export async function POST(request: Request) {
  return forStudent(request, { event: "grade.answer", route: "/api/grade" }, async (student, db, log) => {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      log.set({ reason: "invalid-json" });
      return reply(400, { error: "Send the question id and your answer as JSON." });
    }
    if (raw && typeof raw === "object" && NOT_YOURS_TO_SEND.some((k) => k in raw)) {
      log.set({ reason: "not-yours" });
      return reply(400, { error: "The grader takes a question id and your answer only; the question, its rubric and the model come from Orca." });
    }
    const parsed = Body.safeParse(raw);
    if (!parsed.success) {
      log.set({ reason: "invalid" });
      return reply(400, { error: "Send { questionId, response }: a question id and an answer (hint and practice are optional flags)." });
    }
    log.set({ questionId: parsed.data.questionId });
    const { questionId, response, hint, practice } = parsed.data;
    const out = await log.step("grade", () => gradeAnswer(db, student.id, questionId, response, "api", request.headers.get("x-request-id"), practice ? null : { help: hint ? "hint" : "none" }));
    if (out.reason) log.set({ reason: out.reason });
    if (out.assessmentReason) {
      log.set({ assessment: out.assessmentReason });
      // A failed save already logged its error (keptGrade); the rest are dropped here.
      if (out.assessmentReason !== "assessment-save-failed") logEvent("warn", "grade.assessment-dropped", { source: "api", route: "/api/grade", method: "POST", requestId: request.headers.get("x-request-id"), userId: student.id, ids: { questionId }, reason: out.assessmentReason, data: {} });
    } else if ("gradeId" in out.body && out.body.gradeId) log.set({ assessment: "kept" });
    const retryAfter = "retryAfterSeconds" in out.body ? out.body.retryAfterSeconds : undefined;
    return retryAfter ? Response.json(out.body, { status: out.status, headers: { "cache-control": "no-store", "retry-after": String(retryAfter) } }) : reply(out.status, out.body);
  });
}
