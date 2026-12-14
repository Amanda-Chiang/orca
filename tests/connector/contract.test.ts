import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CATALOG_SHA256, CONNECTOR_CONTRACT, canonical, compareContract } from "../../src/lib/connector/contract.ts";
import { discoveryConfig, verifyDiscovery } from "../../scripts/support/connector-discovery.ts";

const clone = () => structuredClone(CONNECTOR_CONTRACT);
const schema = (contract: ReturnType<typeof clone>, name: string) => contract.tools.find((t) => t.name === name)!.inputSchema as { properties: Record<string, { properties?: Record<string, unknown> }>; required?: string[] };

test("the reviewed contract includes the capabilities and parameters lost by the old client", async () => {
  const artifact = JSON.parse(await readFile(new URL("../../docs/mcp-contract.json", import.meta.url), "utf8"));
  assert.deepEqual(compareContract(CONNECTOR_CONTRACT, artifact), []);
  const names = new Set(CONNECTOR_CONTRACT.tools.map((t) => t.name));
  for (const name of ["orca_help", "send_feedback", "set_chat_course", "chat_recap", "record_assessment", "add_weak_spots", "calendar", "edit_topics", "edit_objectives", "study_timer"]) assert.ok(names.has(name), name);
  for (const tool of CONNECTOR_CONTRACT.tools) assert.ok(schema(CONNECTOR_CONTRACT, tool.name).properties.chatId, tool.name);
  for (const [name, key] of [["set_course", "review"], ["set_preferences", "reviewDefaults"], ["add_material", "pages"]]) assert.ok(schema(CONNECTOR_CONTRACT, name).properties[key], `${name}.${key}`);
});

test("catalog comparison catches stale clients, missing nested arguments, constraints, duplicates and extra tools", () => {
  const stale = clone();
  stale.tools = stale.tools.filter((t) => !["orca_help", "send_feedback", "set_chat_course", "chat_recap", "record_assessment", "add_weak_spots", "calendar", "edit_topics", "edit_objectives", "study_timer"].includes(t.name));
  for (const tool of stale.tools) delete schema(stale, tool.name).properties.chatId;
  const missing = compareContract(CONNECTOR_CONTRACT, stale);
  assert.ok(missing.includes("missing tool: set_chat_course"));
  assert.ok(missing.includes("missing field: course_state.inputSchema.properties.chatId"));
  const changed = clone();
  delete schema(changed, "set_course").properties.review.properties!.quick;
  schema(changed, "set_chat_course").required = [];
  changed.tools.push(changed.tools[0]);
  changed.tools.push({ name: "PRIVATE_STUDENT_DATA", description: "private", inputSchema: {} });
  const differences = compareContract(CONNECTOR_CONTRACT, changed);
  assert.ok(differences.includes("missing field: set_course.inputSchema.properties.review.properties.quick"));
  assert.ok(differences.includes("changed field: set_chat_course.inputSchema.required"));
  assert.ok(differences.some((d) => d.startsWith("duplicate tool:")));
  assert.ok(differences.includes("unexpected tool"));
  assert.ok(!differences.join().includes("PRIVATE_STUDENT_DATA"));
});

test("only the known course-name prefix is ignored; changed descriptions and instructions fail", () => {
  const actual = clone();
  const prefix = 'This student\'s courses in Orca: "A course", "Another \\"course\\"" and 2 more. Any homework, problem or question on these subjects is a study session, whatever its source. ';
  actual.tools.reverse();
  actual.instructions = prefix + actual.instructions;
  actual.tools.find((t) => t.name === "course_state")!.description = prefix + actual.tools.find((t) => t.name === "course_state")!.description;
  assert.deepEqual(compareContract(CONNECTOR_CONTRACT, actual), []);
  actual.instructions = "PRIVATE_STUDENT_DATA " + CONNECTOR_CONTRACT.instructions;
  actual.tools[0].description = "PRIVATE_STUDENT_DATA";
  const differences = compareContract(CONNECTOR_CONTRACT, actual);
  assert.ok(differences.includes("changed field: instructions"));
  assert.ok(differences.some((d) => d.endsWith(".description")));
  assert.ok(!differences.join().includes("PRIVATE_STUDENT_DATA"));
  assert.equal(canonical({ required: ["b", "a"], x: { b: 2, a: 1 } }), canonical({ x: { a: 1, b: 2 }, required: ["a", "b"] }));
});

const config = { origin: "https://orca.test", token: "s".repeat(43), release: "a".repeat(40) };
const validEnv = { ORCA_MCP_ORIGIN: config.origin, ORCA_MCP_CHECK_TOKEN: config.token, ORCA_EXPECTED_RELEASE: config.release };
const headers = { "x-orca-release": config.release, "x-orca-catalog-sha256": CATALOG_SHA256 };
function replies(contract = CONNECTOR_CONTRACT, seen: string[] = []): typeof fetch {
  return (async (_url, init) => {
    const rpc = JSON.parse(init!.body as string);
    seen.push(rpc.method);
    const result = rpc.method === "initialize" ? { serverInfo: contract.serverInfo, instructions: contract.instructions } : rpc.method === "tools/list" ? { tools: contract.tools } : { prompts: contract.prompts };
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result }, { headers });
  }) as typeof fetch;
}

test("production discovery makes only three discovery requests and verifies the complete body", async () => {
  const seen: string[] = [];
  const result = await verifyDiscovery(config, { fetch: replies(CONNECTOR_CONTRACT, seen) });
  assert.deepEqual(seen, ["initialize", "tools/list", "prompts/list"]);
  assert.equal(result.fingerprint, CATALOG_SHA256);
  const broken = clone();
  delete schema(broken, "add_material").properties.pages;
  await assert.rejects(verifyDiscovery(config, { fetch: replies(broken) }), /missing field: add_material.inputSchema.properties.pages/);
});

test("production checks retry transport/stale releases, but fail immediately on auth or current-release drift", async () => {
  for (const transient of ["transport", "old release", "server error"]) {
    let calls = 0;
    const good = replies();
    const request = (async (...args: Parameters<typeof fetch>) => {
      if (calls++ === 0) {
        if (transient === "transport") throw new Error(`URL with secret ${config.token}`);
        return new Response(null, { status: transient === "server error" ? 503 : 200 });
      }
      return good(...args);
    }) as typeof fetch;
    await verifyDiscovery(config, { fetch: request, pause: async () => {} });
    assert.equal(calls, 4);
  }
  for (const status of [401, 403]) {
    let calls = 0;
    await assert.rejects(verifyDiscovery(config, { fetch: async () => { calls++; return new Response(null, { status }); } }), /authentication failed/);
    assert.equal(calls, 1);
  }
  await assert.rejects(verifyDiscovery(config, { fetch: async () => new Response(null), timeoutMs: 0 }), /timed out/);
  await assert.rejects(verifyDiscovery(config, { fetch: async () => new Response(null, { headers: { ...headers, "x-orca-catalog-sha256": "old" } }) }), /fingerprint differs/);
  await assert.rejects(verifyDiscovery(config, { fetch: async () => { throw new Error(config.token); }, timeoutMs: 0 }), (e: Error) => !e.message.includes(config.token) && /transport failure/.test(e.message));
});

test("production configuration rejects missing secrets, credential-bearing URLs and redirects before any request", () => {
  assert.deepEqual(discoveryConfig(validEnv), config);
  for (const ORCA_MCP_ORIGIN of ["http://orca.test", "https://orca.test/api/mcp/secret", "https://secret@orca.test", "https://orca.test?secret"]) {
    assert.throws(() => discoveryConfig({ ...validEnv, ORCA_MCP_ORIGIN }), /HTTPS origin/);
  }
  assert.throws(() => discoveryConfig({}), /dedicated connector token/);
});
