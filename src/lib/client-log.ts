/**
 * Reports to POST /api/client-log (2026-11-30): fire and forget, a plain keepalive fetch outside the
 * store's save queue (so it never holds <html data-saving>), never retried, never shown.
 */
export type ClientReport = { event: string; route: string; [k: string]: unknown };

export function errorOf(e: unknown): { name: string; message: string; stack: string | null } {
  if (e instanceof Error) return { name: e.name, message: e.message, stack: e.stack ?? null };
  return { name: e === null ? "null" : typeof e, message: String(e), stack: null };
}

/** The page's route pattern: the path with each dynamic param's value replaced by its [name]. */
export function routeOf(pathname: string, params: Record<string, string | string[] | undefined>): string {
  let out = pathname;
  for (const [name, value] of Object.entries(params)) {
    for (const v of Array.isArray(value) ? value : value ? [value] : []) out = out.replace(`/${v}`, `/[${name}]`);
  }
  return out;
}

/**
 * The route pattern of a page path, for reports made outside a page component (the store, the root
 * error page): each dynamic segment of the app's pages, and any uuid, becomes its [name], so a course's
 * slug (made from its name) is never logged.
 */
export function pagePattern(pathname: string): string {
  return pathname
    .replace(/^\/(course|session)\/[^/]+/, "/$1/[slug]")
    .replace(/^\/quiz\/[^/]+(\/[^/]+)?/, (_m, topic: string | undefined) => (topic ? "/quiz/[slug]/[topic]" : "/quiz/[slug]"))
    .replace(/^\/admin\/users\/[^/]+/, "/admin/users/[id]")
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, "/[id]");
}

export function reportClient(report: ClientReport): void {
  try {
    void fetch("/api/client-log", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify(report) }).catch(() => undefined);
  } catch {
    // Reporting never breaks the page.
  }
}
