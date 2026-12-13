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
