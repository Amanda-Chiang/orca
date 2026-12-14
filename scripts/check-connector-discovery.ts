import { readFile, appendFile } from "node:fs/promises";
import { CONNECTOR_CONTRACT, compareContract } from "../src/lib/connector/contract.ts";
import { discoveryConfig, verifyDiscovery } from "./support/connector-discovery.ts";

try {
  const args = process.argv.slice(2);
  if (args.length === 2 && args[0] === "--client") {
    // A normalized export, never an endpoint or token. Only sanitized difference paths are printed.
    const actual = JSON.parse(await readFile(args[1], "utf8"));
    const differences = compareContract(CONNECTOR_CONTRACT, actual);
    if (differences.length) throw new Error(`Client discovery mismatch:\n${differences.join("\n")}`);
    console.log("Client export matches the complete MCP contract.");
  } else if (args.length === 0 || (args.length === 1 && args[0] === "--config-only")) {
    const config = discoveryConfig(process.env);
    if (args[0] === "--config-only") console.log("MCP production check configuration is valid.");
    else {
      const result = await verifyDiscovery(config);
      const summary = `MCP production verified: release ${result.release}, ${result.tools} tools, catalog ${result.fingerprint}.`;
      console.log(summary);
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n\nChatGPT discovery: verify in a fresh session after catalog changes; production parity does not prove client refresh.\n`);
    }
  } else throw new Error("Usage: check-connector-discovery.ts [--config-only | --client export.json]");
} catch (error) {
  // JSON parser / filesystem errors may contain private export content or paths. Never echo them.
  const message = error instanceof SyntaxError ? "Invalid client export JSON." : error instanceof Error && !("code" in error) ? error.message : "Could not read the client export.";
  console.error(message);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `MCP verification failed:\n\n\`\`\`text\n${message}\n\`\`\`\n`).catch(() => {});
  process.exitCode = 1;
}
