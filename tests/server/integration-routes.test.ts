import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";

const student = "10000000-0000-4000-8000-000000000011";
/** How many times Supabase Auth was asked who the student is, since the last `withFakes`. */
let authChecks = 0;
// A public address, so the Canvas site check needs no DNS.
const canvasSite = "https://93.184.216.34";

/** Runs `go` signed in as `student`, every other fetch answered by `net(url, init)`; returns the stdout lines. */
async function withFakes(net: (url: string, init?: RequestInit) => Response, go: () => Promise<void>): Promise<string[]> {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/auth\/v1\/user$/.test(url)) {
      authChecks++;
      return Response.json({ id: student, aud: "authenticated", role: "authenticated", email: "s@orca.test", app_metadata: {}, user_metadata: {}, created_at: "2026-11-10T00:00:00Z" });
    }
    if (url.includes("/rest/v1/rpc/hit_rate_limit")) return Response.json({ allowed: true, count: 1, retry_after_seconds: 0 });
    return net(url, init);
  }) as typeof fetch;
  authChecks = 0;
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
    assert.equal(rows.length, 1, "one row for one cause: the request line is the auth-lost row");
    assert.equal(rows[0].event, "integration.auth-lost");
    assert.equal(rows[0].level, "warn");
    assert.equal(rows[0].reason, "auth-lost");
    assert.equal(rows[0].provider, "canvas");
    assert.equal(rows[0].user_id, student);
    assert.equal(rows[0].metadata.request?.route, "/api/canvas/courses");
  });
});

test("GET /api/canvas/courses/[id]/files: a bad id is refused before sign-in and stored with reason invalid, no user", async () => {
  const bad = "MARKERnotAnId";
  const lines = await withFakes(unexpected, async () => {
    const { GET } = await import("../../src/app/api/canvas/courses/[id]/files/route.ts");
    const res = await GET(send("GET", `/api/canvas/courses/${bad}/files`), { params: Promise.resolve({ id: bad }) });
    assert.equal(res.status, 400);
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "integration.list");
    assert.equal(rows[0].reason, "invalid");
    assert.equal(rows[0].status, 400);
    assert.equal(rows[0].provider, "canvas");
    assert.equal(rows[0].user_id, null);
    assert.equal(rows[0].metadata.request?.route, "/api/canvas/courses/[id]/files");
    assert.ok(!JSON.stringify(rows).includes(bad));
  });
  for (const line of lines) assert.ok(!line.includes(bad));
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
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "integration.auth-lost");
    assert.equal(rows[0].reason, "auth-lost");
    assert.equal(rows[0].provider, "notion");
  });
});

/* ── Google ── */

test("GET /api/google/callback: a state that doesn't match stores integration.connect-failed, invalid-token, without the code or state", async () => {
  const { writeOAuthCookie } = await import("../../src/lib/google/oauth.ts");
  const code = "MARKERgoogleCODE123";
  const state = "MARKERgoogleSTATE456";
  const cookie = writeOAuthCookie({ state: "the-real-state", verifier: "v", feature: "drive", next: "/settings", owner: student });
  const lines = await withFakes(unexpected, async () => {
    const { GET } = await import("../../src/app/api/google/callback/route.ts");
    const req = new Request(`http://orca.test/api/google/callback?code=${code}&state=${state}`, { headers: { authorization: "Bearer t", cookie: `orca_google_oauth=${cookie}` } });
    const res = await GET(req);
    assert.equal(res.status, 303);
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1, "the 303 request line isn't stored; the warning is");
    assert.equal(rows[0].event, "integration.connect-failed");
    assert.equal(rows[0].level, "warn");
    assert.equal(rows[0].provider, "google");
    assert.equal(rows[0].reason, "invalid-token");
    assert.equal(rows[0].metadata.request?.route, "/api/google/callback");
    assert.deepEqual(rows[0].metadata.data, { feature: "drive" });
    const all = JSON.stringify(rows);
    assert.ok(!all.includes(code) && !all.includes(state));
  });
  for (const line of lines) assert.ok(!line.includes(code) && !line.includes(state));
});

test("GET /api/google/connect: a refusal (no such feature) is stored as integration.connect-failed, invalid, and the redirect is unchanged", async () => {
  const marker = "MARKERnotAFeature";
  const lines = await withFakes(unexpected, async () => {
    const { GET } = await import("../../src/app/api/google/connect/route.ts");
    const res = await GET(send("GET", `/api/google/connect?feature=${marker}&next=/settings`));
    assert.equal(res.status, 303);
    assert.ok(res.headers.get("location")?.includes("google=error"));
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "integration.connect-failed");
    assert.equal(rows[0].level, "warn");
    assert.equal(rows[0].reason, "invalid");
    assert.equal(rows[0].provider, "google");
    assert.equal(rows[0].user_id, student);
    assert.equal(rows[0].metadata.request?.route, "/api/google/connect");
    assert.deepEqual(rows[0].metadata.data, { feature: null });
    assert.ok(!JSON.stringify(rows).includes(marker));
  });
  for (const line of lines) assert.ok(!line.includes(marker));
});

test("POST /api/google/picker-token: Google refusing the refresh token stores integration.auth-lost, refresh-failed", async () => {
  const { encryptToken } = await import("../../src/lib/server/canvas.ts");
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GOOGLE_PICKER_API_KEY = "key";
  process.env.GOOGLE_PROJECT_NUMBER = "1";
  try {
    await withFakes((url) => {
      if (url.includes("/rest/v1/google_connections")) return url.includes("select=") ? Response.json({ refresh_token_enc: encryptToken("refresh"), scopes: ["https://www.googleapis.com/auth/drive.file"], broken_at: null }) : new Response(null, { status: 204 });
      if (url === "https://oauth2.googleapis.com/token") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return unexpected(url);
    }, async () => {
      const { POST } = await import("../../src/app/api/google/picker-token/route.ts");
      const res = await POST(send("POST", "/api/google/picker-token"));
      assert.equal(res.status, 400);
      const rows = takeBufferedLogs();
      const lost = rows.find((r) => r.event === "integration.auth-lost");
      assert.equal(lost?.provider, "google");
      assert.equal(lost?.reason, "refresh-failed");
      assert.equal(lost?.user_id, student);
      assert.deepEqual(lost?.metadata.data, { feature: "drive" });
      assert.equal(rows.find((r) => r.event === "integration.list")?.reason, "auth-lost");
    });
  } finally {
    for (const k of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_PICKER_API_KEY", "GOOGLE_PROJECT_NUMBER"]) delete process.env[k];
  }
});

/* ── Calendar feed ── */

test("GET /api/calendar/feed/[token]: an unknown token is refused with bad-token, and the token stays out", async () => {
  const token = "MARKERfeedTOKEN0123456789abcdefghij";
  const lines = await withFakes((url) => (url.includes("/rest/v1/profiles") ? Response.json(null) : unexpected(url)), async () => {
    const { GET } = await import("../../src/app/api/calendar/feed/[token]/route.ts");
    const res = await GET(new Request(`http://orca.test/api/calendar/feed/${token}.ics`), { params: Promise.resolve({ token: `${token}.ics` }) });
    assert.equal(res.status, 404);
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "calendar-feed.fetch");
    assert.equal(rows[0].provider, "calendar-feed");
    assert.equal(rows[0].reason, "bad-token");
    assert.equal(rows[0].metadata.request?.route, "/api/calendar/feed/[token]");
    assert.ok(!JSON.stringify(rows).includes(token));
  });
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes(token));
});

test("POST /api/calendar-feed: a new link over an existing one is integration.token-replaced, without either link", async () => {
  const old = "MARKERoldFEEDtoken0123456789abcdef";
  let minted = "";
  const lines = await withFakes((url, init) => {
    if (url.includes("/rest/v1/profiles") && (init?.method ?? "GET") === "GET") return Response.json({ calendar_feed_token: old });
    if (url.includes("/rest/v1/profiles")) return new Response(null, { status: 204 });
    return unexpected(url);
  }, async () => {
    const { POST } = await import("../../src/app/api/calendar-feed/route.ts");
    const res = await POST(send("POST", "/api/calendar-feed"));
    assert.equal(res.status, 201);
    minted = ((await res.json()) as { url: string }).url.split("/").pop()!.replace(/\.ics$/, "");
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "integration.token-replaced");
    assert.equal(rows[0].provider, "calendar-feed");
    const all = JSON.stringify(rows);
    assert.ok(!all.includes(old) && !all.includes(minted));
  });
  for (const line of lines) assert.ok(!line.includes(old) && !line.includes(minted));
});

/* ── Every connection at once (Settings → Connections) ── */

const connectionTables = ["connector_tokens", "canvas_connections", "google_connections", "notion_connections", "profiles"];

test("GET /api/connections: one sign-in check, the five reads (each the student's own), one integration.status-all line", async () => {
  const reads: string[] = [];
  const lines = await withFakes((url) => {
    const table = connectionTables.find((t) => url.includes(`/rest/v1/${t}?`));
    if (!table) return unexpected(url);
    reads.push(url);
    if (table === "connector_tokens") return Response.json([{ id: "20000000-0000-4000-8000-000000000001", name: "Claude", created_at: "2026-12-01T00:00:00Z", last_used_at: null }]);
    if (table === "canvas_connections") return Response.json({ base_url: canvasSite, canvas_user: "Student", last_used_at: null });
    if (table === "profiles") return Response.json({ calendar_feed_token: "x" });
    return Response.json(null);
  }, async () => {
    const { GET } = await import("../../src/app/api/connections/route.ts");
    const res = await GET(send("GET", "/api/connections"));
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, { connected?: boolean; links?: unknown[]; configured?: boolean }>;
    assert.equal(body.connector.links?.length, 1);
    assert.equal(body.canvas.connected, true);
    assert.equal(body.google.configured, false);
    assert.equal(body.notion.connected, false);
    assert.equal(body.calendarFeed.connected, true);
    assert.ok(!JSON.stringify(body).includes("calendar_feed_token"), "the feed's token never leaves the server");
    assert.equal(authChecks, 1);
    assert.equal(reads.length, 5);
    for (const url of reads) assert.ok(url.includes(`owner_id=eq.${student}`), url);
  });
  // A read isn't a milestone, so it isn't stored: the stdout line is the record.
  assert.equal(lines.length, 1);
  const line = JSON.parse(lines[0]) as Record<string, unknown>;
  assert.equal(line.event, "integration.status-all");
  assert.equal(line.status, 200);
  for (const step of ["connector", "canvas", "google", "notion", "calendar_feed"]) assert.equal(typeof line[`ms_${step}`], "number", step);
});

test("GET /api/connections: one read failing fails the request and logs it as an error", async () => {
  await withFakes((url) => {
    if (url.includes("/rest/v1/notion_connections?")) return Response.json({ message: "boom", code: "XX000" }, { status: 500 });
    if (url.includes("/rest/v1/connector_tokens?")) return Response.json([]);
    if (connectionTables.some((t) => url.includes(`/rest/v1/${t}?`))) return Response.json(null);
    return unexpected(url);
  }, async () => {
    const { GET } = await import("../../src/app/api/connections/route.ts");
    await assert.rejects(GET(send("GET", "/api/connections")), /Notion connection/);
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "integration.status-all");
    assert.equal(rows[0].level, "error");
  });
});
