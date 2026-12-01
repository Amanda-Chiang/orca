import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";

const student = "10000000-0000-4000-8000-000000000011";
// A public address, so the Canvas site check needs no DNS.
const canvasSite = "https://93.184.216.34";

/** Runs `go` signed in as `student`, every other fetch answered by `net(url, init)`; returns the stdout lines. */
async function withFakes(net: (url: string, init?: RequestInit) => Response, go: () => Promise<void>): Promise<string[]> {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/auth\/v1\/user$/.test(url)) return Response.json({ id: student, aud: "authenticated", role: "authenticated", email: "s@orca.test", app_metadata: {}, user_metadata: {}, created_at: "2026-11-10T00:00:00Z" });
    if (url.includes("/rest/v1/rpc/hit_rate_limit")) return Response.json({ allowed: true, count: 1, retry_after_seconds: 0 });
    return net(url, init);
  }) as typeof fetch;
  const lines: string[] = [];
  const was = { info: console.info, warn: console.warn, error: console.error, log: console.log };
  console.info = console.warn = console.error = console.log = (line: string) => void lines.push(String(line));
  try {
    takeBufferedLogs();
    await go();
  } finally {
    Object.assign(console, was);
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  return lines;
}

const send = (method: string, path: string, body?: unknown) =>
  new Request(`http://orca.test${path}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const unexpected = (url: string): Response => {
  throw new Error(`unexpected fetch: ${url}`);
};

/* ── Canvas ── */

test("POST /api/canvas: Canvas refusing the token is integration.connect-failed, invalid-token, and the token stays out", async () => {
  const token = "MARKERcanvasTOKEN1234567890abc";
  const lines = await withFakes((url) => (url.startsWith(canvasSite) ? new Response(null, { status: 401 }) : unexpected(url)), async () => {
    const { POST } = await import("../../src/app/api/canvas/route.ts");
    const res = await POST(send("POST", "/api/canvas", { baseUrl: canvasSite, token }));
    assert.equal(res.status, 400);
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "integration.connect-failed");
    assert.equal(rows[0].provider, "canvas");
    assert.equal(rows[0].reason, "invalid-token");
    assert.equal(rows[0].metadata.request?.route, "/api/canvas");
    assert.ok(!JSON.stringify(rows).includes(token));
  });
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes(token));
});

test("POST /api/canvas: an accepted token is the integration.connect milestone", async () => {
  await withFakes((url) => {
    if (url.startsWith(canvasSite)) return Response.json({ id: 1, name: "Student" });
    if (url.includes("/rest/v1/canvas_connections")) return new Response(null, { status: 201 });
    return unexpected(url);
  }, async () => {
    const { POST } = await import("../../src/app/api/canvas/route.ts");
    const res = await POST(send("POST", "/api/canvas", { baseUrl: canvasSite, token: "canvasTOKEN1234567890abcdef" }));
    assert.equal(res.status, 201);
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "integration.connect");
    assert.equal(rows[0].provider, "canvas");
    assert.deepEqual(rows[0].metadata.data, { feature: null });
  });
});

test("GET /api/canvas/courses: Canvas answering 401 stores integration.auth-lost and refuses with reason auth-lost", async () => {
  const { encryptToken } = await import("../../src/lib/server/canvas.ts");
  await withFakes((url) => {
    if (url.includes("/rest/v1/canvas_connections")) return url.includes("select=") ? Response.json({ base_url: canvasSite, token_enc: encryptToken("canvasTOKEN1234567890abcdef") }) : new Response(null, { status: 204 });
    if (url.includes("/rest/v1/canvas_links") || url.includes("/rest/v1/courses")) return Response.json([]);
    if (url.startsWith(canvasSite)) return new Response(null, { status: 401 });
    return unexpected(url);
  }, async () => {
    const { GET } = await import("../../src/app/api/canvas/courses/route.ts");
    const res = await GET(send("GET", "/api/canvas/courses"));
    assert.equal(res.status, 409);
    const rows = takeBufferedLogs();
    const lost = rows.find((r) => r.event === "integration.auth-lost");
    const line = rows.find((r) => r.event === "integration.list");
    assert.ok(lost, "the credentials-lost event is stored");
    assert.equal(lost.provider, "canvas");
    assert.equal(lost.user_id, student);
    assert.deepEqual(lost.metadata.data, { feature: null });
    assert.equal(line?.reason, "auth-lost");
    assert.equal(line?.provider, "canvas");
  });
});

/* ── Notion ── */

test("POST /api/notion: Notion refusing the secret is integration.connect-failed, invalid-token, and the secret stays out", async () => {
  const secret = "ntn_MARKERnotionSECRET1234567890";
  const lines = await withFakes((url) => (url.startsWith("https://api.notion.com") ? Response.json({ message: "API token is invalid." }, { status: 401 }) : unexpected(url)), async () => {
    const { POST } = await import("../../src/app/api/notion/route.ts");
    const res = await POST(send("POST", "/api/notion", { token: secret }));
    assert.equal(res.status, 400);
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "integration.connect-failed");
    assert.equal(rows[0].provider, "notion");
    assert.equal(rows[0].reason, "invalid-token");
    assert.ok(!JSON.stringify(rows).includes(secret));
  });
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes(secret));
});

test("GET /api/notion/pages: Notion answering 401 stores integration.auth-lost", async () => {
  const { encryptToken } = await import("../../src/lib/server/canvas.ts");
  await withFakes((url) => {
    if (url.includes("/rest/v1/notion_connections")) return url.includes("select=") ? Response.json({ token_enc: encryptToken("ntn_notionSECRET1234567890abcd") }) : new Response(null, { status: 204 });
    if (url.includes("/rest/v1/notion_links")) return Response.json([]);
    if (url.startsWith("https://api.notion.com")) return Response.json({ message: "API token is invalid." }, { status: 401 });
    return unexpected(url);
  }, async () => {
    const { GET } = await import("../../src/app/api/notion/pages/route.ts");
    const res = await GET(send("GET", "/api/notion/pages"));
    assert.equal(res.status, 409);
    const rows = takeBufferedLogs();
    const lost = rows.find((r) => r.event === "integration.auth-lost");
    assert.equal(lost?.provider, "notion");
    assert.equal(rows.find((r) => r.event === "integration.list")?.reason, "auth-lost");
  });
});
