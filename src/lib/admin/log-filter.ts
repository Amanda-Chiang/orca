/**
 * The Logs tab's filters (2026-11-30), from and to the URL, so a filtered view can be shared. Pure.
 * An unknown value is ignored and named (`ignored`); a malformed user id shows "No such user"
 * rather than every row.
 */
export type LevelFilter = "all" | "problems" | "errors";
export type Since = "24h" | "7d" | "30d" | "all";
export interface LogFilter {
  level: LevelFilter;
  user: string | null;
  userInvalid: boolean;
  area: string | null;
  provider: string | null;
  reason: string | null;
  since: Since;
  before: { at: string; logId: string } | null;
  ignored: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const LEVELS: readonly LevelFilter[] = ["all", "problems", "errors"];
const SINCES: readonly Since[] = ["24h", "7d", "30d", "all"];
const PROVIDERS = ["canvas", "notion", "google", "connector", "calendar-feed", "openai", "anthropic"];
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function parseLogFilter(params: Record<string, string | string[] | undefined>): LogFilter {
  const ignored: string[] = [];
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const v = first(params[key]);
    if (v === undefined || v === "") return fallback;
    if ((allowed as readonly string[]).includes(v)) return v as T;
    ignored.push(key);
    return fallback;
  };
  const userRaw = first(params.user);
  const providerRaw = first(params.provider);
  if (providerRaw && !PROVIDERS.includes(providerRaw)) ignored.push("provider");
  const at = first(params.before);
  const id = first(params.beforeId);
  const area = first(params.area);
  const reason = first(params.reason);
  const areaOk = Boolean(area) && /^[a-z0-9-]+$/.test(area ?? "");
  if (area && !areaOk) ignored.push("area");
  const beforeOk = Boolean(at && id) && ISO.test(at ?? "") && !Number.isNaN(Date.parse(at ?? "")) && UUID.test(id ?? "");
  if ((at || id) && !beforeOk) ignored.push("before");
  return {
    level: pick("level", LEVELS, "problems"),
    since: pick("since", SINCES, "7d"),
    user: userRaw && UUID.test(userRaw) ? userRaw : null,
    userInvalid: Boolean(userRaw) && !UUID.test(userRaw ?? ""),
    area: areaOk ? (area as string) : null,
    provider: providerRaw && PROVIDERS.includes(providerRaw) ? providerRaw : null,
    reason: reason && reason.length > 0 ? reason : null,
    before: beforeOk ? { at: at as string, logId: id as string } : null,
    ignored,
  };
}

/** The tab's URL with `change` applied; changing any filter starts again at the newest page. */
export function filterHref(f: LogFilter, change: Partial<LogFilter>): string {
  const next = { ...f, ...change };
  const q = new URLSearchParams();
  if (next.level !== "problems") q.set("level", next.level);
  if (next.user) q.set("user", next.user);
  if (next.area) q.set("area", next.area);
  if (next.provider) q.set("provider", next.provider);
  if (next.reason) q.set("reason", next.reason);
  if (next.since !== "7d") q.set("since", next.since);
  if ("before" in change && next.before) {
    q.set("before", next.before.at);
    q.set("beforeId", next.before.logId);
  }
  const s = q.toString();
  return s ? `/admin/logs?${s}` : "/admin/logs";
}

/** Accounts whose name or email contains `q` (any case). An empty query matches none. */
export function matchUsers<T extends { name: string | null; email: string | null }>(rows: T[], q: string): T[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  return rows.filter((r) => (r.name ?? "").toLowerCase().includes(needle) || (r.email ?? "").toLowerCase().includes(needle));
}
