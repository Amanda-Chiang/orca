import { after } from "next/server";
import { z } from "zod";
import { ANSWER_MAX_CHARS, ERROR_TYPES, GRADER_NOTE_MAX_CHARS } from "@/lib/grading";
import { BROWSER_FLAG_SOURCES } from "@/lib/mastery/flags";
import { NewerRulesError, type SnapshotStore, VersionConflictError, recordEvent } from "@/lib/mastery/snapshots";
import type { AnswerEvent, AssessmentEvent, EvidenceEvent } from "@/lib/mastery/types";
import { topUpAfterFlag } from "@/lib/server/flag-top-up";
import { assessGradedAnswer } from "@/lib/server/grade-assessment";
import { logEvent } from "@/lib/server/log";
import { RecordError, readCourseStructure, supabaseSnapshotStore } from "@/lib/server/snapshot-store";
import type { RequestLog } from "@/lib/server/log";
import { forStudent, reply } from "@/lib/server/student";
import type { OrcaSupabase } from "@/lib/supabase/server";

/**
 * POST → record one evidence event for the signed-in student and keep its objective's snapshot in
 * step (the only way evidence is written; plan decision 3).
 *
 * An answer: { kind: "answer", id, courseId, questionId, outcome, grader, source, sessionId,
 * response?, graderNote?, errorType?, help?, gradeId? } (graderNote, errorType and gradeId for rubric-graded
 * answers only; help "hint" when the student opened the question's hints first, which halves the credit).
 * gradeId is the one POST /api/grade returned: once the answer is recorded, the objective assessment the
 * grader made in that call (kept on the server, never sent by the browser) is recorded too; when it
 * can't be, the answer stands and the objective's assessment stays pending. The
 * browser grades choice and exact answers and sends the outcome (decision 13: an edited request can
 * only inflate the student's own record). Prose grading moves server-side in Task 8.
 * A struggle flag (kind "confusion"): { kind, id, courseId, objectiveId, flagSource, materialId?,
 * page?, note? }. This route accepts homework and manual flags; slide selections use
 * POST /api/evidence/slides. Markers and connector flags are written on the server.
 * A mark (kind "mark"): { kind, id, courseId, objectiveId }, the student marking a weak spot
 * mastered in the List view (owner, 2026-11-22; rules v5).
 * An un-flag (kind "unflag"): { kind, id, courseId, objectiveId }, the student taking a weak spot off
 * their list in the List view or Review (owner, 2026-12-13; rules v6).
 *
 * The server stamps the time (a browser's clock can't be trusted for spacing) and takes the topic,
 * objective and tier from the question or objective rows, not from the request.
 * 201 → { event, countsFor, snapshot, rebuilt, retried, assessment } (assessment: the recorded
 * assessment event, else null; snapshot is then the one after it).
 */
export const runtime = "nodejs";

const uuid = z.uuid();
const Answer = z.object({
  kind: z.literal("answer"),
  id: uuid,
  courseId: uuid,
  questionId: uuid,
  outcome: z.enum(["correct", "partial", "incorrect"]),
  grader: z.enum(["choice", "exact", "rubric", "self"]),
  source: z.enum(["quiz", "quick-review", "deep-review", "requiz"]),
  sessionId: z.string().min(1).max(200),
  // For the List view's History (owner, 2026-11-25): the student's own answer (a typed answer, or the
  // option picked), and for a rubric-graded answer what the grader said. Display only, never folded.
  response: z.string().trim().min(1).max(ANSWER_MAX_CHARS * 5).optional(),
  graderNote: z
    .object({
      feedback: z.string().max(GRADER_NOTE_MAX_CHARS).optional(),
      satisfied: z.array(z.string().max(GRADER_NOTE_MAX_CHARS)).max(50),
      misconception: z.string().max(GRADER_NOTE_MAX_CHARS).nullable(),
    })
    .strict()
    .optional(),
  errorType: z.enum(ERROR_TYPES).optional(),
  // The student opened one of the question's hints before answering (owner, 2026-12-01): half credit, as a
  // connector hint. Only lowers the student's own credit, so it needs no check against the question.
  help: z.literal("hint").optional(),
  // The grade this answer got from POST /api/grade: the server looks up the assessment it kept (an id, never the assessment).
  gradeId: uuid.optional(),
}).refine((b) => (b.graderNote === undefined && b.errorType === undefined && b.gradeId === undefined) || b.grader === "rubric", "Only a rubric-graded answer carries the grader's note.");
const Confusion = z
  .object({
    kind: z.literal("confusion"),
    id: uuid,
    courseId: uuid,
    objectiveId: uuid,
    // Server-written sources (handwritten markers, the connector) are refused here.
    flagSource: z.enum(BROWSER_FLAG_SOURCES).default("homework"),
    materialId: uuid.nullable().default(null),
    page: z.number().int().min(1).nullable().default(null),
    // Plan decision 10: reflection notes are capped at 2,000 characters.
    note: z.string().trim().min(1).max(2000).nullable().default(null),
  })
  .refine((b) => b.flagSource !== "homework" || (b.materialId !== null && b.note !== null), "A homework flag needs its upload and note.")
  .refine((b) => b.flagSource !== "manual" || (b.materialId === null && b.page === null), "A manual flag isn't about an upload.");
const Mark = z.object({ kind: z.literal("mark"), id: uuid, courseId: uuid, objectiveId: uuid });
const Unflag = z.object({ kind: z.literal("unflag"), id: uuid, courseId: uuid, objectiveId: uuid });
const Body = z.union([Answer, Confusion, Mark, Unflag]);

export async function POST(request: Request) {
  // One line per request (src/lib/server/log.ts), opened by forStudent: who, what, the outcome, a
  // reason for every refusal or failure, and where the time went. Never the student's words.
  return forStudent(request, { event: "evidence.record", route: "/api/evidence" }, (student, db, log) => record(request, student.id, db, log));
}

/** Every SnapshotStore call timed into the request's log line (`ms_view`, `ms_snapshot`, …). */
function timed(store: SnapshotStore, log: RequestLog): SnapshotStore {
  return {
    view: () => log.step("view", () => store.view()),
    snapshot: (id) => log.step("snapshot", () => store.snapshot(id)),
    snapshots: () => log.step("snapshots", () => store.snapshots()),
    log: () => log.step("log", () => store.log()),
    record: (event, write) => log.step("record", () => store.record(event, write)),
    save: (id, acc, version) => log.step("save", () => store.save(id, acc, version)),
  };
}

async function record(request: Request, studentId: string, db: OrcaSupabase, log: RequestLog): Promise<Response> {
  /** A refusal: the reply, with its reason code in the log line. */
  const refuse = (status: number, reason: string, body: Record<string, unknown>) => {
    log.set({ reason });
    return reply(status, body);
  };
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return refuse(400, "not-json", { error: "Send the event as JSON." });
  }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) {
    const issues = z.flattenError(parsed.error).fieldErrors;
    log.set({ fields: Object.keys(issues) });
    return refuse(400, "invalid", { error: "That isn't an evidence event.", issues });
  }
  const body = parsed.data;
  log.set({ kind: body.kind, courseId: body.courseId, eventId: body.id, ...(body.kind === "answer" ? { questionId: body.questionId, outcome: body.outcome, grader: body.grader, source: body.source } : { objectiveId: body.objectiveId }), ...(body.kind === "confusion" ? { flagSource: body.flagSource } : {}) });

  // One read of the course's structure answers ownership (null: not this student's, or deleted),
  // the question's objective and tier, and the objective's topic, and is recordEvent's first view.
  const [structure, material] = await log.step("structure", () =>
    Promise.all([
      readCourseStructure(db, studentId, body.courseId),
      body.kind === "confusion" && body.materialId !== null
        ? db.from("materials").select("id").eq("owner_id", studentId).eq("course_id", body.courseId).eq("id", body.materialId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]),
  );
  if (structure === null) return refuse(404, "no-course", { error: "No such course." });
  const objectiveRow = (id: string) => structure.rows.objectives.find((o) => o.id === id);

  const at = new Date().toISOString();
  let event: EvidenceEvent;
  if (body.kind === "answer") {
    const q = structure.rows.questions.find((x) => x.id === body.questionId);
    if (!q) return refuse(404, "no-question", { error: "No such question in this course." });
    // The question's topic is its objective's (the question row's own topic_id can be stale: 2026-10-26).
    const objective = objectiveRow(q.objective_id);
    if (!objective) throw new Error(`Question ${body.questionId} points at objective ${q.objective_id}, which isn't in the course`);
    event = {
      kind: "answer",
      policyVersion: 2,
      id: body.id,
      at,
      courseId: body.courseId,
      topicId: objective.topic_id,
      objectiveId: q.objective_id,
      questionId: body.questionId,
      // The questions table holds tier to the same values as the type.
      tier: q.tier as AnswerEvent["tier"],
      outcome: body.outcome,
      grader: body.grader,
      source: body.source,
      sessionId: body.sessionId,
      ...(body.response ? { response: body.response } : {}),
      ...(body.errorType ? { errorType: body.errorType } : {}),
      ...(body.graderNote ? { graderNote: body.graderNote } : {}),
      ...(body.help ? { help: body.help } : {}),
    };
  } else if (body.kind === "mark" || body.kind === "unflag") {
    const objective = objectiveRow(body.objectiveId);
    if (!objective) return refuse(404, "no-objective", { error: "No such objective in this course." });
    event = { kind: body.kind, id: body.id, at, courseId: body.courseId, topicId: objective.topic_id, objectiveId: body.objectiveId };
  } else {
    if (material.error) throw new Error(`Couldn't read the material: ${material.error.message}`);
    const objective = objectiveRow(body.objectiveId);
    if (!objective) return refuse(404, "no-objective", { error: "No such objective in this course." });
    if (body.materialId !== null && !material.data) return refuse(404, "no-material", { error: "No such upload in this course." });
    event = {
      kind: "confusion",
      id: body.id,
      at,
      courseId: body.courseId,
      topicId: objective.topic_id,
      objectiveId: body.objectiveId,
      materialId: body.materialId,
      note: body.note,
      flagSource: body.flagSource,
      page: body.page,
    };
  }
  log.set({ objectiveId: event.objectiveId, topicId: event.topicId });

  try {
    const r = await recordEvent(timed(supabaseSnapshotStore(db, studentId, body.courseId), log), event, structure.view);
    log.set({ countsFor: r.objectiveId, version: r.version, rebuilt: r.rebuilt, retried: r.retried });
    // A flag always ends in questions (owner, 2026-11-10): ask for them here, after the reply, so
    // it doesn't depend on the browser staying open; a top-up already in flight covers it.
    if (event.kind === "confusion") {
      const flagged = event.objectiveId;
      after(() => topUpAfterFlag(db, studentId, body.courseId, [flagged]));
    }
    let snapshot = r.objectiveId === null ? null : { objectiveId: r.objectiveId, accumulator: r.accumulator, version: r.version };
    let assessment: AssessmentEvent | null = null;
    if (event.kind === "answer" && body.kind === "answer" && body.gradeId) {
      const answer = event;
      const gradeId = body.gradeId;
      // The answer is saved whatever happens here: a dropped assessment leaves it pending, never made up.
      const drop = (reason: string, error?: unknown) => {
        log.set({ assessment: reason });
        logEvent(error === undefined ? "warn" : "error", "grade.assessment-dropped", { source: "api", route: "/api/evidence", method: "POST", requestId: request.headers.get("x-request-id"), userId: studentId, courseId: body.courseId, ids: { questionId: answer.questionId, objectiveId: answer.objectiveId }, reason, ...(error === undefined ? {} : { error }), data: {} });
      };
      try {
        const out = await log.step("assess", () => assessGradedAnswer(db, studentId, answer, gradeId, { objectiveId: r.objectiveId, version: r.version ?? 0 }));
        if (out.recorded) {
          log.set({ assessment: "recorded" });
          assessment = out.accepted.event;
          snapshot = out.accepted.snapshot;
        } else drop(out.reason);
      } catch (e) {
        drop("assessment-unavailable", e);
      }
    }
    return reply(201, {
      event,
      countsFor: r.objectiveId,
      snapshot,
      rebuilt: r.rebuilt,
      retried: r.retried,
      assessment,
    });
  } catch (e) {
    if (e instanceof VersionConflictError) {
      return refuse(409, `conflict-${e.reason}`, {
        error:
          e.reason === "structure"
            ? "This course's topics or objectives were being changed at the same moment; the answer wasn't recorded. Try again."
            : "Another answer was being saved at the same moment; this one wasn't recorded. Try again.",
        reason: e.reason,
      });
    }
    if (e instanceof NewerRulesError) return refuse(503, "newer-rules", { error: "Orca is being updated; the answer wasn't recorded. Try again in a moment." });
    if (e instanceof RecordError && e.code === "23505") return refuse(409, "duplicate", { error: "This event was already recorded.", duplicate: true });
    throw e;
  }
}
