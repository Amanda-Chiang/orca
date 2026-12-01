import test from "node:test";
import assert from "node:assert/strict";
import { flushLogs, logEvent, logLine, markLogged, requestLog, setLogSink, takeBufferedLogs, wasLogged } from "../../src/lib/server/log.ts";

const U = "10000000-0000-4000-8000-000000000001";
const quiet = <T>(run: () => T): T => {
  const was = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  try { return run(); } finally { [console.log, console.warn, console.error] = was; }
};

test("a refused request is buffered as a row; a routine success is not", () => {
  takeBufferedLogs();
  quiet(() => {
    const a = requestLog("evidence.record", { studentId: U }, { source: "api", route: "/api/evidence", method: "POST" });
    a.set({ reason: "no-course" });
    a.end(404);
    const b = requestLog("evidence.record", { studentId: U }, { source: "api", route: "/api/evidence" });
    b.end(201);
  });
  const rows = takeBufferedLogs();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].event, rows[0].level, rows[0].status, rows[0].reason, rows[0].user_id], ["evidence.record", "warn", 404, "no-course", U]);
});

test("the stdout line keeps its flat shape", () => {
  const lines: string[] = [];
  const was = console.warn;
  console.warn = (l: string) => void lines.push(l);
  try {
    const log = requestLog("evidence.record", { studentId: U });
    log.set({ reason: "no-course" });
    log.end(404);
  } finally {
    console.warn = was;
  }
  const line = JSON.parse(lines[0]) as Record<string, unknown>;
  assert.equal(line.studentId, U);
  assert.equal(line.reason, "no-course");
  assert.equal(line.status, 404);
  assert.equal(typeof line.ms, "number");
  takeBufferedLogs();
});

test("a milestone is stored with its typed data; logLine stores warnings", () => {
  takeBufferedLogs();
  quiet(() => {
    const log = requestLog("api.unnamed", { studentId: U });
    log.milestone("course.delete", { jobsStopped: 1 });
    log.end(200);
    logLine("warn", "pipeline.option-notes-dropped", { materialId: "m1", reason: "length" });
    logEvent("info", "integration.connect", { source: "api", userId: U, provider: "canvas", data: { feature: null } });
  });
  const rows = takeBufferedLogs();
  assert.deepEqual(rows.map((r) => r.event), ["course.delete", "pipeline.option-notes-dropped", "integration.connect"]);
  assert.deepEqual(rows[0].metadata.data, { jobsStopped: 1 });
  assert.equal(rows[2].provider, "canvas");
});

test("a route's milestone default is stored on success only once milestone() names it", () => {
  takeBufferedLogs();
  quiet(() => {
    const bare = requestLog("upload.start", { studentId: U }, { source: "api", route: "/api/materials" });
    bare.end(200);
    const named = requestLog("upload.start", { studentId: U }, { source: "api", route: "/api/materials" });
    named.milestone("upload.start", { kind: "pdf", via: "file", materialType: "Lecture", pages: 3, bytes: 10, heldBack: false, handwritten: false });
    named.end(201);
    const refused = requestLog("upload.start", { studentId: U }, { source: "api", route: "/api/materials" });
    refused.set({ reason: "no-course" });
    refused.end(404);
    const renamed = requestLog("upload.start", { studentId: U }, { source: "api" });
    renamed.milestone("upload.start", { kind: "pdf", via: "file", materialType: "Lecture", pages: 3, bytes: 10, heldBack: false, handwritten: false }, { materialId: "m1" });
    renamed.event("relink.fail");
    renamed.end(200);
  });
  const rows = takeBufferedLogs();
  assert.deepEqual(rows.map((r) => [r.event, r.status]), [["upload.start", 201], ["upload.start", 404]]);
  assert.equal(rows[0].metadata.data?.pages, 3);
});

test("a field JSON can't write (BigInt, circular) never throws into the caller; the row (ids and codes only) is still kept", () => {
  takeBufferedLogs();
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  quiet(() => {
    const log = requestLog("evidence.record", { studentId: U });
    log.set({ n: BigInt(10), circular });
    assert.doesNotThrow(() => log.end(404));
    assert.doesNotThrow(() => logLine("warn", "pipeline.x", { n: BigInt(10) }));
    assert.doesNotThrow(() => logEvent("warn", "relink.fail", { source: "api", userId: U, data: { n: BigInt(10) } as never }));
  });
  const rows = takeBufferedLogs();
  assert.deepEqual(rows.map((r) => r.event), ["evidence.record", "pipeline.x"], "a row whose data JSON can't write is dropped, not buffered to fail its batch");
});

test("a failing sink writes one persist-failed line, throws nothing and stores nothing", async () => {
  takeBufferedLogs();
  const errors: string[] = [];
  const was = console.error;
  console.error = (l: string) => void errors.push(l);
  try {
    setLogSink(async () => { throw new Error("db down"); });
    logEvent("error", "relink.fail", { source: "api", userId: U, data: {} });
    await flushLogs();
  } finally {
    console.error = was;
    setLogSink(null);
  }
  assert.equal(errors.filter((l) => l.includes("log.persist-failed")).length, 1);
  assert.deepEqual(takeBufferedLogs(), [], "the failed batch is dropped, never retried");
});

test("a logged error is marked, so onRequestError can skip it", () => {
  const e = new Error("x");
  assert.equal(wasLogged(e), false);
  markLogged(e);
  assert.equal(wasLogged(e), true);
  markLogged("a string");
  assert.equal(wasLogged("a string"), false, "primitives can't be marked");
});

test("a job's error row reaches the sink without an explicit flush; an api error waits for one", async () => {
  takeBufferedLogs();
  const stored: string[] = [];
  setLogSink(async (rows) => void stored.push(...rows.map((r) => r.event)));
  try {
    quiet(() => logEvent("error", "relink.fail", { source: "api", userId: U, data: {} }));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(stored, [], "a request's rows flush after its response");
    quiet(() => logEvent("error", "model.fail", { source: "job", userId: U, data: { model: "m", step: "generate", attempt: null } }));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(stored, ["relink.fail", "model.fail"]);
  } finally {
    setLogSink(null);
    takeBufferedLogs();
  }
});
