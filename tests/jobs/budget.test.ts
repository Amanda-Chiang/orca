import test from "node:test";
import assert from "node:assert/strict";
import { dayStartIn, judgeBudget } from "../../src/lib/jobs/budget.ts";

test("pages and tokens never hold a student; only the service-wide spend ceiling does", () => {
  const used = { pages: 100_000, tokens: 200_000_000, globalUsd: 10 };
  assert.deepEqual(judgeBudget(used, 10_000, { globalUsdPerDay: 50 }), { ok: true });
  assert.deepEqual(judgeBudget({ ...used, globalUsd: 50 }, 0, { globalUsdPerDay: 50 }), {
    ok: false, reason: "global-budget", message: "Orca's model budget for today is used up: processing resumes tomorrow.",
  });
  assert.deepEqual(judgeBudget({ ...used, globalUsd: 1e9 }, 10_000, { globalUsdPerDay: null }), { ok: true });
});

test("the student's day starts at their midnight, across daylight saving changes", () => {
  assert.equal(dayStartIn("UTC", new Date("2026-10-05T23:59:59.500Z")).toISOString(), "2026-10-05T00:00:00.000Z");
  // New York, EDT (UTC-4): 2026-10-05 03:59Z is still 2026-10-04 locally.
  assert.equal(dayStartIn("America/New_York", new Date("2026-10-05T03:59:00Z")).toISOString(), "2026-10-04T04:00:00.000Z");
  assert.equal(dayStartIn("America/New_York", new Date("2026-10-05T04:00:00Z")).toISOString(), "2026-10-05T04:00:00.000Z");
  // Spring forward (2026-03-08): the afternoon of a 23-hour day still starts at local midnight (05:00Z).
  assert.equal(dayStartIn("America/New_York", new Date("2026-03-08T20:00:00Z")).toISOString(), "2026-03-08T05:00:00.000Z");
  // Fall back (2026-11-01): a 25-hour day starts at 04:00Z.
  assert.equal(dayStartIn("America/New_York", new Date("2026-11-02T03:00:00Z")).toISOString(), "2026-11-01T04:00:00.000Z");
  assert.equal(dayStartIn("Asia/Kolkata", new Date("2026-10-05T18:30:00Z")).toISOString(), "2026-10-05T18:30:00.000Z");
  assert.throws(() => dayStartIn("Mars/Olympus_Mons", new Date()), RangeError);
});
