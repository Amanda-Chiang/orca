/**
 * App prose answers move learning progress through the grader's own judgment of the objective (owner,
 * 2026-12-13): the call that grades the answer also assesses the whole objective, so there is no
 * second model call. The judgment never travels through the browser: gradeAnswer keeps it in
 * `grade_assessments` (service role only) under a grade id bound to the student, the question, the
 * answer's text, its help and the grade's outcome, and POST /api/evidence takes only that id. Once the
 * answer is recorded, the judgment becomes an assessment through recordAssessment, the recorder the
 * connector shares. Anything that doesn't fit is dropped: the answer and its grade stay saved and the
 * objective shows its assessment pending, with nothing made up.
 */
import { createHash } from "node:crypto";
import { ASSESSMENT_GUIDE_VERSION, validateAssessment } from "@/lib/mastery/assessment";
import type { AnswerEvent, AssessmentPayload, ObjectiveRubric } from "@/lib/mastery/types";
import { type GradeOutcome, type ObjectiveJudgment, cleanAnswer } from "@/lib/grading";
import { type AssessmentAccepted, type AssessmentFailureCode, canonicalAssessment, recordAssessment } from "@/lib/server/assessment";
import type { Json } from "@/lib/supabase/database.types";
import type { OrcaSupabase } from "@/lib/supabase/server";
import { logLine } from "@/lib/server/log";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** Unused grade ids (a tab closed before the answer saved) are cleared after this long. */
const KEEP_MS = 24 * 3600_000;

/** What Orca keeps of the grader's judgment: the rubric it will record and the grader's verdicts. */
interface StoredJudgment {
  /** The question as it was graded, quoted as the evidence's prompt. */
  prompt: string;
  rubric: ObjectiveRubric;
  judgments: ObjectiveJudgment["judgments"];
  targetProgress: number | null;
  gaps: string[];
  rationale: string;
  confirmed: boolean;
}

/** Why a grader's judgment was dropped, as the log's `reason`. */
export type DropReason = "assessment-missing" | "assessment-context" | "assessment-invalid" | "assessment-save-failed" | "assessment-not-found" | "assessment-mismatch" | "assessment-stale" | "no-new-evidence" | "assessment-unavailable";

/**
 * The payload recorded for one graded app answer. The answer is the only evidence (`answer`, linked
 * to its saved event); a demonstrated or partial judgment cites it, the others cite nothing.
 */
export function appAssessment(j: StoredJudgment, a: { gradeId: string; revision: number; eventId: string; quote: string; help: "none" | "hint"; model: string }): { ok: true; assessment: AssessmentPayload } | { ok: false; error: string } {
  return validateAssessment({
    idempotencyKey: `orca-app:${a.gradeId}`,
    expectedRevision: a.revision,
    targetProgress: j.targetProgress,
    rubric: j.rubric,
    judgments: j.judgments.map((x) => ({ criterionId: x.criterionId, verdict: x.verdict, evidenceIds: x.verdict === "unknown" ? [] : ["answer"], explanation: x.explanation })),
    evidence: [{ id: "answer", eventId: a.eventId, prompt: j.prompt, quote: a.quote, help: a.help, basis: "rubric" }],
    gaps: j.gaps,
    rationale: j.rationale,
    confirmed: j.confirmed,
    guideVersion: ASSESSMENT_GUIDE_VERSION,
    provenance: { client: "orca-app", model: a.model },
  }, true);
}

/**
 * The grader's judgment checked before it is kept: verdicts by id against the stored rubric (a new
 * rubric, written when none is stored, gets a version from its criteria), a confirmation only on a correct, unaided answer, and
 * the whole payload valid as it will be recorded. Pure.
 */
export function judgmentToKeep(
  part: ObjectiveJudgment,
  a: { objective: string; stored: ObjectiveRubric | null; outcome: GradeOutcome; help: "none" | "hint"; prompt: string; quote: string; model: string },
): { ok: true; judgment: StoredJudgment } | { ok: false; reason: DropReason } {
  // A stored rubric is Orca's, never copied back by the model: its verdicts are matched to it by id.
  let rubric: ObjectiveRubric;
  if (a.stored) rubric = a.stored;
  else {
    if (!part.criteria?.length) return { ok: false, reason: "assessment-invalid" };
    const criteria = part.criteria.map((c) => ({ id: c.id, description: c.description, required: c.required }));
    rubric = { version: `orca-app-${sha256(canonicalAssessment(criteria)).slice(0, 16)}`, objective: a.objective, criteria };
  }
  const judgment: StoredJudgment = { prompt: a.prompt, rubric, judgments: part.judgments, targetProgress: part.targetProgress, gaps: part.gaps, rationale: part.rationale, confirmed: part.confirmed };
  // A confirmation from a hinted or not fully right answer contradicts the grade itself.
  if (judgment.confirmed && (a.outcome !== "correct" || a.help !== "none")) return { ok: false, reason: "assessment-invalid" };
  const trial = appAssessment(judgment, { gradeId: "check", revision: 0, eventId: "check", quote: a.quote, help: a.help, model: a.model });
  return trial.ok ? { ok: true, judgment } : { ok: false, reason: "assessment-invalid" };
}

/** Keep a checked judgment for the answer it graded; returns the grade id the browser sends back with that answer. */
export async function keepJudgment(db: OrcaSupabase, row: { ownerId: string; courseId: string; objectiveId: string; questionId: string; response: string; help: "none" | "hint"; outcome: GradeOutcome; revision: number; model: string; judgment: StoredJudgment }): Promise<string> {
  const id = crypto.randomUUID();
  const [old, put] = await Promise.all([
    db.from("grade_assessments").delete().eq("owner_id", row.ownerId).lt("created_at", new Date(Date.now() - KEEP_MS).toISOString()),
    db.from("grade_assessments").insert({ id, owner_id: row.ownerId, course_id: row.courseId, objective_id: row.objectiveId, question_id: row.questionId, response_hash: sha256(cleanAnswer(row.response)), help: row.help, outcome: row.outcome, revision: row.revision, model: row.model, judgment: row.judgment as unknown as NonNullable<Json> }),
  ]);
  if (put.error) throw new Error(`Couldn't keep the grader's assessment (${put.error.code})`);
  // The clean-up is housekeeping: its failure costs nothing this answer needs.
  if (old.error) logLine("warn", "grade.assessment-cleanup", { source: "api", studentId: row.ownerId, reason: "cleanup-failed", code: old.error.code });
  return id;
}

const FROM_RECORDER: Record<AssessmentFailureCode, DropReason> = {
  "invalid-input": "assessment-invalid",
  "idempotency-conflict": "assessment-invalid",
  "not-found": "assessment-not-found",
  "stale-revision": "assessment-stale",
  "no-new-evidence": "no-new-evidence",
  unavailable: "assessment-unavailable",
};

/**
 * After the answer is recorded: take its grade id's judgment (once: the row is deleted as it's read),
 * check it belongs to this very answer and nothing else reached the objective since it was graded,
 * and record it. `recorded` is the answer's snapshot write (its objective and new version).
 */
export async function assessGradedAnswer(db: OrcaSupabase, ownerId: string, answer: AnswerEvent, gradeId: string, recorded: { objectiveId: string | null; version: number }): Promise<{ recorded: true; accepted: AssessmentAccepted } | { recorded: false; reason: DropReason }> {
  const { data: row, error } = await db.from("grade_assessments").delete().eq("owner_id", ownerId).eq("id", gradeId).select().maybeSingle();
  if (error) throw new Error(`Couldn't read the grader's assessment (${error.code})`);
  if (!row) return { recorded: false, reason: "assessment-not-found" };
  const help = answer.help === "hint" ? "hint" : "none";
  const sameAnswer = row.question_id === answer.questionId && row.course_id === answer.courseId && answer.response !== undefined && row.response_hash === sha256(cleanAnswer(answer.response)) && row.help === help && row.outcome === answer.outcome;
  if (!sameAnswer) return { recorded: false, reason: "assessment-mismatch" };
  // The answer must have landed on the graded objective, as the only evidence since the grade.
  if (recorded.objectiveId !== row.objective_id || recorded.version !== row.revision + 1) return { recorded: false, reason: "assessment-stale" };
  const payload = appAssessment(row.judgment as unknown as StoredJudgment, { gradeId, revision: recorded.version, eventId: answer.id, quote: answer.response!, help, model: row.model });
  if (!payload.ok) return { recorded: false, reason: "assessment-invalid" };
  const out = await recordAssessment(db, ownerId, answer.courseId, row.objective_id, payload.assessment, { source: answer.source, sessionId: answer.sessionId });
  return "error" in out ? { recorded: false, reason: FROM_RECORDER[out.code] } : { recorded: true, accepted: out };
}
