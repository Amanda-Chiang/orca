import test from "node:test";
import assert from "node:assert/strict";
import { type ChangeRow, changeLabel, masteryMove } from "../../src/lib/connector/recap.ts";
import { attribution } from "../../src/lib/mastery/attribution.ts";
import { stateAt } from "../../src/lib/mastery/objective-state.ts";
import { rebuild, type CourseView } from "../../src/lib/mastery/snapshots.ts";
import type { AnswerEvent, ConfusionEvent, EvidenceEvent, ObjectiveInfo, UnflagEvent } from "../../src/lib/mastery/types.ts";

/* ── changeLabel ── */

const EXAM = "e0000000-0000-4000-8000-000000000001";
const TOPIC = "70000000-0000-4000-8000-000000000001";
const TARGET = "70000000-0000-4000-8000-000000000002";
const OBJ = "f0000000-0000-4000-8000-000000000001";
const COURSE = "c0000000-0000-4000-8000-000000000001";
const OWNER = "10000000-0000-4000-8000-000000000001";

const row = (table: string, rowId: string, columns: string[], before: Record<string, unknown> = {}, after: Record<string, unknown> = {}, over: Partial<ChangeRow> = {}): ChangeRow => ({
  table,
  rowId,
  courseId: table === "profiles" ? null : COURSE,
  op: "update",
  columns,
  before,
  after,
  at: "2026-12-13T10:00:00.000Z",
  tool: null,
  requestId: null,
  ...over,
});
const names = new Map([
  [EXAM, "Midterm 2"],
  [TOPIC, "Caches"],
  [TARGET, "Memory"],
  [OBJ, "Trace a cache miss"],
  [COURSE, "B"],
]);

test("changeLabel names exam changes", () => {
  assert.equal(changeLabel(row("exams", EXAM, ["title"], { title: "Midterm 1" }, { title: "Midterm 2" }), names), 'Exam renamed "Midterm 1" → "Midterm 2"');
  assert.equal(changeLabel(row("exams", EXAM, ["date"], { date: "2026-12-14" }, { date: "2026-12-21" }), names), 'Exam "Midterm 2" moved to 2026-12-21');
  assert.equal(changeLabel(row("exams", EXAM, ["cramming"], { cramming: false }, { cramming: true }), names), 'Started cramming for "Midterm 2"');
  assert.equal(changeLabel(row("exams", EXAM, ["cramming"], { cramming: true }, { cramming: false }), names), 'Stopped cramming for "Midterm 2"');
  assert.equal(changeLabel(row("exams", EXAM, ["scope"]), names), 'Changed what "Midterm 2" covers');
  assert.equal(changeLabel(row("exams", EXAM, [], { title: "Midterm 2", date: "2026-12-21", cramming: false }, {}, { op: "delete" }), new Map()), 'Removed exam "Midterm 2"');
  assert.equal(changeLabel(row("exams", EXAM, ["cramming", "scope"], { cramming: false }, { cramming: true }), names), 'Started cramming for "Midterm 2"; Changed what "Midterm 2" covers', "one row, every column it changed");
});

test("changeLabel names topic and objective reviews, renames, merges and moves", () => {
  assert.equal(changeLabel(row("topics", TOPIC, ["review"], { review: "proposed" }, { review: "confirmed" }), names), 'Confirmed topic "Caches"');
  assert.equal(changeLabel(row("topics", TOPIC, ["review"], { review: "proposed" }, { review: "archived" }), names), 'Rejected topic "Caches"');
  assert.equal(changeLabel(row("topics", TOPIC, ["review"], { review: "archived" }, { review: "proposed" }), names), 'Restored topic "Caches"');
  assert.equal(changeLabel(row("topics", TOPIC, ["name"], { name: "Caches" }, { name: "Cache memory" }), names), 'Renamed topic "Caches" → "Cache memory"');
  assert.equal(changeLabel(row("topics", TOPIC, ["merged_into", "review"], { merged_into: null, review: "confirmed" }, { merged_into: TARGET, review: "archived" }), names), 'Merged topic "Caches" into "Memory"', "a merge is one label, not a rejection too");
  assert.equal(changeLabel(row("objectives", OBJ, ["review"], { review: "proposed" }, { review: "confirmed" }), names), 'Confirmed objective "Trace a cache miss"');
  assert.equal(changeLabel(row("objectives", OBJ, ["review"], { review: "proposed" }, { review: "archived" }), names), 'Rejected objective "Trace a cache miss"');
  assert.equal(changeLabel(row("objectives", OBJ, ["name"], { name: "Old" }, { name: "Trace a cache miss" }), names), 'Renamed objective "Old" → "Trace a cache miss"');
  assert.equal(changeLabel(row("objectives", OBJ, ["merged_into"], {}, { merged_into: "f0000000-0000-4000-8000-000000000002" }), names), 'Merged objective "Trace a cache miss" into "(removed)"', "a target Orca can't name says so");
  assert.equal(changeLabel(row("objectives", OBJ, ["topic_id"], { topic_id: TOPIC }, { topic_id: TARGET }), names), 'Moved "Trace a cache miss" to topic "Memory"');
  assert.equal(changeLabel(row("objectives", OBJ, [], { name: "Trace a cache miss" }, {}, { op: "delete" }), new Map()), 'Removed objective "Trace a cache miss"');
});

test("changeLabel names course and account changes", () => {
  const course = (columns: string[], before: Record<string, unknown> = {}, after: Record<string, unknown> = {}) => row("courses", COURSE, columns, before, after);
  assert.equal(changeLabel(course(["name"], { name: "A" }, { name: "B" }), names), 'Renamed course "A" → "B"');
  assert.equal(changeLabel(course(["schedule"]), names), "Changed \"B\"'s class times or review days");
  assert.equal(changeLabel(course(["orca_notes"]), names), "Changed \"B\"'s Notes for Orca");
  assert.equal(changeLabel(course(["review_config"]), names), "Changed \"B\"'s review settings");
  const profile = (column: string) => row("profiles", OWNER, [column]);
  assert.equal(changeLabel(profile("orca_notes"), names), "Changed your Notes for Orca");
  assert.equal(changeLabel(profile("marker_notes"), names), "Changed how you mark confusion in your notes");
  assert.equal(changeLabel(profile("default_review_config"), names), "Changed your default review settings");
});

test("changeLabel: an unknown column says the table and column; the name falls back to (removed); a tool rides along", () => {
  assert.equal(changeLabel(row("topics", TOPIC, ["summary"]), names), "Changed topics (summary)");
  assert.equal(changeLabel(row("exams", "e0000000-0000-4000-8000-000000000009", ["scope"]), names), 'Changed what "(removed)" covers');
  assert.equal(changeLabel(row("topics", TOPIC, ["name"], { name: "A" }, { name: "B" }, { tool: "edit_topics", requestId: "r1" }), names), 'Renamed topic "A" → "B" (edit_topics)');
});

/* ── masteryMove ── */

const catalogue: Record<string, ObjectiveInfo> = {
  a: { id: "a", topicId: "t", name: "A", review: "confirmed" },
  b: { id: "b", topicId: "t", name: "B", review: "confirmed" },
  old: { id: "old", topicId: "t", name: "Old", review: "archived", mergedInto: "a" },
};
const bank = { t: [{ id: "qa1", objectiveId: "a" }, { id: "qa2", objectiveId: "a" }, { id: "qb1", objectiveId: "b" }] };
const view: CourseView = { attribution: attribution({ topicIds: ["t"], bank, catalogue }), dayKey: (iso) => iso.slice(0, 10) };
const START = "2026-12-12T10:00:00.000Z";
const NOW = new Date("2026-12-13T12:00:00.000Z");

let seq = 0;
const answer = (questionId: string, objectiveId: string, at: string, outcome: AnswerEvent["outcome"]): AnswerEvent => ({
  kind: "answer", id: `e${++seq}`, at, courseId: "c", topicId: "t", objectiveId, questionId, tier: null, outcome, grader: "choice", source: "connector", sessionId: "s",
});
const flag = (objectiveId: string, at: string): ConfusionEvent => ({ kind: "confusion", id: `e${++seq}`, at, courseId: "c", topicId: "t", objectiveId, materialId: null, note: null, flagSource: "manual", page: null });
const unflag = (objectiveId: string, at: string): UnflagEvent => ({ kind: "unflag", id: `e${++seq}`, at, courseId: "c", topicId: "t", objectiveId });

test("masteryMove: before is the state before the chat, after is now, results count the chat's answers", () => {
  const inChat = [answer("qa1", "a", "2026-12-12T10:05:00.000Z", "incorrect"), answer("qa2", "a", "2026-12-12T10:10:00.000Z", "correct")];
  const log: EvidenceEvent[] = [flag("a", "2026-12-10T09:00:00.000Z"), ...inChat];
  const move = masteryMove("a", "A", log, START, inChat, NOW, view);
  const expectBefore = stateAt("a", rebuild("a", log.slice(0, 1), view), new Date(START));
  const expectAfter = stateAt("a", rebuild("a", log, view), NOW);
  assert.equal(move.objectiveId, "a");
  assert.equal(move.name, "A");
  assert.deepEqual(move.before, { status: expectBefore.status, recall: expectBefore.recall });
  assert.equal(move.before.status, "learning", "flagged before the chat");
  assert.deepEqual(move.after, { status: expectAfter.status, recall: expectAfter.recall });
  assert.equal(typeof move.after.recall, "number", "answered: FSRS has a recall estimate");
  assert.deepEqual(move.results, { correct: 1, partial: 0, incorrect: 1 });
});

test("masteryMove: an objective with nothing before the chat starts unseen", () => {
  const inChat = [answer("qb1", "b", "2026-12-12T11:00:00.000Z", "partial")];
  const move = masteryMove("b", "B", inChat, START, inChat, NOW, view);
  assert.deepEqual(move.before, { status: "unseen", recall: null });
  assert.notEqual(move.after.status, "unseen");
  assert.deepEqual(move.results, { correct: 0, partial: 1, incorrect: 0 });
});

test("masteryMove: an event filed under an objective merged into another counts for the target", () => {
  const inChat = [flag("old", "2026-12-12T10:30:00.000Z")];
  const move = masteryMove("a", "A", inChat, START, inChat, NOW, view);
  assert.equal(move.before.status, "unseen");
  assert.equal(move.after.status, "learning", "the flag on the merged-away objective counts for a");
  assert.deepEqual(move.results, { correct: 0, partial: 0, incorrect: 0 }, "a flag isn't a result");
});

test("masteryMove: a flag made in the chat, then unflagged in the app, ends unseen", () => {
  const inChat = [flag("b", "2026-12-12T10:30:00.000Z")];
  const log = [...inChat, unflag("b", "2026-12-13T09:00:00.000Z")];
  const move = masteryMove("b", "B", log, START, inChat, NOW, view);
  assert.equal(move.before.status, "unseen");
  assert.equal(move.after.status, "unseen");
});
