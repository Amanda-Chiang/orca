import test from "node:test";
import assert from "node:assert/strict";

/**
 * The connector link routes' own refusals, without a database (spec 2026-11-30-connector-links-design.md):
 * a bad name or a link id that isn't an id is refused before any read or write, and the request's log
 * line names the refusal and never carries the name the student typed. Supabase is "configured" with
 * dummy settings and the auth check is answered by a stubbed fetch; anything else fails the test.
 * Taken names, other students' links and disconnecting are checked over HTTP in `npm run check:connector`.
 */
test("the connector link routes refuse a bad name or id before the database and log the reason, not the name", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  const student = "10000000-0000-4000-8000-000000000001";
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/auth\/v1\/user$/.test(url)) return Response.json({ id: student, aud: "authenticated", role: "authenticated", email: "s@orca.test", app_metadata: {}, user_metadata: {}, created_at: "2026-11-10T00:00:00Z" });
    throw new Error(`The route reached the database for a request it should have refused: ${url}`);
  }) as typeof fetch;
  const lines: string[] = [];
  const warnWas = console.warn;
  console.warn = (line: string) => void lines.push(line);
  try {
    const { POST } = await import("../../src/app/api/connector/route.ts");
    const { PATCH, DELETE } = await import("../../src/app/api/connector/[id]/route.ts");
    const secret = "My secret study buddy name that is way too long";
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" };
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    const linkId = "c0000000-0000-4000-8000-000000000001";

    const made = await POST(new Request("http://orca.test/api/connector", { method: "POST", headers, body: JSON.stringify({ name: secret }) }));
    assert.equal(made.status, 400);
    const blank = await POST(new Request("http://orca.test/api/connector", { method: "POST", headers, body: JSON.stringify({ name: "   " }) }));
    assert.equal(blank.status, 400);
    const renamed = await PATCH(new Request(`http://orca.test/api/connector/${linkId}`, { method: "PATCH", headers, body: JSON.stringify({ name: secret }) }), params(linkId));
    assert.equal(renamed.status, 400);
    const notAnId = await DELETE(new Request("http://orca.test/api/connector/nope", { method: "DELETE", headers }), params("nope"));
    assert.equal(notAnId.status, 404);

    assert.equal(lines.length, 4, "one log line per request");
    const entries = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.deepEqual(entries.map((e) => [e.event, e.status, e.reason]), [
      ["connector.create", 400, "bad-name"],
      ["connector.create", 400, "bad-name"],
      ["connector.rename", 400, "bad-name"],
      ["connector.disconnect", 404, "no-link"],
    ]);
    for (const e of entries) assert.equal(e.studentId, student);
    assert.equal(entries[2].linkId, linkId);
    assert.equal(entries[3].linkId, undefined, "an id that isn't an id isn't logged");
    assert.ok(!lines.some((l) => l.includes("secret study buddy")), "the log never holds the name the student typed");
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
