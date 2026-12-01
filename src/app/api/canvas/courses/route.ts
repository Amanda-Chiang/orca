import { CanvasError } from "@/lib/canvas/client";
import { clientFor, listCanvasCourses } from "@/lib/server/canvas";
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
          // The request line itself is the credentials-lost row (a 409, so stored as a warning).
          log.event("integration.auth-lost");
          log.set({ reason: "auth-lost" });
        } else log.set({ reason: "canvas-error", canvasStatus: e.status });
        return reply(e.status === 401 ? 409 : 502, { error: e.status === 401 ? "Canvas no longer accepts the token. Reconnect in Settings." : e.message });
      }
      throw e;
    }
  });
}
