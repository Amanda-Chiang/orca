/**
 * Mastery rules v6 (owner, 2026-12-13): the student can un-flag a weak spot from the List view or
 * Review. It leaves rotation at once (unseen, or verified if Orca once graded it fully right) and is
 * never due; the next miss or flag puts it back.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { replayObjective, stateAt } from "../../src/lib/mastery/objective-state.ts";
import type { AnswerEvent, ConfusionEvent, EvidenceEvent, MarkEvent, UnflagEvent } from "../../src/lib/mastery/types.ts";

const day = (n: number, hour = 12) => new Date(Date.UTC(2027, 0, n, hour)).toISOString();
const options = { hasMechanismQuestions: false, dayKey: (iso: string) => iso.slice(0, 10) };

let seq = 0;
const unflag = (when: string): UnflagEvent => ({ kind: "unflag", id: `u${++seq}`, at: when, courseId: "c", topicId: "t", objectiveId: "o" });
const mark = (when: string): MarkEvent => ({ kind: "mark", id: `m${++seq}`, at: when, courseId: "c", topicId: "t", objectiveId: "o" });
const flag = (when: string, flagSource: ConfusionEvent["flagSource"] = "manual"): ConfusionEvent => ({ kind: "confusion", id: `f${++seq}`, at: when, courseId: "c", topicId: "t", objectiveId: "o", materialId: null, note: null, flagSource, page: null });
const answer = (questionId: string, when: string, over: Partial<AnswerEvent> = {}): AnswerEvent => ({
  kind: "answer",
  id: `a${++seq}`,
  at: when,
  courseId: "c",
  topicId: "t",
  objectiveId: "o",
  questionId,
  tier: null,
  outcome: "correct",
  grader: "choice",
  source: "quick-review",
  sessionId: when.slice(0, 10),
  ...over,
});
const stateOf = (events: EvidenceEvent[], now: string) => stateAt("o", replayObjective("o", events, options), new Date(now));

test("a flagged weak spot un-flagged is unseen and not due", () => {
  const s = stateOf([flag(day(1)), unflag(day(2))], day(3));
  assert.equal(s.status, "unseen");
  assert.equal(s.dueAt, null);
});

test("one answered fully right before reads verified once un-flagged", () => {
  const s = stateOf([answer("q1", day(1)), answer("q2", day(1, 13), { outcome: "incorrect" }), unflag(day(2))], day(3));
  assert.equal(s.status, "verified");
});

test("a mixed-up, a marked and a fading weak spot all leave rotation", () => {
  assert.equal(stateOf([answer("q1", day(1), { outcome: "incorrect" }), answer("q2", day(1, 13), { outcome: "incorrect" }), unflag(day(2))], day(3)).status, "unseen");
  const marked = stateOf([flag(day(1)), mark(day(2)), unflag(day(3))], day(30));
  assert.equal(marked.status, "unseen");
  assert.equal(marked.markedByStudent, false);
});

test("an open check flag is closed by the un-flag", () => {
  assert.equal(stateOf([flag(day(1), "connector"), unflag(day(2))], day(3)).status, "unseen");
});

test("a miss or a new flag after the un-flag puts it back in rotation", () => {
  assert.equal(stateOf([flag(day(1)), unflag(day(2)), answer("q1", day(3), { outcome: "incorrect" })], day(4)).status, "learning");
  assert.equal(stateOf([flag(day(1)), unflag(day(2)), flag(day(3))], day(4)).status, "learning");
});

test("credit stays: an un-flag isn't an answer", () => {
  const s = stateOf([flag(day(1)), answer("q1", day(2)), unflag(day(3))], day(4));
  assert.equal(s.credit, 1);
});
