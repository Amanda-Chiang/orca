import { createHash } from "node:crypto";
import { INSTRUCTIONS, RECAP_PROMPT, SERVER_INFO, TOOLS } from "./mcp.ts";

export interface ContractTool {
  name: string;
  description: string;
  inputSchema: unknown;
}
export interface ConnectorContract {
  serverInfo: { name: string; version: string };
  instructions: string;
  tools: ContractTool[];
  prompts: Array<{ name: string; description: string }>;
}

/** Use the final schemas: TOOLS, unlike TOOL_DEFS, includes chatId on every tool. */
export const CONNECTOR_CONTRACT: ConnectorContract = {
  serverInfo: SERVER_INFO,
  instructions: INSTRUCTIONS,
  tools: [...TOOLS].sort((a, b) => a.name.localeCompare(b.name)),
  prompts: [RECAP_PROMPT],
};

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** JSON object ordering and schema set ordering have no semantic meaning. Other arrays retain order. */
export function canonical(value: unknown, key = ""): string {
  if (Array.isArray(value)) {
    const items = value.map((v) => canonical(v));
    if (["required", "enum", "type"].includes(key)) items.sort();
    return `[${items.join(",")}]`;
  }
  if (object(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k], k)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export const CATALOG_SHA256 = createHash("sha256").update(canonical(CONNECTOR_CONTRACT)).digest("hex");

// The only personalization performed by coursesLine in mcp.ts: JSON-quoted names and an optional count.
const COURSE_PREFIX = /^This student's courses in Orca: "(?:[^"\\\r\n]|\\.)*"(?:, "(?:[^"\\\r\n]|\\.)*")*(?: and \d+ more)?\. Any homework, problem or question on these subjects is a study session, whatever its source\. $/;
function unpersonalize(actual: unknown, expected: unknown): unknown {
  if (typeof actual !== "string" || typeof expected !== "string" || actual === expected || !actual.endsWith(expected)) return actual;
  return COURSE_PREFIX.test(actual.slice(0, actual.length - expected.length)) ? expected : actual;
}

/** Never include actual values in errors: remote descriptions may contain student data. */
export function compareContract(expected: ConnectorContract, actual: unknown): string[] {
  const differences: string[] = [];
  function compare(want: unknown, got: unknown, path: string) {
    if (path === "instructions" || path === "course_state.description") got = unpersonalize(got, want);
    if (object(want) && object(got)) {
      for (const key of Object.keys(want)) {
        const at = path ? `${path}.${key}` : key;
        if (!(key in got)) differences.push(`missing field: ${at}`);
        else compare(want[key], got[key], at);
      }
      for (const key of Object.keys(got)) if (!(key in want)) differences.push(`unexpected field in: ${path || "contract"}`);
    } else if (canonical(want) !== canonical(got)) differences.push(`changed field: ${path}`);
  }
  if (!object(actual)) return ["invalid contract: expected an object"];
  compare(expected.serverInfo, actual.serverInfo, "serverInfo");
  compare(expected.instructions, actual.instructions, "instructions");
  for (const kind of ["tools", "prompts"] as const) {
    const entries = actual[kind];
    if (!Array.isArray(entries)) { differences.push(`missing list: ${kind}`); continue; }
    const byName = new Map<string, Record<string, unknown>>();
    for (const entry of entries) {
      if (!object(entry) || typeof entry.name !== "string") { differences.push(`invalid entry: ${kind}`); continue; }
      // Only known names are printed; an arbitrary server response must not become a log payload.
      const known = expected[kind].some((t) => t.name === entry.name);
      if (!known) { differences.push(`unexpected ${kind === "tools" ? "tool" : "prompt"}`); continue; }
      if (byName.has(entry.name)) differences.push(`duplicate ${kind === "tools" ? "tool" : "prompt"}: ${entry.name}`);
      byName.set(entry.name, entry);
    }
    for (const entry of expected[kind]) {
      const got = byName.get(entry.name);
      if (!got) differences.push(`missing ${kind === "tools" ? "tool" : "prompt"}: ${entry.name}`);
      else compare(entry, got, entry.name);
    }
  }
  return differences;
}
