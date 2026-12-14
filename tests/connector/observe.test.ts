import test from "node:test";
import assert from "node:assert/strict";
import { type RpcObservation, handleRpc } from "../../src/lib/connector/mcp.ts";

const tools = { courses: async () => [] } as never; // initialize reads the course names; nothing else is reached except the throwing one below

test("initialize reports the client; an unknown tool is a refused tool failure", async () => {
  const seen: RpcObservation[] = [];
  await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "claude-ai", version: "1" } } }, tools, "s", (o) => seen.push(o));
  await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "drop_tables", arguments: {} } }, tools, "s", (o) => seen.push(o));
  assert.deepEqual(seen[0], { kind: "session", client: "claude-ai" });
  assert.deepEqual(seen[1], { kind: "tool-fail", tool: "drop_tables", outcome: "refused", code: "unknown-tool" });
});

test("a tool that throws is reported as threw, with the error", async () => {
  const seen: RpcObservation[] = [];
  const throwing = { courses: async () => { throw new Error("db down"); }, preferences: async () => ({}) } as never;
  await handleRpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "course_state", arguments: {} } }, throwing, "s", (o) => seen.push(o));
  assert.equal(seen[0].kind, "tool-fail");
  assert.equal((seen[0] as { outcome: string }).outcome, "threw");
});
