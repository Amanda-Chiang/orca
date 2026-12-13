import test from "node:test";
import assert from "node:assert/strict";
import type { Objective, Topic } from "../../src/lib/data.ts";
import { planWeakSpots, type WeakSpotStructure } from "../../src/lib/course/weak-spots.ts";

const topic = (id: string, name: string, extra: Partial<Topic> = {}): Topic => ({ id, name, review: "confirmed", pos: { x: 1, y: 1 }, ...extra });
const objective = (id: string, topicId: string, name: string, extra: Partial<Objective> = {}): Objective => ({ id, topicId, name, description: "", origin: "material", review: "confirmed", materialId: "m1", runId: "r1", signals: [], ...extra });

function course(): WeakSpotStructure {
  return {
    topics: [topic("t-rc", "RC Circuits"), topic("t-gone", "Phasors", { review: "archived" }), topic("t-old", "Old name", { review: "archived", mergedInto: "t-rc" })],
    objectives: {
      "o-tau": objective("o-tau", "t-rc", "Find the time constant of an RC circuit"),
      "o-del": objective("o-del", "t-rc", "Draw a Bode plot", { review: "archived" }),
      "o-removed": objective("o-removed", "t-rc", "Use Laplace transforms", { review: "archived", archivedWithMaterial: true }),
    },
  };
}
const ids = () => {
  let n = 0;
  return () => `new-${++n}`;
};

test("a weak spot under an existing topic is a proposed, inferred objective from the connector", () => {
  const { after, outcomes } = planWeakSpots(course(), [{ objective: "Find the voltage across a charging capacitor", topicId: "t-rc" }], ids());
  assert.deepEqual(outcomes, [{ status: "created", objectiveId: "new-1", topicId: "t-rc", newTopic: false }]);
  assert.deepEqual(after.objectives["new-1"], { id: "new-1", topicId: "t-rc", name: "Find the voltage across a charging capacitor", description: "", origin: "inferred", review: "proposed", materialId: null, runId: null, signals: [], addedBy: "connector" });
  assert.equal(after.topics.length, 3, "no topic made");
});

test("a weak spot on a new topic makes the topic with it, proposed and on the trail", () => {
  const before = course();
  const { after, outcomes } = planWeakSpots(before, [{ objective: "Solve an RL transient", newTopic: { name: "RL Circuits", summary: "Inductors with resistors." } }], ids());
  assert.deepEqual(outcomes, [{ status: "created", objectiveId: "new-2", topicId: "new-1", newTopic: true }]);
  const made = after.topics.find((t) => t.id === "new-1")!;
  assert.equal(made.review, "proposed");
  assert.equal(made.addedBy, "connector");
  assert.equal(made.summary, "Inductors with resistors.");
  assert.notDeepEqual(made.pos, { x: 0, y: 0 }, "laid out on the trail");
  assert.equal(after.objectives["new-2"].topicId, "new-1", "the objective sits in the new topic");
  assert.equal(before.topics.length, 3, "the structure passed in isn't changed");
});

test("a new topic named like a live one (any casing or plural) uses it", () => {
  const { after, outcomes } = planWeakSpots(course(), [{ objective: "Find the initial current", newTopic: { name: "rc circuit", summary: "x" } }], ids());
  assert.deepEqual(outcomes, [{ status: "created", objectiveId: "new-1", topicId: "t-rc", newTopic: false }]);
  assert.equal(after.topics.length, 3);
});

test("an objective already in the topic is reused, not duplicated", () => {
  const { after, outcomes } = planWeakSpots(course(), [{ objective: "find the time constant of an RC circuit", topicId: "t-rc" }], ids());
  assert.deepEqual(outcomes, [{ status: "existing", objectiveId: "o-tau", topicId: "t-rc" }]);
  assert.equal(Object.keys(after.objectives).length, 3);
});

test("the same spot twice in one call is made once", () => {
  const { after, outcomes } = planWeakSpots(
    course(),
    [
      { objective: "Solve an RL transient", newTopic: { name: "RL Circuits", summary: "x" } },
      { objective: "Solve an RL transient", newTopic: { name: "RL circuits", summary: "x" } },
    ],
    ids(),
  );
  assert.deepEqual(outcomes, [
    { status: "created", objectiveId: "new-2", topicId: "new-1", newTopic: true },
    { status: "existing", objectiveId: "new-2", topicId: "new-1" },
  ]);
  assert.equal(after.topics.filter((t) => t.addedBy).length, 1);
});

test("what the student deleted is refused: an objective, a topic by id or by name", () => {
  const { after, outcomes } = planWeakSpots(
    course(),
    [
      { objective: "Draw a Bode plot", topicId: "t-rc" },
      { objective: "Add phasors", topicId: "t-gone" },
      { objective: "Add phasors", newTopic: { name: "Phasors", summary: "x" } },
    ],
    ids(),
  );
  assert.deepEqual(
    outcomes.map((o) => o.status),
    ["refused", "refused", "refused"],
  );
  assert.match((outcomes[0] as { reason: string }).reason, /deleted "Draw a Bode plot"/);
  assert.match((outcomes[1] as { reason: string }).reason, /removed the topic "Phasors"/);
  assert.deepEqual(after, { topics: course().topics, objectives: course().objectives }, "nothing changes");
});

test("an objective archived with its removed material isn't a rejection: it's made afresh", () => {
  const { outcomes } = planWeakSpots(course(), [{ objective: "Use Laplace transforms", topicId: "t-rc" }], ids());
  assert.deepEqual(outcomes, [{ status: "created", objectiveId: "new-1", topicId: "t-rc", newTopic: false }]);
});

test("a merged-away topic id stands for its survivor; an unknown topic or none at all is refused", () => {
  const { outcomes } = planWeakSpots(
    course(),
    [
      { objective: "Find the final voltage", topicId: "t-old" },
      { objective: "Find the initial current", topicId: "nope" },
      { objective: "Find the initial current" },
    ],
    ids(),
  );
  assert.deepEqual(outcomes[0], { status: "created", objectiveId: "new-1", topicId: "t-rc", newTopic: false });
  assert.equal(outcomes[1].status, "refused");
  assert.equal(outcomes[2].status, "refused");
});

test("keeping a chat's weak spot confirms it and the topic it made; deleting the last one archives that topic", async () => {
  const { keepChatSpot, deleteChatSpot } = await import("../../src/lib/course/ops.ts");
  const { pendingReview } = await import("../../src/lib/course/review.ts");
  const ids = ["t-new", "o-1", "o-2"];
  const { after } = planWeakSpots({ topics: [], objectives: {} }, [
    { objective: "Read a timing diagram", newTopic: { name: "Timing", summary: "Setup and hold." } },
    { objective: "Find the critical path", newTopic: { name: "Timing", summary: "Setup and hold." } },
  ], () => ids.shift()!);
  const s = { ...after, bank: {} };
  const pending = pendingReview(s.topics, s.objectives);
  assert.deepEqual(pending.fromChat.map((o) => o.id).sort(), ["o-1", "o-2"]);
  assert.equal(pending.topics.length, 0, "the chat's topic isn't listed again under New topics");
  assert.equal(pending.count, 2);

  const kept = keepChatSpot(s, "o-1");
  assert.equal(kept.objectives["o-1"].review, "confirmed");
  assert.equal(kept.topics[0].review, "confirmed", "keeping one keeps the topic the chat made");
  assert.equal(kept.objectives["o-2"].review, "proposed", "the other still waits");

  const one = deleteChatSpot(s, "o-1");
  assert.equal(one.objectives["o-1"].review, "archived");
  assert.equal(one.topics[0].review, "proposed", "the topic stays while another weak spot lives in it");
  const both = deleteChatSpot(one, "o-2");
  assert.equal(both.topics[0].review, "archived", "the topic goes with its last weak spot");
  assert.equal(pendingReview(both.topics, both.objectives).count, 0);
});

test("objectives are matched across the course: merged across topics, or deleted under another topic", () => {
  const s = course();
  s.topics.push(topic("t-amp", "Op-amps"));
  s.objectives["o-gain"] = objective("o-gain", "t-amp", "Find an inverting amplifier's gain");
  // Merged from RC Circuits into Op-amps: its survivor lives in another topic.
  s.objectives["o-dup"] = objective("o-dup", "t-rc", "Find the gain of an inverting amp", { review: "archived", mergedInto: "o-gain" });
  const { after, outcomes } = planWeakSpots(
    s,
    [
      { objective: "Find the gain of an inverting amp", topicId: "t-rc" },
      { objective: "Draw a Bode plot", topicId: "t-amp" },
      { objective: "Find the time constant of an RC circuit", newTopic: { name: "Transients", summary: "x" } },
    ],
    ids(),
  );
  assert.deepEqual(outcomes[0], { status: "existing", objectiveId: "o-gain", topicId: "t-amp" }, "a merge across topics is followed, not a crash");
  assert.equal(outcomes[1].status, "refused", "deleted under RC Circuits stays deleted when filed under Op-amps");
  assert.deepEqual(outcomes[2], { status: "existing", objectiveId: "o-tau", topicId: "t-rc" }, "an existing objective is flagged where it is");
  assert.equal(after.topics.length, s.topics.length, "and no topic is made for it");
});

test("a chat topic left with no weak spot waiting is listed under New topics, not hidden", async () => {
  const { rejectObjective } = await import("../../src/lib/course/ops.ts");
  const { pendingReview } = await import("../../src/lib/course/review.ts");
  const order = ["t-new", "o-1"];
  const { after } = planWeakSpots({ topics: [], objectives: {} }, [{ objective: "Read a timing diagram", newTopic: { name: "Timing", summary: "Setup and hold." } }], () => order.shift()!);
  // Rejected from the Objectives page (rejectObjective, not Review's Delete): the topic stays proposed and empty.
  const s = rejectObjective({ ...after, bank: {} }, "o-1");
  const pending = pendingReview(s.topics, s.objectives);
  assert.equal(pending.fromChat.length, 0);
  assert.deepEqual(pending.topics.map((t) => t.id), ["t-new"], "so the student can reject or keep it");
});
