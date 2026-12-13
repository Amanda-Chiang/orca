import test from "node:test";
import assert from "node:assert/strict";
import { filterHref, matchUsers, parseLogFilter } from "../../src/lib/admin/log-filter.ts";

test("defaults: warnings and errors, last 7 days, nothing else", () => {
  const f = parseLogFilter({});
  assert.deepEqual([f.level, f.since, f.user, f.area, f.reason, f.provider, f.before], ["problems", "7d", null, null, null, null, null]);
});

test("a malformed user id is flagged, not ignored (no list of every row)", () => {
  const f = parseLogFilter({ user: "not-a-uuid" });
  assert.equal(f.user, null);
  assert.equal(f.userInvalid, true);
});

test("unknown values are ignored and named", () => {
  const f = parseLogFilter({ level: "loud", since: "1y", area: "upload", provider: "myspace" });
  assert.deepEqual([f.level, f.since, f.area, f.provider], ["problems", "7d", "upload", null]);
  assert.deepEqual(f.ignored.sort(), ["level", "provider", "since"]);
});

test("the cursor needs both parts", () => {
  assert.equal(parseLogFilter({ before: "2026-11-30T00:00:00.000Z" }).before, null);
  const f = parseLogFilter({ before: "2026-11-30T00:00:00.000Z", beforeId: "00000000-0000-4000-8000-000000000001" });
  assert.deepEqual(f.before, { at: "2026-11-30T00:00:00.000Z", logId: "00000000-0000-4000-8000-000000000001" });
});

test("links keep the other filters and drop the cursor when a filter changes", () => {
  const f = parseLogFilter({ level: "errors", area: "upload", before: "2026-11-30T00:00:00.000Z", beforeId: "00000000-0000-4000-8000-000000000001" });
  assert.equal(filterHref(f, { area: "job" }), "/admin/logs?level=errors&area=job");
});

test("user search matches name or email, partly and in any case", () => {
  const rows = [{ name: "Ada Lovelace", email: "ada@x.edu" }, { name: null, email: "BOB@x.edu" }, { name: "Cy", email: null }];
  assert.deepEqual(matchUsers(rows, "ADA").map((r) => r.email), ["ada@x.edu"]);
  assert.deepEqual(matchUsers(rows, "bob").map((r) => r.email), ["BOB@x.edu"]);
  assert.deepEqual(matchUsers(rows, "  "), []);
});

test("a malformed area or cursor is ignored and named", () => {
  assert.deepEqual(parseLogFilter({ area: "up load" }).ignored, ["area"]);
  assert.deepEqual(parseLogFilter({ beforeId: "00000000-0000-4000-8000-000000000001" }).ignored, ["before"]);
  const f = parseLogFilter({ before: "2026-11-30 (x,y)", beforeId: "00000000-0000-4000-8000-000000000001" });
  assert.equal(f.before, null);
  assert.deepEqual(f.ignored, ["before"]);
});
