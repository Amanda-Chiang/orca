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
  const lines: string[] = [];
  const warnWas = console.warn;
  console.warn = (line: string) => void lines.push(line);
  // Sent in every refused body; it must never be logged or stored.
  const marker = "MARKER-7f3c-not-logged";
  try {
    const { POST } = await import("../../src/app/api/client-log/route.ts");
    const post = (body: unknown) => POST(new Request("http://orca.test/api/client-log", { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(body) }));
    takeBufferedLogs();
    assert.equal((await post({ event: "upload.fail", route: `/${marker}`, data: {} })).status, 400, "a server-only event");
    assert.equal((await post({ event: "client.crash", route: 7, error: { name: "Error", message: marker, stack: null } })).status, 400, "a wrong type");
    assert.equal((await post({ event: "course.create", route: `/${marker}`, courseId: student, data: { via: "canvas" } })).status, 400, "a browser milestone only says via app");
    assert.equal((await post({ event: "client.crash", route: `/course/${student}?q=${marker}`, error: { name: "Error", message: "x", stack: null } })).status, 400, "a concrete URL as the route");
    assert.equal((await post({ event: "client.save-fail", route: "/settings", error: { name: "Error", message: "x", stack: null }, data: { operation: `saved ${marker} words` } })).status, 400, "an operation that isn't a code");
    assert.equal((await post({ event: "session.finish", route: "/session/[slug]", courseId: student, sessionId: `${marker} ${"x".repeat(80)}`, data: { mode: "quick", correct: 1, total: 1, seconds: 3 } })).status, 400, "a session id that isn't a code");
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 6, "one stored row per refused post");
    for (const r of rows) assert.equal(r.reason, "invalid");
    assert.ok(!JSON.stringify(rows).includes(marker), "no stored row holds what the body said");
    assert.equal(lines.length, 6, "one stdout line per refused post");
    assert.ok(!lines.some((l) => l.includes(marker)), "no stdout line holds what the body said");
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
