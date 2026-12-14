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

/** What one UTF-16 unit costs once the reply is JSON: 1, 2 for an escaped quote, backslash or line break, 6 for a \u escape. */
export function jsonCost(unit: string): number {
  return JSON.stringify(unit).length - 2;
}

/** How long `value` is as the JSON a tool reply carries. */
export const jsonChars = (value: unknown) => JSON.stringify(value).length;

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * `text` from `fromChar`, at most `budget` characters as JSON (escapes counted, so the reply's size is what
 * the budget says); `nextChar` when more follows. A cut never splits a character made of two UTF-16 units
 * (an emoji), so each window is whole text and the next starts on a character.
 */
export function textWindow(text: string, fromChar: number, budget: number): { text: string; nextChar?: number } {
  let start = Math.max(0, Math.min(fromChar, text.length));
  if (start > 0 && start < text.length && isLow(text.charCodeAt(start)) && isHigh(text.charCodeAt(start - 1))) start--;
  if (budget <= 0) return start < text.length ? { text: "", nextChar: start } : { text: "" };
  let end = start;
  for (let spent = 0; end < text.length; ) {
    // A pair is one character, two units as JSON; anything else costs what its escape does.
    const pair = isHigh(text.charCodeAt(end)) && isLow(text.charCodeAt(end + 1));
    const cost = pair ? 2 : jsonCost(text[end]);
    if (spent + cost > budget) break;
    spent += cost;
    end += pair ? 2 : 1;
  }
  if (end < text.length) {
    const space = text.slice(Math.max(start, end - SOFT_CUT), end).search(/\s\S*$/);
    if (space >= 0) end = Math.max(start, end - SOFT_CUT) + space + 1;
  }
  return end < text.length ? { text: text.slice(start, end), nextChar: end } : { text: text.slice(start) };
}
