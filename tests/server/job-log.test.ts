import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";
import { logJobOutcome } from "../../src/lib/server/jobs/run.ts";

const U = "10000000-0000-4000-8000-000000000001";
const R = "20000000-0000-4000-8000-000000000001";
const C = "c0000000-0000-4000-8000-000000000001";
const quiet = (run: () => void) => { const w = [console.log, console.error]; console.log = console.error = () => {}; try { run(); } finally { [console.log, console.error] = w; } };

test("an upload that finished is a milestone; one that failed is an error with its run", () => {
  takeBufferedLogs();
  quiet(() => {
    logJobOutcome({ kind: "upload", ownerId: U, runId: R, courseId: C, materialId: null }, { status: "done", run: { id: R, courseId: C, materialId: null, at: "", model: "m", status: "done", topicsCreated: ["t"], objectivesCreated: ["o1", "o2"], objectivesAttached: [], questionsAdded: 3, dropped: [] } as never });
    logJobOutcome({ kind: "upload", ownerId: U, runId: R, courseId: C }, { status: "failed", error: "Orca's job stopped: db down" });
  });
  const [done, failed] = takeBufferedLogs();
  assert.deepEqual([done.event, done.level, done.run_id, done.user_id], ["upload.finish", "info", R, U]);
  assert.equal((done.metadata.data as { objectives: number }).objectives, 2);
  assert.deepEqual([failed.event, failed.level, failed.reason], ["upload.fail", "error", "job-failed"]);
  assert.equal(failed.metadata.error?.message, "Orca's job stopped: db down");
});

test("a top-up and a dive log their own events", () => {
  takeBufferedLogs();
  quiet(() => {
    logJobOutcome({ kind: "top-up", ownerId: U, runId: R, courseId: C }, { status: "failed", error: "x" });
    logJobOutcome({ kind: "deep-review", ownerId: U, runId: R, courseId: C }, { status: "failed", error: "y" });
  });
  assert.deepEqual(takeBufferedLogs().map((r) => r.event), ["topup.fail", "dive.fail"]);
});

test("a finished job without a course id takes the run's", () => {
  takeBufferedLogs();
  quiet(() => {
    logJobOutcome({ kind: "top-up", ownerId: U, runId: R }, { status: "done", run: { id: R, courseId: C, materialId: null, at: "", model: "m", status: "done", topicsCreated: [], objectivesCreated: [], objectivesAttached: [], questionsAdded: 4, dropped: [] } as never });
  });
  const [row] = takeBufferedLogs();
  assert.deepEqual([row.event, row.course_id, (row.metadata.data as { trigger: unknown }).trigger], ["topup.finish", C, null]);
});
