import test from "node:test";
import assert from "node:assert/strict";
import { chatGate, isWrite, OFF_OK, resolveChat, WRITE_TOOLS, type ChatRow, type ChatStore } from "../../src/lib/connector/chat.ts";
import { TOOLS } from "../../src/lib/connector/mcp.ts";
import { CONNECTOR_TOOLS } from "../../src/lib/logs/events.ts";

const MINE = "e0000000-0000-4000-8000-000000000001";
const OTHER = "e0000000-0000-4000-8000-000000000002";
const COURSE = "c0000000-0000-4000-8000-000000000001";
const COURSE2 = "c0000000-0000-4000-8000-000000000002";
const row = (over: Partial<ChatRow> = {}): ChatRow => ({ id: MINE, courseId: COURSE, off: false, ...over });

function fakeChats(mine: ChatRow = row()) {
  const calls: string[] = [];
  const external = new Map<string, ChatRow>();
  const store: ChatStore = {
    async start(client) { calls.push(`start:${client}`); return { id: "e0000000-0000-4000-8000-0000000000aa", courseId: null, off: false }; },
    async find(id) { calls.push(`find:${id}`); return id === MINE ? mine : null; },
    async forExternal(client, id) {
      calls.push(`external:${client}:${id}`);
      if (!external.has(id)) external.set(id, { id: "e0000000-0000-4000-8000-0000000000bb", courseId: null, off: false });
      return external.get(id)!;
    },
    async setCourse() { throw new Error("not used"); },
  };
  return { store, calls };
}

test("a valid chatId is used, in any letter case", async () => {
  const { store } = fakeChats();
  assert.deepEqual(await resolveChat("log_evidence", { chatId: MINE.toUpperCase() }, undefined, store, null), { chat: row(), how: "given" });
});

test("course_state with no chatId starts a chat; a write with none is refused; 'none' goes through", async () => {
  const { store, calls } = fakeChats();
  const started = await resolveChat("course_state", {}, undefined, store, "claude");
  assert.ok("how" in started && started.how === "started");
  assert.deepEqual(calls, ["start:claude"]);
  const refused = await resolveChat("log_evidence", {}, undefined, store, null);
  assert.ok("refuse" in refused && refused.refuse === "chat-id-missing");
  assert.match(refused.message, /course_state/);
  assert.deepEqual(await resolveChat("log_evidence", { chatId: "none" }, undefined, store, null), { chat: null, how: "none" });
});

test("another student's or a made-up chatId is refused on a write and goes untagged on a read, logged as unknown", async () => {
  const { store } = fakeChats();
  const refused = await resolveChat("set_exam", { chatId: OTHER }, undefined, store, null);
  assert.ok("refuse" in refused && refused.refuse === "chat-id-unknown");
  const junk = await resolveChat("set_exam", { chatId: "abc" }, undefined, store, null);
  assert.ok("refuse" in junk && junk.refuse === "chat-id-unknown");
  assert.deepEqual(await resolveChat("calendar", { chatId: OTHER }, undefined, store, null), { chat: null, how: "unknown" });
  for (const bad of [123, null, "", {}, [MINE], ` ${MINE}`]) {
    const r = await resolveChat("set_exam", { chatId: bad }, undefined, store, null);
    assert.ok("refuse" in r && r.refuse === "chat-id-unknown", JSON.stringify(bad));
  }
  assert.deepEqual(await resolveChat("calendar", {}, undefined, store, null), { chat: null, how: "absent" });
});

test("ChatGPT's conversation id maps to a chat; an explicit valid chatId wins; an over-long one is ignored", async () => {
  const { store } = fakeChats();
  const meta = { "openai/session": "conv-123" };
  const ext = await resolveChat("log_evidence", {}, meta, store, "chatgpt");
  assert.ok("how" in ext && ext.how === "external");
  assert.deepEqual(await resolveChat("log_evidence", { chatId: MINE }, meta, store, "chatgpt"), { chat: row(), how: "given" });
  const long = await resolveChat("log_evidence", {}, { "openai/session": "x".repeat(201) }, store, "chatgpt");
  assert.ok("refuse" in long);
});

test("the chat's course decides which saves go ahead", () => {
  assert.equal(chatGate("log_evidence", { courseId: COURSE }, row()), null);
  assert.equal(chatGate("log_evidence", { courseId: COURSE.toUpperCase() }, row()), null);
  assert.equal(chatGate("log_evidence", { courseId: COURSE2 }, row())?.refuse, "chat-course-other");
  assert.equal(chatGate("log_evidence", { courseId: COURSE }, row({ courseId: null }))?.refuse, "chat-course-unset");
  // Account-wide saves and reads don't need the chat's course.
  assert.equal(chatGate("set_preferences", { notes: "x" }, row({ courseId: null })), null);
  assert.equal(chatGate("set_course", { name: "New" }, row({ courseId: null })), null);
  assert.equal(chatGate("course_state", { courseId: COURSE2 }, row()), null);
  // Off: only the course list and set_chat_course.
  assert.equal(chatGate("log_evidence", { courseId: COURSE }, row({ courseId: null, off: true }))?.refuse, "chat-off");
  assert.equal(chatGate("course_state", { courseId: COURSE }, row({ courseId: null, off: true }))?.refuse, "chat-off");
  assert.equal(chatGate("course_state", {}, row({ courseId: null, off: true })), null);
  assert.equal(chatGate("set_chat_course", { courseId: COURSE }, row({ courseId: null, off: true })), null);
  // Feedback and the recap work even in a chat that's off (amendment 2, 2026-12-13).
  assert.equal(chatGate("send_feedback", { note: "x" }, row({ courseId: null, off: true })), null);
  assert.equal(chatGate("chat_recap", {}, row({ courseId: null, off: true })), null);
  assert.equal(chatGate("chat_recap", { courseId: COURSE }, row({ courseId: null, off: true })), null);
  assert.equal(isWrite("send_feedback", {}), false, "feedback is account-wide, not a chat's write");
});

test("which calls count as writes", () => {
  assert.equal(isWrite("log_evidence", {}), true);
  assert.equal(isWrite("set_chat_course", {}), true);
  assert.equal(isWrite("course_state", {}), false);
  assert.equal(isWrite("study_timer", { action: "status" }), false);
  assert.equal(isWrite("study_timer", { action: "start" }), true);
  assert.equal(isWrite("chat_recap", {}), false);
});

// Tools that need no chatId: reads, and send_feedback (TO-DISCUSS 2026-12-13 #8). A new tool must be put here or in WRITE_TOOLS.
const NO_CHAT_NEEDED = ["calendar", "chat_recap", "course_state", "material_for", "next_questions", "orca_help", "questions_for", "send_feedback", "vault_material"];

test("every tool is either a write or needs no chat, OFF_OK names real tools, and the log's tool names are the tools", () => {
  const names = TOOLS.map((t) => t.name).sort();
  assert.deepEqual([...WRITE_TOOLS, ...NO_CHAT_NEEDED].sort(), names);
  for (const t of OFF_OK) assert.ok((names as string[]).includes(t), t);
  assert.deepEqual([...CONNECTOR_TOOLS].sort(), names);
});
