import { z } from "zod";
import { MATERIAL_TYPES, type MaterialType } from "@/lib/data";
import { heldBackByDefault } from "@/lib/material/hold-back";
import { NotionError, importNotionPages } from "@/lib/server/notion";
import { logEvent } from "@/lib/server/log";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, ownsCourse, reply } from "@/lib/server/student";

/**
 * POST { courseId, pageIds, type, heldBack? } → { results: [{ pageId, title, result, materialId }] }:
 * each page picked becomes one text material of that type (the path pasted text takes), named after
 * the page. Pages already imported are left alone. 409 when Notion isn't connected; 429 past
 * LIMITS.rate.notionImport.
 */
export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({
  courseId: z.uuid(),
  pageIds: z.array(z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)).min(1).max(50),
  type: z.enum(MATERIAL_TYPES as [MaterialType, ...MaterialType[]]),
  heldBack: z.boolean().optional(),
});

export async function POST(request: Request) {
  return forStudent(request, { event: "integration.import", route: "/api/notion/import" }, async (student, db, log) => {
    log.provider("notion");
    const parsed = Body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      log.set({ reason: "invalid" });
      return reply(400, { error: "Pick the pages to import." });
    }
    log.set({ courseId: parsed.data.courseId });
    if (!(await log.step("course", () => ownsCourse(db, student.id, parsed.data.courseId)))) {
      log.set({ reason: "no-course" });
      return reply(404, { error: "No such course." });
    }
    const rate = await log.step("rate", () => rateLimit(db, student.id, "notionImport"));
    if (!rate.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(rate);
    }
    try {
      const results = await log.step("import", () => importNotionPages(db, student.id, { courseId: parsed.data.courseId, pageIds: parsed.data.pageIds, type: parsed.data.type, heldBack: parsed.data.heldBack ?? heldBackByDefault(parsed.data.type) }));
      // items: pages that became new materials ("already", "duplicate", "empty" and "failed" aren't counted); one request does them all.
      log.milestone("integration.import", { items: results.filter((r) => r.result === "added").length, remaining: 0 });
      return reply(200, { results });
    } catch (e) {
      if (e instanceof NotionError) {
        if (e.status === 401) {
          log.set({ reason: "auth-lost" });
          logEvent("warn", "integration.auth-lost", { source: "api", userId: student.id, provider: "notion", reason: "auth-lost", route: "/api/notion/import", method: "POST", data: { feature: null } });
        } else log.set({ reason: e.status === 409 ? "not-connected" : "notion-error", notionStatus: e.status });
        return reply(e.status === 409 || e.status === 401 ? 409 : 502, { error: e.status === 401 ? "Notion no longer accepts the secret. Reconnect in Settings." : e.message });
      }
      throw e;
    }
  });
}
