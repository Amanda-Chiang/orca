import { test } from "node:test";
import assert from "node:assert/strict";
import type { Objective, Topic } from "../../src/lib/data.ts";
import { holdLikelyDuplicates } from "../../src/lib/course/chat-topics.ts";
import { planWeakSpots } from "../../src/lib/course/weak-spots.ts";

const topic = (id: string, name: string, review: Topic["review"] = "confirmed"): Topic => ({ id, name, review, pos: { x: 0, y: 0 } });
const objective = (id: string, topicId: string, name: string, review: Objective["review"] = "confirmed"): Objective => ({ id, topicId, name, description: "A long description that shares none of the words.", origin: "material", review, materialId: null, runId: null, signals: [] });
const structure = {
  topics: [topic("t1", "Flip-flops"), topic("t2", "Boolean algebra"), topic("t3", "Karnaugh maps", "archived")],
  objectives: {
    o1: objective("o1", "t1", "Trace a D flip-flop's output over clock cycles"),
    o2: objective("o2", "t2", "Simplify an expression with absorption"),
    o3: objective("o3", "t2", "Draw a mux from its truth table", "archived"),
  },
};

test("a name close to an existing topic or objective is held back with what it's close to; the rest goes through", () => {
  const { clean, held } = holdLikelyDuplicates(structure, [
    { newTopic: { name: "Flip-flop timing", summary: "When outputs change." }, objectives: [{ name: "Find a setup time violation" }] },
    { topicId: "t1", objectives: [{ name: "Trace a D flip-flop's output over a clock" }, { name: "Tell a latch from a flip-flop" }] },
    { topicId: "t2", objectives: [{ name: "Draw a mux from a truth table" }] },
    { newTopic: { name: "Sequential circuits", summary: "Circuits with state." }, objectives: [{ name: "Describe what a register stores" }] },
  ]);
  assert.deepEqual(held.map((h) => [h.kind, h.name, h.matches.map((m) => [m.id, m.rejected])]), [
    ["topic", "Flip-flop timing", [["t1", false]]],
    ["objective", "Trace a D flip-flop's output over a clock", [["o1", false]]],
    ["objective", "Draw a mux from a truth table", [["o3", true]]],
  ]);
  assert.equal(held[1].matches[0].topic, "Flip-flops");
  assert.deepEqual(clean.map((t) => [t.index, t.objectives.map((o) => o.name)]), [[1, ["Tell a latch from a flip-flop"]], [3, ["Describe what a register stores"]]]);
});

test("Claude's notDuplicateOf lets a close one through; an exact name is left for planWeakSpots to reuse or refuse", () => {
  const { clean, held } = holdLikelyDuplicates(structure, [
    { newTopic: { name: "Flip-flop timing", summary: "When outputs change." }, notDuplicateOf: ["t1"], objectives: [{ name: "Trace a D flip-flop's output over a clock", notDuplicateOf: ["o1"] }] },
    { topicId: "t2", objectives: [{ name: "simplify an expression with absorption" }, { name: "Draw a mux from its truth table" }] },
    { newTopic: { name: "Karnaugh maps", summary: "Rejected before." }, objectives: [{ name: "Group ones" }] },
  ]);
  assert.deepEqual(held, []);
  assert.equal(clean.length, 3);
  const spots = clean.flatMap((t) => t.objectives.map((o) => ({ objective: o.name, ...("topicId" in t ? { topicId: t.topicId } : { newTopic: t.newTopic }) })));
  let n = 0;
  const { outcomes } = planWeakSpots(structure, spots, () => `new${n++}`);
  assert.deepEqual(outcomes.map((o) => o.status), ["created", "existing", "refused", "refused"]);
});

test("an objective with the pages that teach it is the material's, and a new topic records where it's taught", () => {
  let n = 0;
  const { after, outcomes } = planWeakSpots(structure, [
    { objective: "Find a setup time violation", newTopic: { name: "Timing", summary: "Setup and hold." }, taught: { materialId: "m1", materialType: "Lecture", from: 4, to: 6 } },
    { objective: "Find a hold time violation", newTopic: { name: "Timing", summary: "Setup and hold." }, taught: { materialId: "m1", materialType: "Lecture", from: 9, to: 9 } },
  ], () => `new${n++}`);
  const [a, b] = outcomes.map((o) => (o.status === "created" ? after.objectives[o.objectiveId] : null));
  assert.equal(a?.origin, "material");
  assert.equal(a?.materialId, "m1");
  assert.deepEqual(a?.signals[0].places, [{ locator: "pages 4–6", excerpt: "" }]);
  assert.deepEqual(b?.signals[0].places, [{ locator: "page 9", excerpt: "" }]);
  const made = after.topics.find((t) => t.name === "Timing");
  assert.deepEqual(made?.source, [{ materialId: "m1", from: 4, to: 9 }]);
  assert.equal(made?.materialId, "m1");
});

test("an objective citing a material with no pages is the material's, placed throughout, and gives its topic no page range", () => {
  let n = 0;
  const { after, outcomes } = planWeakSpots(structure, [{ objective: "Explain why notes matter", newTopic: { name: "Study skills", summary: "Notes." }, taught: { materialId: "n1", materialType: "Typed notes" } }], () => `new${n++}`);
  const o = outcomes[0].status === "created" ? after.objectives[outcomes[0].objectiveId] : null;
  assert.equal(o?.origin, "material");
  assert.deepEqual(o?.signals, [{ materialId: "n1", materialType: "Typed notes", places: [{ locator: "throughout", excerpt: "" }] }]);
  assert.equal(after.topics.find((t) => t.name === "Study skills")?.source, undefined);
});
