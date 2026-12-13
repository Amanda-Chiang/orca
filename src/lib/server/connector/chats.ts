import type { ChatClient, ChatRow, ChatStore } from "@/lib/connector/chat";
import type { Database } from "@/lib/supabase/database.types";
import { logEvent } from "@/lib/server/log";
import type { OrcaSupabase } from "@/lib/supabase/server";

const TOUCH_MS = 60_000;
const COLUMNS = "id, course_id, off_at, last_call_at";
type Row = Pick<Database["public"]["Tables"]["connector_chats"]["Row"], "id" | "course_id" | "off_at" | "last_call_at">;
const toChat = (r: Row): ChatRow => ({ id: r.id, courseId: r.course_id, off: r.off_at !== null });

/**
 * The student's connector chats. A plain service-role client: these writes are never a chat's own rows.
 * Its log lines carry the call's request id; `connector.chat` is written here, once, when a chat is made.
 */
export function chatStore(db: OrcaSupabase, ownerId: string, tokenId: string, requestId: string | null = null): ChatStore {
  const chats = () => db.from("connector_chats");
  const who = { source: "connector", provider: "connector", route: "/api/mcp/[token]", requestId, userId: ownerId } as const;
  function made(r: Row, how: "started" | "external", client: ChatClient | null): ChatRow {
    logEvent("info", "connector.chat", { ...who, ids: { chatId: r.id, linkId: tokenId }, data: { how, client: client ?? "other" } });
    return toChat(r);
  }
  /** Moves last_call_at on. Housekeeping: a failure is logged and the call goes ahead. */
  async function touch(r: Row): Promise<ChatRow> {
    if (Date.now() - Date.parse(r.last_call_at) > TOUCH_MS) {
      const { error } = await chats().update({ last_call_at: new Date().toISOString() }).eq("owner_id", ownerId).eq("id", r.id);
      if (error) logEvent("error", "connector.chat-touch", { ...who, ids: { chatId: r.id, linkId: tokenId }, reason: "touch", error, data: {} });
    }
    return toChat(r);
  }
  async function insert(fields: { client: ChatClient | null; external_id?: string }) {
    return chats().insert({ owner_id: ownerId, connector_token_id: tokenId, ...fields }).select(COLUMNS).single();
  }
  async function byExternal(client: ChatClient, externalId: string): Promise<Row | null> {
    const { data, error } = await chats().select(COLUMNS).eq("owner_id", ownerId).eq("client", client).eq("external_id", externalId).maybeSingle();
    if (error) throw new Error(`Couldn't read the chat: ${error.message}`);
    return data;
  }
  return {
    async start(client) {
      const { data, error } = await insert({ client });
      if (error) throw new Error(`Couldn't start a chat: ${error.message}`);
      return made(data, "started", client);
    },
    async find(chatId) {
      const { data, error } = await chats().select(COLUMNS).eq("owner_id", ownerId).eq("id", chatId).maybeSingle();
      if (error) throw new Error(`Couldn't read the chat: ${error.message}`);
      return data ? touch(data) : null;
    },
    async forExternal(client, externalId) {
      const found = await byExternal(client, externalId);
      if (found) return touch(found);
      const { data, error } = await insert({ client, external_id: externalId });
      if (!error) return made(data, "external", client);
      // Two calls of one conversation at once: the other made it.
      if (error.code === "23505") {
        const again = await byExternal(client, externalId);
        if (again) return toChat(again);
      }
      throw new Error(`Couldn't start a chat: ${error.message}`);
    },
    async setCourse(chatId, courseId) {
      if (courseId !== null) {
        const { data, error } = await db.from("courses").select("id").eq("owner_id", ownerId).eq("id", courseId).is("deleted_at", null).maybeSingle();
        if (error) throw new Error(`Couldn't read the course: ${error.message}`);
        if (!data) return { error: "No such course.", code: "no-course" };
      }
      const change = courseId === null ? { course_id: null, off_at: new Date().toISOString() } : { course_id: courseId, off_at: null };
      const { data, error } = await chats().update(change).eq("owner_id", ownerId).eq("id", chatId).select(COLUMNS).maybeSingle();
      if (error) throw new Error(`Couldn't set the chat's course: ${error.message}`);
      return data ? toChat(data) : { error: "No such chat.", code: "no-chat" };
    },
  };
}
