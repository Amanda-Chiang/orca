import { linkOrigin } from "@/lib/auth/site";
import { parseLinkName } from "@/lib/connector/link-name";
import { LinkNameTakenError, createConnectorLink, listConnectorLinks } from "@/lib/server/connector/links";
import { errorFields, requestLog } from "@/lib/server/log";
import { forStudent, reply } from "@/lib/server/student";

/**
 * The student's AI connector links (Settings → AI connector; spec 2026-11-30-connector-links-design.md).
 * GET → { connected, links }: active links only, newest first (`connected` is read by the cram page and
 * banner). POST { name } → 201 { link, url }: a new link, its URL shown this once; 400 bad name, 409 a
 * name already in use. One link is renamed or disconnected at `/api/connector/[id]`.
 */
export const runtime = "nodejs";

export async function GET(request: Request) {
  return forStudent(request, async (student, db) => {
    const log = requestLog("connector.list", { studentId: student.id });
    try {
      const links = await log.step("list", () => listConnectorLinks(db, student.id));
      log.set({ links: links.length });
      log.end(200);
      return reply(200, { connected: links.length > 0, links });
    } catch (e) {
      log.set({ reason: "error", ...errorFields(e) });
      log.end(500);
      throw e;
    }
  });
}

export async function POST(request: Request) {
  return forStudent(request, async (student, db) => {
    const log = requestLog("connector.create", { studentId: student.id });
    const refuse = (status: number, reason: string, error: string) => {
      log.set({ reason });
      log.end(status);
      return reply(status, { error });
    };
    try {
      const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
      const parsed = parseLinkName(body?.name);
      if ("error" in parsed) return refuse(400, "bad-name", parsed.error);
      let origin: string;
      try {
        origin = linkOrigin({ siteUrl: process.env.SITE_URL, production: process.env.NODE_ENV === "production", host: request.headers.get("host"), proto: request.headers.get("x-forwarded-proto") });
      } catch (e) {
        return refuse(503, "no-origin", e instanceof Error ? e.message : "Orca can't build the connector link.");
      }
      const made = await log.step("insert", () => createConnectorLink(db, student.id, parsed.name));
      log.set({ linkId: made.link.id });
      log.end(201);
      return reply(201, { link: made.link, url: `${origin}/api/mcp/${made.token}` });
    } catch (e) {
      if (e instanceof LinkNameTakenError) return refuse(409, "name-taken", e.message);
      log.set({ reason: "error", ...errorFields(e) });
      log.end(500);
      throw e;
    }
  });
}
