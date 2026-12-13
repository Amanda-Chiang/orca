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
  setCourse(chatId: string, courseId: string | null): Promise<ChatRow | { error: string }>;
}
