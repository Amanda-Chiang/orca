import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The maintained guide, included in the MCP route's deployment trace. No user-supplied path. */
export function readFeatureMap(): Promise<string> {
  return readFile(join(process.cwd(), "docs/FEATURE-MAP.md"), "utf8");
}
