import { PipelineDeferred } from "@/lib/jobs/staged/types";
/**
 * The shared front of every route that acts for a signed-in student: Supabase must be configured
 * (503 otherwise, saying so), the caller must be signed in (401), and the handler gets the verified
 * user id and the service-role client. Anything the handler reads or writes with that client must
 * be scoped to that id.
 */
import type { EventName } from "@/lib/logs/events";
import { SupabaseNotConfiguredError } from "@/lib/supabase/env";
import { type OrcaSupabase, adminClient, signedInUser } from "@/lib/supabase/server";

import { type RequestLog, markLogged, requestLog } from "./log";
import { scheduleFlush } from "./log-sink";

export const NO_STORE = { "cache-control": "no-store" };

export function reply(status: number, body: unknown) {
  return Response.json(body, { status, headers: NO_STORE });
}

export interface RouteLog {
  /** The request's event; without one, "api.unnamed". */
  event?: EventName;
  /** The route pattern, e.g. "/api/materials/[id]"; without one, the path with ids as [id]. */
  route?: string;
}

const UUID_SEGMENT = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;
/** The request's path with every UUID segment as [id] (never used for the token routes). */
export function routePatternOf(path: string): string {
  return path.replace(UUID_SEGMENT, "/[id]");
}
export function routePattern(request: Request): string {
  try {
    return routePatternOf(new URL(request.url).pathname);
  } catch {
    // A request's URL always parses; "unknown" names the route if it ever doesn't.
    return "unknown";
  }
}

type Handler = (student: { id: string }, db: OrcaSupabase, log: RequestLog) => Promise<Response>;

export function forStudent(request: Request, handle: Handler): Promise<Response>;
export function forStudent(request: Request, opts: RouteLog, handle: Handler): Promise<Response>;
export async function forStudent(request: Request, a: RouteLog | Handler, b?: Handler): Promise<Response> {
  const opts: RouteLog = typeof a === "function" ? {} : a;
  const handle: Handler = typeof a === "function" ? a : b!;
  const log = requestLog(opts.event ?? "api.unnamed", {}, { source: "api", route: opts.route ?? routePattern(request), method: request.method, requestId: request.headers.get("x-request-id") });
  try {
    let db: OrcaSupabase;
    let student: { id: string } | null;
    try {
      db = adminClient();
      student = await signedInUser(request);
    } catch (e) {
      if (e instanceof SupabaseNotConfiguredError) {
        log.set({ reason: "not-configured" });
        log.end(503);
        return reply(503, { error: e.message });
      }
      throw e;
    }
    if (!student) {
      log.set({ reason: "signed-out" });
      log.end(401);
      return reply(401, { error: "Sign in to continue." });
    }
    log.set({ studentId: student.id });
    const res = await handle(student, db, log);
    log.end(res.status);
    return res;
  } catch (error) {
    if (error instanceof PipelineDeferred) {
      log.set({ reason: `deferred-${error.reason}` });
      log.end(429);
      return Response.json({ error: error.message, retryAfterSeconds: error.reason === "capacity" || error.reason === "held" ? 5 : 60 }, { status: 429, headers: { ...NO_STORE, "retry-after": error.reason === "capacity" || error.reason === "held" ? "5" : "60" } });
    }
    log.fail(error);
    log.end(500);
    markLogged(error);
    throw error;
  } finally {
    scheduleFlush();
  }
}

/** Whether the course exists, is this student's and isn't deleted. */
export async function ownsCourse(db: OrcaSupabase, ownerId: string, courseId: string): Promise<boolean> {
  const { data, error } = await db.from("courses").select("id").eq("owner_id", ownerId).eq("id", courseId).is("deleted_at", null).maybeSingle();
  if (error) throw new Error(`Couldn't read the course: ${error.message}`);
  return data !== null;
}
