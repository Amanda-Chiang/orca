import test from "node:test";
import assert from "node:assert/strict";
import type { Objective, QuizQuestion, Topic } from "../../src/lib/data.ts";
import { builtFromMaterial } from "../../src/lib/course/material-built.ts";

const obj = (id: string, topicId: string, extra: Partial<Objective> = {}): Objective => ({ id, topicId, name: id, description: "", origin: "material", review: "proposed", materialId: null, runId: null, signals: [], ...extra });
const q = (id: string, objectiveId: string, materialId?: string) => ({ id, objectiveId, ...(materialId ? { materialId } : {}) }) as QuizQuestion;
const topics: Topic[] = [
  { id: "t", name: "T", review: "proposed", pos: { x: 0, y: 0 }, addedBy: "connector", materialId: "m" },
  { id: "u", name: "U", review: "confirmed", pos: { x: 0, y: 0 } },
  { id: "gone", name: "Gone", review: "archived", pos: { x: 0, y: 0 }, materialId: "m" },
];

test("a material's build is counted from what links to it, not from a run: live objectives taught in it, their topics, their questions", () => {
  const objectives: Record<string, Objective> = {
    byId: obj("byId", "t", { materialId: "m", addedBy: "connector" }),
    bySignal: obj("bySignal", "u", { signals: [{ materialId: "m", materialType: "Other", places: [{ locator: "chars 3–40", excerpt: "x" }] }] }),
    rejected: obj("rejected", "t", { materialId: "m", review: "archived" }),
    merged: obj("merged", "t", { materialId: "m", mergedInto: "byId" }),
    inGone: obj("inGone", "gone", { materialId: "m", review: "archived", archivedWithTopic: true }),
    elsewhere: obj("elsewhere", "u", { materialId: "other" }),
  };
  const bank = { t: [q("1", "byId"), q("2", "rejected"), q("3", "merged")], u: [q("4", "bySignal"), q("5", "elsewhere", "m"), q("6", "elsewhere")] };
  assert.deepEqual(builtFromMaterial("m", topics, objectives, bank), { added: { topicsCreated: ["t"], objectivesCreated: ["byId"], objectivesAttached: ["bySignal"] }, topics: 2, objectives: 2, questions: 3, byChat: true }, "rejected and merged-away objectives, an archived topic and other materials' questions don't count; a question anchored to it does");
  assert.deepEqual(builtFromMaterial("none", topics, objectives, bank), { added: { topicsCreated: [], objectivesCreated: [], objectivesAttached: [] }, topics: 0, objectives: 0, questions: 0, byChat: false }, "nothing links to it: unbuilt");
  const uploaded = { a: obj("a", "u", { materialId: "m2", runId: "r" }) };
  assert.equal(builtFromMaterial("m2", topics, uploaded, {}).byChat, false, "an upload's objectives aren't the chat's");
});
