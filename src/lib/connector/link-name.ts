/**
 * The name a student gives a connector link (Settings → AI connector), e.g. "Claude" or "ChatGPT".
 * Pure: the routes and the Settings field share the rule; the database checks it again
 * (`connector_tokens_name_check`, migration 20261130090000).
 */
export const LINK_NAME_MAX = 40;

// What can't be seen in the list, so a name can't hold it: control characters (Cc), format characters
// (Cf: zero-width spaces and joiners, soft hyphen, bidi overrides that would flip the row), and the
// Hangul and Braille blanks that render as nothing. A lone surrogate (Cs) isn't text at all: the
// database refuses it, which would be a 500.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\u115f\u1160\u3164\uffa0\u2800]/u;

export function parseLinkName(raw: unknown): { name: string } | { error: string } {
  if (typeof raw !== "string") return { error: "Give the link a name." };
  const name = raw.trim();
  if (name.length === 0) return { error: "Give the link a name." };
  if (name.length > LINK_NAME_MAX) return { error: `A name is at most ${LINK_NAME_MAX} characters.` };
  if (UNSEEN.test(name)) return { error: "A name can only hold characters you can see." };
  return { name };
}
