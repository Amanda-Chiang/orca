/**
 * Server logs (CLAUDE.md "Errors and logs"): one flat JSON line per request or job step on
 * stdout/stderr, which Vercel and Trigger.dev keep. Since 2026-11-30 a line worth keeping (every
 * warning and error, and milestones) is also built into an `app_logs` row and buffered; a sink the
 * server registers (src/lib/server/log-sink.ts) inserts the buffer when `flushLogs` runs. This file
 * stays free of dependencies: the pure pipeline imports it. State lives on `globalThis`, so every
 * Next bundle (routes, instrumentation, actions) shares one buffer and one sink.
 *
 * Never in `ids` or `data`: what the student wrote, tokens, keys, cookies, emails. Error messages and
 * stacks are kept whole (owner, 2026-11-30).
 */
import { RELEASE } from "../release.ts";
import { errorFields } from "../logs/error.ts";
import type { EventData, EventName, Level, LogIds, Provider, Source } from "../logs/events.ts";
import { type AppLogRow, FloodGuard, buildRow, shouldStore } from "../logs/row.ts";

export { errorFields };
export type { Level };
export type LogFields = Record<string, unknown>;
export type LogSink = (rows: AppLogRow[]) => Promise<void>;

interface LogState {
  buffer: AppLogRow[];
  sink: LogSink | null;
  guard: FloodGuard;
}
const STATE = Symbol.for("orca.logs.state");
function state(): LogState {
  const g = globalThis as unknown as Record<symbol, LogState | undefined>;
  return (g[STATE] ??= { buffer: [], sink: null, guard: new FloodGuard() });
}

const LOGGED = Symbol.for("orca.logged");
/** Mark a thrown error as already logged, so `onRequestError` doesn't store it twice. Primitives can't be marked. */
export function markLogged(e: unknown): void {
  if (e !== null && typeof e === "object") {
    try { Object.defineProperty(e, LOGGED, { value: true, enumerable: false }); } catch { /* frozen: may be stored twice */ }
  }
}
export function wasLogged(e: unknown): boolean {
  return e !== null && typeof e === "object" && (e as Record<symbol, unknown>)[LOGGED] === true;
}

export function setLogSink(sink: LogSink | null): void {
  state().sink = sink;
}
export function hasLogSink(): boolean {
  return state().sink !== null;
}
/** The buffered rows, removed (tests read them; with no sink nothing else does). */
export function takeBufferedLogs(): AppLogRow[] {
  const s = state();
  const rows = s.buffer;
  s.buffer = [];
  return rows;
}
/** Insert the buffer through the sink. Never throws; a failed batch is dropped (one stdout line says so). */
export async function flushLogs(): Promise<void> {
  const s = state();
  if (!s.sink || s.buffer.length === 0) return;
  const rows = takeBufferedLogs();
  try {
    await s.sink(rows);
  } catch (e) {
    persistFailed(rows, e);
  }
}
/** The one line written when rows couldn't be stored. Never stored itself. */
export function persistFailed(rows: AppLogRow[], e: unknown): void {
  write("error", "log.persist-failed", { events: rows.map((r) => r.event), rows: rows.length, ...errorFields(e) });
}

/** Logging never throws into its caller: a field JSON can't write (a BigInt, a circular value) costs the line, said in one plain line. */
function write(level: Level, event: string, fields: LogFields): string {
  const at = new Date().toISOString();
  try {
    const line = JSON.stringify({ at, level, event, ...fields });
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  } catch (e) {
    try { console.error(JSON.stringify({ at, level: "error", event: "log.write-failed", lost: event, ...errorFields(e) })); } catch { /* nothing left to say */ }
  }
  return at;
}

function keep(input: Parameters<typeof buildRow>[0]): void {
  try {
    keepRow(input);
  } catch (e) {
    write("error", "log.persist-failed", { events: [input.event], rows: 1, ...errorFields(e) });
  }
}

function keepRow(input: Parameters<typeof buildRow>[0]): void {
  if (!shouldStore(input)) return;
  const s = state();
  const row = buildRow(input, () => crypto.randomUUID());
  const verdict = s.guard.admit(row, Date.parse(input.at));
  if (!verdict.store) return;
  row.metadata.meta.suppressed = verdict.suppressed;
  // A row JSON can't write would fail the whole batch's insert: it throws here instead (caught in keep).
  JSON.stringify(row);
  s.buffer.push(row);
  // A job's error goes out now: a worker killed later (out of memory, its time limit) would lose it.
  if (input.level === "error" && input.source === "job") void flushLogs();
}

/** Write one line, and keep it when it's a warning or an error. */
export function logLine(level: Level, event: string, fields: LogFields = {}): void {
  const at = write(level, event, fields);
  // Its one caller today is the pipeline, which runs in jobs; a caller elsewhere passes `source`.
  keep({ at, level, event, source: (fields.source as Source | undefined) ?? "job", flat: fields, release: RELEASE });
}

export interface EventOptions<E extends EventName> {
  source: Source;
  userId?: string | null;
  courseId?: string | null;
  runId?: string | null;
  provider?: Provider;
  status?: number;
  reason?: string;
  requestId?: string | null;
  route?: string;
  method?: string;
  ids?: LogIds;
  data: EventData[E];
  error?: unknown;
}

/** One typed event: its stdout line, and its row when stored (`shouldStore`). */
export function logEvent<E extends EventName>(level: Level, event: E, o: EventOptions<E>): void {
  const flat: LogFields = { userId: o.userId ?? undefined, courseId: o.courseId ?? undefined, runId: o.runId ?? undefined, ...o.ids, ...(o.reason ? { reason: o.reason } : {}) };
  const at = write(level, event, { source: o.source, ...flat, ...(o.provider ? { provider: o.provider } : {}), ...(o.status ? { status: o.status } : {}), ...(o.error !== undefined ? errorFields(o.error) : {}), data: o.data });
  keep({ at, level, event, source: o.source, status: o.status ?? null, reason: o.reason ?? null, provider: o.provider ?? null, requestId: o.requestId ?? null, route: o.route ?? null, method: o.method ?? null, flat, ids: o.ids, data: o.data as Record<string, unknown>, error: o.error, release: RELEASE });
}

export interface RequestOptions {
  source?: Source;
  route?: string;
  method?: string;
  requestId?: string | null;
  provider?: Provider;
}

export interface RequestLog {
  /** Add flat fields (ids, the outcome, a `reason`). Later values win. */
  set(fields: LogFields): void;
  /** Time one awaited step; its milliseconds go in the line as `ms_<name>` (a repeated step adds up). */
  step<T>(name: string, run: () => Promise<T>): Promise<T>;
  /** Name the line as this milestone, with its typed data (stored on a status below 400). */
  milestone<E extends EventName>(event: E, data: EventData[E], ids?: LogIds): void;
  /** Rename the line (no data or ids), e.g. a refusal's event. A success is stored only through `milestone`. */
  event(name: EventName): void;
  provider(p: Provider): void;
  /** Record a thrown error: reason "error", its flat fields on stdout and its detail on the row. */
  fail(e: unknown): void;
  /** Write the line once: `status` and total `ms`. 5xx is an error, 4xx a warning unless `level` says otherwise. */
  end(status: number, level?: Level): void;
}

/** Collect one request's canonical line; call `end` exactly once, also on the error path. */
export function requestLog(event: string, fields: LogFields = {}, options: RequestOptions = {}): RequestLog {
  const started = performance.now();
  const all: LogFields = { ...fields };
  const steps: Record<string, number> = {};
  let name = event;
  let data: Record<string, unknown> | undefined;
  let ids: LogIds | undefined;
  let provider = options.provider;
  let error: unknown;
  let milestoned = false;
  let ended = false;
  return {
    set(more) {
      Object.assign(all, more);
    },
    async step(stepName, run) {
      const t = performance.now();
      try {
        return await run();
      } finally {
        steps[`ms_${stepName}`] = Math.round((steps[`ms_${stepName}`] ?? 0) + performance.now() - t);
      }
    },
    milestone(e, d, i) {
      name = e;
      data = d as Record<string, unknown>;
      ids = i;
      milestoned = true;
    },
    event(e) {
      name = e;
      data = undefined;
      ids = undefined;
      milestoned = false;
    },
    provider(p) {
      provider = p;
    },
    fail(e) {
      error = e;
      Object.assign(all, { reason: all.reason ?? "error", ...errorFields(e) });
    },
    end(status, level) {
      if (ended) return;
      ended = true;
      const lvl = level ?? (status >= 500 ? "error" : status >= 400 ? "warn" : "info");
      const ms = Math.round(performance.now() - started);
      const at = write(lvl, name, { ...all, ...(provider ? { provider } : {}), status, ms, ...steps });
      // A route's default event may be a milestone; a success is stored only once milestone() named it,
      // so a 2xx path that never reached its milestone isn't stored as one with empty data.
      if (lvl === "info" && !milestoned) return;
      keep({ at, level: lvl, event: name, source: options.source ?? "api", status, provider: provider ?? null, requestId: options.requestId ?? null, route: options.route ?? null, method: options.method ?? null, ms, steps, flat: all, ids, data, error, release: RELEASE });
    },
  };
}
