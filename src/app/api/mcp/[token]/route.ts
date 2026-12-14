import { dayKeyIn } from "@/lib/mastery/objective-state";
import { handleRpc } from "@/lib/connector/mcp";
import { CATALOG_SHA256 } from "@/lib/connector/contract";
import { RELEASE } from "@/lib/release";
import { connectorTools } from "@/lib/server/connector";
import { chatStore } from "@/lib/server/connector/chats";
import { studentForToken } from "@/lib/server/connector/links";
import { CONNECTOR_TOOLS, connectorClient } from "@/lib/logs/events";
import { isUuid } from "@/lib/logs/row";
import { logEvent, markLogged, requestLog } from "@/lib/server/log";
import { scheduleFlush } from "@/lib/server/log-sink";
import { rateLimit } from "@/lib/server/rate-limit";
import { NO_STORE } from "@/lib/server/student";
import { SupabaseNotConfiguredError } from "@/lib/supabase/env";
import { adminClient } from "@/lib/supabase/server";

/**
 * The AI connector's MCP endpoint. The student's secret token is the path (minted in Settings;
 * Claude's custom connectors take a URL and nothing else), so this route never uses the session
 * cookie. POST carries one JSON-RPC message (`src/lib/connector/mcp.ts`); GET (a client asking to
 * open a server-to-client stream) is refused: nothing here streams; DELETE (end of session) is a no-op.
 * The route never uses MCP sessions (Claude.ai shares one across a user's chats): a chat is Orca's own id,
 * handed out by course_state and sent back as chatId (`src/lib/connector/chat.ts`). A call in a chat runs
 * its tools on a service-role client whose headers name the chat, the tool and the request, which the
 * database stamps on what it writes and records in `connector_changes`.
 */
export const runtime = "nodejs";
// flag_check can start a top-up; with ORCA_JOBS=inline it runs after the response, within this budget.
export const maxDuration = 300;

const HEADERS = { ...NO_STORE, "content-type": "application/json" };
const KNOWN_TOOLS: readonly unknown[] = CONNECTOR_TOOLS;
/** A tool name the caller sent, as logged: one of Orca's, else "unknown" (the name is caller-supplied). */
const knownTool = (t: unknown) => (KNOWN_TOOLS.includes(t) ? String(t) : "unknown");
const json = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), {
  status,
  headers: status < 300 ? { ...HEADERS, "x-orca-release": RELEASE ?? "local", "x-orca-catalog-sha256": CATALOG_SHA256 } : HEADERS,
});

export async function POST(request: Request, context: RouteContext<"/api/mcp/[token]">) {
  const { token } = await context.params;
  // Joins this call's log line to the connector_changes rows its tools write. Set by src/proxy.ts (its own UUID
  // on every request); the UUID check is a safety net for direct calls (tests), else a fresh one.
  const sentId = request.headers.get("x-request-id")?.toLowerCase();
  const requestId = isUuid(sentId) ? sentId : crypto.randomUUID();
  // One line per call (src/lib/server/log.ts): the student and link, the method, tool and chat; never the token.
  const log = requestLog("connector.call", { requestId }, { source: "connector", route: "/api/mcp/[token]", method: "POST", requestId, provider: "connector" });
  const refuse = (status: number, reason: string, message: string, code = -32000, headers: Record<string, string> = {}) => {
    log.set({ reason });
    log.end(status);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }), { status, headers: { ...HEADERS, ...headers } });
  };
  try {
    let db;
    let student;
    try {
      db = adminClient();
      student = await log.step("token", () => studentForToken(db!, token));
    } catch (e) {
      if (e instanceof SupabaseNotConfiguredError) return refuse(503, "not-configured", e.message);
      throw e;
    }
    if (!student) return refuse(401, "bad-token", "This connector link isn't valid. Make a new one in Orca's Settings.", -32001);
    log.set({ studentId: student.id, linkId: student.linkId });
    // The link is the only credential, so a leaked one is bounded per student (2026-11-08).
    const rate = await log.step("rate", () => rateLimit(db, student.id, "connector"));
    if (!rate.ok) return refuse(429, "rate-limited", rate.message, -32000, { "retry-after": String(rate.retryAfterSeconds) });

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return refuse(400, "bad-json", "Send JSON.", -32700);
    }
    const method = raw && typeof raw === "object" && "method" in raw && typeof raw.method === "string" ? raw.method.slice(0, 64) : null;
    const params = raw && typeof raw === "object" && "params" in raw ? (raw.params as { name?: unknown } | null) : null;
    log.set({ method, ...(method === "tools/call" && typeof params?.name === "string" ? { tool: knownTool(params.name) } : {}) });
    // Evidence from the chat is filed under the student's day (their timezone, as the app's sessions
    // are): a review check missed in one chat can be passed in a later one.
    const { data: profile, error: profileError } = await log.step("profile", async () => await db.from("profiles").select("timezone").eq("owner_id", student.id).maybeSingle());
    if (profileError) throw new Error(`Couldn't read the student's timezone: ${profileError.message}`);
    const session = `connector:${dayKeyIn(profile?.timezone ?? "UTC")(new Date().toISOString())}`;
    const studentId = student.id;
    const linkId = student.linkId;
    const agent = connectorClient(request.headers.get("user-agent"));
    const chats = chatStore(db, studentId, linkId, requestId);
    // A call in a chat gets a client that names it (and the tool and request) to the database; others share db.
    const toolsAt = (chatId: string | null, tool: string) => {
      if (!chatId) return connectorTools(db, studentId, undefined, linkId);
      const known = knownTool(tool);
      return connectorTools(adminClient({ chatId, ...(known === "unknown" ? {} : { tool: known }), requestId }), studentId, undefined, linkId);
    };
    const base = { source: "connector", userId: studentId, provider: "connector", route: "/api/mcp/[token]", requestId } as const;
    // The call's chat, once resolved: every later line of this call names it.
    let callChat: { chatId: string } | Record<string, never> = {};
    const reply = await log.step("rpc", () => handleRpc(raw, toolsAt, session, (o) => {
      if (o.kind === "courses-fail") {
        logEvent("error", "connector.tools-list", { ...base, ids: { linkId }, reason: "courses", error: o.error, data: { step: o.step } });
      } else if (o.kind === "session") {
        logEvent("info", "integration.session", { ...base, ids: { linkId }, data: { client: connectorClient(o.client) } });
      } else if (o.kind === "chat") {
        // How the call found its chat (or the refusal code). A new chat's connector.chat line is the chat store's.
        if (o.chatId) callChat = { chatId: o.chatId };
        log.set({ chatHow: o.how, ...callChat });
        if (o.how === "none") {
          logEvent("warn", "connector.chat-none", { ...base, ids: { linkId }, reason: "chat-none", data: { tool: knownTool(o.tool) } });
        }
      } else if (o.kind === "chat-course") {
        logEvent("info", "connector.chat", { ...base, courseId: o.courseId, ids: { chatId: o.chatId, linkId }, data: { how: o.courseId ? "course" : "off", client: agent } });
      } else if (o.kind === "recap") {
        logEvent("info", "connector.recap", { ...base, courseId: o.courseId, ids: { chatId: o.chatId, linkId }, data: { courses: o.courses, moves: o.moves, changes: o.changes, more: o.more } });
      } else if (o.kind === "tool-fail") {
        // A refusal's own code (add_material's `pages-order`, a chat's `chat-off`) when the tool gives one, else "refused".
        logEvent(o.outcome === "threw" ? "error" : "warn", "connector.tool-fail", { ...base, ...(o.courseId ? { courseId: o.courseId } : {}), ids: { linkId, ...callChat }, reason: o.code ?? o.outcome, error: o.error, data: { tool: knownTool(o.tool), outcome: o.outcome } });
        // The request's own line (studentId, tool, ms) carries the refusal's code too, so one line says what and why.
        log.set({ toolOutcome: o.outcome, toolReason: o.code ?? o.outcome, ...(o.courseId ? { courseId: o.courseId } : {}) });
      }
    }, { chats, client: agent === "other" ? null : agent }));
    if (reply.status >= 400) log.set({ reason: "bad-rpc" });
    log.end(reply.status);
    return json(reply.status, reply.body);
  } catch (e) {
    log.fail(e);
    log.end(500);
    markLogged(e);
    throw e;
  } finally {
    scheduleFlush();
  }
}

export function GET() {
  return json(405, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Orca's connector answers POST only." } });
}

export function DELETE() {
  return new Response(null, { status: 200, headers: NO_STORE });
}
