/**
 * Grading one prose answer on the server (Phase 4, Task 8). The question and its rubric come from
 * the student's own rows, by question id; the request brings only the id and the answer. Orca's
 * key only, as a `grade` call for this student, metered in `model_usage` (decision 10). Without a
 * key the answer is 503 and the quiz lets the student mark it themselves; a grading failure records
 * nothing (the browser only records evidence after a reply).
 *
 * Decision 13, wired in integration: the answer is screened before the call; a flagged answer is
 * logged as one `security_events` row (kind student_answer, with the screen's severity) and still
 * goes to the model as a data block. A student with `REPEAT_OFFENDER.flags` answers flagged by a
 * strong check in the last `REPEAT_OFFENDER.days` days has model grading turned off (403
 * `graded: "self"`) until the owner clears the events; `/api/llm/status` says so, and the quiz
 * self-marks. Weak hits (phrasing honest answers also use) are logged and never counted.
 * Only Orca's service-wide daily budget can hold grading (429); students have no usage quota.
 *
 * Cram mode (2026-11-10): the reply also names the kind of mistake (`errorType`, from the fixed
 * list, or null), kept to the list by `validateGrade`; the connector's check_answer returns it.
 */
import type { AnswerRubric } from "@/lib/data";
import { ASSESS_SYSTEM, GRADE_SYSTEM, GradeSchema, GradeWithAssessmentSchema, type GradeResult, type ObjectiveJudgment, RubricSchema, assessPrompt, cleanAnswer, gradePrompt, parseAssessedGradeLoose, parseGradeLoose, validateGrade } from "@/lib/grading";
import { LlmError, completeJson } from "@/lib/llm-server";
import { PipelineDeferred } from "@/lib/jobs/staged/types";
import { readAssessmentContext } from "@/lib/server/assessment";
import { type DropReason, judgmentToKeep, keepJudgment } from "@/lib/server/grade-assessment";
import { gradeConfig, meter, type ModelCtx } from "@/lib/server/model";
import { rateLimit } from "@/lib/server/rate-limit";
import { flaggedCount, recordSecurityEvents, summaryHit } from "@/lib/server/security";
import { checkBudget } from "@/lib/server/usage";
import { logEvent } from "@/lib/server/log";
import { screen } from "@/lib/untrusted/screen";
import type { OrcaSupabase } from "@/lib/supabase/server";

export interface GradeReply {
  status: number;
  /** `gradeId`: the app's answer carries it to POST /api/evidence, which records the kept assessment. */
  body: (GradeResult & { gradeId?: string }) | { error: string; graded?: "self"; retryAfterSeconds?: number };
  /** For the caller's log line (never sent): why it wasn't graded. */
  reason?: string;
  /** For the caller's log line: why the objective assessment asked for wasn't kept. */
  assessmentReason?: DropReason;
}

export const NO_MODEL_FOR_GRADING = "No AI is connected, so Orca can't grade this answer. Compare it with the key and mark it yourself.";
export const GRADING_OFF_MESSAGE = "Model grading is turned off for your account because several answers looked like instructions to the grader. Mark your answers yourself for now; Orca's owner can review the answers and turn grading back on.";

/** How many prose answers flagged by a strong check, in how many days, turn model grading off for a student (integration, 2026-10-06; for TO-DISCUSS). */
export const REPEAT_OFFENDER = { flags: 3, days: 7 } as const;

/** Whether this student's prose answers are graded by the model ("model") or self-marked ("self") right now. */
export async function gradingMode(db: OrcaSupabase, ownerId: string, now = new Date()): Promise<"model" | "self"> {
  if (!gradeConfig()) return "self";
  return (await strongFlags(db, ownerId, now)) >= REPEAT_OFFENDER.flags ? "self" : "model";
}

/** The student's prose answers flagged by a strong check within the repeat-offender window. */
function strongFlags(db: OrcaSupabase, ownerId: string, now = new Date()): Promise<number> {
  return flaggedCount(db, ownerId, "student_answer", new Date(now.getTime() - REPEAT_OFFENDER.days * 86_400_000));
}

/** Where a grading's log rows come from: the app's /api/grade, or the connector's check_answer. */
export type GradeCaller = "api" | "connector";

/**
 * `requestId`: the request's x-request-id, so a failure's row joins the route's line. `assess`: the
 * app's first answer to a question (not a practice retry, not the connector) also asks the grader to
 * assess the whole objective, in the same call; `help` is whether a hint was opened first.
 */
export async function gradeAnswer(db: OrcaSupabase, ownerId: string, questionId: string, response: string, caller: GradeCaller = "api", requestId: string | null = null, assess: { help: "none" | "hint" } | null = null): Promise<GradeReply> {
  const answer = cleanAnswer(response);
  if (!answer) return { status: 400, body: { error: "Type an answer first." }, reason: "empty-answer" };
  const config = gradeConfig();
  if (!config) return { status: 503, body: { error: NO_MODEL_FOR_GRADING, graded: "self" }, reason: "no-model" };
  const where = caller === "api" ? ({ source: "api", route: "/api/grade", method: "POST" } as const) : ({ source: "connector" } as const);
  // The checks don't depend on each other, so they run together (each is a round trip to the
  // database); their answers are applied in order: the question, the rate limit, the budgets
  // (decision 10), then whether this student's grading is off (decision 13).
  const [{ data: q, error }, rate, budget, flags] = await Promise.all([
    db.from("questions").select("id, kind, prompt, rubric, exact, course_id, objective_id").eq("owner_id", ownerId).eq("id", questionId).maybeSingle(),
    rateLimit(db, ownerId, "grade"),
    checkBudget(db, ownerId, 0),
    strongFlags(db, ownerId),
  ]);
  if (error) throw new Error(`Couldn't read the question: ${error.message}`);
  if (!q) return { status: 404, body: { error: "No such question." }, reason: "no-question" };
  if (q.kind !== "Short answer" || q.exact?.length || !q.rubric) {
    return { status: 400, body: { error: "This question isn't graded by a model: its answer is checked in the quiz itself." }, reason: "not-model-graded" };
  }
  const rubric = RubricSchema.safeParse(q.rubric);
  if (!rubric.success) return { status: 422, body: { error: "This question's rubric can't be read, so Orca can't grade it. Mark it yourself." }, reason: "bad-rubric" };
  if (!rate.ok) return { status: 429, body: { error: rate.message, retryAfterSeconds: rate.retryAfterSeconds }, reason: "rate-limited" };
  if (!budget.ok) return { status: 429, body: { error: `${budget.message} Mark this answer yourself for now.` }, reason: "budget" };
  if (flags >= REPEAT_OFFENDER.flags) return { status: 403, body: { error: GRADING_OFF_MESSAGE, graded: "self" }, reason: "grading-off" };

  // Decision 13: screen the answer and log a hit.
  const suspected = screen(answer);
  const flagged = summaryHit(suspected.hits);
  if (flagged) await recordSecurityEvents(db, ownerId, "student_answer", [flagged], { questionId });
  // This answer is the one that turns model grading off (from the next answer on): logged once, as it happens.
  if (flagged?.severity === "strong" && flags + 1 === REPEAT_OFFENDER.flags) {
    logEvent("warn", "grade.lockout", { ...where, userId: ownerId, ids: { questionId }, reason: "repeat-flags", data: { flaggedAnswers: REPEAT_OFFENDER.flags } });
  }

  // The objective as it stands, for the assessment part (its stored rubric, progress and revision).
  // Without it the answer is still graded; the assessment is left out.
  const context = assess ? await readAssessmentContext(db, ownerId, q.course_id, q.objective_id, undefined, questionId) : null;
  const objective = context && !("error" in context) ? context : null;

  // One ctx for the call and its meter, so the attempt id and usage time reach model_usage.
  const ctx: ModelCtx = { ownerId, kind: "grade" };
  try {
    const opts = { effort: "low" as const, maxTokens: objective ? 3000 : 1024, ctx, onUsage: meter(ctx, db, config.model) };
    const prompt = gradePrompt(q.prompt, rubric.data as AnswerRubric, answer);
    if (!objective) {
      const result = await completeJson(config, GRADE_SYSTEM, prompt, GradeSchema, parseGradeLoose, opts);
      return { status: 200, body: validateGrade(result, rubric.data as AnswerRubric), ...(assess ? { assessmentReason: "assessment-context" as const } : {}) };
    }
    const { assessment: part, ...result } = await completeJson(config, GRADE_SYSTEM + ASSESS_SYSTEM, prompt + assessPrompt({ objective: objective.name, rubric: objective.state.rubric ?? null, progress: objective.state.learningProgress ?? null, help: assess!.help }), GradeWithAssessmentSchema, parseAssessedGradeLoose, opts);
    const grade = validateGrade(result, rubric.data as AnswerRubric);
    const kept = await keptGrade(db, { ownerId, courseId: q.course_id, objectiveId: objective.objectiveId, questionId, response: answer, help: assess!.help, revision: objective.revision, model: config.model, objective: objective.name, stored: objective.state.rubric ?? null, prompt: q.prompt }, grade, part);
    return { status: 200, body: { ...grade, ...("gradeId" in kept ? { gradeId: kept.gradeId } : {}) }, ...("reason" in kept ? { assessmentReason: kept.reason } : {}) };
  } catch (e) {
    if (e instanceof LlmError) {
      // The quiz (or Claude) self-marks this answer instead.
      logEvent("error", "grade.fail", { ...where, requestId, userId: ownerId, ids: { questionId }, provider: config.provider === "anthropic" ? "anthropic" : "openai", reason: "model-error", error: e, data: { model: config.model } });
      return { status: e.status >= 500 ? 502 : e.status, body: { error: e.message }, reason: "model-error" };
    }
    // The staged pipeline's model allowance (provider slots or a budget) is full right now.
    if (e instanceof PipelineDeferred) return { status: 429, body: { error: `${e.message} Mark this answer yourself for now.`, retryAfterSeconds: 30 }, reason: `deferred-${e.reason}` };
    throw e;
  }
}

/** Check and keep the grader's objective judgment; a failure here costs only the assessment, never the grade. */
async function keptGrade(db: OrcaSupabase, a: { ownerId: string; courseId: string; objectiveId: string; questionId: string; response: string; help: "none" | "hint"; revision: number; model: string; objective: string; stored: Parameters<typeof judgmentToKeep>[1]["stored"]; prompt: string }, grade: GradeResult, part: ObjectiveJudgment | null): Promise<{ gradeId: string } | { reason: DropReason }> {
  if (!part) return { reason: "assessment-missing" };
  const checked = judgmentToKeep(part, { objective: a.objective, stored: a.stored, outcome: grade.outcome, help: a.help, prompt: a.prompt, quote: a.response, model: a.model });
  if (!checked.ok) return { reason: checked.reason };
  try {
    return { gradeId: await keepJudgment(db, { ...a, outcome: grade.outcome, judgment: checked.judgment }) };
  } catch (e) {
    logEvent("error", "grade.assessment-dropped", { source: "api", userId: a.ownerId, courseId: a.courseId, ids: { questionId: a.questionId, objectiveId: a.objectiveId }, reason: "assessment-save-failed", error: e, data: {} });
    return { reason: "assessment-save-failed" };
  }
}
