/**
 * A tool reply's share of a long text, and where the next one starts (owner, 2026-12-13: material from the
 * chat is stored whole, without artificial pages, so a reply that can't hold all of it hands back a
 * character offset to continue from instead of cutting the rest off). A reply is bounded because MCP
 * clients cut long tool results (Claude Code's default is 25,000 tokens); the budget is well under that.
 * Pure: loads under plain Node.
 */

/** Characters of material one reply carries, across everything it returns (about 15,000 tokens). */
export const REPLY_CHARS = 60_000;

/** How far back from the budget's end a cut may move to land on whitespace, so a word isn't split. */
const SOFT_CUT = 500;

/** `text` from `fromChar`, at most `budget` characters; `nextChar` when more follows. */
export function textWindow(text: string, fromChar: number, budget: number): { text: string; nextChar?: number } {
  const start = Math.max(0, Math.min(fromChar, text.length));
  if (budget <= 0) return start < text.length ? { text: "", nextChar: start } : { text: "" };
  let end = Math.min(text.length, start + budget);
  if (end < text.length) {
    const space = text.slice(Math.max(start, end - SOFT_CUT), end).search(/\s\S*$/);
    if (space >= 0) end = Math.max(start, end - SOFT_CUT) + space + 1;
  }
  return end < text.length ? { text: text.slice(start, end), nextChar: end } : { text: text.slice(start) };
}
