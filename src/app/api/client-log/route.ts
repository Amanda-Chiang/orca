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
const route = z.string().min(1);
const error = z.object({ name: z.string(), message: z.string(), stack: z.string().nullable().default(null) });
const nullableInt = z.number().int().nullable();
const Body = z.discriminatedUnion("event", [
  z.object({ event: z.literal("client.crash"), route, error, data: z.object({ digest: z.string().optional() }).default({}) }),
  z.object({ event: z.literal("client.save-fail"), route, error, data: z.object({ operation: z.string().min(1), status: nullableInt.default(null), failedRequestId: uuid.nullable().default(null) }) }),
  z.object({ event: z.literal("client.load-fail"), route, error, data: z.object({ what: z.string().min(1), status: nullableInt.default(null) }) }),
  z.object({ event: z.literal("course.create"), route, courseId: uuid, data: z.object({ via: z.literal("app") }) }),
  z.object({ event: z.literal("course.settings"), route, courseId: uuid, data: z.object({ changed: z.array(z.string().regex(/^[a-zA-Z]+$/)).min(1) }) }),
  z.object({ event: z.literal("exam.set"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), cramming: z.boolean(), removed: z.boolean() }) }),
  z.object({ event: z.literal("cram.enter"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), days: nullableInt, hoursTotal: z.number().nullable(), materials: nullableInt }) }),
  z.object({ event: z.literal("cram.stop"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), daysIn: nullableInt }) }),
  z.object({ event: z.literal("session.finish"), route, courseId: uuid, sessionId: z.string().min(1), data: z.object({ mode: z.string().min(1), correct: z.number().int().min(0), total: z.number().int().min(0), seconds: z.number().min(0) }) }),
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
    switch (b.event) {
      case "client.crash":
      case "client.save-fail":
      case "client.load-fail": {
        const e = Object.assign(new Error(b.error.message), { name: b.error.name, stack: b.error.stack ?? undefined });
        logEvent("error", b.event, { ...common, reason: b.event.slice("client.".length), error: e, data: b.data as never });
        break;
      }
      case "session.finish":
        logEvent("info", b.event, { ...common, courseId: b.courseId, ids: { sessionId: b.sessionId }, data: b.data });
        break;
      case "exam.set":
      case "cram.enter":
      case "cram.stop":
        logEvent("info", b.event, { ...common, courseId: b.courseId, ids: { examId: b.examId }, data: b.data as never });
        break;
      default:
        logEvent("info", b.event, { ...common, courseId: b.courseId, data: b.data as never });
    }
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
