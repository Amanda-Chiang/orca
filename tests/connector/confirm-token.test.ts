import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmToken, tokenMatches } from "../../src/lib/connector/confirm-token.ts";

const key = Buffer.alloc(32, 7);
const subject = { ownerId: "o1", courseId: "c1", kind: "topics" as const, edits: [{ action: "reject", topicId: "t1" }] };

test("a confirm token applies only to the exact changes it previewed, for that student and course", () => {
  const token = confirmToken(key, subject);
  assert.equal(tokenMatches(key, subject, token), true);
  assert.equal(tokenMatches(key, { ...subject, edits: [{ action: "reject", topicId: "t2" }] }, token), false, "other changes");
  assert.equal(tokenMatches(key, { ...subject, edits: [...subject.edits, { action: "confirm", topicId: "t1" }] }, token), false, "a change added");
  assert.equal(tokenMatches(key, { ...subject, ownerId: "o2" }, token), false, "another student");
  assert.equal(tokenMatches(key, { ...subject, courseId: "c2" }, token), false, "another course");
  assert.equal(tokenMatches(key, { ...subject, kind: "objectives" }, token), false, "the other tool");
  assert.equal(tokenMatches(Buffer.alloc(32, 8), subject, token), false, "another key");
  assert.equal(tokenMatches(key, subject, "short"), false);
});
