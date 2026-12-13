/** Shared structural contract. Semantic assessment belongs to the tutor, not a numerical threshold. */
import { z } from "zod";
import type { AssessmentPayload } from "./types.ts";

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
  confirmed: z.boolean(), guideVersion: z.literal(ASSESSMENT_GUIDE_VERSION),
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
  if (a.targetProgress !== null && a.targetProgress > 0 && !a.judgments.some((j) => (j.verdict === "demonstrated" || j.verdict === "partial") && j.evidenceIds.length)) issue("Positive progress needs demonstrated understanding supported by evidence.");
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

export function validateAssessment(raw: unknown): { ok: true; assessment: AssessmentPayload } | { ok: false; error: string } {
  const parsed = AssessmentSchema.safeParse(raw);
  return parsed.success ? { ok: true, assessment: parsed.data } : { ok: false, error: parsed.error.issues.map((i) => i.message).join(" ") };
}
