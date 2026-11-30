/**
 * Next's instrumentation (2026-11-30): registers the log sink once per server process, and stores
 * errors thrown in server components, actions and routes that no request line already logged.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureLogSink } = await import("./lib/server/log-sink");
  ensureLogSink();
}

export async function onRequestError(err: unknown, request: { path: string; method: string; headers: Record<string, string | string[] | undefined> }, context: { routerKind: string; routePath: string; routeType: "render" | "route" | "action" | "proxy" }) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportRequestError } = await import("./lib/server/log-sink");
  await reportRequestError(err, request, context);
}
