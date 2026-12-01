import { z } from "zod";
import { logEvent } from "@/lib/server/log";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";

/**
 * POST → 204: what the browser reports (2026-11-30, spec docs/superpowers/specs/2026-11-30-admin-logs-design.md):
 * a crash, a failed save or load, or a milestone it saved straight to Supabase. The user is the
 * session's, never the body's. No size limit on the error text (owner); a count per hour instead.
 */
export const runtime = "nodejs";

const uuid = z.uuid();
/** A route pattern, checked here so no client can store a concrete URL: starts with "/", no query, no uuid segment. */
const route = z
  .string()
  .regex(/^\//, "a route starts with /")
  .refine((r) => !r.includes("?"), "a route has no query")
  .refine((r) => !/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/i.test(r), "a route has no id in it");
const error = z.object({ name: z.string(), message: z.string(), stack: z.string().nullable().default(null) });
const nullableInt = z.number().int().nullable();
/** A code the browser names (an operation, a session id such as a uuid or "connector:2026-11-30"): never free text. */
const code = z.string().regex(/^[a-zA-Z0-9_:.-]{1,64}$/, "a code");
const Body = z.discriminatedUnion("event", [
  z.object({ event: z.literal("client.crash"), route, error, data: z.object({ digest: code.optional() }).default({}) }),
  z.object({ event: z.literal("client.save-fail"), route, error, data: z.object({ operation: code, status: nullableInt.default(null), failedRequestId: uuid.nullable().default(null) }) }),
  z.object({ event: z.literal("client.load-fail"), route, error, data: z.object({ what: code, status: nullableInt.default(null) }) }),
  z.object({ event: z.literal("course.create"), route, courseId: uuid, data: z.object({ via: z.literal("app") }) }),
  z.object({ event: z.literal("course.settings"), route, courseId: uuid, data: z.object({ changed: z.array(z.string().regex(/^[a-zA-Z]+$/)).min(1) }) }),
  z.object({ event: z.literal("exam.set"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), cramming: z.boolean(), removed: z.boolean() }) }),
  z.object({ event: z.literal("cram.enter"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), days: nullableInt, hoursTotal: z.number().nullable(), materials: nullableInt }) }),
  z.object({ event: z.literal("cram.stop"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), daysIn: nullableInt }) }),
  z.object({ event: z.literal("session.finish"), route, courseId: uuid, sessionId: code, data: z.object({ mode: code, correct: z.number().int().min(0), total: z.number().int().min(0), seconds: z.number().min(0) }) }),
]);

export async function POST(request: Request) {
  return forStudent(request, { event: "client.report", route: "/api/client-log" }, async (student, db, log) => {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      log.set({ reason: "not-json" });
      return reply(400, { error: "Send the report as JSON." });
    }
    const parsed = Body.safeParse(raw);
    if (!parsed.success) {
      log.set({ reason: "invalid", fields: Object.keys(z.flattenError(parsed.error).fieldErrors) });
      return reply(400, { error: "That isn't a report Orca takes." });
    }
    const b = parsed.data;
    const verdict = await rateLimit(db, student.id, b.event.startsWith("client.") ? "clientError" : "clientMilestone");
    if (!verdict.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(verdict);
    }
    const common = { source: "browser" as const, userId: student.id, route: b.route, method: "POST", requestId: request.headers.get("x-request-id") };
    const errorOf = (x: { name: string; message: string; stack: string | null }) => Object.assign(new Error(x.message), { name: x.name, stack: x.stack ?? undefined });
    switch (b.event) {
      case "client.crash":
        logEvent("error", b.event, { ...common, reason: "crash", error: errorOf(b.error), data: b.data });
        break;
      case "client.save-fail":
        logEvent("error", b.event, { ...common, reason: "save-fail", error: errorOf(b.error), data: b.data });
        break;
      case "client.load-fail":
        logEvent("error", b.event, { ...common, reason: "load-fail", error: errorOf(b.error), data: b.data });
        break;
      case "session.finish":
        logEvent("info", b.event, { ...common, courseId: b.courseId, ids: { sessionId: b.sessionId }, data: b.data });
        break;
      case "exam.set":
        logEvent("info", b.event, { ...common, courseId: b.courseId, ids: { examId: b.examId }, data: b.data });
        break;
      case "cram.enter":
        logEvent("info", b.event, { ...common, courseId: b.courseId, ids: { examId: b.examId }, data: b.data });
        break;
      case "cram.stop":
        logEvent("info", b.event, { ...common, courseId: b.courseId, ids: { examId: b.examId }, data: b.data });
        break;
      case "course.create":
        logEvent("info", b.event, { ...common, courseId: b.courseId, data: b.data });
        break;
      case "course.settings":
        logEvent("info", b.event, { ...common, courseId: b.courseId, data: b.data });
        break;
    }
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
