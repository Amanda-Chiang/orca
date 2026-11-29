/**
 * Page images rendered on the server from the stored file: a figure for a question (sentences painted
 * over), or a whole page for reading handwritten or scanned notes. The file is read from Storage
 * once per job and used only if its SHA-256 still matches the hash taken when it was read (a student
 * can overwrite their own stored file afterwards); otherwise nothing is rendered: the questions that
 * needed a figure are dropped with that reason, and pages keep their own text.
 */
import { createHash } from "node:crypto";
import type { Material } from "@/lib/data";
import { openPdf, type OpenPdf, type SlideOptions } from "@/lib/material/render-slide";
import type { OrcaSupabase } from "@/lib/supabase/server";
import { BUCKET } from "./materials";

/** Draws a material's page as a JPEG data URL (null when its file can't be used); `close` frees the open files. */
export type PageRender = ((material: Material, page: number) => Promise<string | null>) & { close(): Promise<void> };

/** A material's file, opened once and shared by every kind of drawing; `close` frees them all. */
type StoredPdfs = { draw(material: Material, page: number, options: SlideOptions): Promise<string | null>; close(): Promise<void> };

/**
 * One student's stored files, each downloaded once, checked against its hash and opened once
 * (2026-11-29: reopening a large scanned PDF for every page ran the workers out of memory). Pages
 * of one file are drawn one at a time (`openPdf`). Closing never fails a job: a document that won't
 * close is logged.
 */
function storedPdfs(db: OrcaSupabase, ownerId: string): StoredPdfs {
  const files = new Map<string, Promise<OpenPdf | null>>();
  const open = (materialId: string) => {
    let f = files.get(materialId);
    if (!f) {
      f = (async () => {
        const { data: m, error } = await db.from("materials").select("storage_path, content_hash").eq("owner_id", ownerId).eq("id", materialId).maybeSingle();
        if (error || !m?.storage_path || !m.content_hash) return null;
        const got = await db.storage.from(BUCKET).download(m.storage_path);
        if (got.error) return null;
        const bytes = new Uint8Array(await got.data.arrayBuffer());
        if (createHash("sha256").update(bytes).digest("hex") !== m.content_hash) return null;
        return openPdf(bytes);
      })();
      files.set(materialId, f);
    }
    return f;
  };
  return {
    async draw(material, page, options) {
      const pdf = await open(material.id);
      return pdf ? pdf.render(page, options) : null;
    },
    async close() {
      const opened = [...files.entries()];
      files.clear();
      await Promise.all(opened.map(async ([id, f]) => {
        try {
          await (await f.catch(() => null))?.close();
        } catch (e) {
          console.error(`Couldn't close the PDF of material ${id}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }));
    },
  };
}

const FIGURE: SlideOptions = {};
/** A whole page, nothing painted over, wide enough for handwriting (the model reads up to about 1,600 px). */
const PAGE: SlideOptions = { keepText: true, maxWidth: 1600, quality: 85 };

function renderer(pdfs: StoredPdfs, options: SlideOptions): PageRender {
  return Object.assign((material: Material, page: number) => pdfs.draw(material, page, options), { close: () => pdfs.close() });
}

/** A question's figure: sentences painted over. */
export function figureRenderer(db: OrcaSupabase, ownerId: string): PageRender {
  return renderer(storedPdfs(db, ownerId), FIGURE);
}

export function pageRenderer(db: OrcaSupabase, ownerId: string): PageRender {
  return renderer(storedPdfs(db, ownerId), PAGE);
}

/** Both kinds over one open copy of each file (a job that reads pages and draws figures). */
export function pdfRenderers(db: OrcaSupabase, ownerId: string): { renderFigure: PageRender; renderPage: PageRender; close(): Promise<void> } {
  const pdfs = storedPdfs(db, ownerId);
  return { renderFigure: renderer(pdfs, FIGURE), renderPage: renderer(pdfs, PAGE), close: () => pdfs.close() };
}
