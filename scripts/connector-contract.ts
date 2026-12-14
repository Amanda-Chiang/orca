/** Explicitly update the reviewed artifact, or check it without changing files. No credentials needed. */
import { readFile, writeFile } from "node:fs/promises";
import { CONNECTOR_CONTRACT, compareContract } from "../src/lib/connector/contract.ts";

const artifact = new URL("../docs/mcp-contract.json", import.meta.url);
const args = process.argv.slice(2);
if (args.length > 1 || (args[0] !== undefined && args[0] !== "--write")) throw new Error("Usage: connector-contract.ts [--write]");
if (args[0] === "--write") {
  await writeFile(artifact, JSON.stringify(CONNECTOR_CONTRACT, null, 2) + "\n");
  console.log("Updated docs/mcp-contract.json; review the contract diff before committing.");
} else {
  const approved = JSON.parse(await readFile(artifact, "utf8"));
  const differences = compareContract(CONNECTOR_CONTRACT, approved);
  if (differences.length) throw new Error(`MCP contract artifact is stale:\n${differences.join("\n")}\nRun npm run update:connector-contract and review the diff.`);
  console.log(`MCP contract matches source (${CONNECTOR_CONTRACT.tools.length} tools).`);
}
