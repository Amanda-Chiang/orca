import { connectionStatus } from "@/lib/server/canvas";
import { feedStatus } from "@/lib/server/calendar-feed";
import { listConnectorLinks } from "@/lib/server/connector/links";
import { googleStatus } from "@/lib/server/google";
import { notionStatus } from "@/lib/server/notion";
import { forStudent, reply } from "@/lib/server/student";

/**
 * Everything Settings → Connections shows, in one request (2026-12-13): one sign-in check instead of
 * five, the five reads in parallel. GET → { connector: { links }, canvas, google, notion, calendarFeed },
 * each the same shape as its own route's GET (`/api/connector`, `/api/canvas`, …), which stay for the
 * other screens that read one of them. Connecting and disconnecting still go to each one's own route.
 */
export const runtime = "nodejs";

export async function GET(request: Request) {
  return forStudent(request, { event: "integration.status-all", route: "/api/connections" }, async (student, db, log) => {
    const [links, canvas, google, notion, calendarFeed] = await Promise.all([
      log.step("connector", () => listConnectorLinks(db, student.id)),
      log.step("canvas", () => connectionStatus(db, student.id)),
      log.step("google", () => googleStatus(db, student.id)),
      log.step("notion", () => notionStatus(db, student.id)),
      log.step("calendar_feed", () => feedStatus(db, student.id)),
    ]);
    log.set({ links: links.length });
    return reply(200, { connector: { links }, canvas, google, notion, calendarFeed });
  });
}
