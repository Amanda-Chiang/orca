import test from "node:test";
import assert from "node:assert/strict";
import { QUOTE_MIN, charsLocator, excerptAround, findQuote, locatorChars } from "../../src/lib/material/quote.ts";
import { locatorPages } from "../../src/lib/course/study.ts";

test("a quote is found word for word, forgiving whitespace, curly quotes, dashes and case", () => {
  const text = "Intro.\n\nThe  “absorption” law —\n a + ab = a — holds for any a and b.\nMore.";
  const found = findQuote(text, 'the "absorption" law - a + ab = a');
  assert.ok(found);
  assert.equal(text.slice(found.from, found.to), "The  “absorption” law —\n a + ab = a");
  assert.equal(findQuote(text, "the distributive law - a(b + c) = ab + ac"), null, "a sentence that isn't there");
  assert.equal(findQuote(text, "a".repeat(QUOTE_MIN - 1)), null, "too short to place");
});

test("a quoted place is a character range no page reader mistakes for pages", () => {
  assert.deepEqual(locatorChars(charsLocator(120, 480)), [120, 480]);
  assert.deepEqual(locatorPages(charsLocator(120, 480)), []);
  assert.equal(locatorChars("pages 3–4"), null);
  assert.equal(locatorChars("throughout"), null);
});

test("the excerpt is the text around each place, overlapping windows joined and cuts marked", () => {
  const text = `${"x ".repeat(5_000)}FIRST ${"y ".repeat(1_000)}SECOND ${"z ".repeat(10_000)}THIRD ${"w ".repeat(5_000)}`;
  const at = (s: string) => [text.indexOf(s), text.indexOf(s) + s.length] as [number, number];
  const out = excerptAround(text, [at("THIRD"), at("FIRST"), at("SECOND")], 1_000);
  assert.ok(out.startsWith("[…]") && out.endsWith("[…]"));
  assert.equal(out.split("\n[…]\n").length, 2, "FIRST and SECOND share a window; THIRD has its own");
  assert.ok(out.indexOf("FIRST") < out.indexOf("SECOND") && out.indexOf("SECOND") < out.indexOf("THIRD"));
  assert.equal(excerptAround("short text", [[0, 5]]), "short text");
});

test("a character that folds to several units, or is two units, keeps every offset on the original text", () => {
  const text = "İ Energy is conserved throughout a closed system. 😀 İstanbul, the end of the line.";
  assert.deepEqual(findQuote(text, "Energy is conserved throughout a closed system."), { from: 2, to: 49 });
  const inside = findQuote(text, "😀  İSTANBUL, the end of the line");
  assert.ok(inside);
  assert.equal(text.slice(inside.from, inside.to), "😀 İstanbul, the end of the line");
});
