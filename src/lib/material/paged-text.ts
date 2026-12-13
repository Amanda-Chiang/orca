/**
 * Text that is really a document with pages (2026-12-13). An AI chat that read a PDF or a deck can send
 * it to the connector's add_material as one text with a heading per page ("--- Page 3 ---",
 * "## Slide 3"). Stored as text it is cut into pages by length, so the whole deck may be page 1; the
 * model still reads "slide 7" in it and cites it, and every place and question anchored there is
 * refused. Such text is sent back with a request for `pages` instead.
 *
 * Conservative, so ordinary text isn't refused: a heading counts only when its line holds nothing but
 * the marker (and decoration such as dashes, #, *, brackets or "of 12"; a markdown heading or bold line
 * may add a title after a colon or dash), and only when text follows it before the next heading. Two
 * such headings with different numbers are needed: prose that mentions "page 3", or a list of slide
 * numbers, isn't caught. Pure: loads under plain Node.
 */

/** Longer lines are never markers (and are never run through the patterns). */
const MARKER_LINE_MAX = 160;

const DECOR_BEFORE = String.raw`[-=_*~#>\[(<!|—–\s]*`;
const DECOR_AFTER = String.raw`[-=_*~\])>|:.—–\s]*`;
const WORD = String.raw`(?:page|slide)\s*(?:no\.?\s*|#\s*)?(\d{1,5})(?:\s*(?:of|\/)\s*\d{1,5})?`;
/** "--- Page 3 ---", "## Slide 3", "Page 3:", "[Slide 3]", "**Slide 3**", "<!-- Slide 3 -->", "Page 3 of 12". */
const MARKER_ONLY = new RegExp(`^${DECOR_BEFORE}${WORD}${DECOR_AFTER}$`, "i");
/** "## Slide 3: Amdahl's law": a markdown heading, so a title may follow. */
const HEADING_WITH_TITLE = new RegExp(String.raw`^#{1,6}\s*${WORD}\s*[:.\-–—]\s*\S`, "i");
/** "**Page 3 — Overview**": a whole line in bold. "**Slide 12:** know the derivation" is a remark about a slide, not a heading. */
const BOLD_WITH_TITLE = new RegExp(String.raw`^(\*\*|__)${WORD}\s*[:.\-–—][^*_]*\1$`, "i");

/** The page number a line marks, or null when the line is anything else. */
export function pageMarker(line: string): number | null {
  const t = line.trim();
  if (t.length === 0 || t.length > MARKER_LINE_MAX) return null;
  const m = MARKER_ONLY.exec(t) ?? HEADING_WITH_TITLE.exec(t);
  if (m) return Number(m[1]);
  const b = BOLD_WITH_TITLE.exec(t);
  return b ? Number(b[2]) : null;
}

/** The fewest page headings, each followed by text, that make a text a paged document. */
export const PAGED_MIN_MARKERS = 2;

/**
 * The page numbers of the headings in a text that reads as a document with pages, in order; null when
 * it doesn't (fewer than two distinct headings with text after them).
 */
export function pagedText(text: string): number[] | null {
  const lines = text.split(/\r\n?|\n/);
  const found: number[] = [];
  let open: number | null = null;
  let filled = false;
  const close = () => {
    if (open !== null && filled && !found.includes(open)) found.push(open);
  };
  for (const line of lines) {
    const n = pageMarker(line);
    if (n !== null) {
      close();
      open = n;
      filled = false;
    } else if (open !== null && line.trim().length > 0) filled = true;
  }
  close();
  return found.length >= PAGED_MIN_MARKERS ? found : null;
}
