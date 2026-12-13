import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { LIMITS } from "../../src/lib/limits.ts";
import { MAX_PAGE_PIXELS, openPdfPages, pageScale } from "../../src/lib/material/render-page.ts";
import { lines, makeDeck, makePdf } from "../fixtures/pdf.ts";

const READ = { maxWidth: 1600, quality: 85 };

test("a page's scale fits the width, never passes 2×, and never passes the pixel cap", () => {
  assert.equal(pageScale(612, 792, 1600), 2);
  assert.equal(pageScale(612, 792, 306), 0.5);
  // A very long page: the width alone would allow 2×, the pixel cap shrinks it.
  const s = pageScale(612, 100_000, 1600);
  assert.ok(612 * s * (100_000 * s) <= MAX_PAGE_PIXELS * 1.0001);
  for (const [w, h, mw] of [[0, 792, 1600], [612, -1, 1600], [Number.NaN, 792, 1600], [612, 792, 0], [612, Number.POSITIVE_INFINITY, 1600]]) {
    assert.throws(() => pageScale(w, h, mw));
  }
});

test("pages draw as JPEGs at the reading size, white behind, asked at once or not", async () => {
  const pdf = await openPdfPages(makeDeck());
  try {
    assert.ok(pdf.count > 20);
    const [a, b, c] = await Promise.all([1, 5, 12].map((n) => pdf.render(n, READ)));
    for (const jpeg of [a, b, c]) {
      assert.deepEqual([...jpeg.subarray(0, 2)], [0xff, 0xd8]);
      const meta = await sharp(jpeg).metadata();
      assert.equal(meta.format, "jpeg");
      // A 612×792 pt page at 2× (1600 px allows more, 2× is the most).
      assert.deepEqual([meta.width, meta.height], [1224, 1584]);
    }
    // The page's corner is paper, not black (no transparency turned dark).
    const { data } = await sharp(a).extract({ left: 0, top: 0, width: 4, height: 4 }).raw().toBuffer({ resolveWithObject: true });
    assert.ok(data.every((v) => v > 240), "white background");
  } finally {
    await pdf.close();
  }
});

test("a page the file doesn't have, or bad options, fail that call only; close is final and safe twice", async () => {
  const pdf = await openPdfPages(makePdf([lines("One"), { runs: lines("Two"), image: 64 }]));
  const results = await Promise.allSettled([pdf.render(0, READ), pdf.render(3, READ), pdf.render(1.5, READ), pdf.render(1, { maxWidth: 800, quality: 0 }), pdf.render(2, READ)]);
  assert.deepEqual(results.map((r) => r.status), ["rejected", "rejected", "rejected", "rejected", "fulfilled"]);
  assert.match(String((results[1] as PromiseRejectedResult).reason), /no slide 3/);
  await pdf.close();
  await pdf.close();
  await assert.rejects(pdf.render(1, READ), /closed/);
});

test("bytes that aren't a PDF, or too many pages, are refused when opened", async () => {
  await assert.rejects(openPdfPages(new Uint8Array(Buffer.from("not a pdf at all"))));
  await assert.rejects(openPdfPages(new Uint8Array(0)));
  const tooMany = makePdf(Array.from({ length: LIMITS.pagesPerFile + 1 }, (_, i) => lines(`Page ${i + 1}`)));
  await assert.rejects(openPdfPages(tooMany), new RegExp(`more than ${LIMITS.pagesPerFile} pages`));
});
