/**
 * Rules v8 (owner, 2026-12-13): choice and exact answers in the app confirm an objective by a fixed
 * rule, no model: correct, unaided answers to two different questions with no miss after the first.
 * The first sets learning progress to at least 50. Prose and connector answers never use it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_ACCUMULATOR, MASTERY_RULES, adaptiveOf, applyAssessment, applyEvidence, replayObjective, stateAt } from "../../src/lib/mastery/objective-state.ts";
import { objectiveHistory } from "../../src/lib/mastery/history.ts";
import { citesNewEvidence, evidenceKey, validateAssessment } from "../../src/lib/mastery/assessment.ts";
import { masteryPercent, percentText } from "../../src/lib/mastery/percent.ts";
import type { AnswerEvent, AssessmentEvent, AssessmentPayload, EvidenceEvent } from "../../src/lib/mastery/types.ts";

const at = (day: number, hour = 12) => new Date(Date.UTC(2027, 1, day, hour)).toISOString();
const options = { hasMechanismQuestions: true, dayKey: (iso: string) => iso.slice(0, 10) };
let n = 0;
const answer = (questionId: string, day: number, over: Partial<AnswerEvent> = {}): AnswerEvent => ({ kind: "answer", id: `a${++n}`, at: new Date(Date.parse(at(day, 8)) + n * 60_000).toISOString(), courseId: "c", topicId: "t", objectiveId: "o", questionId, tier: null, outcome: "correct", grader: "choice", source: "quiz", sessionId: "s", policyVersion: 2, ...over });
const fold = (events: EvidenceEvent[]) => replayObjective("o", events, options);
const read = (events: EvidenceEvent[]) => stateAt("o", fold(events), new Date(events.at(-1)!.at));

test("two different questions right, unaided, confirm mastery at 100", () => {
  assert.equal(MASTERY_RULES.ruleConfirmQuestions, 2);
  const first = read([answer("q1", 1)]);
  assert.equal(first.learningProgress, 50);
  assert.equal(first.status, "verified");
  assert.equal(first.assessmentPending, false, "no model assesses a choice answer, so nothing waits");
  const events = [answer("q1", 1), answer("q2", 1, { grader: "exact" })];
  const s = read(events);
  // Never flagged: confirmed reads as verified and is never due (weak points first).
  assert.equal(s.status, "verified");
  assert.equal(s.learningProgress, 100);
  assert.equal(s.confirmationPending, false);
  assert.equal(fold(events).adaptive?.progressBasis, "rule");
  assert.ok(fold(events).checkDueAt, "a spaced check is scheduled");
});

test("the same question answered twice counts once", () => {
  const s = read([answer("q1", 1), answer("q1", 2)]);
  assert.equal(s.status, "verified");
  assert.equal(s.learningProgress, 50);
});

test("a hinted or self-marked answer doesn't count", () => {
  for (const over of [{ help: "hint" as const }, { grader: "self" as const }]) {
    const s = read([answer("q1", 1), answer("q2", 1, over)]);
    assert.notEqual(s.status, "mastered", JSON.stringify(over));
    assert.equal(s.learningProgress, 50, JSON.stringify(over));
  }
  assert.equal(read([answer("q1", 1, { help: "hint" })]).learningProgress, null, "a hinted first answer sets no progress");
});

test("a miss between the two resets the count", () => {
  const s = read([answer("q1", 1), answer("q3", 1, { outcome: "incorrect" }), answer("q2", 2)]);
  assert.notEqual(s.status, "mastered");
  assert.equal(s.learningProgress, 50, "progress isn't lowered by the rule; the count restarts");
  const after = read([answer("q1", 1), answer("q3", 1, { outcome: "partial", grader: "exact" }), answer("q2", 2), answer("q4", 2)]);
  assert.equal(after.status, "mastered", "two different questions right after the miss confirm");
});

test("prose and connector answers never use the rule", () => {
  assert.notEqual(read([answer("q1", 1, { grader: "rubric" }), answer("q2", 1, { grader: "rubric" })]).status, "mastered");
  const chat = read([answer("q1", 1, { source: "connector" }), answer("q2", 1, { source: "connector" })]);
  assert.notEqual(chat.status, "mastered");
  assert.equal(chat.learningProgress ?? null, null);
});

const assessed = (day: number, progress: number): AssessmentEvent => {
  const assessment: AssessmentPayload = {
    idempotencyKey: `k${day}`, expectedRevision: 0, targetProgress: progress, confirmed: false, guideVersion: "1",
    rubric: { version: "v1", objective: "Simplify", criteria: [{ id: "c", description: "Simplify", required: true }] },
    judgments: [{ criterionId: "c", verdict: "partial", evidenceIds: ["e"], explanation: "Most of it." }],
    evidence: [{ id: "e", prompt: "Simplify x + xy.", quote: "x", help: "none", basis: "rubric" }],
    gaps: ["Name the law"], rationale: "Partly there.",
  };
  return { kind: "assessment", id: `as${day}`, at: at(day, 7), courseId: "c", topicId: "t", objectiveId: "o", source: "connector", sessionId: "chat", policyVersion: 2, assessment };
};

test("the first correct answer never lowers a higher assessed value", () => {
  let acc = applyAssessment(EMPTY_ACCUMULATOR, assessed(1, 80));
  acc = applyEvidence(acc, answer("q1", 2), options);
  assert.equal(stateAt("o", acc, new Date(at(2, 23))).learningProgress, 80);
  acc = applyEvidence(acc, answer("q2", 3), options);
  assert.equal(stateAt("o", acc, new Date(at(3, 23))).status, "verified");
  assert.equal(acc.adaptive?.confirmed, true);
});

test("replay is deterministic and a snapshot plus the rest equals a full replay", () => {
  const events = [answer("q1", 1), answer("q3", 2, { outcome: "incorrect" }), answer("q1", 3), answer("q2", 3, { help: "hint" }), answer("q4", 4)];
  assert.deepEqual(fold(events), fold([...events].reverse()));
  for (let split = 0; split <= events.length; split++) {
    const head = fold(events.slice(0, split));
    const tail = events.slice(split).reduce((acc, e) => applyEvidence(acc, e, options), head);
    assert.deepEqual(tail, fold(events), `split at ${split}`);
  }
  assert.equal(read(events).status, "mastered");
});

test("History says which answers moved progress by the rule", () => {
  const h = objectiveHistory("o", [answer("q1", 1), answer("q1", 2), answer("q2", 3)], options);
  assert.deepEqual(h.map((e) => e.rule ?? null), ["first", null, "confirmed"]);
  assert.deepEqual(h.map((e) => e.after), [50, 50, 100]);
});

const flagged = (day: number, flagSource: "manual" | "connector" = "manual"): EvidenceEvent => ({ kind: "confusion", id: `f${++n}`, at: new Date(Date.parse(at(day, 8)) + n * 60_000).toISOString(), courseId: "c", topicId: "t", objectiveId: "o", materialId: null, note: null, flagSource, page: null });

test("a struggled flag lowers progress to 50, not to zero, and undoes the rule's mastery; one new question right after it confirms again", () => {
  const confirmed = [flagged(1), answer("q1", 1), answer("q2", 1)];
  assert.equal(read(confirmed).status, "mastered", "flagged first, so in rotation");
  const lost = [...confirmed, flagged(2)];
  const s = read(lost);
  assert.equal(s.learningProgress, MASTERY_RULES.struggledProgressCap);
  assert.equal(s.status, "learning");
  assert.equal(read([...lost, answer("q1", 3)]).status, "learning", "a question answered before the flag doesn't count again");
  const back = read([...lost, answer("q3", 3)]);
  assert.equal(back.status, "mastered");
  assert.equal(back.learningProgress, 100);
  assert.equal(read([flagged(1), answer("q1", 1), flagged(2)]).learningProgress, 50, "never raises a lower value");
  assert.equal(read([answer("q1", 1), flagged(2, "connector")]).learningProgress, 50, "a check-me flag doesn't lower progress");
});

test("adaptive mixed-up: unaided misses on two different questions in a row; a confirmation clears it", () => {
  const mixed = [flagged(1), answer("q1", 1, { outcome: "incorrect" }), answer("q2", 1, { outcome: "incorrect" })];
  assert.equal(read(mixed).status, "mixed-up");
  assert.equal(read([flagged(1), answer("q1", 1, { outcome: "incorrect" }), answer("q1", 2, { outcome: "incorrect" })]).status, "learning", "the same question twice isn't a mix-up");
  assert.equal(read([flagged(1), answer("q1", 1, { outcome: "incorrect" }), answer("q2", 1, { outcome: "incorrect", help: "hint" })]).status, "learning", "a hinted miss doesn't count");
  assert.equal(read([flagged(1), answer("q1", 1, { outcome: "incorrect" }), answer("q2", 1, { outcome: "correct", help: "shown" })]).status, "mixed-up", "an answer seen first is a miss that counts, as in v1");
  assert.equal(read([...mixed, answer("q3", 2), answer("q4", 2)]).status, "mastered", "the rule's confirmation clears it");
});

test("only a rubric-graded app answer waits on an assessment; self-marked and chat answers show nothing extra", () => {
  assert.equal(read([answer("p1", 1, { grader: "rubric" })]).assessmentPending, true);
  assert.equal(read([answer("p1", 1, { grader: "self" })]).assessmentPending, false);
  assert.equal(read([answer("p1", 1, { grader: "rubric", source: "connector" })]).assessmentPending, false);
});

test("v1 answers give the adaptive part their old percent, so a chat assessment below it is a lowering", () => {
  const v1 = [flagged(1), answer("q1", 1, { policyVersion: 1 }), answer("q2", 1, { policyVersion: 1, outcome: "incorrect" })];
  const acc = fold(v1);
  assert.equal(acc.adaptive ?? null, null, "only v1 evidence so far");
  const start = adaptiveOf(acc, new Date(at(2, 8))).progress;
  assert.ok(start !== null && start > 0, "the old percent, not null");
  const lower = { ...assessed(3, 0).assessment, targetProgress: Math.max(0, start! - 10), judgments: [{ criterionId: "c", verdict: "not-demonstrated" as const, evidenceIds: ["e"], explanation: "Not shown." }] };
  assert.equal(citesNewEvidence(lower, { progress: start, cited: [] }), true, "lowering the old percent on new evidence");
  assert.equal(citesNewEvidence(lower, { progress: null, cited: [] }), false, "read as a raise from nothing, it would be refused");
});

/** An assessment on day `day` with the given target, confirmation, gaps and verdict. */
const judged = (day: number, over: Partial<AssessmentPayload>, verdict: "demonstrated" | "partial" | "not-demonstrated" = "demonstrated", help: "none" | "hint" = "none"): AssessmentEvent => {
  const base = assessed(day, 100);
  return { ...base, id: `j${day}${verdict}${help}`, assessment: { ...base.assessment, gaps: [], judgments: [{ criterionId: "c", verdict, evidenceIds: ["e"], explanation: "x" }], evidence: [{ id: "e", prompt: `Day ${day}`, quote: "x", help, basis: "rubric" }], ...over } };
};

test("a confirmation stands while an assessment still shows every required part, whatever its rubric or help", () => {
  const ruled = [flagged(1), answer("q1", 1), answer("q2", 1)];
  assert.equal(read(ruled).status, "mastered", "the rule confirmed it, with no rubric");
  const hinted = [...ruled, judged(2, { targetProgress: 100, confirmed: false }, "demonstrated", "hint")];
  assert.equal(read(hinted).status, "mastered", "100, every part shown, a hint reported honestly: still mastered");
  const newRubric = judged(3, { targetProgress: 100, confirmed: false, rubric: { version: "v2", objective: "Simplify", criteria: [{ id: "c", description: "Simplify fully", required: true }] } });
  assert.equal(read([...ruled, newRubric]).status, "mastered", "a new rubric version that still shows everything keeps it");
  const lower = judged(4, { targetProgress: 60, confirmed: false, gaps: ["Name the law"] }, "not-demonstrated");
  assert.equal(read([...ruled, lower]).status, "learning", "a lower judgment takes it away");
});

test("taking a confirmation away needs new evidence, even at the same progress", () => {
  const away = judged(2, { targetProgress: 100, confirmed: false, gaps: ["Name the law"] }, "partial").assessment;
  const keyOf = evidenceKey(away.evidence[0]);
  assert.equal(citesNewEvidence(away, { progress: 100, confirmed: true, cited: [keyOf] }), false, "same evidence: refused");
  assert.equal(citesNewEvidence(away, { progress: 100, confirmed: true, cited: [] }), true, "new evidence of any verdict: accepted");
  const keeps = judged(2, { targetProgress: 100, confirmed: false }).assessment;
  assert.equal(citesNewEvidence(keeps, { progress: 100, confirmed: true, cited: [evidenceKey(keeps.evidence[0])] }), true, "keeping it needs nothing new");
});

test("a chat assessment with a null target shows nothing pending; a grader's judgment waits at most assessmentWaitMs", () => {
  const unsure = judged(2, { targetProgress: null, confirmed: false, gaps: ["Not enough to tell"] }, "partial");
  assert.equal(read([flagged(1), unsure]).assessmentPending, false);
  const prose = answer("p1", 3, { grader: "rubric" });
  const acc = fold([flagged(1), prose]);
  assert.equal(stateAt("o", acc, new Date(Date.parse(prose.at) + 60_000)).assessmentPending, true);
  assert.equal(stateAt("o", acc, new Date(Date.parse(prose.at) + MASTERY_RULES.assessmentWaitMs + 1)).assessmentPending, false, "a dropped judgment stops showing");
});

test("progress not judged yet is null and shows as —, never 0%", () => {
  const s = read([answer("q1", 1, { source: "connector" })]);
  assert.equal(s.learningProgress ?? null, null);
  assert.equal(masteryPercent(s), null);
  assert.equal(percentText(masteryPercent(s)), "—");
});

test("stored assessments read under any guide version; new ones must follow the current guide", () => {
  const old = { ...assessed(1, 60).assessment, guideVersion: "0" };
  assert.equal(validateAssessment(old).ok, true);
  assert.equal(validateAssessment(old, true).ok, false);
  assert.equal(validateAssessment(assessed(1, 60).assessment, true).ok, true);
});
