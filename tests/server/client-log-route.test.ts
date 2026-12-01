import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";

/** POST /api/client-log refuses what the browser may not report, before any database read. */
test("a server-only event and a malformed body are refused with 400", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  const student = "10000000-0000-4000-8000-000000000001";
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/auth\/v1\/user$/.test(url)) return Response.json({ id: student, aud: "authenticated", role: "authenticated", email: "s@orca.test", app_metadata: {}, user_metadata: {}, created_at: "2026-11-10T00:00:00Z" });
    throw new Error(`reached the database: ${url}`);
  }) as typeof fetch;
  const warnWas = console.warn;
  console.warn = () => {};
  try {
    const { POST } = await import("../../src/app/api/client-log/route.ts");
    const post = (body: unknown) => POST(new Request("http://orca.test/api/client-log", { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(body) }));
    takeBufferedLogs();
    assert.equal((await post({ event: "upload.fail", route: "/", data: {} })).status, 400, "a server-only event");
    assert.equal((await post({ event: "client.crash", route: 7 })).status, 400, "a wrong type");
    assert.equal((await post({ event: "course.create", route: "/", data: { via: "canvas" } })).status, 400, "a browser milestone only says via app");
    const rows = takeBufferedLogs();
    assert.ok(rows.every((r) => r.event === "client.report" || r.reason === "invalid"));
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
