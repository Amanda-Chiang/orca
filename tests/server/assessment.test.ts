import test from "node:test";
import assert from "node:assert/strict";
import { canonicalAssessment, recordAssessment } from "../../src/lib/server/assessment.ts";
import type { OrcaSupabase } from "../../src/lib/supabase/server.ts";

test("assessment fingerprints ignore object property ordering but preserve evidence ordering", () => {
  assert.equal(canonicalAssessment({ b: [{ y: 1, x: 2 }], a: "quote" }), canonicalAssessment({ a: "quote", b: [{ x: 2, y: 1 }] }));
  assert.equal(canonicalAssessment({ model: undefined }), canonicalAssessment({}));
  assert.notEqual(canonicalAssessment(["first", "second"]), canonicalAssessment(["second", "first"]));
});
test("malformed assessment fails before any database call", async () => {
  const db = new Proxy({}, { get() { throw new Error("Malformed input reached the database"); } }) as OrcaSupabase;
  const reply = await recordAssessment(db, "bad", "bad", "bad", { targetProgress: 100 }, { sessionId: "chat" });
  assert.ok("error" in reply);
  assert.equal("code" in reply ? reply.code : "", "invalid-input");
});
