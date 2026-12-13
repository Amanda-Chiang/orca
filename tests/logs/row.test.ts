import test from "node:test";
import assert from "node:assert/strict";
import { FloodGuard, buildRow, shouldStore } from "../../src/lib/logs/row.ts";

const U = "10000000-0000-4000-8000-000000000001";
const C = "c0000000-0000-4000-8000-000000000001";
let n = 0;
const newId = () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}`;
const base = { at: "2026-11-30T12:00:00.000Z", source: "api" as const, release: null };

test("warnings and errors are stored; info only for a milestone under 400", () => {
  assert.equal(shouldStore({ level: "warn", event: "evidence.record", status: 404 }), true);
  assert.equal(shouldStore({ level: "error", event: "evidence.record", status: 500 }), true);
  assert.equal(shouldStore({ level: "info", event: "evidence.record", status: 201 }), false, "a routine success stays in stdout");
  assert.equal(shouldStore({ level: "info", event: "course.delete", status: 200 }), true);
  assert.equal(shouldStore({ level: "info", event: "course.delete" }), true, "a job milestone has no status");
});

test("the envelope always has its five keys, null where they don't apply", () => {
  const row = buildRow({ ...base, level: "info", event: "course.delete", status: 200, flat: { studentId: U, courseId: C }, data: { jobsStopped: 2 } }, newId);
  assert.deepEqual(Object.keys(row.metadata).sort(), ["data", "error", "ids", "meta", "request"]);
  assert.equal(row.metadata.request, null);
  assert.equal(row.metadata.error, null);
  assert.deepEqual(row.metadata.data, { jobsStopped: 2 });
  assert.deepEqual(row.metadata.meta, { release: null, suppressed: 0 });
  assert.equal(row.user_id, U, "studentId in the flat fields fills user_id");
  assert.equal(row.course_id, C);
});

test("a non-UUID id becomes a null column and is kept in ids", () => {
  const row = buildRow({ ...base, level: "warn", event: "evidence.record", status: 400, flat: { studentId: "connector:2026-11-30", courseId: "not-a-uuid", runId: 7 } }, newId);
  assert.equal(row.user_id, null);
  assert.equal(row.course_id, null);
  assert.equal(row.run_id, null);
  assert.deepEqual(row.metadata.ids, { userId: "connector:2026-11-30", courseId: "not-a-uuid", runId: "7" });
});

test("a refused milestone carries only the names of the bad fields", () => {
  const row = buildRow({ ...base, level: "warn", event: "upload.start", status: 400, flat: { fields: ["size", "mime"] }, data: { kind: "pdf" } }, newId);
  assert.deepEqual(row.metadata.data, { fields: ["size", "mime"] });
});

test("request, error and steps go in the envelope; flat non-id fields don't leak into data", () => {
  const row = buildRow({ ...base, level: "error", event: "evidence.record", status: 500, route: "/api/evidence", method: "POST", ms: 12, steps: { ms_structure: 5 }, flat: { kind: "answer", reason: "error" }, error: new Error("db down"), reason: "error", requestId: "r1" }, newId);
  assert.deepEqual(row.metadata.request, { route: "/api/evidence", method: "POST", ms: 12, steps: { structure: 5 } });
  assert.equal(row.metadata.error?.message, "db down");
  assert.equal(row.reason, "error");
  assert.equal(row.request_id, null, "a request id that isn't a UUID is dropped to null");
  assert.deepEqual(row.metadata.data, {});
});

test("the flood guard admits 20 a minute per key, counts the rest, and forgets old minutes", () => {
  const g = new FloodGuard(20);
  const row = (user: string | null, route = "/api/heartbeat") => buildRow({ ...base, level: "warn", event: "heartbeat.beat", status: 401, reason: "signed-out", route, flat: user ? { studentId: user } : {} }, newId);
  const t0 = Date.parse(base.at);
  for (let i = 0; i < 20; i += 1) assert.equal(g.admit(row(U), t0).store, true);
  assert.equal(g.admit(row(U), t0).store, false);
  assert.equal(g.admit(row(U), t0).store, false);
  assert.equal(g.admit(row(null), t0).store, true, "no user: keyed by route, not shared with the user's bucket");
  assert.equal(g.admit(row(null, "/api/state"), t0).store, true);
  const next = g.admit(row(U), t0 + 60_000);
  assert.deepEqual(next, { store: true, suppressed: 2 }, "the next stored row carries the skipped count");
  assert.equal(g.size() <= 3, true, "old minute windows are evicted");
});

test("failure events keep their typed data; only a refused milestone drops it", () => {
  const fail = buildRow({ ...base, level: "error", event: "upload.fail", data: { protocol: "staged", phase: "prepare", step: null, attempt: 2 } }, newId);
  assert.deepEqual(fail.metadata.data, { protocol: "staged", phase: "prepare", step: null, attempt: 2 });
  const denied = buildRow({ ...base, level: "warn", event: "admin.denied", status: 404, data: { signedIn: true } }, newId);
  assert.deepEqual(denied.metadata.data, { signedIn: true });
  const noData = buildRow({ ...base, level: "warn", event: "evidence.record", status: 400, flat: { fields: ["a"] } }, newId);
  assert.deepEqual(noData.metadata.data, { fields: ["a"] });
});

test("a flooded key's window is evicted after 10 quiet minutes", () => {
  const g = new FloodGuard(1);
  const row = (user: string) => buildRow({ ...base, level: "warn", event: "heartbeat.beat", status: 401, reason: "x", flat: { studentId: user } }, newId);
  const t0 = Date.parse(base.at);
  g.admit(row(U), t0);
  g.admit(row(U), t0);
  assert.equal(g.size(), 1);
  g.admit(row(C), t0 + 11 * 60_000);
  assert.equal(g.size(), 1, "only the new key remains");
});
