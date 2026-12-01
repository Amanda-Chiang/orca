import { CanvasError } from "@/lib/canvas/client";
import { clientFor, listCanvasCourses } from "@/lib/server/canvas";
import { logEvent } from "@/lib/server/log";
import { forStudent, reply } from "@/lib/server/student";

/** GET → { courses: [{ id, name, code, term, linkedCourseId }] }: the student's active Canvas courses. 409 when Canvas isn't connected. */
export const runtime = "nodejs";

export async function GET(request: Request) {
  return forStudent(request, { event: "integration.list", route: "/api/canvas/courses" }, async (student, db, log) => {
    log.provider("canvas");
    const client = await log.step("client", () => clientFor(db, student.id));
    if (!client) {
      log.set({ reason: "not-connected" });
      return reply(409, { error: "Connect Canvas in Settings first." });
    }
    try {
      return reply(200, { courses: await log.step("canvas", () => listCanvasCourses(db, student.id, client)) });
    } catch (e) {
      if (e instanceof CanvasError) {
        if (e.status === 401) {
          log.set({ reason: "auth-lost" });
          logEvent("warn", "integration.auth-lost", { source: "api", userId: student.id, provider: "canvas", reason: "auth-lost", route: "/api/canvas/courses", method: "GET", data: { feature: null } });
        } else log.set({ reason: "canvas-error", canvasStatus: e.status });
        return reply(e.status === 401 ? 409 : 502, { error: e.status === 401 ? "Canvas no longer accepts the token. Reconnect in Settings." : e.message });
      }
      throw e;
    }
  });
}
