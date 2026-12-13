import { readFile } from "node:fs/promises";

const guide = await readFile(new URL("../docs/FEATURE-MAP.md", import.meta.url), "utf8");
const words = guide.match(/\S+/gu)?.length ?? 0;
if (words < 1 || words > 800) {
  throw new Error(`FEATURE-MAP.md must contain 1–800 words; found ${words}. Edit existing entries or link to details.`);
}
console.log(`FEATURE-MAP.md: ${words}/800 words`);
