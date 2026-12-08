import test from "node:test";
import assert from "node:assert/strict";
import { LINK_NAME_MAX, parseLinkName } from "../../src/lib/connector/link-name.ts";

test("a link name is trimmed and kept", () => {
  assert.deepEqual(parseLinkName("  ChatGPT  "), { name: "ChatGPT" });
  assert.deepEqual(parseLinkName("x".repeat(LINK_NAME_MAX)), { name: "x".repeat(40) });
  assert.deepEqual(parseLinkName("Claude (laptop) — ELEN 4321"), { name: "Claude (laptop) — ELEN 4321" });
  // Letters and symbols beyond ASCII are fine: accents, CJK, emoji (20 emoji are 40 UTF-16 units, as the field's maxLength counts).
  for (const ok of ["Café Claude", "克劳德", "😀".repeat(20), "Claude 🐋", "e\u0301cole"]) assert.deepEqual(parseLinkName(ok), { name: ok });
});

test("a link name is refused when empty, too long, not text or holding control characters", () => {
  const unseen = [
    "Claude\nwork", "tab\there", "\u0085", "nul\u0000", // control characters (NUL can't be stored at all)
    "\u200b", "Claude\u200b", "\u00ad", "\u202eedualC", "a\u200db", "X\ufeffY", // format: zero-width, soft hyphen, bidi override, joiner, BOM
    "\u3164", "\u2800", "\uffa0", // blanks that render as nothing
    "\ud800", "x\udc00", // lone surrogates: the database refuses them (was a 500)
  ];
  for (const raw of ["", "   ", "\u00a0\u3000", "x".repeat(41), " " + "x".repeat(41), "😀".repeat(21), ...unseen, 42, true, {}, null, undefined, ["Claude"]]) {
    assert.ok("error" in parseLinkName(raw), `refused: ${JSON.stringify(raw)}`);
  }
});

test("the length counts after trimming", () => {
  assert.deepEqual(parseLinkName(`  ${"y".repeat(40)}  `), { name: "y".repeat(40) });
});
