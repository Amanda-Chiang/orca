import test from "node:test";
import assert from "node:assert/strict";
import { textWindow } from "../../src/lib/connector/text-window.ts";

test("a window ends on whitespace near the budget and the next one starts where it stopped", () => {
  const text = "alpha beta gamma delta epsilon";
  const a = textWindow(text, 0, 13);
  assert.deepEqual(a, { text: "alpha beta ", nextChar: 11 });
  const b = textWindow(text, a.nextChar!, 100);
  assert.deepEqual(b, { text: "gamma delta epsilon" });
});

test("text without whitespace is cut at the budget; a spent budget returns where to continue", () => {
  assert.deepEqual(textWindow("x".repeat(10), 0, 4), { text: "xxxx", nextChar: 4 });
  assert.deepEqual(textWindow("abc", 1, 0), { text: "", nextChar: 1 });
  assert.deepEqual(textWindow("abc", 9, 5), { text: "" });
});
