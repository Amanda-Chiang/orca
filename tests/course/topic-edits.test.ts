import test from "node:test";
import assert from "node:assert/strict";
import type { Objective, Topic } from "../../src/lib/data.ts";
import { applyTopicEdits } from "../../src/lib/course/topic-edits.ts";
import type { CourseStructure } from "../../src/lib/course/ops.ts";

const topic = (id: string, name: string, extra: Partial<Topic> = {}): Topic => ({ id, name, review: "confirmed", pos: { x: 1, y: 1 }, ...extra });
const objective = (id: string, topicId: string, name: string, extra: Partial<Objective> = {}): Objective => ({ id, topicId, name, description: "", origin: "material", review: "confirmed", materialId: "m1", runId: "r1", signals: [], ...extra });

function course(): CourseStructure {
  return {
    topics: [
      topic("t-alg", "Boolean Algebra"),
      topic("t-km", "Karnaugh Maps", { review: "proposed" }),
      topic("t-k2", "K Maps", { review: "proposed", uncertain: { candidateId: "t-km", reasoning: "Same thing." } }),
      topic("t-chat", "Timing", { review: "proposed", addedBy: "connector" }),
    ],
    objectives: {
      "o-abs": objective("o-abs", "t-alg", "Simplify with absorption"),
      "o-grp": objective("o-grp", "t-km", "Group ones on a K-map", { review: "proposed" }),
      "o-dc": objective("o-dc", "t-k2", "Use don't-cares", { review: "proposed" }),
      "o-chat": objective("o-chat", "t-chat", "Read a timing diagram", { review: "proposed", origin: "inferred", materialId: null, addedBy: "connector" }),
    },
    bank: { "t-alg": [], "t-km": [], "t-k2": [], "t-chat": [] },
  };
}

test("review from the chat: confirm, reject, restore and rename a topic, as the app does", () => {
  const r = applyTopicEdits(course(), [
    { action: "confirm", topicId: "t-km" },
    { action: "rename", topicId: "t-km", name: "K-maps" },
    { action: "reject", objectiveId: "o-abs" },
    { action: "restore", objectiveId: "o-abs" },
  ]);
  assert.ok("after" in r);
  const km = r.after.topics.find((t) => t.id === "t-km")!;
  assert.deepEqual([km.review, km.name], ["confirmed", "K-maps"]);
  assert.equal(r.after.objectives["o-grp"].review, "confirmed", "confirming a topic confirms its proposed objectives");
  assert.equal(r.after.objectives["o-abs"].review, "confirmed", "restored");
  assert.equal(r.done.length, 4);
});

test("confirming an uncertain topic keeps it separate; merging moves its objectives into the other", () => {
  const kept = applyTopicEdits(course(), [{ action: "confirm", topicId: "t-k2" }]);
  assert.ok("after" in kept);
  const k2 = kept.after.topics.find((t) => t.id === "t-k2")!;
  assert.deepEqual([k2.review, k2.uncertain], ["confirmed", undefined]);
  const merged = applyTopicEdits(course(), [{ action: "merge", topicId: "t-k2", intoTopicId: "t-km" }]);
  assert.ok("after" in merged);
  assert.equal(merged.after.topics.find((t) => t.id === "t-k2")!.mergedInto, "t-km");
  assert.equal(merged.after.objectives["o-dc"].topicId, "t-km");
});

test("a chat weak spot confirmed or rejected from the chat is kept or deleted as Review does", () => {
  const kept = applyTopicEdits(course(), [{ action: "confirm", objectiveId: "o-chat" }]);
  assert.ok("after" in kept);
  assert.equal(kept.after.topics.find((t) => t.id === "t-chat")!.review, "confirmed", "its chat topic is kept with it");
  const gone = applyTopicEdits(course(), [{ action: "reject", objectiveId: "o-chat" }]);
  assert.ok("after" in gone);
  assert.equal(gone.after.topics.find((t) => t.id === "t-chat")!.review, "archived", "its chat topic goes with its last weak spot");
});

test("merging objectives points the loser at the survivor; a merged id can't be edited, but a merge target follows merges", () => {
  const r = applyTopicEdits(course(), [
    { action: "merge", objectiveId: "o-dc", intoObjectiveId: "o-grp" },
    { action: "merge", topicId: "t-k2", intoTopicId: "t-km" },
  ]);
  assert.ok("after" in r);
  assert.equal(r.after.objectives["o-dc"].mergedInto, "o-grp");
  const again = applyTopicEdits(r.after, [{ action: "rename", topicId: "t-k2", name: "x" }]);
  assert.ok("refused" in again && /merged into "Karnaugh Maps"/.test(again.refused.reason));
  const follow = applyTopicEdits(r.after, [{ action: "merge", topicId: "t-chat", intoTopicId: "t-k2" }]);
  assert.ok("after" in follow && follow.after.topics.find((t) => t.id === "t-chat")!.mergedInto === "t-km");
});

test("the first change that can't be made refuses the whole list, with its index and why", () => {
  const cases: Array<[Parameters<typeof applyTopicEdits>[1], RegExp]> = [
    [[{ action: "confirm", topicId: "t-km" }, { action: "confirm", topicId: "nope" }], /No such topic/],
    [[{ action: "reject", topicId: "t-km" }, { action: "reject", topicId: "t-km" }], /already rejected/],
    [[{ action: "reject", topicId: "t-km" }, { action: "confirm", objectiveId: "o-grp" }], /restore it first/],
    [[{ action: "restore", topicId: "t-alg" }], /isn't rejected/],
    [[{ action: "merge", topicId: "t-km", intoTopicId: "t-km" }], /into itself/],
    [[{ action: "reject", topicId: "t-alg" }, { action: "merge", topicId: "t-km", intoTopicId: "t-alg" }], /merge into a live topic/],
    [[{ action: "merge", objectiveId: "o-dc", intoObjectiveId: "o-grp" }, { action: "merge", objectiveId: "o-grp", intoObjectiveId: "o-dc" }], /merged into/],
    [[{ action: "rename", topicId: "t-alg", name: "   " }], /needs a name/],
  ];
  for (const [edits, reason] of cases) {
    const r = applyTopicEdits(course(), edits);
    assert.ok("refused" in r, JSON.stringify(edits));
    assert.equal(r.refused.index, edits.length - 1);
    assert.match(r.refused.reason, reason);
  }
});
