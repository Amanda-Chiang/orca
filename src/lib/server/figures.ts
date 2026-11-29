/**
 * Page images rendered on the server from the stored file: a figure for a question (sentences painted
 * over), or a whole page for reading handwritten or scanned notes. The file is read from Storage
 * once per job and used only if its SHA-256 still matches the hash taken when it was read (a student
 * can overwrite their own stored file afterwards); otherwise nothing is rendered: the questions that
 * needed a figure are dropped with that reason, and pages keep their own text.
 */
import { createHash } from "node:crypto";
import type { Material } from "@/lib/data";
import { openPdfPages, type PdfPages } from "@/lib/material/render-page";
import { openPdf, type OpenPdf } from "@/lib/material/render-slide";
import type { OrcaSupabase } from "@/lib/supabase/server";
import { BUCKET } from "./materials";

/** Draws a material's page as a JPEG data URL (null when its file can't be used); `close` frees the open files. */
export type PageRender = ((material: Material, page: number) => Promise<string | null>) & { close(): Promise<void> };

/** A whole page for reading handwriting: drawn by PDFium (render-page.ts), nothing painted over, up to about 1,600 px wide (what the model reads). */
const PAGE = { maxWidth: 1600, quality: 85 };

/**
 * One student's stored files, each downloaded once and checked against its hash, then opened once
 * per kind of drawing (2026-11-29: reopening a large PDF for every page ran the workers out of
 * memory): with pdf.js for figures, with PDFium for whole pages. Pages of one open file are drawn one
 * at a time. Closing never fails a job: a document that won't close is logged.
 */
class StoredPdfs {
  private readonly files = new Map<string, Promise<Uint8Array | null>>();
  private readonly figures = new Map<string, Promise<OpenPdf | null>>();
  private readonly pages = new Map<string, Promise<PdfPages | null>>();
  private readonly db: OrcaSupabase;
  private readonly ownerId: string;

  constructor(db: OrcaSupabase, ownerId: string) {
    this.db = db;
    this.ownerId = ownerId;
  }

  private file(materialId: string): Promise<Uint8Array | null> {
    let f = this.files.get(materialId);
    if (!f) {
      f = (async () => {
        const { data: m, error } = await this.db.from("materials").select("storage_path, content_hash").eq("owner_id", this.ownerId).eq("id", materialId).maybeSingle();
        if (error || !m?.storage_path || !m.content_hash) return null;
        const got = await this.db.storage.from(BUCKET).download(m.storage_path);
        if (got.error) return null;
        const bytes = new Uint8Array(await got.data.arrayBuffer());
        return createHash("sha256").update(bytes).digest("hex") === m.content_hash ? bytes : null;
      })();
      this.files.set(materialId, f);
    }
    return f;
  }

  /** The same open document for every call on a material; `open` gets its own copy of the bytes (pdf.js may detach them). */
  private opened<T>(cache: Map<string, Promise<T | null>>, materialId: string, open: (bytes: Uint8Array) => Promise<T>): Promise<T | null> {
    let d = cache.get(materialId);
    if (!d) {
      d = this.file(materialId).then((bytes) => (bytes ? open(bytes.slice()) : null));
      cache.set(materialId, d);
    }
    return d;
  }

  async figure(material: Material, page: number): Promise<string | null> {
    const pdf = await this.opened(this.figures, material.id, openPdf);
    return pdf ? pdf.render(page) : null;
  }

  async page(material: Material, page: number): Promise<string | null> {
    const pdf = await this.opened(this.pages, material.id, openPdfPages);
    return pdf ? `data:image/jpeg;base64,${Buffer.from(await pdf.render(page, PAGE)).toString("base64")}` : null;
  }

  async close(): Promise<void> {
    const opened: Array<[string, Promise<{ close(): Promise<void> } | null>]> = [...this.figures.entries(), ...this.pages.entries()];
    this.figures.clear();
    this.pages.clear();
    this.files.clear();
    await Promise.all(opened.map(async ([id, d]) => {
      try {
        await (await d.catch(() => null))?.close();
      } catch (e) {
        console.error(`Couldn't close the PDF of material ${id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }));
  }
}

function renderer(pdfs: StoredPdfs, kind: "figure" | "page"): PageRender {
  return Object.assign((material: Material, page: number) => (kind === "figure" ? pdfs.figure(material, page) : pdfs.page(material, page)), { close: () => pdfs.close() });
}

/** A question's figure: sentences painted over (pdf.js). */
export function figureRenderer(db: OrcaSupabase, ownerId: string): PageRender {
  return renderer(new StoredPdfs(db, ownerId), "figure");
}

/** A whole page, nothing painted over, for reading handwritten or scanned notes (PDFium). */
export function pageRenderer(db: OrcaSupabase, ownerId: string): PageRender {
  return renderer(new StoredPdfs(db, ownerId), "page");
}

/** Both kinds over one download of each file (a job that reads pages and draws figures). */
export function pdfRenderers(db: OrcaSupabase, ownerId: string): { renderFigure: PageRender; renderPage: PageRender; close(): Promise<void> } {
  const pdfs = new StoredPdfs(db, ownerId);
  return { renderFigure: renderer(pdfs, "figure"), renderPage: renderer(pdfs, "page"), close: () => pdfs.close() };
}
