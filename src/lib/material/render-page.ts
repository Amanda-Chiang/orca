/**
 * Whole pages drawn with PDFium, Chrome's PDF renderer compiled to WebAssembly (`@hyzyla/pdfium`), and
 * encoded as JPEG with sharp (2026-11-29). pdf.js needed about 230 MB to draw one page of handwritten
 * notes from a notes app (millions of pen-stroke paths) and about 450 MB for three phone-photo scans,
 * which ran the 0.5 GB upload workers out of memory; PDFium draws the same pages, the same size, in
 * about half that and much faster. Used for reading handwritten or scanned pages and for the slide
 * previews; question figures, which paint sentences over, still use pdf.js (`render-slide.ts`).
 *
 * A document is opened once and its pages drawn one at a time (calls made at once wait their turn),
 * each page closed before the next. Loads under plain Node.
 */
import type { PDFiumDocument, PDFiumLibrary } from "@hyzyla/pdfium";
import { LIMITS } from "../limits.ts";

/** Scale against 72 dpi: never more than 2× the page's own size, as pdf.js was used. */
const MAX_SCALE = 2;
/** At most this many pixels per drawn page (about 32 MB as RGBA), whatever the page's shape: a freak page size can't take the worker's memory. */
export const MAX_PAGE_PIXELS = 8_000_000;

export interface PageImageOptions {
  /** Widest the image may be, in pixels. */
  maxWidth: number;
  /** JPEG quality, 1–100. */
  quality: number;
  /** Most the page is enlarged (default 2×); previews pass Infinity to always come out `maxWidth` wide. */
  maxScale?: number;
}

export interface PdfPages {
  /** Pages in the file. */
  readonly count: number;
  /** One page (1-based) as JPEG bytes; throws `no slide N` for a page the file doesn't have. */
  render(pageNumber: number, options: PageImageOptions): Promise<Uint8Array>;
  /** Frees the document; later renders reject. Safe to call twice. */
  close(): Promise<void>;
}

// One PDFium instance per process, made on first use; a failed start is retried next time.
let library: Promise<PDFiumLibrary> | null = null;
function pdfium(): Promise<PDFiumLibrary> {
  library ??= import("@hyzyla/pdfium").then((m) => m.PDFiumLibrary.init()).catch((e: unknown) => {
    library = null;
    throw e;
  });
  return library;
}

/** The scale a page of `width`×`height` points is drawn at: fits `maxWidth`, at most `maxScale` (2× unless asked), at most `MAX_PAGE_PIXELS`. */
export function pageScale(width: number, height: number, maxWidth: number, maxScale = MAX_SCALE): number {
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error("the page has no size");
  if (!(maxWidth >= 1 && Number.isFinite(maxWidth))) throw new Error("the image needs a width");
  let scale = Math.min(maxScale, maxWidth / width);
  const pixels = width * scale * (height * scale);
  if (pixels > MAX_PAGE_PIXELS) scale *= Math.sqrt(MAX_PAGE_PIXELS / pixels);
  return scale;
}

/** Opens `bytes` (a PDF) for drawing. Throws when PDFium can't open it or it has more pages than Orca reads. */
export async function openPdfPages(bytes: Uint8Array): Promise<PdfPages> {
  const lib = await pdfium();
  const doc: PDFiumDocument = await lib.loadDocument(bytes);
  let count: number;
  try {
    count = doc.getPageCount();
    if (count > LIMITS.pagesPerFile) throw new Error(`more than ${LIMITS.pagesPerFile} pages`);
  } catch (e) {
    doc.destroy();
    throw e;
  }
  const sharp = (await import("sharp")).default;
  let closed = false;
  let turn: Promise<unknown> = Promise.resolve();
  const draw = async (pageNumber: number, { maxWidth, quality, maxScale }: PageImageOptions): Promise<Uint8Array> => {
    if (closed) throw new Error("the PDF was closed");
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > count) throw new Error(`no slide ${pageNumber}`);
    if (!(Number.isInteger(quality) && quality >= 1 && quality <= 100)) throw new Error("JPEG quality is 1 to 100");
    const page = doc.getPage(pageNumber - 1);
    try {
      const { originalWidth, originalHeight } = page.getOriginalSize();
      // White behind the page (not transparent), as pdf.js drew it; raw RGBA out, encoded below.
      const bitmap = await page.render({ scale: pageScale(originalWidth, originalHeight, maxWidth, maxScale), render: "bitmap", transparent: false });
      return new Uint8Array(await sharp(bitmap.data, { raw: { width: bitmap.width, height: bitmap.height, channels: 4 } }).removeAlpha().jpeg({ quality }).toBuffer());
    } finally {
      page.close();
    }
  };
  return {
    count,
    render(pageNumber, options) {
      const run = turn.then(() => draw(pageNumber, options));
      turn = run.catch(() => {});
      return run;
    },
    async close() {
      if (closed) return;
      closed = true;
      await turn;
      doc.destroy();
    },
  };
}

/** Preview width in pixels: the "Which slides were hard?" tiles are about 140 px wide, drawn sharp at 2×. */
export const THUMBNAIL_WIDTH = 320;

/**
 * Every page of a PDF as a small JPEG preview (2026-11-24, "Which slides were hard?"), the document
 * opened once. `onPage` gets each page's bytes in order; a page that fails to draw is skipped and
 * the rest go on. Returns how many pages were drawn.
 */
export async function renderThumbnails(bytes: Uint8Array, onPage: (n: number, jpeg: Uint8Array) => Promise<void>, { width = THUMBNAIL_WIDTH, quality = 70 }: { width?: number; quality?: number } = {}): Promise<number> {
  const pdf = await openPdfPages(bytes);
  let drawn = 0;
  try {
    for (let n = 1; n <= pdf.count; n++) {
      let jpeg: Uint8Array;
      try {
        jpeg = await pdf.render(n, { maxWidth: width, quality, maxScale: Number.POSITIVE_INFINITY });
      } catch {
        continue;
      }
      await onPage(n, jpeg);
      drawn++;
    }
  } finally {
    await pdf.close();
  }
  return drawn;
}
