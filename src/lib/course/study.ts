/** Where an objective is taught, as text the student can follow ("L03.pdf, slides 18–20, 24"). */
import type { Material, Objective, Topic } from "../data.ts";
import { pagesIn } from "./places.ts";
import { locatorChars } from "../material/quote.ts";

const QUOTE_LABEL_CHARS = 60;
/** A quote as a place to find: the opening words, in quotation marks. */
const quoteLabel = (quote: string) => `“${quote.length > QUOTE_LABEL_CHARS ? `${quote.slice(0, QUOTE_LABEL_CHARS).trimEnd()}…` : quote}”`;

/** Wider than any material Orca stores (150 pages a file, numbered up to 100,000). */
const LOCATOR_SPAN_MAX = 1_000;

/** Page or slide numbers a locator points at ("slide 14", "slides 3–5", "p. 212", "pages 40-41"); empty when it names none. */
export function locatorPages(locator: string): number[] {
  const ends = locatorEnds(locator);
  if (!ends) return [];
  // A range wider than any material ("pages 1-999999999", from injected text) names its ends only, never a billion pages.
  if (ends[1] - ends[0] > LOCATOR_SPAN_MAX) return [ends[0], ends[1]];
  const out: number[] = [];
  for (let n = ends[0]; n <= ends[1]; n++) out.push(n);
  return out;
}

/** The first and last page a locator names, low to high; null when it names none. */
function locatorEnds(locator: string): [number, number] | null {
  const m = /^\s*(?:slides?|pages?|pp?\.)\s*(\d+)(?:\s*[–-]\s*(\d+))?\b/i.exec(locator);
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  return [Math.min(from, to), Math.max(from, to)];
}

/**
 * Whether a place or anchor names pages the material has: a locator naming no page (a problem number)
 * can't be checked and passes; a range needs its first and last page. For a file's pages (1 to k) that is
 * every page between; material sent page by page may skip numbers (slides 3 and 7 of a deck), and a range
 * across the gap still names pages the student has (2026-12-13).
 */
export function locatorInPages(locator: string, pages: ReadonlySet<number>): boolean {
  const ends = locatorEnds(locator);
  return !ends || (pages.has(ends[0]) && pages.has(ends[1]));
}

/** "slide 18", "slides 19-20", "Slide 24" → "slides 18–20, 24". Locators that aren't slides are kept as written. */
export function slideRanges(locators: readonly string[]): string {
  const numbers = new Set<number>();
  const other: string[] = [];
  for (const l of locators) {
    const m = /^\s*slides?\s+(\d+)(?:\s*[–-]\s*(\d+))?\s*$/i.exec(l);
    if (!m) {
      if (!other.includes(l.trim())) other.push(l.trim());
      continue;
    }
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    for (let n = Math.min(from, to); n <= Math.max(from, to); n++) numbers.add(n);
  }
  const sorted = [...numbers].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    runs.push(i === j ? `${sorted[i]}` : `${sorted[i]}–${sorted[j]}`);
    i = j + 1;
  }
  const slides = runs.length ? `${sorted.length === 1 ? "slide" : "slides"} ${runs.join(", ")}` : "";
  return [slides, ...other].filter(Boolean).join("; ");
}

export interface TaughtIn {
  filename: string;
  where: string;
}

/**
 * The places an objective's uploads pointed at, per file. Falls back to its topic's slide range when
 * no upload recorded places (an inferred objective, or one only named by a syllabus). Empty when
 * neither exists: the caller says so instead of guessing.
 */
export function whereTaught(objective: Objective, topic: Topic | undefined, materials: readonly Material[]): TaughtIn[] {
  const byMaterial = new Map<string, string[]>();
  for (const s of objective.signals) {
    if (!s.places.length) continue;
    // A quoted place in a material stored whole reads as its quote, not its character offsets.
    byMaterial.set(s.materialId, [...(byMaterial.get(s.materialId) ?? []), ...s.places.map((p) => (locatorChars(p.locator) ? quoteLabel(p.excerpt) : p.locator))]);
  }
  const out: TaughtIn[] = [];
  for (const [materialId, locators] of byMaterial) {
    const filename = materials.find((m) => m.id === materialId)?.filename;
    if (!filename) throw new Error(`Objective ${objective.id} points at material ${materialId}, which isn't in the course`);
    out.push({ filename, where: slideRanges(locators) });
  }
  if (out.length === 0) {
    for (const m of materials) {
      const pages = pagesIn(topic?.source ?? [], m.id);
      if (pages.size) out.push({ filename: m.filename, where: slideRanges([...pages].map((n) => `slide ${n}`)) });
    }
  }
  return out;
}
