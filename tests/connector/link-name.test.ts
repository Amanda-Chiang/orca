import test from "node:test";
import assert from "node:assert/strict";
import { LINK_NAME_MAX, parseLinkName } from "../../src/lib/connector/link-name.ts";

test("a link name is trimmed and kept", () => {
  assert.deepEqual(parseLinkName("  ChatGPT  "), { name: "ChatGPT" });
  assert.deepEqual(parseLinkName("x".repeat(LINK_NAME_MAX)), { name: "x".repeat(40) });
  assert.deepEqual(parseLinkName("Claude (laptop) — ELEN 4321"), { name: "Claude (laptop) — ELEN 4321" });
});

test("a link name is refused when empty, too long, not text or holding control characters", () => {
  for (const raw of ["", "   ", "x".repeat(41), " " + "x".repeat(41), "Claude\nwork", "tab\there", "\u0085", 42, null, undefined, ["Claude"]]) {
    assert.ok("error" in parseLinkName(raw), `refused: ${JSON.stringify(raw)}`);
  }
});

test("the length counts after trimming", () => {
  assert.deepEqual(parseLinkName(`  ${"y".repeat(40)}  `), { name: "y".repeat(40) });
});
