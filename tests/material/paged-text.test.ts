import test from "node:test";
import assert from "node:assert/strict";
import { pageMarker, pagedText } from "../../src/lib/material/paged-text.ts";

test("a line that is only a page or slide heading is a marker; a line that says more is not", () => {
  for (const [line, n] of [
    ["--- Page 3 ---", 3], ["## Slide 3", 3], ["Page 3:", 3], ["[Slide 3]", 3], ["**Slide 3**", 3], ["<!-- Slide 3 -->", 3],
    ["=== Page 3 of 12 ===", 3], ["Slide 3/20", 3], ["Slide #4", 4], ["## Slide 3: Amdahl's law", 3], ["**Page 3 — Overview**", 3],
  ] as const) assert.equal(pageMarker(line), n, line);
  for (const line of ["See page 3 for details", "Page 3 covers adders", "Pages 3-5", "**Slide 12:** know the derivation", "Lecture 3", "Chapter 3", `Page 3 ${"-".repeat(200)}`]) {
    assert.equal(pageMarker(line), null, line);
  }
});

test("a text is a paged document only with two headings, each followed by text", () => {
  assert.deepEqual(pagedText("--- Page 3 ---\nSPEC benchmarks.\n\n--- Page 7 ---\nAmdahl's law.\n"), [3, 7]);
  assert.deepEqual(pagedText("Slide 1\nWhy measure.\r\nSlide 2\nSPEC.\r\nSlide 3\n"), [1, 2], "a heading with nothing after it doesn't count");
  assert.equal(pagedText("--- Page 3 ---\nOnly one page here."), null, "one heading isn't enough");
  assert.equal(pagedText("Slides to skip:\nSlide 12\nSlide 15\n"), null, "a list of slide numbers isn't a document");
  assert.equal(pagedText("The midterm covers page 3.\nAlso page 7 of the notes.\nSee slide 9."), null, "prose that mentions pages isn't");
  assert.equal(pagedText("## Slide 3\nPipelining.\n## Slide 3\nAgain."), null, "the same number twice is one page");
});
