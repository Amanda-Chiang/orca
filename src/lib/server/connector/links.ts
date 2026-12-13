import { createHash, randomBytes } from "node:crypto";
import { errorFields, logLine } from "@/lib/server/log";
import type { OrcaSupabase } from "@/lib/supabase/server";

/**
 * The student's AI connector links (spec docs/superpowers/specs/2026-11-30-connector-links-design.md):
 * any number, each named by the student and disconnected on its own. Only a link's sha256 is stored,
 * so its URL is shown once, when it's made; Settings lists names. Disconnect is a soft delete
 * (`disconnected_at`): the row stays and its hash never signs in again.
 */

export interface ConnectorLink {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Another active link of this student already has the name (the partial unique index). */
export class LinkNameTakenError extends Error {
  constructor() {
    super("You already have a link called that.");
  }
}

const NAME_INDEX = "connector_tokens_owner_name_active";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const COLUMNS = "id, name, created_at, last_used_at";
type Row = { id: string; name: string; created_at: string; last_used_at: string | null };
const linkOf = (r: Row): ConnectorLink => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at });

/** Only a clash on the name index is a taken name; any other violation (a hash clash) is a failure. */
function nameTaken(error: { code?: string; message: string }): boolean {
  return error.code === "23505" && error.message.includes(NAME_INDEX);
}

/** The student's active links, newest first. */
export async function listConnectorLinks(db: OrcaSupabase, ownerId: string): Promise<ConnectorLink[]> {
  const { data, error } = await db.from("connector_tokens").select(COLUMNS).eq("owner_id", ownerId).is("disconnected_at", null).order("created_at", { ascending: false }).order("id");
  if (error) throw new Error(`Couldn't read the connector links: ${error.message}`);
  return (data ?? []).map(linkOf);
}

/** Make a link with a name already checked by `parseLinkName`; the token comes back this once. */
export async function createConnectorLink(db: OrcaSupabase, ownerId: string, name: string): Promise<{ link: ConnectorLink; token: string }> {
  const token = randomBytes(32).toString("base64url");
  const { data, error } = await db.from("connector_tokens").insert({ owner_id: ownerId, token_hash: hash(token), name }).select(COLUMNS).single();
  if (error) {
    if (nameTaken(error)) throw new LinkNameTakenError();
    throw new Error(`Couldn't save the connector link: ${error.message}`);
  }
  return { link: linkOf(data), token };
}

/** Rename one of the student's active links; null when there's no such active link of theirs. */
export async function renameConnectorLink(db: OrcaSupabase, ownerId: string, id: string, name: string): Promise<ConnectorLink | null> {
  const { data, error } = await db.from("connector_tokens").update({ name }).eq("owner_id", ownerId).eq("id", id).is("disconnected_at", null).select(COLUMNS).maybeSingle();
  if (error) {
    if (nameTaken(error)) throw new LinkNameTakenError();
    throw new Error(`Couldn't rename the connector link: ${error.message}`);
  }
  return data ? linkOf(data) : null;
}

/** Disconnect one of the student's active links (soft delete); false when there's no such active link. */
export async function disconnectConnectorLink(db: OrcaSupabase, ownerId: string, id: string): Promise<boolean> {
  const { data, error } = await db.from("connector_tokens").update({ disconnected_at: new Date().toISOString() }).eq("owner_id", ownerId).eq("id", id).is("disconnected_at", null).select("id");
  if (error) throw new Error(`Couldn't disconnect the connector link: ${error.message}`);
  return (data ?? []).length > 0;
}

/** The student and link a token belongs to, or null (unknown, malformed or disconnected). Notes the use. */
export async function studentForToken(db: OrcaSupabase, token: string): Promise<{ id: string; linkId: string } | null> {
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) return null;
  const { data, error } = await db.from("connector_tokens").select("id, owner_id").eq("token_hash", hash(token)).is("disconnected_at", null).maybeSingle();
  if (error) throw new Error(`Couldn't check the connector token: ${error.message}`);
  if (!data) return null;
  // Settings' "last used" only; a failed stamp mustn't refuse the call, but it's logged.
  const { error: stampError } = await db.from("connector_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  if (stampError) logLine("error", "connector.last-used", { source: "api", studentId: data.owner_id, linkId: data.id, reason: "error", ...errorFields(new Error(stampError.message)) });
  return { id: data.owner_id, linkId: data.id };
}
