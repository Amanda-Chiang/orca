import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";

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
