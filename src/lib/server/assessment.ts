/** Record a saved judgment, never run a model. Shared by the MCP and in-app assessor. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { citesNewEvidence, validateAssessment } from "@/lib/mastery/assessment";
import { EMPTY_ACCUMULATOR, RULES_VERSION, adaptiveOf, applyAssessment, stateAt, type ObjectiveAccumulator } from "@/lib/mastery/objective-state";
import { readCourseState } from "@/lib/mastery/snapshots";
import type { AssessmentEvent, AssessmentPayload, EvidenceEvent, EvidenceSource, ObjectiveState } from "@/lib/mastery/types";
import { sanitize } from "@/lib/untrusted/sanitize";
import { checkNotes } from "@/lib/pipeline/notes";
import { readCourseStructure, supabaseSnapshotStore } from "@/lib/server/snapshot-store";
import { recordSecurityEvents } from "@/lib/server/security";
import { errorFields, logLine } from "@/lib/server/log";
import { eventFromRow, eventToRow } from "@/lib/supabase/rows";
import type { Json } from "@/lib/supabase/database.types";
import type { OrcaSupabase } from "@/lib/supabase/server";

interface AssessmentContext {
  courseId: string;
  objectiveId: string;
  name: string;
  topicId: string;
  revision: number;
  accumulator: ObjectiveAccumulator;
  state: ObjectiveState;
}
export type AssessmentFailureCode = "invalid-input" | "not-found" | "stale-revision" | "idempotency-conflict" | "no-new-evidence" | "unavailable";
interface AssessmentFailure {
  error: string;
  code: AssessmentFailureCode;
  status: 400 | 404 | 409 | 503;
  currentRevision?: number;
}
export interface AssessmentAccepted {
  recorded: true;
  objectiveId: string;
  revision: number;
  progress: number | null;
  confirmationPending: boolean;
  assessmentPending: boolean;
  status: string;
  event: AssessmentEvent;
  snapshot: { objectiveId: string; accumulator: ObjectiveAccumulator; version: number };
}
export type AssessmentReply = AssessmentAccepted | AssessmentFailure;
const refuse = (code: AssessmentFailureCode, error: string, currentRevision?: number): AssessmentFailure => ({ code, error, status: code === "not-found" ? 404 : code === "stale-revision" || code === "idempotency-conflict" || code === "no-new-evidence" ? 409 : code === "unavailable" ? 503 : 400, ...(currentRevision !== undefined ? { currentRevision } : {}) });
const uuid = (value: string) => z.uuid().safeParse(value).success;
const NO_NEW_EVIDENCE = "This assessment changes progress or confirms mastery, but every piece of evidence behind its demonstrated or partial judgments was already cited by an earlier assessment of this objective. Cite the new evidence (a quote of the student's new work) or leave progress unchanged.";

/** Keys are sorted recursively, matching jsonb object equality while preserving array ordering. */
export function canonicalAssessment(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalAssessment).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalAssessment(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
function assessmentHash(assessment: AssessmentPayload): string {
  return createHash("sha256").update(canonicalAssessment(assessment)).digest("hex");
}

/** Reads/rebuilds snapshot state before reporting the revision a client must supply. */
/**
 * `question`: read the objective this question's answer counts for now (a merge or re-sort moves it),
 * as the evidence route will file the answer; the app's grader passes it. The connector names the
 * objective itself and gets `not-found` for one merged away.
 */
export async function readAssessmentContext(db: OrcaSupabase, ownerId: string, courseId: string, requested: string, now: () => Date = () => new Date(), question?: string): Promise<AssessmentContext | AssessmentFailure> {
  let objectiveId = requested;
  if (!uuid(ownerId) || !uuid(courseId) || !uuid(objectiveId)) return refuse("invalid-input", "Use course and objective UUIDs from course_state.");
  try {
    const structure = await readCourseStructure(db, ownerId, courseId);
    if (structure && question) objectiveId = structure.view.attribution.refile({ kind: "answer", questionId: question, objectiveId: requested } as EvidenceEvent);
    const objective = structure?.view.attribution.objectives.get(objectiveId);
    if (!structure || !objective) return refuse("not-found", "No such live objective in this course.");
    const state = await readCourseState(supabaseSnapshotStore(db, ownerId, courseId));
    if (state.newer.includes(objectiveId)) return refuse("unavailable", "Orca is being updated; try again shortly.");
    const saved = state.objectives.find((row) => row.objectiveId === objectiveId);
    if (saved && !saved.saved) return refuse("stale-revision", "The objective changed while its state was read; read course_state again.", saved.version);
    const accumulator = saved?.accumulator ?? EMPTY_ACCUMULATOR;
    return { courseId, objectiveId, topicId: objective.topicId, name: objective.name, revision: saved?.version ?? 0, accumulator, state: stateAt(objectiveId, accumulator, now()) };
  } catch (error) {
    logLine("error", "assessment.context", { source: "api", studentId: ownerId, courseId, objectiveId, reason: "unavailable", ...errorFields(error) });
    return refuse("unavailable", "Orca couldn't read this objective. No assessment was recorded; try again.");
  }
}

/** Screen every free-text field, preserving exact accepted quotes instead of silently cleaning them. */
async function screenAssessment(db: OrcaSupabase, ownerId: string, assessment: AssessmentPayload, recordQuotes: boolean): Promise<string | null> {
  const texts = (value: unknown): string[] => typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(texts) : value !== null && typeof value === "object" ? Object.values(value).flatMap(texts) : [];
  // Only the student's quoted words count toward their security record (and the grading lockout it
  // feeds); the assessor's own text is refused on a hit but never held against the student.
  const quotes = new Set(assessment.evidence.map((e) => e.quote));
  for (const text of texts(assessment)) {
    const checked = checkNotes(text, 4000);
    if (checked.hits.length && recordQuotes && quotes.has(text)) await recordSecurityEvents(db, ownerId, "student_answer", checked.hits);
    if (!checked.ok) return "Orca can't record assessment text that gives its AI instructions. Supply the student's actual words and a plain-language assessment.";
    const sanitized = sanitize(text, 4000);
    if (sanitized.removed || sanitized.truncated) return "Assessment text contains hidden/control characters or exceeds the text limit. Orca won't silently change a student's quote.";
  }
  return null;
}

/** Do not permit a caller to relabel recorded hints, self-marks or misses as independent success. */
async function validateLinks(db: OrcaSupabase, ownerId: string, context: AssessmentContext, assessment: AssessmentPayload): Promise<string | null> {
  const ids = [...new Set(assessment.evidence.flatMap((e) => e.eventId ? [e.eventId] : []))];
  if (ids.some((id) => !uuid(id))) return "Linked eventId values must be UUIDs of saved answer/work evidence.";
  if (!ids.length) return null;
  const { data, error } = await db.from("evidence_events").select("*").eq("owner_id", ownerId).eq("course_id", context.courseId).in("id", ids);
  if (error) throw new Error("Couldn't read linked evidence");
  const structure = await readCourseStructure(db, ownerId, context.courseId);
  if (!structure) return "The course is no longer available.";
  const byId = new Map((data ?? []).map((row) => [row.id, row]));
  const requiredIds = new Set(assessment.rubric.criteria.filter((c) => c.required).map((c) => c.id));
  const independentIds = new Set(assessment.confirmed ? assessment.judgments.filter((j) => requiredIds.has(j.criterionId)).flatMap((j) => j.evidenceIds) : []);
  for (const item of assessment.evidence) {
    if (!item.eventId) continue;
    const row = byId.get(item.eventId);
    if (!row || !["answer", "work"].includes(row.kind)) return "A linked performance is not an answer/work event on this student's objective.";
    if (structure.view.attribution.countsFor(eventFromRow(row)) !== context.objectiveId) return "The linked performance does not count toward this objective under the course’s current structure.";
    if (row.policy_version !== 2) return "This historical attempt predates adaptive assessment. Reference recent independent evidence instead; do not relabel an old attempt as new direct proof. No question-count or waiting requirement applies.";
    if (!row.note || !row.note.includes(item.quote)) return "The supplied quote doesn't appear verbatim in the linked student's response.";
    if (item.help !== (row.help ?? "none")) return "The reported help doesn't match the linked performance.";
    if (row.kind === "work" && row.basis !== item.basis && !(row.basis === "claude" && item.basis === "rubric")) return "The grading basis doesn't match the linked work.";
    if (independentIds.has(item.id) && item.help === "none" && (row.outcome !== "correct" || row.grader === "self" || (row.kind === "work" && row.basis === "claude")) && !item.reassessmentReason) return "Reassessing a partial, missed, self-marked or AI-only verdict requires reassessmentReason: explain which quoted reasoning demonstrates this objective and why the original verdict differs. The original verdict is preserved.";
  }
  return null;
}

/** No automatic rebase: a judgment made against older evidence must be reconsidered by its author. */
export async function recordAssessment(db: OrcaSupabase, ownerId: string, courseId: string, objectiveId: string, raw: unknown, options: { source?: EvidenceSource; sessionId: string; now?: () => Date } ): Promise<AssessmentReply> {
  const parsed = validateAssessment(raw, true);
  if (!parsed.ok) return refuse("invalid-input", parsed.error);
  if (!uuid(ownerId) || !uuid(courseId) || !uuid(objectiveId) || !options.sessionId.trim() || options.sessionId.length > 200) return refuse("invalid-input", "Supply course/objective UUIDs and a valid session.");
  const assessment = parsed.assessment;
  const hash = assessmentHash(assessment);
  try {
    const { data: course, error: courseError } = await db.from("courses").select("id").eq("id", courseId).eq("owner_id", ownerId).is("deleted_at", null).maybeSingle();
    if (courseError) throw new Error("Couldn't read course");
    if (!course) return refuse("not-found", "No such course.");
    // Before revision/context checks: an exact retry returns the accepted reply even after later changes.
    const { data: prior, error: priorError } = await db.from("assessment_receipts").select("request_hash,result").eq("owner_id", ownerId).eq("course_id", courseId).eq("objective_id", objectiveId).eq("idempotency_key", assessment.idempotencyKey).maybeSingle();
    if (priorError) throw new Error(`Couldn't read assessment receipt (${priorError.code})`);
    if (prior) return prior.request_hash === hash ? prior.result as unknown as AssessmentAccepted : refuse("idempotency-conflict", "This idempotency key already belongs to a different assessment; reuse the original payload or supply a new key.");
    const now = options.now ?? (() => new Date());
    const context = await readAssessmentContext(db, ownerId, courseId, objectiveId, now);
    if ("error" in context) return context;
    if (context.revision !== assessment.expectedRevision) {
      // A concurrent identical request may have committed after our first receipt read.
      const { data: raced, error: raceError } = await db.from("assessment_receipts").select("request_hash,result").eq("owner_id", ownerId).eq("course_id", courseId).eq("objective_id", objectiveId).eq("idempotency_key", assessment.idempotencyKey).maybeSingle();
      if (raceError) throw new Error("Couldn't read assessment receipt");
      if (raced) return raced.request_hash === hash ? raced.result as unknown as AssessmentAccepted : refuse("idempotency-conflict", "This idempotency key already belongs to another payload.");
      return refuse("stale-revision", "New evidence changed this objective (currentRevision). If this judgment already covers it, resubmit with currentRevision and a new key; else read course_state and reconsider.", context.revision);
    }
    // The rubric keeps the name it was made under (a rename doesn't change what the objective asks); its criteria can't change within a version.
    const currentRubric = context.state.rubric;
    if (currentRubric?.version === assessment.rubric.version && canonicalAssessment(currentRubric.criteria) !== canonicalAssessment(assessment.rubric.criteria)) return refuse("invalid-input", "A rubric version cannot silently change its criteria; submit an explicitly new version.");
    const screenError = await screenAssessment(db, ownerId, assessment, (options.source ?? "connector") === "connector");
    if (screenError) return refuse("invalid-input", screenError);
    const linkError = await validateLinks(db, ownerId, context, assessment);
    if (linkError) return refuse("invalid-input", linkError);
    const start = adaptiveOf(context.accumulator, now());
    if (!citesNewEvidence(assessment, { progress: start.progress, confirmed: start.confirmed, rubric: start.rubric, cited: start.citedEvidence ?? [] })) return refuse("no-new-evidence", NO_NEW_EVIDENCE);
    const last = context.accumulator.lastAt === null ? 0 : Date.parse(context.accumulator.lastAt) + 1;
    const at = new Date(Math.max(now().getTime(), last)).toISOString();
    const event: AssessmentEvent = { kind: "assessment", id: crypto.randomUUID(), at, courseId, objectiveId, topicId: context.topicId, source: options.source ?? "connector", sessionId: options.sessionId, policyVersion: 2, assessment };
    let accumulator: ObjectiveAccumulator;
    try { accumulator = applyAssessment(context.accumulator, event, true); }
    catch (error) { return refuse("invalid-input", error instanceof Error ? error.message : "This evidence cannot confirm the objective."); }
    const state = stateAt(objectiveId, accumulator, new Date(at));
    const accepted: AssessmentAccepted = { recorded: true, objectiveId, revision: context.revision + 1, progress: state.learningProgress ?? null, confirmationPending: state.confirmationPending === true, assessmentPending: state.assessmentPending === true, status: state.status, event, snapshot: { objectiveId, accumulator, version: context.revision + 1 } };
    const { data, error } = await db.rpc("record_assessment", { owner: ownerId, event: eventToRow(event) as unknown as Json, accumulator: accumulator as unknown as Json, rules_version: RULES_VERSION, expected_version: context.revision, request_hash: hash, result: accepted as unknown as Json });
    if (error) {
      if (error.code === "42501") return refuse("not-found", "The course or objective is no longer available.");
      if (error.code === "22023" || error.code === "23514") return refuse("invalid-input", "The assessment is invalid or its objective changed; read course_state again.");
      throw new Error(`Assessment transaction failed (${error.code})`);
    }
    const reply = data as { result?: AssessmentAccepted; error?: string } | null;
    if (reply?.error === "idempotency-conflict") return refuse("idempotency-conflict", "This idempotency key was used concurrently for a different assessment.");
    if (reply?.error === "no-new-evidence") return refuse("no-new-evidence", NO_NEW_EVIDENCE);
    if (reply?.error === "stale-revision") return refuse("stale-revision", "New evidence arrived before this judgment was saved. Read course_state and reconsider it.");
    if (!reply?.result) throw new Error("Missing assessment receipt");
    return reply.result;
  } catch (error) {
    logLine("error", "assessment.record", { source: "api", studentId: ownerId, courseId, objectiveId, reason: "unavailable", ...errorFields(error) });
    return refuse("unavailable", "Orca couldn't save this assessment. Retry the exact same payload and idempotency key; no new judgment is needed.");
  }
}
