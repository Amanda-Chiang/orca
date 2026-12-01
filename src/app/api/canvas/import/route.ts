import { z } from "zod";
import { CanvasError } from "@/lib/canvas/client";
import { ImportTargetError, clientFor, importCanvasCourse } from "@/lib/server/canvas";
import { logEvent } from "@/lib/server/log";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { timezoneOf } from "@/lib/server/usage";
import { forStudent, reply } from "@/lib/server/student";

/**
 * POST { canvasCourseId, intoCourseId? } → import (or update) one Canvas course, into a new Orca course or the
 * one picked (`intoCourseId`, only while the Canvas course isn't linked yet): 200 ImportSummary
 * (`src/lib/server/canvas.ts`). Files are pulled until the time budget is used; `files.remaining`
 * says how many are left, and the same request again picks them up. 409 when Canvas isn't
 * connected or refuses the token, or `intoCourseId` can't be used; 429 past LIMITS.rate.canvasImport.
 */
export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ importSessionId: z.uuid().optional(), resumeExpired: z.boolean().optional(), canvasCourseId: z.string().regex(/^\d{1,12}$/), fileIds: z.array(z.string().regex(/^\d{1,12}$/)).max(1000).optional(), intoCourseId: z.uuid().optional() });

export async function POST(request: Request) {
  return forStudent(request, { event: "integration.import", route: "/api/canvas/import" }, async (student, db, log) => {
    log.provider("canvas");
    const parsed = Body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      log.set({ reason: "invalid" });
      return reply(400, { error: "Say which Canvas course to import." });
    }
    const canvasCourseId = parsed.data.canvasCourseId;
    log.set({ canvasCourseId, ...(parsed.data.intoCourseId ? { courseId: parsed.data.intoCourseId } : {}) });
    const client = await log.step("client", () => clientFor(db, student.id));
    if (!client) {
      log.set({ reason: "not-connected" });
      return reply(409, { error: "Connect Canvas in Settings first." });
    }
    const rate = await log.step("rate", () => rateLimit(db, student.id, "canvasImport"));
    if (!rate.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(rate);
    }
    try {
      const timeZone = await timezoneOf(db, student.id);
      const summary = await log.step("import", () => importCanvasCourse(db, student.id, client, canvasCourseId, { budgetMs: 200_000, importSessionId: parsed.data.importSessionId, resumeExpired: parsed.data.resumeExpired, timeZone, ...(parsed.data.fileIds ? { fileIds: new Set(parsed.data.fileIds) } : {}), ...(parsed.data.intoCourseId ? { intoCourseId: parsed.data.intoCourseId } : {}) }));
      log.set({ courseId: summary.course.id });
      // items: the files this round added as new materials (duplicates, failures and skips are on the summary, not counted).
      log.milestone("integration.import", { items: summary.files.added, remaining: summary.files.remaining, canvasCourseId, exams: summary.exams, entries: summary.events });
      return reply(200, summary);
    } catch (e) {
      if (e instanceof ImportTargetError) {
        log.set({ reason: "bad-target" });
        return reply(409, { error: e.message });
      }
      if (e instanceof CanvasError) {
        if (e.status === 401) {
          log.set({ reason: "auth-lost" });
          logEvent("warn", "integration.auth-lost", { source: "api", userId: student.id, provider: "canvas", reason: "auth-lost", route: "/api/canvas/import", method: "POST", data: { feature: null } });
          return reply(409, { error: "Canvas no longer accepts the token. Reconnect in Settings." });
        }
        if (e.status === 403 || e.status === 404) {
          log.set({ reason: "not-shown", canvasStatus: e.status });
          return reply(404, { error: "Canvas wouldn't show that course." });
        }
        log.set({ reason: "canvas-error", canvasStatus: e.status });
        return reply(502, { error: e.message });
      }
      throw e;
    }
  });
}
