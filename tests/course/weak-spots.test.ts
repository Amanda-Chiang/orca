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
      { objective: "Find the final voltage", topicId: "nope" },
      { objective: "Find the final voltage" },
    ],
    ids(),
  );
  assert.deepEqual(outcomes[0], { status: "created", objectiveId: "new-1", topicId: "t-rc", newTopic: false });
  assert.equal(outcomes[1].status, "refused");
  assert.equal(outcomes[2].status, "refused");
});
