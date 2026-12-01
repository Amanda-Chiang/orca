import { NotionError, listNotionPages } from "@/lib/server/notion";
import { logEvent } from "@/lib/server/log";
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
          log.set({ reason: "auth-lost" });
          logEvent("warn", "integration.auth-lost", { source: "api", userId: student.id, provider: "notion", reason: "auth-lost", route: "/api/notion/pages", method: "GET", data: { feature: null } });
        } else log.set({ reason: e.status === 409 ? "not-connected" : "notion-error", notionStatus: e.status });
        return reply(e.status === 409 ? 409 : e.status === 401 ? 409 : 502, { error: e.status === 401 ? "Notion no longer accepts the secret. Reconnect in Settings." : e.message });
      }
      throw e;
    }
  });
}
