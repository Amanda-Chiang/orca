/**
 * One stored log row from one log line (2026-11-30): whether it is stored at all, the id check (a
 * value that isn't a UUID goes to `metadata.ids`, never into a uuid column, so the insert can't fail
 * on it), and the standard envelope. Pure.
 */
import { ID_KEYS, MILESTONES } from "./events.ts";
import type { EventName, Level, LogIds, Provider, Source } from "./events.ts";
import { errorDetail } from "./error.ts";
import type { LogError } from "./error.ts";

export interface Envelope {
  request: { route: string; method: string | null; ms: number | null; steps: Record<string, number> } | null;
  error: LogError | null;
  ids: Record<string, string>;
  data: Record<string, unknown>;
  meta: { release: string | null; suppressed: number };
}

export interface AppLogRow {
  log_id: string;
  at: string;
  level: Level;
  event: string;
  source: Source;
  user_id: string | null;
  course_id: string | null;
  run_id: string | null;
  provider: Provider | null;
  status: number | null;
  reason: string | null;
  request_id: string | null;
  metadata: Envelope;
}

export interface LogInput {
  at: string;
  level: Level;
  event: string;
  source: Source;
  status?: number | null;
  reason?: string | null;
  provider?: Provider | null;
  requestId?: string | null;
  route?: string | null;
  method?: string | null;
  ms?: number | null;
  /** `ms_<name>` → milliseconds, as the stdout line has them. */
  steps?: Record<string, number>;
  /** The stdout line's own fields: ids are read from them (studentId/userId, courseId, runId, ID_KEYS) and `fields` for a refusal. */
  flat?: Record<string, unknown>;
  ids?: LogIds;
  data?: Record<string, unknown>;
  error?: unknown;
  release: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export function shouldStore({ level, event, status }: { level: Level; event: string; status?: number | null }): boolean {
  if (level !== "info") return true;
  if (!MILESTONES.has(event as EventName)) return false;
  return status === undefined || status === null || status < 400;
}

const refused = (level: Level, status: number | null | undefined) => level !== "info" || (typeof status === "number" && status >= 400);

export function buildRow(input: LogInput, newId: () => string): AppLogRow {
  const flat = input.flat ?? {};
  const ids: Record<string, string> = {};
  const column = (key: string, value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    if (isUuid(value)) return value;
    ids[key] = String(value);
    return null;
  };
  const userId = column("userId", flat.userId ?? flat.studentId);
  const courseId = column("courseId", flat.courseId);
  const runId = column("runId", flat.runId);
  for (const key of ID_KEYS) {
    const v = input.ids?.[key] ?? flat[key];
    if (v !== undefined && v !== null) ids[key] = String(v);
  }
  const steps: Record<string, number> = {};
  for (const [k, v] of Object.entries(input.steps ?? {})) steps[k.replace(/^ms_/, "")] = v;
  const isRefusal = refused(input.level, input.status);
  const fields = Array.isArray(flat.fields) ? (flat.fields as unknown[]).map(String) : undefined;
  return {
    log_id: newId(),
    at: input.at,
    level: input.level,
    event: input.event,
    source: input.source,
    user_id: userId,
    course_id: courseId,
    run_id: runId,
    provider: input.provider ?? null,
    status: input.status ?? null,
    reason: input.reason ?? (typeof flat.reason === "string" ? flat.reason : null),
    request_id: isUuid(input.requestId) ? input.requestId : null,
    metadata: {
      request: input.route ? { route: input.route, method: input.method ?? null, ms: input.ms ?? null, steps } : null,
      error: input.error === undefined ? null : errorDetail(input.error),
      ids,
      data: isRefusal && MILESTONES.has(input.event as EventName) ? (fields ? { fields } : {}) : (input.data ?? (fields ? { fields } : {})),
      meta: { release: input.release, suppressed: 0 },
    },
  };
}

/**
 * At most `perMinute` stored rows a minute per key, in this instance: (event, reason, user), or
 * (event, reason, route) without a user. Rows over the cap still go to stdout; the next admitted row
 * for the key carries how many were skipped. Windows older than the current minute are evicted, those with skipped rows after 10 minutes (their count is lost).
 */
export class FloodGuard {
  private readonly perMinute: number;
  private windows = new Map<string, { minute: number; count: number; skipped: number }>();
  constructor(perMinute = 20) {
    this.perMinute = perMinute;
  }
  admit(row: AppLogRow, nowMs: number): { store: boolean; suppressed: number } {
    const minute = Math.floor(nowMs / 60_000);
    for (const [k, w] of this.windows) if (w.minute < minute && (w.skipped === 0 || w.minute < minute - 10)) this.windows.delete(k);
    const key = `${row.event}|${row.reason ?? ""}|${row.user_id ?? row.metadata.ids.userId ?? `route:${row.metadata.request?.route ?? ""}`}`;
    const w = this.windows.get(key);
    if (!w || w.minute < minute) {
      const suppressed = w?.skipped ?? 0;
      this.windows.set(key, { minute, count: 1, skipped: 0 });
      return { store: true, suppressed };
    }
    if (w.count < this.perMinute) {
      w.count += 1;
      const suppressed = w.skipped;
      w.skipped = 0;
      return { store: true, suppressed };
    }
    w.skipped += 1;
    return { store: false, suppressed: 0 };
  }
  size(): number {
    return this.windows.size;
  }
}
