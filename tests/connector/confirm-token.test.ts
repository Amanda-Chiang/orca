import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIRM_TTL_MS, checkToken, confirmToken, structureState } from "../../src/lib/connector/confirm-token.ts";

const key = Buffer.alloc(32, 7);
const structure = { topics: [{ id: "t1", name: "Energy", review: "proposed" }], objectives: { o1: { id: "o1", topicId: "t1", name: "State conservation of energy", review: "proposed" } } };
const subject = { ownerId: "o1", courseId: "c1", kind: "topics" as const, edits: [{ action: "reject", topicId: "t1" }], state: structureState(structure) };
const NOW = Date.UTC(2026, 11, 14, 12);

test("a confirm token applies only to the exact changes it previewed, for that student and course", () => {
  const token = confirmToken(key, subject, NOW);
  assert.equal(checkToken(key, subject, token, NOW), "ok");
  assert.equal(checkToken(key, { ...subject, edits: [{ action: "reject", topicId: "t2" }] }, token, NOW), "mismatch", "other changes");
  assert.equal(checkToken(key, { ...subject, edits: [...subject.edits, { action: "confirm", topicId: "t1" }] }, token, NOW), "mismatch", "a change added");
  assert.equal(checkToken(key, { ...subject, ownerId: "o2" }, token, NOW), "mismatch", "another student");
  assert.equal(checkToken(key, { ...subject, courseId: "c2" }, token, NOW), "mismatch", "another course");
  assert.equal(checkToken(key, { ...subject, kind: "objectives" }, token, NOW), "mismatch", "the other tool");
  assert.equal(checkToken(Buffer.alloc(32, 8), subject, token, NOW), "mismatch", "another key");
  for (const bad of ["short", "", "x.y.z", `zzzzzzzzzzz.${token.split(".")[1]}`]) assert.equal(checkToken(key, subject, bad, NOW), "mismatch", bad);
});

test("a token is stale once the course it previewed changes, and expires after 30 minutes", () => {
  const token = confirmToken(key, subject, NOW);
  const renamed = structureState({ ...structure, topics: [{ id: "t1", name: "Later", review: "proposed" }] });
  const objectiveAdded = structureState({ ...structure, objectives: { ...structure.objectives, o2: { id: "o2", topicId: "t1", name: "Find work done", review: "proposed" } } });
  assert.equal(checkToken(key, { ...subject, state: renamed }, token, NOW), "mismatch", "the topic was renamed since the preview");
  assert.equal(checkToken(key, { ...subject, state: objectiveAdded }, token, NOW), "mismatch", "an objective the rejection would take was added since");
  assert.equal(structureState({ ...structure, topics: [...structure.topics].reverse() }), subject.state, "order doesn't matter");
  assert.equal(checkToken(key, subject, token, NOW + CONFIRM_TTL_MS - 1_000), "ok");
  assert.equal(checkToken(key, subject, token, NOW + CONFIRM_TTL_MS + 1_000), "expired");
});
