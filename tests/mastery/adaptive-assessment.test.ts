import test from "node:test";
import assert from "node:assert/strict";
import { validateAssessment } from "../../src/lib/mastery/assessment.ts";
import { EMPTY_ACCUMULATOR, applyAnswer, applyAssessment, applyConfusion, applyMark, applyUnflag, replayObjective, stateAt } from "../../src/lib/mastery/objective-state.ts";
import { masteryPercent, progressNote } from "../../src/lib/mastery/percent.ts";
import { objectiveHistory } from "../../src/lib/mastery/history.ts";
import { topicProgress } from "../../src/lib/mastery/progress.ts";
import type { AnswerEvent, AssessmentEvent, AssessmentPayload, ConfusionEvent, EvidenceEvent } from "../../src/lib/mastery/types.ts";

const at = (day: number, hour = 12) => new Date(Date.UTC(2027, 0, day, hour)).toISOString();
const options = { hasMechanismQuestions: true, dayKey: (iso: string) => iso.slice(0, 10) };
const payload = (over: Partial<AssessmentPayload> = {}): AssessmentPayload => ({
  idempotencyKey: "one-performance", expectedRevision: 0, targetProgress: 100,
  rubric: { version: "v1", objective: "Explain capacitor voltage continuity", criteria: [{ id: "why", description: "Explain the current-voltage relationship and circuit assumption", required: true }] },
  judgments: [{ criterionId: "why", verdict: "demonstrated", evidenceIds: ["proof-1"], explanation: "The student supplied the causal relationship and assumption." }],
  evidence: [{ id: "proof-1", prompt: "Explain voltage continuity in this circuit.", quote: "A jump would need impulse current, which this circuit cannot supply.", help: "none", basis: "rubric" }],
  gaps: [], rationale: "The independent explanation covers this objective completely.", confirmed: true, guideVersion: "1", ...over,
});
const assessment = (day: number, over: Partial<AssessmentPayload> = {}): AssessmentEvent => ({ kind: "assessment", id: `assessment-${day}`, at: at(day), courseId: "c", topicId: "t", objectiveId: "o", source: "connector", sessionId: "chat", policyVersion: 2, assessment: payload(over) });
const answer = (day: number, over: Partial<AnswerEvent> = {}): AnswerEvent => ({ kind: "answer", id: `attempt-${day}`, at: at(day), courseId: "c", topicId: "t", objectiveId: "o", questionId: `q${day}`, tier: "retrieval", outcome: "correct", grader: "exact", source: "quiz", sessionId: "chat", policyVersion: 2, ...over });
const flag: ConfusionEvent = { kind: "confusion", id: "flag", at: at(1), courseId: "c", topicId: "t", objectiveId: "o", materialId: null, note: "I am lost", flagSource: "manual", page: null };

test("one independent demonstration immediately confirms an unflagged objective without quotas: verified, never due", () => {
  const e = assessment(1);
  const acc = applyAssessment(EMPTY_ACCUMULATOR, e);
  const now = stateAt("o", acc, new Date(e.at));
  assert.equal(now.status, "verified");
  assert.equal(now.dueAt, null);
  assert.equal(stateAt("o", acc, new Date(at(60))).status, "verified", "weak points first: no spaced check until it is flagged");
  assert.equal(now.learningProgress, 100);
  assert.equal(now.confirmationPending, false);
  assert.equal(acc.credit, 0);
  assert.equal(acc.creditDays.length, 0);
  assert.equal(acc.card?.reps, 1);
  assert.equal(acc.spacedChecks, 0, "initial evidence is not a successful spaced review");
  assert.deepEqual(topicProgress(["o"], new Map([["o", now]])), { status: "not-started", mastered: 0, inRotation: 0, weak: 0, objectives: 1 });
  const due = new Date(acc.checkDueAt!);
  assert.equal(stateAt("o", acc, due).status, "verified", "its FSRS date passing doesn't make an unflagged objective due");
  assert.equal(masteryPercent(stateAt("o", acc, due)), 100, "recall does not change the understanding bar");
});

test("100% after supported work can await independent confirmation without inventing a retrieval", () => {
  const a = payload({ confirmed: false });
  a.evidence[0].help = "hint";
  const acc = applyAssessment(EMPTY_ACCUMULATOR, assessment(1, a));
  const state = stateAt("o", acc, new Date(at(1)));
  assert.equal(state.status, "check-due");
  assert.equal(masteryPercent(state), 100);
  assert.equal(state.confirmationPending, true);
  assert.equal(acc.mastered, false);
  assert.equal(acc.card, null);
});

test("new policy prose answers never accumulate hidden question/day credit gates, while legacy replay remains unchanged", () => {
  // Choice and exact app answers confirm by their own fixed rule (tests/mastery/choice-rule.test.ts).
  const events = [flag, ...[2, 3, 4, 5, 6].map((d) => answer(d, { grader: "rubric" }))];
  const modern = replayObjective("o", events, options);
  assert.equal(modern.mastered, false);
  assert.equal(modern.credit, 0);
  assert.equal(modern.adaptive?.pending, true);
  const old = replayObjective("o", events.map((e) => e.kind === "answer" ? { ...e, policyVersion: undefined } : e), options);
  assert.equal(old.mastered, true);
  assert.equal(old.adaptive, undefined);
});

test("assessment rejects malformed or contradictory claims rather than letting a score award mastery", () => {
  const allOptional = payload();
  allOptional.rubric.criteria[0].required = false;
  const assisted = payload();
  assisted.evidence[0].help = "hint";
  const partial = payload();
  partial.judgments[0].verdict = "partial";
  for (const bad of [
    payload({ targetProgress: 101 }), payload({ targetProgress: 12.5 }), payload({ targetProgress: 75 }),
    payload({ gaps: ["Cannot explain the assumption"] }), payload({ evidence: [] }),
    payload({ judgments: [] }), payload({ guideVersion: "unknown" }),
    { ...payload(), score: 100 }, allOptional, assisted, partial,
  ]) assert.equal(validateAssessment(bad, true).ok, false, JSON.stringify(bad));
  assert.equal(validateAssessment(payload({ confirmed: false })).ok, true, "100 alone does not confirm mastery");
});

test("independent correction can resolve an old mix-up without a mechanism-bank question", () => {
  let acc = applyConfusion(EMPTY_ACCUMULATOR, flag);
  acc = applyAnswer(acc, answer(2, { policyVersion: undefined, outcome: "incorrect" }), options);
  acc = applyAnswer(acc, answer(3, { policyVersion: undefined, outcome: "incorrect" }), options);
  assert.equal(acc.mixedUp, true);
  acc = applyAssessment(acc, assessment(4));
  assert.equal(acc.mixedUp, false);
  assert.equal(acc.mastered, true);
});

test("linked performance and repeat assessments do not fabricate FSRS retrievals", () => {
  let acc = applyAnswer(EMPTY_ACCUMULATOR, answer(1), options);
  const a = payload();
  a.evidence[0].eventId = "attempt-1";
  acc = applyAssessment(acc, { ...assessment(1, a), at: at(1, 13) });
  assert.equal(acc.card?.reps, 1);
  const firstDirect = applyAssessment(EMPTY_ACCUMULATOR, assessment(1));
  const repeated = applyAssessment(firstDirect, assessment(2, { idempotencyKey: "different-assessment" }));
  assert.equal(repeated.card?.reps, 1);
  const renamed = payload({ idempotencyKey: "renamed-proof" });
  renamed.evidence[0].id = "another-id";
  renamed.judgments[0].evidenceIds = ["another-id"];
  const again = applyAssessment(firstDirect, assessment(2, renamed));
  assert.equal(again.card?.reps, 1, "same-session identical evidence is one performance even if its identifier changes");
  const nextDayFresh = applyAssessment(firstDirect, { ...assessment(2), sessionId: "new-chat", assessment: renamed });
  assert.equal(nextDayFresh.card?.reps, 2, "a fresh independently identified performance can update memory");
  const missing = payload();
  missing.evidence[0].eventId = "missing";
  assert.throws(() => applyAssessment(EMPTY_ACCUMULATOR, assessment(1, missing), true), /not applied/);
});

test("unrelated linked assisted evidence cannot suppress a fresh direct independent retrieval", () => {
  let acc = applyAnswer(EMPTY_ACCUMULATOR, answer(1, { help: "hint" }), options);
  const a = payload();
  a.evidence.push({ ...a.evidence[0], id: "earlier-help", eventId: "attempt-1", help: "hint" });
  acc = applyAssessment(acc, { ...assessment(1, a), at: at(1, 13) });
  assert.equal(acc.card?.reps, 2);
});

test("misses mark reassessment and review need without a fixed deduction; explicit reassessment can explain a decline", () => {
  let acc = applyAssessment(EMPTY_ACCUMULATOR, assessment(1));
  acc = applyAnswer(acc, answer(2, { outcome: "incorrect", grader: "rubric" }), options);
  let state = stateAt("o", acc, new Date(at(2)));
  assert.equal(state.status, "fading");
  assert.equal(state.assessmentPending, true);
  assert.equal(masteryPercent(state), 100);
  const a = payload({ targetProgress: 45, confirmed: false, gaps: ["Misses the circuit assumption"], rationale: "The new answer contradicts the earlier assumption." });
  a.judgments[0].verdict = "partial";
  acc = applyAssessment(acc, assessment(3, a));
  state = stateAt("o", acc, new Date(at(3)));
  assert.equal(masteryPercent(state), 45);
  assert.equal(state.status, "learning");
  assert.equal(state.confirmationPending, true);
  assert.equal(state.assessmentPending, false);
});

test("insufficient evidence preserves the last supported score and manual/unflag actions clear phantom pending states", () => {
  const uncertain = payload({ targetProgress: null, confirmed: false, evidence: [], rationale: "No assessable new student response." });
  uncertain.judgments[0] = { criterionId: "why", verdict: "unknown", evidenceIds: [], explanation: "No response yet." };
  let acc = applyAssessment(EMPTY_ACCUMULATOR, assessment(1, { targetProgress: 65, confirmed: false }));
  acc = applyAssessment(acc, assessment(2, uncertain));
  assert.equal(acc.adaptive?.progress, 65);
  assert.equal(acc.adaptive?.pending, false, "nothing is coming after an inconclusive judgment, so nothing shows pending");
  acc = applyMark(acc, { kind: "mark", id: "mark", at: at(3), courseId: "c", topicId: "t", objectiveId: "o" });
  assert.equal(acc.adaptive?.pending, false);
  assert.equal(acc.adaptive?.progress, 100);
  assert.equal(acc.checkDueAt, at(10));
  assert.equal(stateAt("o", acc, new Date(at(3))).markedByStudent, true);
  acc = applyUnflag(acc, { kind: "unflag", id: "unflag", at: at(4), courseId: "c", topicId: "t", objectiveId: "o" });
  assert.equal(stateAt("o", acc, new Date(at(4))).status, "unseen", "a manual mark was not an independently verified answer");
  assert.equal(stateAt("o", acc, new Date(at(4))).confirmationPending, false);
});

test("snapshot continuation equals a full replay of saved assessments and attempts at every split", () => {
  const linked = payload({ idempotencyKey: "confirmed" });
  linked.evidence[0].eventId = "attempt-2";
  const events: EvidenceEvent[] = [assessment(1, { targetProgress: 47, confirmed: false }), answer(2), assessment(3, linked), answer(4, { outcome: "incorrect" })];
  const full = replayObjective("o", events, options);
  for (let split = 0; split <= events.length; split++) {
    const stored = JSON.parse(JSON.stringify(replayObjective("o", events.slice(0, split), options)));
    // Round-trip the snapshot and extend through the same event fold used by persistence.
    let continued = stored;
    for (const e of events.slice(split)) {
      if (e.kind === "assessment") continued = applyAssessment(continued, e);
      else if (e.kind === "answer") continued = applyAnswer(continued, e, options);
    }
    assert.deepEqual(continued, full);
  }
});

test("old direct success cannot clear a later miss, struggle or due review; a fresh independent correction can", () => {
  const first = applyAssessment(EMPTY_ACCUMULATOR, assessment(1));
  const missed = applyAnswer(first, answer(2, { outcome: "incorrect" }), options);
  assert.throws(() => applyAssessment(missed, assessment(3), true), /new independent performance/);
  // Replay applies a saved judgment as accepted, never re-checking it (a merge can fold evidence in between).
  assert.doesNotThrow(() => applyAssessment(missed, assessment(3)));
  const struggled = applyConfusion(first, { ...flag, at: at(2) });
  assert.throws(() => applyAssessment(struggled, assessment(3), true), /new independent performance/);
  const due = first.checkDueAt!;
  assert.throws(() => applyAssessment(first, { ...assessment(3), at: due }, true), /new independent performance/);
  const fresh = payload({ idempotencyKey: "correction" });
  fresh.evidence[0] = { ...fresh.evidence[0], id: "fresh-correction", prompt: "Explain why this changed circuit differs.", quote: "This circuit can supply impulse current, so the continuity assumption no longer holds." };
  fresh.judgments[0].evidenceIds = ["fresh-correction"];
  const restored = applyAssessment(missed, assessment(3, fresh));
  assert.equal(stateAt("o", restored, new Date(at(3))).status, "mastered");
  assert.equal(restored.missPending, false);
});

test("old linked success cannot clear a later miss; new linked success can confirm again within the same session", () => {
  const linked = payload();
  linked.evidence[0].eventId = "attempt-1";
  let acc = applyAnswer(EMPTY_ACCUMULATOR, answer(1), options);
  acc = applyAssessment(acc, { ...assessment(1, linked), at: at(1, 13) });
  acc = applyAnswer(acc, answer(2, { outcome: "incorrect" }), options);
  assert.throws(() => applyAssessment(acc, assessment(3, linked), true), /new independent performance/);
  acc = applyAnswer(acc, answer(3), options);
  linked.evidence[0].eventId = "attempt-3";
  acc = applyAssessment(acc, { ...assessment(3, linked), at: at(3, 13) });
  assert.equal(stateAt("o", acc, new Date(at(3, 13))).status, "mastered");
  assert.equal(acc.card?.reps, 3, "assessment must not replay any linked retrieval");
});


test("a requested check on unflagged adaptive mastery opens a check without reducing understanding", () => {
  const first = applyAssessment(EMPTY_ACCUMULATOR, assessment(1));
  const checked = applyConfusion(first, { ...flag, at: at(2), flagSource: "connector" });
  const state = stateAt("o", checked, new Date(at(2)));
  assert.equal(state.status, "check-due");
  assert.equal(state.learningProgress, 100);
  assert.equal(state.inRotation, false);
  assert.throws(() => applyAssessment(checked, assessment(3), true), /new independent performance/);
  // Answering it closes the check: verified again.
  assert.equal(stateAt("o", applyAnswer(checked, answer(3), options), new Date(at(3))).status, "verified");
});


test("a revised rubric cannot inherit independent confirmation from an earlier rubric", () => {
  const first = applyAssessment(EMPTY_ACCUMULATOR, assessment(1));
  const next = payload({ confirmed: false });
  next.rubric.version = "v2";
  next.evidence[0].help = "hint";
  const revised = applyAssessment(first, assessment(2, next));
  assert.equal(revised.mastered, false);
  assert.equal(revised.adaptive?.confirmed, false);
  assert.equal(stateAt("o", revised, new Date(at(2))).confirmationPending, true);
  assert.equal(revised.adaptive?.progress, 100);
  const expanded = payload({ confirmed: false });
  expanded.rubric.criteria[0].description = "Explain continuity including the impulse-source exception";
  expanded.evidence[0].help = "hint";
  assert.equal(applyAssessment(first, assessment(2, expanded)).mastered, false, "changing a definition without its version cannot preserve confirmation either");
});

test("entering adaptive policy after a legacy unflag preserves the supported display and suppression", () => {
  let acc = applyConfusion(EMPTY_ACCUMULATOR, flag);
  for (const n of [2, 3, 4]) acc = applyAnswer(acc, answer(n, { policyVersion: undefined }), options);
  acc = applyUnflag(acc, { kind: "unflag", id: "legacy-unflag", at: at(5), courseId: "c", topicId: "t", objectiveId: "o" });
  const before = masteryPercent(stateAt("o", acc, new Date(at(6))));
  acc = applyAnswer(acc, answer(6), options);
  const state = stateAt("o", acc, new Date(at(6)));
  assert.equal(state.status, "verified");
  assert.equal(state.confirmationPending, false);
  assert.equal(state.learningProgress, before);
});


test("an explained reassessment can confirm the objective from the same partial performance without another retrieval", () => {
  const performance = answer(1, { outcome: "partial", grader: "self" });
  const before = applyAnswer(EMPTY_ACCUMULATOR, performance, options);
  const a = payload();
  a.evidence[0].eventId = performance.id;
  a.evidence[0].reassessmentReason = "The whole problem was self-marked partial for arithmetic; its quoted reasoning demonstrates this objective.";
  const after = applyAssessment(before, { ...assessment(1, a), at: at(1, 13) });
  assert.equal(stateAt("o", after, new Date(at(1, 13))).status, "mastered");
  assert.equal(after.card?.reps, before.card?.reps);
});

test("a stored rubric read back with its keys in another order still counts as unchanged (keeps confirmation)", () => {
  let acc = applyAssessment(EMPTY_ACCUMULATOR, assessment(1));
  // As a jsonb snapshot returns it: object keys reordered.
  acc = JSON.parse(JSON.stringify(acc, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v)));
  acc = applyAssessment(acc, { ...assessment(2, { confirmed: false, idempotencyKey: "same" }), id: "assessment-2b" });
  assert.equal(stateAt("o", acc, new Date(at(2))).status, "verified");
  assert.equal(acc.adaptive?.confirmed, true);
});

test("History and the progress note tell 100% unconfirmed from mastered, and say a dropped assessment is pending", () => {
  const helped = assessment(1, { confirmed: false, evidence: [{ ...payload().evidence[0], help: "hint" }] });
  const proof = assessment(2, { idempotencyKey: "two", expectedRevision: 1, evidence: [{ ...payload().evidence[0], id: "proof-2", quote: "Current is C dv/dt, so a step in v needs infinite current." }], judgments: [{ ...payload().judgments[0], evidenceIds: ["proof-2"] }] });
  const h = objectiveHistory("o", [helped, proof], options);
  assert.deepEqual(h.map((x) => [x.before, x.after, x.confirmationPendingAfter]), [[0, 100, true], [100, 100, false]]);
  const pending = stateAt("o", replayObjective("o", [helped], options), new Date(at(3)));
  assert.equal(progressNote(pending), "Confirmation needed");
  assert.equal(progressNote(stateAt("o", replayObjective("o", [helped, proof], options), new Date(at(3)))), null);
  const graded = answer(1, { grader: "rubric" });
  assert.equal(progressNote(stateAt("o", replayObjective("o", [graded], options), new Date(Date.parse(graded.at) + 60_000))), "Assessment pending");
  assert.equal(progressNote(stateAt("o", replayObjective("o", [graded], options), new Date(at(3)))), null, "a judgment that never came stops showing");
  assert.equal(progressNote(undefined), null);
});
