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

test("the connector link routes answer a body that isn't JSON, an empty body, a wrong-typed name and a bad PATCH id without the database", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  const student = "10000000-0000-4000-8000-000000000002";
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
    const { PATCH } = await import("../../src/app/api/connector/[id]/route.ts");
    const headers = { authorization: "Bearer test-token", "content-type": "application/json" };
    const linkId = "c0000000-0000-4000-8000-000000000002";
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    const post = (body: string | undefined) => POST(new Request("http://orca.test/api/connector", { method: "POST", headers, body }));
    const patch = (id: string, body: string | undefined) => PATCH(new Request(`http://orca.test/api/connector/${id}`, { method: "PATCH", headers, body }), params(id));

    const cases: Array<[string, () => Promise<Response>, number, string]> = [
      ["POST with a body that isn't JSON", () => post("not json"), 400, "bad-name"],
      ["POST with no body", () => post(undefined), 400, "bad-name"],
      ["POST with name null", () => post(JSON.stringify({ name: null })), 400, "bad-name"],
      ["POST with a number for a name", () => post(JSON.stringify({ name: 42 })), 400, "bad-name"],
      ["POST with a JSON array", () => post(JSON.stringify(["Claude"])), 400, "bad-name"],
      ["POST with a lone surrogate (the database would refuse it: a 500 before)", () => post('{"name":"\\ud800"}'), 400, "bad-name"],
      ["PATCH with a body that isn't JSON", () => patch(linkId, "not json"), 400, "bad-name"],
      ["PATCH with name null", () => patch(linkId, JSON.stringify({ name: null })), 400, "bad-name"],
      ["PATCH with an id that isn't an id, before the body is read", () => patch("nope", "not json"), 404, "no-link"],
    ];
    for (const [what, res, status, reason] of cases) {
      const r = await res();
      assert.equal(r.status, status, what);
      assert.equal(typeof ((await r.json()) as { error?: unknown }).error, "string", `${what}: says why`);
      const entry = JSON.parse(lines.at(-1)!) as Record<string, unknown>;
      assert.equal(entry.reason, reason, `${what}: logs ${reason}`);
    }
    assert.equal(lines.length, cases.length, "one log line per request");
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

/**
 * The MCP route's line (`connector.call`): a link that can't be one is refused before the database, and
 * the line names the refusal without the token, the only credential the link has.
 */
test("the MCP route refuses a malformed link with 401 and logs bad-token, never the token", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    throw new Error(`The route reached the database for a link it should have refused: ${String(input)}`);
  }) as typeof fetch;
  const lines: string[] = [];
  const warnWas = console.warn;
  console.warn = (line: string) => void lines.push(line);
  try {
    const { POST } = await import("../../src/app/api/mcp/[token]/route.ts");
    const token = "short-token-xyz";
    const res = await POST(new Request(`http://orca.test/api/mcp/${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }), { params: Promise.resolve({ token }) } as never);
    assert.equal(res.status, 401);
    assert.equal(lines.length, 1, "one log line");
    const entry = JSON.parse(lines[0]) as Record<string, unknown>;
    assert.equal(entry.event, "connector.call");
    assert.equal(entry.reason, "bad-token");
    assert.equal(entry.status, 401);
    assert.equal(entry.studentId, undefined);
    assert.ok(!lines[0].includes(token), "the log never holds the token");
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

/**
 * send_feedback's database side (2026-12-13): the call goes to `record_app_feedback` with spot "chat" and the
 * student's note, the line it logs carries the note's length and ids, never the words.
 */
test("send_feedback records the chat spot through record_app_feedback and logs no note text", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  const student = "10000000-0000-4000-8000-000000000003";
  const linkId = "c0000000-0000-4000-8000-000000000003";
  const feedbackId = "fb000000-0000-4000-8000-000000000003";
  const rpcs: Array<{ name: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const rpc = /\/rest\/v1\/rpc\/(\w+)$/.exec(url);
    if (!rpc) throw new Error(`Unexpected request: ${url}`);
    rpcs.push({ name: rpc[1], body: JSON.parse(String(init?.body ?? "{}")) });
    if (rpc[1] === "hit_rate_limit") return Response.json({ allowed: true, count: 1, retry_after_seconds: 0 });
    if (rpc[1] === "record_app_feedback") return Response.json(feedbackId);
    throw new Error(`Unexpected rpc: ${rpc[1]}`);
  }) as typeof fetch;
  const lines: string[] = [];
  const logWas = console.log;
  const warnWas = console.warn;
  console.log = (line: string) => void lines.push(line);
  console.warn = (line: string) => void lines.push(line);
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    const { connectorTools } = await import("../../src/lib/server/connector.ts");
    const tools = connectorTools(adminClient(), student, undefined, linkId);
    const words = "The orange hints give the answer away purple-monkey-dishwasher";
    const sent = await tools.sendFeedback({ note: words, rating: "down" });
    assert.deepEqual(sent, { recorded: true, id: feedbackId });
    const recorded = rpcs.find((r) => r.name === "record_app_feedback");
    assert.ok(recorded, "record_app_feedback was called");
    assert.equal(recorded.body.p_spot, "chat");
    assert.equal(recorded.body.p_owner, student);
    assert.equal(recorded.body.p_note, words);
    assert.equal(recorded.body.p_rating, "down");
    assert.equal(recorded.body.p_dismissed, false);
    assert.ok(!rpcs.some((r) => r.name === "hit_rate_limit"), "feedback has no rate limit (LIMITS.rate.feedback is null)");
    const entry = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((e) => e.event === "connector.feedback");
    assert.ok(entry, "one connector.feedback line");
    assert.equal(entry.linkId, linkId);
    assert.equal(entry.feedbackId, feedbackId);
    assert.deepEqual(entry.data, { rating: "down", chars: words.length });
    assert.ok(!lines.some((l) => l.includes("purple-monkey")), "the log never holds the student's words");
  } finally {
    console.log = logWas;
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

/**
 * The MCP route's chats (Task 5, 2026-12-13): a stubbed PostgREST answers the link, the timezone and the
 * chats table; anything else is a 500 the tool reports as an error (the assertions don't need the tool to
 * succeed). Each call's lines name the chat with ids and codes only: never the student's words, the token,
 * or a tool name the caller made up.
 */
test("the MCP route resolves the call's chat, logs connector.chat and chat-none with ids only, and refuses a write without a chatId", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  const student = "10000000-0000-4000-8000-000000000004";
  const linkId = "c0000000-0000-4000-8000-000000000004";
  const chatId = "e0000000-0000-4000-8000-000000000004";
  const course = "c1000000-0000-4000-8000-000000000004";
  const token = "T".repeat(43);
  const requests: Array<{ method: string; url: string; headers: Headers }> = [];
  const chatRow = (over: Record<string, unknown> = {}) => ({ id: chatId, course_id: course, off_at: null, last_call_at: new Date().toISOString(), ...over });
  let touchFails = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    requests.push({ method, url, headers });
    const one = (row: unknown) => Response.json((headers.get("accept") ?? "").includes("vnd.pgrst.object") ? row : [row]);
    const path = new URL(url).pathname;
    if (path === "/rest/v1/connector_tokens") return method === "GET" ? one({ id: linkId, owner_id: student }) : Response.json([]);
    if (path === "/rest/v1/profiles") return one({ timezone: "UTC" });
    if (path === "/rest/v1/connector_chats" && method === "POST") return one(chatRow({ course_id: null }));
    if (path === "/rest/v1/connector_chats" && method === "GET") return one(chatRow(touchFails ? { last_call_at: "2026-01-01T00:00:00Z" } : {}));
    if (path === "/rest/v1/connector_chats" && method === "PATCH" && touchFails) return Response.json({ message: "db down", code: "XX000" }, { status: 500 });
    if (path === "/rest/v1/connector_chats" && method === "PATCH") return one(chatRow({ course_id: null, off_at: new Date().toISOString() }));
    return Response.json({ message: "stub: not answered", code: "XX000" }, { status: 500 });
  }) as typeof fetch;
  const lines: string[] = [];
  const was = { log: console.log, warn: console.warn, error: console.error };
  console.log = (line: string) => void lines.push(line);
  console.warn = (line: string) => void lines.push(line);
  console.error = (line: string) => void lines.push(line);
  try {
    const { POST } = await import("../../src/app/api/mcp/[token]/route.ts");
    const send = async (name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) => {
      lines.length = 0;
      requests.length = 0;
      const res = await POST(new Request(`http://orca.test/api/mcp/${token}`, { method: "POST", headers: { "content-type": "application/json", "user-agent": "Claude-User", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), { params: Promise.resolve({ token }) } as never);
      assert.equal(res.status, 200, `${name}: a tool answer, never an HTTP error`);
      return lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    };
    const secret = "purple-monkey-dishwasher the student's own words";
    const work = { courseId: course, objectiveId: "f0000000-0000-4000-8000-000000000004", kind: "signal", signal: "lost", note: secret };

    // 1. chatId "none": a connector.chat-none warning with the tool, the student and the link.
    let entries = await send("log_evidence", { ...work, chatId: "none" });
    const none = entries.find((e) => e.event === "connector.chat-none");
    assert.ok(none, "a connector.chat-none line");
    assert.equal(none.level, "warn");
    assert.equal(none.reason, "chat-none");
    assert.deepEqual(none.data, { tool: "log_evidence" });
    assert.equal(none.userId, student);
    assert.equal(none.linkId, linkId);
    assert.ok(!lines.some((l) => l.includes("purple-monkey")), "no line holds the student's words");
    assert.ok(!lines.some((l) => l.includes(token)), "no line holds the token");

    // 2. No chatId on a write: refused before the database, reason chat-id-missing.
    entries = await send("log_evidence", work);
    const fail = entries.find((e) => e.event === "connector.tool-fail");
    assert.equal(fail?.reason, "chat-id-missing");
    assert.ok(!requests.some((r) => /evidence_events|record_evidence|connector_signals/.test(r.url)), "nothing was written");

    // 3. A made-up tool: logged as "unknown", never by its name.
    entries = await send("drop_tables_please", { chatId: "none" });
    assert.deepEqual(entries.find((e) => e.event === "connector.chat-none")?.data, { tool: "unknown" });
    assert.ok(!lines.some((l) => l.includes("drop_tables_please")), "the made-up name is in no line");

    // 4. course_state without a chatId starts a chat: connector.chat started, and the call line names it with the request id
    // (a UUID header is kept, lower-cased; anything else is replaced by a fresh UUID and never logged as sent).
    const sentId = "AB000000-0000-4000-8000-0000000000CD";
    entries = await send("course_state", {}, { "x-request-id": sentId });
    const started = entries.find((e) => e.event === "connector.chat");
    assert.equal(started?.level, "info");
    assert.deepEqual(started?.data, { how: "started", client: "claude" });
    assert.equal(started?.chatId, chatId);
    assert.equal(started?.linkId, linkId);
    const callLine = entries.find((e) => e.event === "connector.call");
    assert.equal(callLine?.requestId, sentId.toLowerCase());
    assert.equal(callLine?.chatId, chatId);
    assert.equal(callLine?.chatHow, "started");
    assert.ok(requests.some((r) => r.method === "POST" && r.url.includes("/rest/v1/connector_chats")), "the chat was made");

    // 5. A write in the chat goes out on a client naming the chat, the tool and the request.
    entries = await send("log_evidence", { ...work, chatId }, { "x-request-id": "req-def-456 <free text>" });
    const minted = String(entries.find((e) => e.event === "connector.call")?.requestId);
    assert.match(minted, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "a header that isn't a UUID is replaced");
    assert.ok(!lines.some((l) => l.includes("req-def-456")), "the sent header is in no line");
    const tagged = requests.filter((r) => r.headers.get("x-orca-chat") === chatId);
    assert.ok(tagged.length > 0, "the tool's requests name the chat");
    for (const r of tagged) {
      assert.equal(r.headers.get("x-orca-tool"), "log_evidence");
      assert.equal(r.headers.get("x-request-id"), minted);
    }
    assert.ok(!requests.some((r) => r.url.includes("connector_chats") && r.headers.get("x-orca-chat")), "the chat store's own requests name no chat");
    assert.ok(!lines.some((l) => l.includes("purple-monkey")), "no line holds the student's words");

    // 6. set_chat_course "none": connector.chat off; a request without x-request-id gets one made up.
    entries = await send("set_chat_course", { chatId, courseId: "none" });
    const off = entries.find((e) => e.event === "connector.chat");
    assert.deepEqual(off?.data, { how: "off", client: "claude" });
    assert.equal(off?.chatId, chatId);
    assert.equal(off?.courseId, undefined);
    assert.match(String(entries.find((e) => e.event === "connector.call")?.requestId), /^[0-9a-f-]{36}$/);
    assert.equal(entries.filter((e) => e.event === "connector.chat").length, 1, "only the course change is a connector.chat line, not the chat it was given");

    // 7. set_chat_course with a course id that isn't one: a countable reason.
    entries = await send("set_chat_course", { chatId, courseId: "ALD" });
    assert.equal(entries.find((e) => e.event === "connector.tool-fail")?.reason, "chat-course-invalid");

    // 8. A save on another course than the chat's: the refusal's lines name the chat.
    const otherCourse = "c0000000-0000-4000-8000-000000000099";
    entries = await send("log_evidence", { ...work, courseId: otherCourse, chatId });
    const refusal = entries.find((e) => e.event === "connector.tool-fail");
    assert.equal(refusal?.reason, "chat-course-other");
    assert.equal(refusal?.chatId, chatId);
    assert.equal(entries.find((e) => e.event === "connector.call")?.chatId, chatId);

    // 9. last_call_at can't be moved on: logged, and the call still goes on to its own answer (here the same refusal).
    touchFails = true;
    entries = await send("log_evidence", { ...work, courseId: otherCourse, chatId });
    const touch = entries.find((e) => e.event === "connector.chat-touch");
    assert.equal(touch?.level, "error");
    assert.equal(touch?.reason, "touch");
    assert.equal(touch?.chatId, chatId);
    assert.equal(entries.find((e) => e.event === "connector.tool-fail")?.reason, "chat-course-other", "not chat-store");
    touchFails = false;
  } finally {
    Object.assign(console, was);
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

/**
 * chat_recap's reads (Task 6, 2026-12-13): a stubbed PostgREST answers the chat, its link, one struggled flag
 * and one answer from the chat, one exam it set, one topic it renamed, and the course's structure. The recap
 * shows the flag as a weak spot still flagged, the answer as a mastery move, the exam under added, and the
 * rename labelled with its tool; its connector.recap line carries counts and ids, never the student's words.
 * A failed read throws, naming what it was reading.
 */
test("chatRecap reads the chat's rows, labels its changes, leaves deleted courses out and logs nothing of the student's", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  const student = "10000000-0000-4000-8000-000000000006";
  const chatId = "e0000000-0000-4000-8000-000000000006";
  const course = "c1000000-0000-4000-8000-000000000006";
  const topic = "70000000-0000-4000-8000-000000000006";
  const objective = "f0000000-0000-4000-8000-000000000006";
  const question = "a0000000-0000-4000-8000-000000000006";
  const exam = "b0000000-0000-4000-8000-000000000006";
  const words = "purple-monkey-dishwasher I keep losing track of the tag bits";
  const blank = { basis: null, confidence: null, error_type: null, flag_source: null, grader: null, grader_note: null, help: null, material_id: null, note: null, outcome: null, page: null, problem: null, question_id: null, session_id: null, signal: null, source: null, tier: null };
  const base = { owner_id: student, chat_id: chatId, course_id: course, topic_id: topic, objective_id: objective };
  const evidence = [
    { ...blank, ...base, id: "e1000000-0000-4000-8000-000000000001", at: "2026-12-13T10:05:00+00:00", kind: "confusion", flag_source: "connector-struggled", note: words },
    { ...blank, ...base, id: "e1000000-0000-4000-8000-000000000002", at: "2026-12-13T10:10:00+00:00", kind: "answer", question_id: question, outcome: "correct", grader: "choice", source: "connector", session_id: "connector:x", note: words },
  ];
  const gone = "c2000000-0000-4000-8000-000000000006";
  let failEvidence = false;
  let unflagged = false;
  let courseDeleted = false;
  const paths: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const table = url.pathname.replace("/rest/v1/", "");
    const q = url.searchParams;
    paths.push(`${table}?${q.toString()}`);
    if (q.get("owner_id") !== `eq.${student}` && table !== "rpc/course_structure") throw new Error(`A query without the owner: ${url}`);
    const byChat = q.get("chat_id") === `eq.${chatId}`;
    switch (table) {
      case "connector_chats":
        return Response.json([{ id: chatId, first_call_at: "2026-12-13T10:00:00+00:00", last_call_at: "2026-12-13T10:30:00+00:00", client: "claude", connector_token_id: "20000000-0000-4000-8000-000000000006", course_id: course, off_at: null }]);
      case "connector_tokens":
        return Response.json([{ name: "Laptop" }]);
      case "evidence_events":
        if (failEvidence) return Response.json({ message: "db down", code: "XX000" }, { status: 500 });
        // The course's log (no chat filter) may hold the app's unflag after the chat.
        if (!byChat && unflagged) return Response.json([...evidence, { ...blank, ...base, chat_id: null, id: "e1000000-0000-4000-8000-000000000003", at: "2026-12-13T11:00:00+00:00", kind: "unflag" }]);
        return Response.json(evidence);
      case "exams":
        return Response.json(byChat ? [{ id: exam, title: "Midterm", date: "2026-12-20", course_id: course }] : []);
      case "connector_changes":
        // Only the kept values the labels read, as aliased json paths (never the jsonb in full).
        assert.ok(!/(^|,)(before|after)(,|$)/.test(q.get("select") ?? ""), "connector_changes' before/after aren't read whole");
        return Response.json([{ table_name: "topics", row_id: topic, course_id: course, op: "update", columns: ["name"], before_name: "Caches", before_title: null, after_name: "Cache memory", after_title: null, after_date: null, after_cramming: null, after_review: null, after_merged_into: null, after_topic_id: null, at: "2026-12-13T10:20:00+00:00", tool: "edit_topics" }]);
      case "courses":
        // The live-course read (deleted_at=is.null, ids in a list) leaves out the gone course, and the chat's once deleted.
        if (q.get("deleted_at") === "is.null" && q.get("id")?.startsWith("in.")) {
          const asked = (q.get("id") ?? "").replace(/^in\.\(|\)$/g, "").split(",");
          return Response.json(asked.filter((id) => id !== gone && !(courseDeleted && id === course)).map((id) => ({ id })));
        }
        return Response.json(byChat ? [] : [{ id: course, name: "Computer Systems" }]);
      case "topics":
        return Response.json(byChat ? [] : [{ id: topic, name: "Cache memory" }]);
      case "study_timers":
        // A 30-minute timer the chat ran in its course, shown once that course is deleted (it mustn't count then).
        return Response.json(byChat && courseDeleted ? [{ id: "d0000000-0000-4000-8000-000000000006", course_id: course, exam_id: null, started_at: "2026-12-13T10:00:00+00:00", ended_at: "2026-12-13T10:30:00+00:00" }] : []);
      case "rpc/course_structure":
        if (courseDeleted) return Response.json(null);
        return Response.json({
          topics: [{ id: topic, review: "confirmed", sort_order: 0, merged_into: null }],
          objectives: [{ id: objective, topic_id: topic, name: "Find a block's tag", review: "confirmed", merged_into: null }],
          questions: [{ id: question, objective_id: objective, tier: null, sort_order: 0 }],
          timezone: "UTC",
        });
      default:
        return Response.json([]);
    }
  }) as typeof fetch;
  const lines: string[] = [];
  const logWas = console.log;
  console.log = (line: string) => void lines.push(line);
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    const { connectorTools } = await import("../../src/lib/server/connector.ts");
    const tools = connectorTools(adminClient(), student, () => new Date("2026-12-13T12:00:00Z"));
    const recap = await tools.chatRecap(chatId);
    assert.ok(!("error" in recap), JSON.stringify(recap));
    assert.deepEqual(recap.chat, { id: chatId, startedAt: "2026-12-13T10:00:00+00:00", lastCallAt: "2026-12-13T10:30:00+00:00", client: "claude", link: "Laptop", courseId: course, off: false });
    assert.equal(recap.courses.length, 1, "the chat's course, chosen by the chat");
    const c = recap.courses[0];
    assert.equal(c.name, "Computer Systems");
    assert.deepEqual(c.weakSpots.flagged, [{ objectiveId: objective, name: "Find a block's tag", strength: "struggled" }]);
    assert.deepEqual(c.added.exams, [{ id: exam, title: "Midterm", date: "2026-12-20" }]);
    assert.deepEqual(c.changes, ['Renamed topic "Caches" → "Cache memory" (edit_topics)']);
    assert.equal(c.mastery.length, 1);
    assert.deepEqual([c.mastery[0].before.status, c.mastery[0].results], ["unseen", { correct: 1, partial: 0, incorrect: 0 }]);
    assert.ok(paths.some((p) => p.startsWith("evidence_events?") && p.includes(`course_id=eq.${course}`) && p.includes("chat_id=eq.")), "the chat's evidence, scoped to the chat's course");
    // connector.recap is the route's line (from the protocol's recap observation, tests/connector/mcp.test.ts).
    assert.ok(!lines.some((l) => l.includes("purple-monkey") || l.includes("Caches") || l.includes("Midterm")), "the log holds no student text or names");

    unflagged = true;
    const after = await tools.chatRecap(chatId);
    assert.ok(!("error" in after));
    assert.deepEqual(after.courses[0].weakSpots.flagged, [], "unflagged in the app since: no longer shown as flagged");
    assert.equal(after.courses[0].mastery[0].after.status, "verified", "the unflag takes it out of rotation; the chat's right answer stays");

    assert.deepEqual(await tools.chatRecap(chatId, gone), { error: "No such course.", code: "no-course" }, "a deleted course asked for is no course");
    courseDeleted = true;
    paths.length = 0;
    const deleted = await tools.chatRecap(chatId);
    assert.ok(!("error" in deleted));
    assert.deepEqual(deleted.courses, [], "the chat's course was deleted: left out");
    assert.equal(deleted.chat.courseId, null, "and the chat is shown with no course");
    assert.equal(deleted.timerMinutes, 0, "a timer in the deleted course doesn't count");
    assert.ok(paths.some((p) => p.startsWith("evidence_events?") && !p.includes("course_id=")), "with its course deleted, the recap reads the whole chat");
    courseDeleted = false;

    failEvidence = true;
    await assert.rejects(tools.chatRecap(chatId), /Couldn't read the chat's evidence: db down/);
  } finally {
    console.log = logWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

/**
 * chat_recap past PostgREST's max_rows (1000 a request, supabase/config.toml): a listed table pages to its cap
 * and counts what's past it into `more`, and a counted table past its cap is counted exactly per course, so
 * neither a list nor a count is cut silently. The stub answers like PostgREST: at most 1000 rows a request,
 * honouring offset and limit, and a HEAD with Prefer count=exact gets the total in content-range.
 */
test("chatRecap pages past max_rows: lists count the rest into more, counted tables are exact", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  const student = "10000000-0000-4000-8000-000000000007";
  const chatId = "e0000000-0000-4000-8000-000000000007";
  const course = "c1000000-0000-4000-8000-000000000007";
  const hex = (n: number) => n.toString(16).padStart(12, "0");
  const TOPICS = 1200;
  const QUESTIONS = 7000;
  const rows: Record<string, (i: number) => Record<string, unknown>> = {
    topics: (i) => ({ id: `70000000-0000-4000-8000-${hex(i)}`, name: `Topic ${i}`, course_id: course }),
    questions: () => ({ course_id: course }),
  };
  const totals: Record<string, number> = { topics: TOPICS, questions: QUESTIONS };
  const nameLookups: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const table = url.pathname.replace("/rest/v1/", "");
    const q = url.searchParams;
    const byChat = q.get("chat_id") === `eq.${chatId}`;
    const idIn = q.get("id");
    if (idIn?.startsWith("in.(")) nameLookups.push(idIn.split(",").length);
    if (table === "connector_chats") return Response.json([{ id: chatId, first_call_at: "2026-12-13T10:00:00+00:00", last_call_at: "2026-12-13T10:30:00+00:00", client: "claude", connector_token_id: null, course_id: course, off_at: null }]);
    if (table === "courses" && !byChat) return Response.json([{ id: course, name: "Computer Systems" }]);
    if (table === "rpc/course_structure") return Response.json({ topics: [], objectives: [], questions: [], timezone: "UTC" });
    const total = byChat ? (totals[table] ?? 0) : 0;
    if ((init?.method ?? "GET") === "HEAD") return new Response(null, { status: 200, headers: { "content-range": `*/${total}` } });
    const offset = Number(q.get("offset") ?? 0);
    const limit = Math.min(1000, Number(q.get("limit") ?? 1000));
    const make = rows[table];
    const page = make ? Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, k) => make(offset + k)) : [];
    return Response.json(page);
  }) as typeof fetch;
  const logWas = console.log;
  console.log = () => {};
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    const { connectorTools } = await import("../../src/lib/server/connector.ts");
    const tools = connectorTools(adminClient(), student, () => new Date("2026-12-13T12:00:00Z"));
    const recap = await tools.chatRecap(chatId);
    assert.ok(!("error" in recap), JSON.stringify(recap));
    const c = recap.courses[0];
    assert.equal(c.added.topics.length, 50, "the list is cut at its limit");
    assert.equal(c.added.questions, QUESTIONS, "a counted table past its cap is counted exactly");
    assert.equal(recap.more, TOPICS - 50, "every topic past the list, the read ones and the unread ones, is in more");
    assert.ok(nameLookups.length > 0 && nameLookups.every((n) => n <= 100), `name lookups are chunked to 100 ids: ${nameLookups.join(",")}`);
  } finally {
    console.log = logWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
