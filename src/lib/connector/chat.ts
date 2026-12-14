export type ChatClient = "claude" | "chatgpt";
/** A chat as the protocol needs it: its course, or off (the student said not to use Orca here). */
export interface ChatRow { id: string; courseId: string | null; off: boolean }
export interface ChatStore {
  /** A new chat for this student and link. */
  start(client: ChatClient | null): Promise<ChatRow>;
  /** The chat when it's this student's, else null; moves last_call_at on (at most once a minute). */
  find(chatId: string): Promise<ChatRow | null>;
  /** The chat for a client's own conversation id, made the first time it's seen. */
  forExternal(client: ChatClient, externalId: string): Promise<ChatRow>;
  /** Set the chat's course (and turn Orca back on), or turn Orca off for it (null). */
  setCourse(chatId: string, courseId: string | null): Promise<ChatRow | { error: string; code: "no-course" | "no-chat" }>;
}

/**
 * Which chat a connector call belongs to, and whether it may go ahead there (owner, 2026-12-12/13).
 * MCP sessions aren't chats (Claude.ai shares one across a user's chats; the 2026-07-28 spec drops them),
 * so Orca mints a chat id, hands it out in course_state and asks for it as chatId on every call. ChatGPT's
 * own conversation id (params._meta["openai/session"]) maps to a chat without asking. A write without one
 * is refused once; chatId "none" then goes through untagged. A chat has a course the student confirmed
 * (set_chat_course), or Orca is off for it. Pure.
 */

export type ChatHow = "given" | "external" | "started" | "none" | "absent" | "unknown";
export type RefusalCode = "chat-id-missing" | "chat-id-unknown" | "chat-off" | "chat-course-unset" | "chat-course-other";
type ChatResolution =
  | { chat: ChatRow; how: "given" | "external" | "started" }
  | { chat: null; how: "none" | "absent" | "unknown" }
  | { refuse: RefusalCode; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXTERNAL_MAX = 200;
const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : v);

/** Calls that save something; every other tool only reads. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "set_exam", "set_course", "set_preferences", "check_answer", "record_answer", "record_assessment", "flag_check", "add_weak_spots", "add_topics",
  "edit_topics", "edit_objectives", "study_timer", "add_questions", "add_material", "log_problem", "log_session",
  "log_evidence", "set_chat_course",
]);

export function isWrite(tool: string, args: Record<string, unknown>): boolean {
  if (tool === "study_timer") return args.action !== "status";
  return WRITE_TOOLS.has(tool);
}

export const CHAT_ID_PROPERTY = {
  type: "string",
  description: "This chat's id, as course_state returned it (chat.id). Pass it on every Orca call in this chat. \"none\" only after Orca refused a call for a missing chatId and course_state can't give you one.",
} as const;

const TEXT: Record<RefusalCode, string> = {
  "chat-id-missing":
    "Every Orca call that saves something needs this chat's chatId. Resend this call with the chatId course_state gave you in this chat (chat.id). " +
    "If this chat has none yet, call course_state first and use the one it returns. Send chatId \"none\" only if neither works.",
  "chat-id-unknown":
    "That chatId isn't one Orca gave in this account. Resend with the chatId course_state gave you in this chat, or call course_state for a new one. " +
    "Send chatId \"none\" only if neither works.",
  "chat-off":
    "The student turned Orca off for this chat. Don't call Orca again in this chat unless they ask; if they do, call set_chat_course with the course.",
  "chat-course-unset":
    "This chat has no course yet. Propose the course in one line (\"This looks like <course>. Track it in Orca?\"); on a yes call set_chat_course with it, " +
    "or with \"none\" if they don't want Orca in this chat. Then resend.",
  "chat-course-other":
    "This chat is set to another course. Ask the student whether this chat should switch to this course; on a yes call set_chat_course with it, then resend.",
};

function externalId(meta: unknown): string | null {
  if (!meta || typeof meta !== "object") return null;
  const v = (meta as Record<string, unknown>)["openai/session"];
  return typeof v === "string" && v.length >= 1 && v.length <= EXTERNAL_MAX ? v : null;
}

export async function resolveChat(tool: string, args: Record<string, unknown>, meta: unknown, chats: ChatStore, client: ChatClient | null): Promise<ChatResolution> {
  const asked = lower(args.chatId);
  let unknown = false;
  if (typeof asked === "string" && UUID.test(asked)) {
    const found = await chats.find(asked);
    if (found) return { chat: found, how: "given" };
    unknown = true;
  } else if (asked !== undefined && asked !== "none") {
    unknown = true;
  }
  const external = externalId(meta);
  if (external) return { chat: await chats.forExternal("chatgpt", external), how: "external" };
  if (asked === "none") return { chat: null, how: "none" };
  if (tool === "course_state") return { chat: await chats.start(client), how: "started" };
  // A read goes ahead untagged; "unknown" puts the junk or stale id on the call's log line.
  if (!isWrite(tool, args)) return { chat: null, how: unknown ? "unknown" : "absent" };
  const code = unknown ? "chat-id-unknown" : "chat-id-missing";
  return { refuse: code, message: TEXT[code] };
}

export const OFF_OK: ReadonlySet<string> = new Set(["set_chat_course", "send_feedback", "chat_recap", "orca_help"]);

/** Null when the call may go ahead in this chat; else the refusal. */
export function chatGate(tool: string, args: Record<string, unknown>, chat: ChatRow): { refuse: RefusalCode; message: string } | null {
  const refuse = (code: RefusalCode) => ({ refuse: code, message: TEXT[code] });
  // Feedback, recap and product help remain available with tracking off; none writes to a course.
  if (OFF_OK.has(tool)) return null;
  if (chat.off) return tool === "course_state" && args.courseId === undefined ? null : refuse("chat-off");
  if (!isWrite(tool, args) || typeof args.courseId !== "string") return null;
  if (chat.courseId === null) return refuse("chat-course-unset");
  return lower(args.courseId) === chat.courseId ? null : refuse("chat-course-other");
}
