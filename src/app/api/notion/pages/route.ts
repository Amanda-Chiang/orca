import { NotionError, listNotionPages } from "@/lib/server/notion";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";

/** GET → { pages: [{ id, title, lastEdited, materialId }] }: the pages shared with the student's integration. 409 when Notion isn't connected. */
export const runtime = "nodejs";

export async function GET(request: Request) {
  return forStudent(request, { event: "integration.list", route: "/api/notion/pages" }, async (student, db, log) => {
    log.provider("notion");
    const rate = await log.step("rate", () => rateLimit(db, student.id, "notionPages"));
    if (!rate.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(rate);
    }
    try {
      return reply(200, { pages: await log.step("notion", () => listNotionPages(db, student.id)) });
    } catch (e) {
      if (e instanceof NotionError) {
        if (e.status === 401) {
          // The request line itself is the credentials-lost row (a 409, so stored as a warning).
          log.event("integration.auth-lost");
          log.set({ reason: "auth-lost" });
        } else log.set({ reason: e.status === 409 ? "not-connected" : "notion-error", notionStatus: e.status });
        return reply(e.status === 409 ? 409 : e.status === 401 ? 409 : 502, { error: e.status === 401 ? "Notion no longer accepts the secret. Reconnect in Settings." : e.message });
      }
      throw e;
    }
  });
}
