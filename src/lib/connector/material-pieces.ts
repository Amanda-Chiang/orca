/**
 * The pure part of material_for (docs/superpowers/specs/2026-11-10-cram-mode-contracts.md, section
 * 4): which pages of which materials an objective's pieces come from. The materials are tried in
 * the order a top-up writes from them (`materialsFor`: most anchored places first, then the upload
 * that created the objective) and the pages are the ones a top-up would send (`pagesFor`), so Claude
 * reads what Orca's own writer reads. A held-back material is skipped and counted; a material that
 * isn't live (removed, or its text not stored) is skipped silently. No model calls.
 *
 * A material stored as one page (2026-12-13: text from the chat is stored whole, with no pages of its own)
 * gives the text around the places quoted for the objective (`quoted`); quoted nowhere, the objective refers
 * to it (`whole`), and material_for sends its text once per reply, paged by character offset
 * (src/lib/connector/text-window.ts).
 */
import type { Material, MaterialPages, Objective, Topic } from "../data.ts";
import { excerptAround, locatorChars } from "../material/quote.ts";
import { materialsFor, pagesFor } from "../pipeline/topup.ts";

export const MATERIAL_FOR_RULES = {
  /** At most this many pieces per objective. */
  piecesPerObjective: 6,
  /** Each page's text cut at this many characters. */
  pieceChars: 2500,
} as const;

/**
 * A page of the material, cut at `pieceChars`; in a material stored whole, the text around the places quoted
 * for the objective (`quoted`: the character ranges, src/lib/material/quote.ts); or, for one quoted nowhere, a
 * reference to the material, whose text is in the reply's `materials`.
 */
export type MaterialPiece =
  | { materialId: string; filename: string; page: number; text: string }
  | { materialId: string; filename: string; quoted: Array<[number, number]>; text: string }
  | { materialId: string; filename: string; whole: true };

export interface PieceSource {
  /** The course's ready materials, held back or not. */
  materials: readonly Material[];
  /** The stored pages of the materials that were read (only the live ones the objectives need). */
  pages: Readonly<Record<string, MaterialPages>>;
}

/** The live materials (ready, not held back) the objectives would be written from, in need order: the ones whose pages material_for reads. */
export function materialsToRead(objectives: readonly Objective[], materials: PieceSource["materials"]): string[] {
  const live = new Set(materials.filter((m) => !m.heldBack).map((m) => m.id));
  return [...new Set(objectives.flatMap(materialsFor))].filter((id) => live.has(id));
}

/** The held-back materials among the ones the objectives are anchored to (what material_for counts as skipped). */
export function heldBackAmong(objectives: readonly Objective[], materials: PieceSource["materials"]): number {
  const held = new Set(materials.filter((m) => m.heldBack).map((m) => m.id));
  return new Set(objectives.flatMap(materialsFor).filter((id) => held.has(id))).size;
}

/** One objective's pieces: its pages in each live material, most anchored material first, capped and cut. */
export function piecesFor(o: Objective, topic: Topic | undefined, src: PieceSource): MaterialPiece[] {
  const out: MaterialPiece[] = [];
  for (const id of materialsFor(o)) {
    const material = src.materials.find((m) => m.id === id);
    const pages = src.pages[id];
    if (!material || material.heldBack || !pages?.length) continue;
    if (material.storedWhole && pages.length === 1) {
      if (out.length >= MATERIAL_FOR_RULES.piecesPerObjective) return out;
      const quoted = o.signals.filter((s) => s.materialId === id).flatMap((s) => s.places.flatMap((p) => { const c = locatorChars(p.locator); return c ? [c] : []; }));
      out.push(quoted.length ? { materialId: material.id, filename: material.filename, quoted, text: excerptAround(pages[0].text, quoted) } : { materialId: material.id, filename: material.filename, whole: true });
      continue;
    }
    const picked = pagesFor(o, topic, material, pages);
    for (const p of picked ?? []) {
      if (out.length >= MATERIAL_FOR_RULES.piecesPerObjective) return out;
      out.push({ materialId: material.id, filename: material.filename, page: p.n, text: p.text.slice(0, MATERIAL_FOR_RULES.pieceChars) });
    }
  }
  return out;
}
