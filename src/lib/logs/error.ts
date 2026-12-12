/**
 * What a thrown value becomes in a log (2026-11-30): never cut (owner), never throwing. `errorDetail`
 * is the stored envelope's `error`; `errorFields` the flat fields of the stdout line. Pure.
 */
export interface LogError {
  name: string;
  message: string;
  stack: string | null;
  code: string | null;
  details: string | null;
  hint: string | null;
  cause: LogError | LogError[] | null;
}

const MAX_DEPTH = 5;
/** Postgres jsonb refuses \u0000 and lone surrogates, and one bad string would lose the whole batch: escape the one, repair the other (nothing cut). */
const clean = (s: string): string => s.replaceAll("\u0000", "\\u0000").toWellFormed();
const str = (v: unknown): string | null => (typeof v === "string" ? v : v === null || v === undefined ? null : String(v));
const cleanOrNull = (s: string | null): string | null => (s === null ? null : clean(s));
/**
 * Postgres quotes the refused row in a constraint error's detail ("Failing row contains (…, the page's
 * text, …)"): what the student wrote, which a log never holds (CLAUDE.md, Errors and logs). Kept as a
 * marker that it was there; the message and code still say which constraint refused it.
 */
const FAILING_ROW = /^Failing row contains \(/;
const redactDetails = (s: string | null): string | null => (s !== null && FAILING_ROW.test(s) ? "Failing row contains (redacted)" : s);

export function errorDetail(e: unknown, depth = 0): LogError {
  try {
    const d = detail(e, depth);
    return { ...d, message: clean(d.message), stack: cleanOrNull(d.stack), details: cleanOrNull(redactDetails(d.details)), hint: cleanOrNull(d.hint) };
  } catch {
    // A getter or toString that throws, or an object with no prototype: still never throws.
    return { name: "unknown", message: "[unprintable]", stack: null, code: null, details: null, hint: null, cause: null };
  }
}

function detail(e: unknown, depth: number): LogError {
  if (e instanceof Error) {
    const raw = e as Error & { code?: unknown; details?: unknown; hint?: unknown; cause?: unknown };
    let cause: LogError | LogError[] | null = null;
    if (depth < MAX_DEPTH) {
      if (e instanceof AggregateError) cause = e.errors.map((x) => errorDetail(x, depth + 1));
      else if (raw.cause !== undefined) cause = errorDetail(raw.cause, depth + 1);
    }
    return { name: e.name, message: e.message, stack: e.stack ?? null, code: str(raw.code), details: str(raw.details), hint: str(raw.hint), cause };
  }
  // A PostgrestError-shaped object (not an Error subclass) keeps code, details and hint. Anything
  // else reads as String(value), which never throws (a circular value or a BigInt would make
  // JSON.stringify throw).
  if (e !== null && typeof e === "object") {
    const o = e as Record<string, unknown>;
    return { name: typeof o.name === "string" ? o.name : "object", message: typeof o.message === "string" ? o.message : String(e), stack: null, code: str(o.code), details: str(o.details), hint: str(o.hint), cause: null };
  }
  return { name: e === null ? "null" : typeof e, message: typeof e === "string" ? e : String(e), stack: null, code: null, details: null, hint: null, cause: null };
}

/** The flat fields a stdout line carries for a thrown value. */
export function errorFields(e: unknown): { error: string; errorName: string; stack?: string } {
  const d = errorDetail(e);
  return { error: d.message, errorName: d.name, ...(d.stack ? { stack: d.stack } : {}) };
}
