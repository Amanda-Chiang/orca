/**
 * The app grader's objective assessment (owner, 2026-12-13): what is kept from the grade call, and
 * when an answer's grade id may become an assessment. The full HTTP path (grade → evidence → the
 * database) is in scripts/check-routes.ts, "App prose answers".
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appAssessment, assessGradedAnswer, judgmentToKeep } from "../../src/lib/server/grade-assessment.ts";
import { cleanAnswer, type ObjectiveJudgment } from "../../src/lib/grading.ts";
import type { AnswerEvent, ObjectiveRubric } from "../../src/lib/mastery/types.ts";
import type { OrcaSupabase } from "../../src/lib/supabase/server.ts";

const words = "x + xy = x, because whenever xy is 1, x is already 1.";
const part = (over: Partial<ObjectiveJudgment> = {}): ObjectiveJudgment => ({
  criteria: [{ id: "why", description: "Explain why the covered term adds nothing", required: true }],
  judgments: [{ criterionId: "why", verdict: "demonstrated", explanation: "The answer gives the reason." }],
  targetProgress: 100, gaps: [], rationale: "One unaided explanation covers the objective.", confirmed: true, ...over,
});
const keep = (p: ObjectiveJudgment, over: Partial<Parameters<typeof judgmentToKeep>[1]> = {}) => judgmentToKeep(p, { objective: "Explain absorption", stored: null, outcome: "correct", help: "none", prompt: "Why is x + xy = x?", quote: words, model: "fake", ...over });

test("a sound judgment is kept, with a rubric versioned from its criteria", () => {
  const a = keep(part());
  const b = keep(part({ rationale: "Different words, same criteria." }));
  assert.ok(a.ok && b.ok);
  assert.match(a.judgment.rubric.version, /^orca-app-[0-9a-f]{16}$/);
  assert.equal(a.judgment.rubric.version, b.judgment.rubric.version);
  assert.equal(a.judgment.rubric.objective, "Explain absorption");
});

test("contradictory or malformed judgments are dropped as assessment-invalid", () => {
  const cases: Array<[string, ReturnType<typeof keep>]> = [
    ["confirmed with gaps", keep(part({ gaps: ["Name the law"] }))],
    ["confirmed below 100", keep(part({ targetProgress: 90 }))],
    ["a criterion left unjudged", keep(part({ judgments: [] }))],
    ["a judgment of a criterion that doesn't exist", keep(part({ judgments: [{ criterionId: "other", verdict: "demonstrated", explanation: "x" }] }))],
    ["confirmed on a partly right answer", keep(part(), { outcome: "partial" })],
    ["confirmed after a hint", keep(part(), { help: "hint" })],
    ["no required criterion", keep(part({ criteria: [{ id: "why", description: "Explain", required: false }] }))],
  ];
  for (const [what, out] of cases) assert.deepEqual(out, { ok: false, reason: "assessment-invalid" }, what);
});

test("a stored rubric is Orca's: verdicts are matched by id, whatever criteria the model sent", () => {
  const stored: ObjectiveRubric = { version: "mcp-1", objective: "Explain absorption", criteria: [{ id: "why", description: "Explain why the covered term adds nothing", required: true }] };
  for (const criteria of [null, [{ id: "why", description: "Something easier", required: true }]]) {
    const kept = keep(part({ criteria }), { stored });
    assert.ok(kept.ok);
    assert.equal(kept.judgment.rubric, stored, "the stored rubric is recorded as it is");
  }
  assert.deepEqual(keep(part({ judgments: [{ criterionId: "other", verdict: "demonstrated", explanation: "x" }] }), { stored }), { ok: false, reason: "assessment-invalid" }, "a verdict for a criterion the rubric hasn't");
  assert.deepEqual(keep(part({ criteria: null })), { ok: false, reason: "assessment-invalid" }, "no stored rubric and none written");
});

test("a lower positive value on a wrong answer is kept: it may rest on what earlier answers showed", () => {
  const kept = keep(part({ confirmed: false, targetProgress: 30, gaps: ["Explain the covered term"], judgments: [{ criterionId: "why", verdict: "not-demonstrated", explanation: "Wrong reason." }] }), { outcome: "incorrect" });
  assert.ok(kept.ok);
});

test("the payload quotes the saved answer, links it, and cites it for every verdict but unknown (so a lower progress has evidence)", () => {
  const kept = keep(part({ confirmed: false, targetProgress: 50, gaps: ["Name the law"], criteria: [{ id: "why", description: "Explain", required: true }, { id: "name", description: "Name the law", required: false }], judgments: [{ criterionId: "why", verdict: "demonstrated", explanation: "Yes." }, { criterionId: "name", verdict: "not-demonstrated", explanation: "No." }] }));
  assert.ok(kept.ok);
  const out = appAssessment(kept.judgment, { gradeId: "g1", revision: 4, eventId: "e1", quote: words, help: "none", model: "fake" });
  assert.ok(out.ok);
  assert.equal(out.assessment.idempotencyKey, "orca-app:g1");
  assert.equal(out.assessment.expectedRevision, 4);
  assert.deepEqual(out.assessment.evidence, [{ id: "answer", eventId: "e1", prompt: "Why is x + xy = x?", quote: words, help: "none", basis: "rubric" }]);
  assert.deepEqual(out.assessment.judgments.map((j) => j.evidenceIds), out.assessment.judgments.map((j) => (j.verdict === "unknown" ? [] : ["answer"])));
  assert.ok(out.assessment.judgments.some((j) => j.verdict === "not-demonstrated"), "the case covers a not-shown verdict");
  assert.deepEqual(out.assessment.provenance, { client: "orca-app", model: "fake" });
});

/** A stand-in for the one query assessGradedAnswer makes before recording: take the kept row by id. */
function dbWith(row: Record<string, unknown> | null): { db: OrcaSupabase; calls: string[] } {
  const calls: string[] = [];
  const chain: Record<string, unknown> = {};
  for (const m of ["delete", "eq", "select"]) chain[m] = (...args: unknown[]) => (calls.push(`${m}(${args.join(",")})`), chain);
  chain.maybeSingle = async () => ({ data: row, error: null });
  return { db: { from: (t: string) => (calls.push(`from(${t})`), chain) } as unknown as OrcaSupabase, calls };
}

test("a grade id becomes an assessment only for the very answer it graded, with nothing in between", async () => {
  const answer: AnswerEvent = { kind: "answer", id: "e1", at: "2027-01-01T00:00:00Z", courseId: "c", topicId: "t", objectiveId: "o", questionId: "q", tier: null, outcome: "correct", grader: "rubric", source: "quiz", sessionId: "s", policyVersion: 2, response: words };
  const kept = keep(part());
  assert.ok(kept.ok);
  const row = { id: "g", owner_id: "me", course_id: "c", objective_id: "o", question_id: "q", response_hash: createHash("sha256").update(cleanAnswer(words)).digest("hex"), help: "none", outcome: "correct", revision: 3, model: "fake", judgment: kept.judgment };
  const run = (r: Record<string, unknown> | null, a: AnswerEvent = answer, recorded = { objectiveId: "o" as string | null, version: 4 }) => assessGradedAnswer(dbWith(r).db, "me", a, "g", recorded);

  const { db, calls } = dbWith(null);
  assert.deepEqual(await assessGradedAnswer(db, "me", answer, "g", { objectiveId: "o", version: 4 }), { recorded: false, reason: "assessment-not-found" });
  assert.deepEqual(calls, ["from(grade_assessments)", "delete()", "eq(owner_id,me)", "eq(id,g)", "select()"], "the row is taken (deleted) by the student's own id, so it's used once");
  for (const [what, a] of [
    ["other words", { ...answer, response: "Something else." }],
    ["no words", { ...answer, response: undefined }],
    ["another question", { ...answer, questionId: "q2" }],
    ["a hint the grade didn't know of", { ...answer, help: "hint" as const }],
    ["an outcome other than the grade's", { ...answer, outcome: "incorrect" as const }],
  ] as Array<[string, AnswerEvent]>) assert.deepEqual(await run(row, a), { recorded: false, reason: "assessment-mismatch" }, what);
  assert.deepEqual(await run(row, answer, { objectiveId: "o", version: 5 }), { recorded: false, reason: "assessment-stale" }, "evidence arrived between the grade and the answer");
  assert.deepEqual(await run(row, answer, { objectiveId: "other", version: 4 }), { recorded: false, reason: "assessment-stale" }, "the answer counted for another objective");
});
