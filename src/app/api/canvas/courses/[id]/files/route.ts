import { CanvasError } from "@/lib/canvas/client";
import { clientFor, listCanvasFiles } from "@/lib/server/canvas";
import { logEvent } from "@/lib/server/log";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";
import { timezoneOf } from "@/lib/server/usage";

/**
 * GET → { files: [{ id, name, module, assigned, type, size, linked }] }: what an import of this Canvas
 * course would pull, in order, for the student to choose from (owner, 2026-11-08). 409 when Canvas
 * isn't connected or refuses the token; 429 past LIMITS.rate.canvasFiles.
 */
export const runtime = "nodejs";

export async function GET(request: Request, context: RouteContext<"/api/canvas/courses/[id]/files">) {
  const { id } = await context.params;
  // Answered before sign-in, as before, so it has no line (moving it would turn a signed-out caller's 400 into a 401).
  if (!/^\d{1,12}$/.test(id)) return reply(400, { error: "Say which Canvas course." });
  return forStudent(request, { event: "integration.list", route: "/api/canvas/courses/[id]/files" }, async (student, db, log) => {
    log.provider("canvas");
    log.set({ canvasCourseId: id });
    const rate = await log.step("rate", () => rateLimit(db, student.id, "canvasFiles"));
    if (!rate.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(rate);
    }
    const client = await log.step("client", () => clientFor(db, student.id));
    if (!client) {
      log.set({ reason: "not-connected" });
      return reply(409, { error: "Connect Canvas in Settings first." });
    }
    try {
      const timeZone = await timezoneOf(db, student.id);
      return reply(200, { files: await log.step("canvas", () => listCanvasFiles(db, student.id, client, id, timeZone)) });
    } catch (e) {
      if (e instanceof CanvasError) {
        if (e.status === 401) {
          log.set({ reason: "auth-lost" });
          logEvent("warn", "integration.auth-lost", { source: "api", userId: student.id, provider: "canvas", reason: "auth-lost", route: "/api/canvas/courses/[id]/files", method: "GET", data: { feature: null } });
        } else log.set({ reason: "canvas-error", canvasStatus: e.status });
        return reply(e.status === 401 ? 409 : 502, { error: e.status === 401 ? "Canvas no longer accepts the token. Reconnect in Settings." : e.message });
      }
      throw e;
    }
  });
}
