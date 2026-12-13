import { dayKeyIn } from "@/lib/mastery/objective-state";
import { handleRpc } from "@/lib/connector/mcp";
import { connectorTools } from "@/lib/server/connector";
import { studentForToken } from "@/lib/server/connector/links";
import { CONNECTOR_TOOLS, connectorClient } from "@/lib/logs/events";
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
 */
export const runtime = "nodejs";
// flag_check can start a top-up; with ORCA_JOBS=inline it runs after the response, within this budget.
export const maxDuration = 300;

const HEADERS = { ...NO_STORE, "content-type": "application/json" };
const json = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), { status, headers: HEADERS });

export async function POST(request: Request, context: RouteContext<"/api/mcp/[token]">) {
  const { token } = await context.params;
  // One line per call (src/lib/server/log.ts): the student and link, the method and tool; never the token.
  const log = requestLog("connector.call", {}, { source: "connector", route: "/api/mcp/[token]", method: "POST", requestId: request.headers.get("x-request-id"), provider: "connector" });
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
    log.set({ method, ...(method === "tools/call" && typeof params?.name === "string" ? { tool: params.name.slice(0, 64) } : {}) });
    // Evidence from the chat is filed under the student's day (their timezone, as the app's sessions
    // are): a review check missed in one chat can be passed in a later one.
    const { data: profile, error: profileError } = await log.step("profile", async () => await db.from("profiles").select("timezone").eq("owner_id", student.id).maybeSingle());
    if (profileError) throw new Error(`Couldn't read the student's timezone: ${profileError.message}`);
    const session = `connector:${dayKeyIn(profile?.timezone ?? "UTC")(new Date().toISOString())}`;
    const studentId = student.id;
    const linkId = student.linkId;
    const reply = await log.step("rpc", () => handleRpc(raw, connectorTools(db, studentId, undefined, linkId), session, (o) => {
      if (o.kind === "courses-fail") {
        logEvent("error", "connector.tools-list", { source: "connector", userId: studentId, provider: "connector", route: "/api/mcp/[token]", ids: { linkId }, reason: "courses", error: o.error, data: { step: o.step } });
      } else if (o.kind === "session") {
        logEvent("info", "integration.session", { source: "connector", userId: studentId, provider: "connector", route: "/api/mcp/[token]", ids: { linkId }, data: { client: connectorClient(o.client) } });
      } else if (o.kind === "tool-fail") {
        const tool = (CONNECTOR_TOOLS as readonly unknown[]).includes(o.tool) ? String(o.tool) : "unknown";
        // A refusal's own code (add_material's `pages-order`, `paged-text`) when the tool gives one, else "refused".
        logEvent(o.outcome === "threw" ? "error" : "warn", "connector.tool-fail", { source: "connector", userId: studentId, provider: "connector", route: "/api/mcp/[token]", ids: { linkId }, reason: o.code ?? o.outcome, error: o.error, data: { tool, outcome: o.outcome } });
      }
    }));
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
