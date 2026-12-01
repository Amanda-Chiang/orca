/**
 * The Supabase sink for the logger's rows (2026-11-30): a service-role insert into `app_logs`.
 * `ensureLogSink` registers it once per process (instrumentation's `register`, the Trigger.dev tasks);
 * `scheduleFlush` writes the buffer after the response when a request is in scope. Never throws.
 */
import { after } from "next/server";
import { adminClient } from "@/lib/supabase/server";
import { flushLogs, hasLogSink, logEvent, persistFailed, setLogSink, wasLogged } from "./log";

export function ensureLogSink(): void {
  if (hasLogSink()) return;
  setLogSink(async (rows) => {
    try {
      const { error } = await adminClient().from("app_logs").insert(rows as never);
      if (error) persistFailed(rows, error);
    } catch (e) {
      persistFailed(rows, e);
    }
  });
}

/** Flush after the response; outside a request (a unit test) the rows stay buffered. */
export function scheduleFlush(): void {
  try {
    after(() => flushLogs());
  } catch {
    // No request in scope.
  }
}

/** Next's `onRequestError`: a throw no request line logged (server components, actions, routes). */
export async function reportRequestError(err: unknown, request: { method: string; headers: Record<string, string | string[] | undefined> }, context: { routePath: string; routeType: "render" | "route" | "action" | "proxy" }): Promise<void> {
  if (wasLogged(err)) return;
  ensureLogSink();
  const id = request.headers["x-request-id"];
  logEvent("error", "server.error", { source: "server", route: context.routePath, method: request.method, requestId: typeof id === "string" ? id : null, reason: "error", error: err, data: { routeType: context.routeType } });
  await flushLogs();
}
