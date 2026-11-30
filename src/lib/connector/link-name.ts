/**
 * The name a student gives a connector link (Settings → AI connector), e.g. "Claude" or "ChatGPT".
 * Pure: the routes and the Settings field share the rule; the database checks it again
 * (`connector_tokens_name_check`, migration 20261130090000).
 */
export const LINK_NAME_MAX = 40;

// Control characters (C0, DEL, C1) can't be seen in the list, so a name can't hold them.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function parseLinkName(raw: unknown): { name: string } | { error: string } {
  if (typeof raw !== "string") return { error: "Give the link a name." };
  const name = raw.trim();
  if (name.length === 0) return { error: "Give the link a name." };
  if (name.length > LINK_NAME_MAX) return { error: `A name is at most ${LINK_NAME_MAX} characters.` };
  if (CONTROL.test(name)) return { error: "A name can't hold control characters." };
  return { name };
}
