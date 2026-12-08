import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs, wasLogged } from "../../src/lib/server/log.ts";

/**
 * forStudent owns the request's log line (2026-11-30): refusals it answers itself (signed out, not
 * configured) are stored, with the route as a pattern; a route that names no event is api.unnamed.
 */
test("a signed-out request is stored with user_id null, reason signed-out and the route pattern", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async () => Response.json({ message: "invalid token" }, { status: 401 })) as typeof fetch;
  const warnWas = console.warn;
  console.warn = () => {};
  try {
    takeBufferedLogs();
    const { forStudent } = await import("../../src/lib/server/student.ts");
    const res = await forStudent(new Request("http://orca.test/api/materials/c0000000-0000-4000-8000-000000000001", { method: "DELETE", headers: { authorization: "Bearer bad" } }), async () => Response.json({}));
    assert.equal(res.status, 401);
    const [row] = takeBufferedLogs();
    assert.deepEqual([row.event, row.status, row.reason, row.user_id, row.metadata.request?.route, row.metadata.request?.method], ["api.unnamed", 401, "signed-out", null, "/api/materials/[id]", "DELETE"]);
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

const STUDENT = "c0000000-0000-4000-8000-0000000000aa";

/** Runs `body` with Supabase configured and the auth call answering as STUDENT (or not configured). */
async function withEnv(configured: boolean, body: () => Promise<void>) {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  const warnWas = console.warn;
  const errorWas = console.error;
  const logWas = console.log;
  for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"]) delete process.env[k];
  if (configured) Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async () => Response.json({ id: STUDENT, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" })) as typeof fetch;
  console.warn = console.error = console.log = () => {};
  try {
    takeBufferedLogs();
    await body();
  } finally {
    console.warn = warnWas;
    console.error = errorWas;
    console.log = logWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
const req = () => new Request("http://orca.test/api/thing", { method: "POST", headers: { authorization: "Bearer good" } });

test("without Supabase settings the answer is 503 and the row says not-configured", async () => {
  await withEnv(false, async () => {
    const { forStudent } = await import("../../src/lib/server/student.ts");
    const res = await forStudent(req(), async () => Response.json({}));
    assert.equal(res.status, 503);
    const [row] = takeBufferedLogs();
    assert.deepEqual([row.event, row.status, row.reason], ["api.unnamed", 503, "not-configured"]);
  });
});

test("a deferral is a 429 warn row with reason deferred-<reason>", async () => {
  await withEnv(true, async () => {
    const { forStudent } = await import("../../src/lib/server/student.ts");
    const { PipelineDeferred } = await import("../../src/lib/jobs/staged/types.ts");
    const res = await forStudent(req(), async () => {
      throw new PipelineDeferred("capacity", "Busy.");
    });
    assert.equal(res.status, 429);
    const [row] = takeBufferedLogs();
    assert.deepEqual([row.level, row.status, row.reason, row.user_id], ["warn", 429, "deferred-capacity", STUDENT]);
  });
});

test("a thrown error is a 500 error row with its message, rethrown and marked logged", async () => {
  await withEnv(true, async () => {
    const { forStudent } = await import("../../src/lib/server/student.ts");
    const boom = new Error("boom");
    await assert.rejects(() => forStudent(req(), async () => { throw boom; }), (e) => e === boom);
    const [row] = takeBufferedLogs();
    assert.deepEqual([row.level, row.status, row.reason, row.metadata.error?.message], ["error", 500, "error", "boom"]);
    assert.equal(wasLogged(boom), true);
  });
});
