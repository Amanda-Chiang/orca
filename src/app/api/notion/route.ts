import { z } from "zod";
import { NotionError, notionStatus, revokeNotion, saveNotion } from "@/lib/server/notion";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";

/**
 * The student's Notion connection (Settings → Notion, 2026-11-25).
 * GET → { connected, workspaceName, botName, lastUsedAt }. POST { token } → 201 { workspaceName, botName }
 * once Notion has accepted the integration secret (400 for a bad one, 502 when Notion can't be
 * reached). DELETE → { disconnected: true }. The secret never comes back out.
 */
export const runtime = "nodejs";

const Body = z.object({ token: z.string().trim().min(1).max(400) });

export async function GET(request: Request) {
  return forStudent(request, { event: "integration.status", route: "/api/notion" }, async (student, db) => reply(200, await notionStatus(db, student.id)));
}

export async function POST(request: Request) {
  return forStudent(request, { event: "integration.connect", route: "/api/notion" }, async (student, db, log) => {
    log.provider("notion");
    const parsed = Body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      log.set({ reason: "invalid" });
      return reply(400, { error: "Paste the integration secret from Notion." });
    }
    const rate = await log.step("rate", () => rateLimit(db, student.id, "notionConnect"));
    if (!rate.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(rate);
    }
    try {
      const saved = await log.step("notion", () => saveNotion(db, student.id, parsed.data.token));
      log.milestone("integration.connect", { feature: null });
      return reply(201, saved);
    } catch (e) {
      if (e instanceof NotionError) {
        // 401 or 400: Notion refused the secret (or it isn't one); anything else: Notion couldn't be reached.
        log.event("integration.connect-failed");
        log.set({ reason: e.status === 401 || e.status === 400 ? "invalid-token" : "unreachable", notionStatus: e.status });
        return reply(e.status === 401 || e.status === 400 ? 400 : 502, { error: e.status === 401 ? "Notion didn't accept that secret. Copy it again from notion.so/profile/integrations." : e.message });
      }
      throw e;
    }
  });
}

export async function DELETE(request: Request) {
  return forStudent(request, { event: "integration.disconnect", route: "/api/notion" }, async (student, db, log) => {
    log.provider("notion");
    await log.step("revoke", () => revokeNotion(db, student.id));
    log.milestone("integration.disconnect", { feature: null });
    return reply(200, { disconnected: true });
  });
}
