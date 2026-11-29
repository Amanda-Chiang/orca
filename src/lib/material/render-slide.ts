/**
 * Render one slide of a PDF as a JPEG data URL, on the server (pdf.js in Node draws on its own
 * canvas, `@napi-rs/canvas`). For a question's figure (the default), sentence-length text is painted
 * over so the figure doesn't hand the student the answer in its bullets; short labels (x1, cout)
 * stay so diagrams still read. `keepText` draws the page as it is (for reading handwritten pages).
 * Loads under plain Node.
 */
import { LIMITS } from "../limits.ts";

/** Text items at least this long are prose, painted over. */
const PROSE_MIN_CHARS = 18;

export interface SlideOptions {
  maxWidth?: number;
  quality?: number;
  keepText?: boolean;
}

/**
 * A PDF opened once for drawing many pages (2026-11-29): a 20+ MB scanned file opened again for every
 * page, several pages at once, ran the upload workers out of memory. Pages are drawn one after another
 * (calls made at once wait their turn), each page's decoded images and canvas freed before the next,
 * so memory stays at one open document and one page however big the file. The images are the same as
 * `renderSlide`'s. `bytes` is handed to pdf.js and may be detached; pass a copy to keep using it.
 */
export interface OpenPdf {
  render(pageNumber: number, options?: SlideOptions): Promise<string>;
  close(): Promise<void>;
}

type Drawn = { canvas: { encode: (format: "jpeg", quality: number) => Promise<Uint8Array> }; context: CanvasRenderingContext2D };

export async function openPdf(bytes: Uint8Array): Promise<OpenPdf> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes, verbosity: pdfjs.VerbosityLevel.ERRORS });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy();
    throw e;
  }
  let closed = false;
  let turn: Promise<unknown> = Promise.resolve();
  const draw = async (pageNumber: number, { maxWidth = 960, quality = 80, keepText = false }: SlideOptions): Promise<string> => {
    if (closed) throw new Error("the PDF was closed");
    if (doc.numPages > LIMITS.pagesPerFile || pageNumber < 1 || pageNumber > doc.numPages) throw new Error(`no slide ${pageNumber}`);
    const page = await doc.getPage(pageNumber);
    const factory = doc.canvasFactory as {
      create: (w: number, h: number) => unknown;
      destroy: (c: unknown) => void;
    };
    let drawn: Drawn | null = null;
    try {
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, maxWidth / base.width) });
      const made = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height)) as Drawn;
      drawn = made;
      const { canvas, context } = made;
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context, viewport }).promise;
      const content = keepText ? { items: [] } : await page.getTextContent();
      context.fillStyle = "#ffffff";
      for (const item of content.items) {
        if (!("str" in item) || item.str.trim().length < PROSE_MIN_CHARS) continue;
        const [, , , , x, y] = item.transform as number[];
        const [ax, ay] = viewport.convertToViewportPoint(x, y);
        const [bx, by] = viewport.convertToViewportPoint(x + item.width, y + item.height);
        const h = Math.abs(by - ay);
        context.fillRect(Math.min(ax, bx) - 2, Math.min(ay, by) - h * 0.3, Math.abs(bx - ax) + 4, h * 1.6);
      }
      const jpeg = await canvas.encode("jpeg", quality);
      return `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`;
    } finally {
      // The page's decoded images and the canvas's pixels go before the next page is drawn.
      if (drawn) factory.destroy(drawn);
      page.cleanup();
    }
  };
  return {
    render(pageNumber, options = {}) {
      const run = turn.then(() => draw(pageNumber, options));
      turn = run.catch(() => {});
      return run;
    },
    async close() {
      if (closed) return;
      closed = true;
      await turn;
      await task.destroy();
    },
  };
}

/** One slide drawn from its own copy of the file (the document opened and closed for it). */
export async function renderSlide(bytes: Uint8Array, pageNumber: number, options: SlideOptions = {}): Promise<string> {
  const pdf = await openPdf(bytes.slice());
  try {
    return await pdf.render(pageNumber, options);
  } finally {
    await pdf.close();
  }
}

/** Preview width in pixels: the "Which slides were hard?" tiles are about 140 px wide, drawn sharp at 2×. */
export const THUMBNAIL_WIDTH = 320;

/**
 * Every page of a PDF as a small JPEG preview (2026-11-24, "Which slides were hard?"), the document
 * opened once. `onPage` gets each page's bytes in order; a page that fails to draw is skipped and
 * the rest go on. Returns how many pages were drawn.
 */
export async function renderThumbnails(bytes: Uint8Array, onPage: (n: number, jpeg: Uint8Array) => Promise<void>, { width = THUMBNAIL_WIDTH, quality = 70 }: { width?: number; quality?: number } = {}): Promise<number> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: pdfjs.VerbosityLevel.ERRORS });
  let drawn = 0;
  try {
    const doc = await task.promise;
    if (doc.numPages > LIMITS.pagesPerFile) throw new Error(`more than ${LIMITS.pagesPerFile} pages`);
    for (let n = 1; n <= doc.numPages; n++) {
      let jpeg: Uint8Array;
      try {
        const page = await doc.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: width / base.width });
        const { canvas, context } = (doc.canvasFactory as { create: (w: number, h: number) => unknown }).create(Math.ceil(viewport.width), Math.ceil(viewport.height)) as {
          canvas: { encode: (format: "jpeg", quality: number) => Promise<Uint8Array> };
          context: CanvasRenderingContext2D;
        };
        await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context, viewport }).promise;
        jpeg = await canvas.encode("jpeg", quality);
        page.cleanup();
      } catch {
        continue;
      }
      await onPage(n, jpeg);
      drawn++;
    }
    return drawn;
  } finally {
    await task.destroy();
  }
}
