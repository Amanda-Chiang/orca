import test from "node:test";
import assert from "node:assert/strict";

const URL_ = "http://supabase.test";
const env = { NEXT_PUBLIC_SUPABASE_URL: URL_, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" };
const CHAT = "e0000000-0000-4000-8000-000000000001";
const COURSE = "c0000000-0000-4000-8000-000000000001";
const OWNER = "10000000-0000-4000-8000-000000000001";
const TOKEN = "20000000-0000-4000-8000-000000000001";

test("adminClient names the chat, tool and request in headers only when given", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, env);
  const seen: Array<Array<string | null>> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    seen.push([h.get("x-orca-chat"), h.get("x-orca-tool"), h.get("x-request-id")]);
    return Response.json([]);
  }) as typeof fetch;
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    await adminClient({ chatId: CHAT, tool: "set_exam", requestId: "req-1" }).from("exams").select("id");
    await adminClient({ chatId: CHAT }).from("exams").select("id");
    await adminClient().from("exams").select("id");
  } finally {
    globalThis.fetch = fetchWas;
    process.env = saved;
  }
  assert.deepEqual(seen, [[CHAT, "set_exam", "req-1"], [CHAT, null, null], [null, null, null]]);
});

test("setCourse refuses a course that isn't one of the student's live courses", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, env);
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    if (url.includes("/rest/v1/courses")) return Response.json([]);
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    const { chatStore } = await import("../../src/lib/server/connector/chats.ts");
    const out = await chatStore(adminClient(), OWNER, TOKEN).setCourse(CHAT, COURSE);
    assert.deepEqual(out, { error: "No such course.", code: "no-course" });
    assert.ok(!calls.some((c) => c.includes("connector_chats")), "nothing written when the course isn't the student's");
  } finally {
    globalThis.fetch = fetchWas;
    process.env = saved;
  }
});

test("setCourse(null) turns Orca off for the chat with an off_at stamp", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, env);
  let body: Record<string, unknown> | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/connector_chats") && init?.method === "PATCH") {
      body = JSON.parse(String(init.body));
      return Response.json([{ id: CHAT, course_id: null, off_at: body?.off_at, last_call_at: new Date().toISOString() }]);
    }
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    const { chatStore } = await import("../../src/lib/server/connector/chats.ts");
    const out = await chatStore(adminClient(), OWNER, TOKEN).setCourse(CHAT, null);
    assert.deepEqual(out, { id: CHAT, courseId: null, off: true });
  } finally {
    globalThis.fetch = fetchWas;
    process.env = saved;
  }
  const sent = body as unknown as Record<string, unknown>;
  assert.equal(sent.course_id, null);
  assert.equal(typeof sent.off_at, "string");
  assert.ok(!Number.isNaN(Date.parse(sent.off_at as string)));
});

test("connector.chat is logged once, when a ChatGPT conversation's chat is made, not on its later calls", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, env);
  let exists = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const accept = new Headers(init?.headers).get("accept") ?? "";
    const row = { id: CHAT, course_id: null, off_at: null, last_call_at: new Date().toISOString() };
    const one = (r: unknown) => Response.json(accept.includes("vnd.pgrst.object") ? r : [r]);
    if (url.includes("/rest/v1/connector_chats") && init?.method === "POST") { exists = true; return one(row); }
    if (url.includes("/rest/v1/connector_chats")) return exists ? one(row) : accept.includes("vnd.pgrst.object") ? new Response(null, { status: 406 }) : Response.json([]);
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  const lines: string[] = [];
  const logWas = console.log;
  console.log = (line: string) => void lines.push(line);
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    const { chatStore } = await import("../../src/lib/server/connector/chats.ts");
    const store = chatStore(adminClient(), OWNER, TOKEN, "a0000000-0000-4000-8000-0000000000aa");
    assert.equal((await store.forExternal("chatgpt", "conv-1")).id, CHAT);
    assert.equal((await store.forExternal("chatgpt", "conv-1")).id, CHAT);
  } finally {
    console.log = logWas;
    globalThis.fetch = fetchWas;
    process.env = saved;
  }
  const made = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.event === "connector.chat");
  assert.equal(made.length, 1, "one line for the chat made, none for finding it again");
  assert.deepEqual(made[0].data, { how: "external", client: "chatgpt" });
  assert.equal(made[0].chatId, CHAT);
  assert.ok(!lines.some((l) => l.includes("conv-1")), "the client's conversation id isn't logged");
});
