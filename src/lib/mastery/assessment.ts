/** Shared structural contract. Semantic assessment belongs to the tutor, not a numerical threshold. */
import { z } from "zod";
import type { AssessmentPayload, ObjectiveRubric } from "./types.ts";

export const ASSESSMENT_GUIDE_VERSION = "1";
const text = (max: number) => z.string().trim().min(1).max(max);
const Criterion = z.object({ id: text(120), description: text(1000), required: z.boolean() }).strict();
const Evidence = z.object({
  id: text(120), prompt: text(4000), quote: text(4000),
  help: z.enum(["none", "hint", "shown"]),
  basis: z.enum(["official-solution", "known-answer", "rubric"]),
  eventId: text(120).optional(),
  reassessmentReason: text(1000).optional(),
}).strict();

/** Shape and consistency only: server also checks ownership, revisions, references and screened text. */
export const AssessmentSchema = z.object({
  idempotencyKey: text(120), expectedRevision: z.number().int().nonnegative(),
  targetProgress: z.number().int().min(0).max(100).nullable(),
  rubric: z.object({ version: text(120), objective: text(1000), criteria: z.array(Criterion).min(1).max(20) }).strict(),
  judgments: z.array(z.object({ criterionId: text(120), verdict: z.enum(["demonstrated", "partial", "not-demonstrated", "unknown"]), evidenceIds: z.array(text(120)).max(30), explanation: text(1000) }).strict()).min(1).max(20),
  evidence: z.array(Evidence).max(30), gaps: z.array(text(1000)).max(20), rationale: text(2000),
  // Any guide version reads (stored rows outlive a guide change); writes take only the current one (validateAssessment).
  confirmed: z.boolean(), guideVersion: text(20),
  provenance: z.object({ client: text(200).optional(), model: text(200).optional() }).strict().optional(),
}).strict().superRefine((a, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  const criterionIds = a.rubric.criteria.map((c) => c.id);
  const evidenceIds = a.evidence.map((e) => e.id);
  const judgedIds = a.judgments.map((j) => j.criterionId);
  if (new Set(criterionIds).size !== criterionIds.length || new Set(evidenceIds).size !== evidenceIds.length || new Set(judgedIds).size !== judgedIds.length) issue("Criterion, judgment and evidence identifiers must be unique.");
  if (!a.rubric.criteria.some((c) => c.required)) issue("A rubric needs at least one required criterion.");
  if (judgedIds.length !== criterionIds.length || judgedIds.some((id) => !criterionIds.includes(id))) issue("Judge every rubric criterion exactly once.");
  for (const j of a.judgments) {
    if (new Set(j.evidenceIds).size !== j.evidenceIds.length || j.evidenceIds.some((id) => !evidenceIds.includes(id))) issue("Judgments must reference distinct evidence supplied in this assessment.");
    if ((j.verdict === "demonstrated" || j.verdict === "partial") && !j.evidenceIds.length) issue("Demonstrated or partial understanding needs quoted evidence.");
  }
  // A positive value needn't rest on this evidence alone: a lower one can stand on what was shown before.
  // Raising it still needs new evidence of something shown (citesNewEvidence).
  if (a.targetProgress !== null && !a.evidence.length) issue("An estimated progress value needs quoted evidence.");
  if (a.targetProgress === 100 && (a.gaps.length > 0 || a.rubric.criteria.filter((c) => c.required).some((c) => !a.judgments.some((j) => j.criterionId === c.id && j.verdict === "demonstrated")))) issue("Complete progress needs every required criterion demonstrated with no unresolved gaps; independence is a separate confirmation decision.");
  if (a.confirmed) {
    if (a.targetProgress !== 100) issue("Confirmation records complete progress (100); 100 alone does not confirm mastery.");
    if (a.gaps.length) issue("Unresolved gaps cannot coexist with confirmed mastery.");
    for (const c of a.rubric.criteria.filter((c) => c.required)) {
      const j = a.judgments.find((j) => j.criterionId === c.id);
      if (!j || j.verdict !== "demonstrated" || !j.evidenceIds.some((id) => a.evidence.some((e) => e.id === id && e.help === "none"))) issue("Every required criterion needs an independent demonstrated judgment.");
    }
  }
});

/** `write`: a new assessment, which must follow the current guide; stored ones read under any version. */
export function validateAssessment(raw: unknown, write = false): { ok: true; assessment: AssessmentPayload } | { ok: false; error: string } {
  const parsed = AssessmentSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => i.message).join(" ") };
  if (write && parsed.data.guideVersion !== ASSESSMENT_GUIDE_VERSION) return { ok: false, error: `Follow assessment guide version ${ASSESSMENT_GUIDE_VERSION}.` };
  return { ok: true, assessment: parsed.data };
}

/** A short, stable, non-cryptographic digest (cyrb53): keys only need to tell evidence apart, and the fold runs in the browser too. */
function digest(text: string): string {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
const normal = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** What makes two cited pieces of evidence the same: the saved event, else the prompt and quote (case and spacing ignored). */
export function evidenceKey(item: Pick<AssessmentPayload["evidence"][number], "eventId" | "prompt" | "quote">): string {
  return item.eventId ? `event:${item.eventId}` : `quote:${digest(`${normal(item.prompt)}\n${normal(item.quote)}`)}`;
}

/**
 * Progress moves only on new evidence (owner, 2026-12-13): an assessment that changes progress or
 * confirms must ground a demonstrated or partial judgment in evidence no earlier accepted assessment
 * of this objective cited. Same progress without confirming is always allowed.
 */
/**
 * An earlier confirmation stands (help aside) when this assessment shows every required criterion at
 * 100 with no gaps, under the rubric it was confirmed with; one made without a rubric (the choice rule,
 * the student's mark) stands under any. A new rubric version is a new scope: it confirms afresh.
 */
export function keepsConfirmation(a: AssessmentPayload, confirmedUnder: ObjectiveRubric | null): boolean {
  return (confirmedUnder === null || sameRubric(confirmedUnder, a.rubric)) && a.targetProgress === 100 && a.gaps.length === 0 && a.rubric.criteria.filter((c) => c.required).every((c) => a.judgments.some((j) => j.criterionId === c.id && j.verdict === "demonstrated"));
}

/** Field by field: a rubric read back from a jsonb snapshot has its keys in another order. */
export function sameRubric(x: ObjectiveRubric, y: ObjectiveRubric): boolean {
  return x.version === y.version && x.objective === y.objective && x.criteria.length === y.criteria.length && x.criteria.every((c, i) => c.id === y.criteria[i].id && c.description === y.criteria[i].description && c.required === y.criteria[i].required);
}

export function citesNewEvidence(assessment: AssessmentPayload, current: { progress: number | null; cited: readonly string[]; confirmed?: boolean; rubric?: ObjectiveRubric | null }): boolean {
  // Taking a confirmation away is a move too, even at the same progress.
  const unconfirms = current.confirmed === true && !assessment.confirmed && assessment.targetProgress !== null && !keepsConfirmation(assessment, current.rubric ?? null);
  const moves = assessment.confirmed || unconfirms || (assessment.targetProgress !== null && assessment.targetProgress !== current.progress);
  if (!moves) return true;
  const cited = new Set(current.cited);
  // Raising progress or confirming needs new evidence of something shown; lowering it (or a first
  // 0, or un-confirming) needs new evidence of any verdict, e.g. a fresh answer judged not shown.
  const lowers = !assessment.confirmed && assessment.targetProgress !== null && (unconfirms || (current.progress === null ? assessment.targetProgress === 0 : assessment.targetProgress < current.progress));
  const counts = (v: string) => lowers ? v !== "unknown" : v === "demonstrated" || v === "partial";
  const supporting = new Set(assessment.judgments.filter((j) => counts(j.verdict)).flatMap((j) => j.evidenceIds));
  return assessment.evidence.some((item) => supporting.has(item.id) && !cited.has(evidenceKey(item)));
}
