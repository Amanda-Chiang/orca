/**
 * Where a material stored whole (text from the chat, 2026-12-13: no pages of its own) teaches an
 * objective: Claude quotes a sentence of it word for word in add_topics, Orca finds the quote once with a
 * single search of the stored text and keeps its place as a character range ("chars 1200–1350"). Question
 * writing and material_for then send the text around that place, never the whole material. Pure.
 *
 * The search forgives what copying changes: runs of whitespace, curly quotes and dashes, letter case.
 */

/** A quote shorter than this names too little to place; longer than the max isn't a quote. */
export const QUOTE_MIN = 20;
export const QUOTE_MAX = 600;
/** Characters sent on each side of a quoted place (about a page either side, as a page's neighbours are). */
export const QUOTE_CONTEXT = 4_000;

const CHARS = /^\s*chars\s+(\d+)\s*[–-]\s*(\d+)\s*$/i;

/** The locator of a quoted place: the stored text's characters from `from` up to `to`. */
export const charsLocator = (from: number, to: number) => `chars ${from}–${to}`;

/** The character range a locator names, or null when it names none (pages, a problem number, "throughout"). */
export function locatorChars(locator: string): [number, number] | null {
  const m = CHARS.exec(locator);
  if (!m) return null;
  const from = Number(m[1]);
  const to = Number(m[2]);
  return to > from ? [from, to] : null;
}

/** One character (a code point) as it's matched. */
function fold(c: string): string {
  if (/\s/.test(c)) return " ";
  if (/[‘’‚‛′`]/.test(c)) return "'";
  if (/[“”„‟″]/.test(c)) return '"';
  if (/[‐‑‒–—―−]/.test(c)) return "-";
  return c.toLowerCase();
}

/**
 * The text folded for matching, and for each folded UTF-16 unit where its character starts (`at`) and ends
 * (`end`) in the original. A character can fold to several units ("İ" lowercases to "i" and a combining dot)
 * and a character can be two units (an emoji): every unit maps back to its whole original character.
 */
function folded(text: string): { s: string; at: number[]; end: number[] } {
  let s = "";
  const at: number[] = [];
  const end: number[] = [];
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    const c = fold(ch);
    if (!(c === " " && (s.length === 0 || s.endsWith(" ")))) {
      s += c;
      for (let k = 0; k < c.length; k++) {
        at.push(i);
        end.push(i + ch.length);
      }
    }
    i += ch.length;
  }
  return { s, at, end };
}

/** Where the quote is in the text (its first occurrence), as [from, to) character offsets; null when it isn't there. */
export function findQuote(text: string, quote: string): { from: number; to: number } | null {
  const q = folded(quote.trim()).s.trim();
  if (q.length < QUOTE_MIN) return null;
  const t = folded(text);
  const i = t.s.indexOf(q);
  if (i < 0) return null;
  const from = t.at[i];
  const to = t.end[i + q.length - 1];
  return Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to > from && to <= text.length ? { from, to } : null;
}

/** Back to the nearest whitespace within a short reach, so a window doesn't start or end mid-word. */
function snap(text: string, i: number, dir: -1 | 1): number {
  if (i <= 0) return 0;
  if (i >= text.length) return text.length;
  for (let k = 0; k < 200; k++) {
    const j = i + k * dir;
    if (j <= 0) return 0;
    if (j >= text.length) return text.length;
    if (/\s/.test(text[j])) return j;
  }
  return i;
}

/**
 * The text around the quoted places, `context` characters either side, overlapping windows joined, the
 * gaps between them and the cut ends marked "[…]". The places are the stored text's own offsets.
 */
export function excerptAround(text: string, ranges: ReadonlyArray<readonly [number, number]>, context = QUOTE_CONTEXT): string {
  const windows = ranges
    .map(([a, b]) => [snap(text, Math.max(0, a - context), -1), snap(text, Math.min(text.length, b + context), 1)] as [number, number])
    .sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
    else merged.push([w[0], w[1]]);
  }
  return merged.map(([a, b], i) => `${a > 0 && i === 0 ? "[…]\n" : ""}${text.slice(a, b).trim()}`).join("\n[…]\n") + (merged.length && merged[merged.length - 1][1] < text.length ? "\n[…]" : "");
}
