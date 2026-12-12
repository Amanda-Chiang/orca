import test from "node:test";
import assert from "node:assert/strict";
import type { Objective, Topic } from "../../src/lib/data.ts";
import { applyTopicEdits } from "../../src/lib/course/topic-edits.ts";
import type { CourseStructure } from "../../src/lib/course/ops.ts";
import { reviewList } from "../../src/lib/course/review.ts";
import { timerLine } from "../../src/lib/study-timer.ts";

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
  const cases: Array<[Parameters<typeof applyTopicEdits>[1], string, RegExp]> = [
    [[{ action: "confirm", topicId: "t-km" }, { action: "confirm", topicId: "nope" }], "no-item", /No such topic/],
    [[{ action: "reject", topicId: "t-km" }, { action: "reject", topicId: "t-km" }], "archived", /already rejected/],
    [[{ action: "reject", topicId: "t-km" }, { action: "confirm", objectiveId: "o-grp" }], "archived", /restore it first/],
    [[{ action: "restore", topicId: "t-alg" }], "not-archived", /isn't rejected/],
    [[{ action: "merge", topicId: "t-km", intoTopicId: "t-km" }], "self-merge", /into itself/],
    [[{ action: "reject", topicId: "t-alg" }, { action: "merge", topicId: "t-km", intoTopicId: "t-alg" }], "archived", /merge into a live topic/],
    [[{ action: "merge", objectiveId: "o-dc", intoObjectiveId: "o-grp" }, { action: "merge", objectiveId: "o-grp", intoObjectiveId: "o-dc" }], "self-merge", /was already merged into "Group ones on a K-map"/],
    [[{ action: "merge", topicId: "t-k2", intoTopicId: "t-km" }, { action: "reject", topicId: "t-k2" }], "merged", /merged into "Karnaugh Maps"/],
    [[{ action: "rename", topicId: "t-alg", name: "   " }], "op-guard", /needs a name/],
  ];
  for (const [edits, code, reason] of cases) {
    const r = applyTopicEdits(course(), edits);
    assert.ok("refused" in r, JSON.stringify(edits));
    assert.equal(r.refused.index, edits.length - 1);
    assert.equal(r.refused.code, code, JSON.stringify(edits));
    assert.match(r.refused.reason, reason);
  }
});

test("a merge settles the duplicate question it answers, and repoints one that named the loser", () => {
  // K Maps asks "same as Karnaugh Maps?"; merging Karnaugh Maps into K Maps answers it: they're one.
  const reverse = applyTopicEdits(course(), [{ action: "merge", topicId: "t-km", intoTopicId: "t-k2" }]);
  assert.ok("after" in reverse);
  assert.equal(reverse.after.topics.find((t) => t.id === "t-k2")!.uncertain, undefined, "no stale question pointing at a merged-away topic");
  // A third topic asking about the loser now asks about the survivor.
  const third = { ...course(), topics: [...course().topics, topic("t-kk", "Kmaps", { review: "proposed", uncertain: { candidateId: "t-km", reasoning: "Same." } })], bank: { ...course().bank, "t-kk": [] } };
  const moved = applyTopicEdits(third, [{ action: "merge", topicId: "t-km", intoTopicId: "t-alg" }]);
  assert.ok("after" in moved);
  assert.equal(moved.after.topics.find((t) => t.id === "t-kk")!.uncertain?.candidateId, "t-alg");
  // The same for objectives: one asking about its merge target is settled, a third repointed.
  const objs = { ...course(), objectives: { ...course().objectives, "o-dc": { ...course().objectives["o-dc"], uncertain: { candidateId: "o-grp", reasoning: "Same." } }, "o-x": objective("o-x", "t-km", "Group ones", { review: "proposed", uncertain: { candidateId: "o-grp", reasoning: "Same." } }) } };
  const om = applyTopicEdits(objs, [{ action: "merge", objectiveId: "o-grp", intoObjectiveId: "o-dc" }]);
  assert.ok("after" in om);
  assert.equal(om.after.objectives["o-dc"].uncertain, undefined);
  assert.equal(om.after.objectives["o-x"].uncertain?.candidateId, "o-dc");
  // Merging the duplicate into the one it asks about is Review's "Same".
  const same = applyTopicEdits(objs, [{ action: "merge", objectiveId: "o-dc", intoObjectiveId: "o-grp" }]);
  assert.ok("after" in same);
  assert.deepEqual([same.after.objectives["o-dc"].mergedInto, same.after.objectives["o-dc"].uncertain], ["o-grp", undefined]);
});

test("restore: a merged objective comes back on its own; one under a rejected topic waits for the topic", () => {
  const merged = applyTopicEdits(course(), [{ action: "merge", objectiveId: "o-dc", intoObjectiveId: "o-grp" }]);
  assert.ok("after" in merged);
  const back = applyTopicEdits(merged.after, [{ action: "restore", objectiveId: "o-dc" }]);
  assert.ok("after" in back);
  assert.equal(back.after.objectives["o-dc"].mergedInto, undefined);
  const underRejected = applyTopicEdits(course(), [{ action: "reject", topicId: "t-km" }, { action: "restore", objectiveId: "o-grp" }]);
  assert.ok("refused" in underRejected);
  assert.equal(underRejected.refused.code, "archived");
  assert.match(underRejected.refused.reason, /restore the topic first/);
});

test("reviewList: what waits, as Review shows it, each list capped, a missing candidate named plainly", () => {
  const s = course();
  const list = reviewList(s.topics, { ...s.objectives, "o-gone": objective("o-gone", "t-km", "Old", { review: "proposed", uncertain: { candidateId: "o-missing", reasoning: "?" } }) }, 1);
  assert.equal(list.topics.length, 1, "capped at the limit");
  assert.ok(list.count > 1, "count is the whole queue, not the capped list");
  assert.equal(list.duplicates.length, 1);
  const all = reviewList(s.topics, { ...s.objectives, "o-gone": objective("o-gone", "t-km", "Old", { review: "proposed", uncertain: { candidateId: "o-missing", reasoning: "?" } }) });
  assert.equal(all.duplicates.find((d) => d.kind === "topic")!.candidate, "Karnaugh Maps");
  assert.equal(all.duplicates.find((d) => d.id === "o-gone")!.candidate, "an objective no longer in the course");
  assert.deepEqual(all.fromChat.map((c) => [c.objectiveId, c.topic]), [["o-chat", "Timing"]]);
});

test("timerLine: whole minutes so far, never past the 4-hour cap", () => {
  const t = { id: "t", courseId: "c", examId: null, startedAt: "2026-12-12T10:00:00.000Z", endedAt: null };
  assert.equal(timerLine(t, new Date("2026-12-12T10:00:59.000Z")).minutes, 0);
  assert.equal(timerLine(t, new Date("2026-12-12T10:42:30.000Z")).minutes, 42);
  assert.equal(timerLine(t, new Date("2026-12-12T20:00:00.000Z")).minutes, 240);
  assert.equal(timerLine({ ...t, endedAt: "2026-12-12T10:30:00.000Z" }, new Date("2026-12-12T20:00:00.000Z")).minutes, 30, "a stopped timer's own end");
});
