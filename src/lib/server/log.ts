/**
 * Server logs: one JSON line per request or job step, written to stdout/stderr, which Vercel and
 * Trigger.dev keep as runtime logs. The pattern is a "canonical log line" (one line per request with
 * everything worth knowing about it: who, what, outcome, why, how long, and where the time went), so
 * a bad answer or a slow save can be found by filtering on its fields instead of reading stack traces.
 *
 * What goes in: ids (student, course, objective, question, run), the kind of thing, the outcome, a
 * short `reason` code for every refusal or failure, counts and timings. What never goes in: anything
 * the student wrote (answers, notes, reflections, file text), tokens, keys, cookies, emails. Error
 * messages are cut to a bounded length (they can quote a database value).
 */

type Value = string | number | boolean | null | undefined | readonly string[];
export type LogFields = Record<string, Value>;
export type Level = "info" | "warn" | "error";

const MAX_MESSAGE = 500;

/** The parts of a thrown value safe to log: its class and a bounded message. */
export function errorFields(e: unknown): { error: string; errorName: string } {
  const message = e instanceof Error ? e.message : String(e);
  return { error: message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message, errorName: e instanceof Error ? e.name : typeof e };
}

/** Write one log line. `error` goes to stderr, the rest to stdout. */
export function logLine(level: Level, event: string, fields: LogFields = {}): void {
  const line = JSON.stringify({ at: new Date().toISOString(), level, event, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export interface RequestLog {
  /** Add fields as they become known (ids, the outcome, a reason). Later values win. */
  set(fields: LogFields): void;
  /** Time one awaited step; its milliseconds go in the line as `ms_<name>` (a repeated step adds up). */
  step<T>(name: string, run: () => Promise<T>): Promise<T>;
  /** Write the line once: `status` and total `ms`. 5xx is an error, 4xx a warning unless `level` says otherwise. */
  end(status: number, level?: Level): void;
}

/** Collect one request's canonical line; call `end` exactly once, also on the error path. */
export function requestLog(event: string, fields: LogFields = {}): RequestLog {
  const started = performance.now();
  const all: LogFields = { ...fields };
  const steps: Record<string, number> = {};
  let ended = false;
  return {
    set(more) {
      Object.assign(all, more);
    },
    async step(name, run) {
      const t = performance.now();
      try {
        return await run();
      } finally {
        steps[`ms_${name}`] = Math.round((steps[`ms_${name}`] ?? 0) + performance.now() - t);
      }
    },
    end(status, level) {
      if (ended) return;
      ended = true;
      logLine(level ?? (status >= 500 ? "error" : status >= 400 ? "warn" : "info"), event, { ...all, status, ms: Math.round(performance.now() - started), ...steps });
    },
  };
}
