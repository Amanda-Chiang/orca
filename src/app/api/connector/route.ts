import { linkOrigin } from "@/lib/auth/site";
import { parseLinkName } from "@/lib/connector/link-name";
import { LinkNameTakenError, createConnectorLink, listConnectorLinks } from "@/lib/server/connector/links";
import { forStudent, reply } from "@/lib/server/student";

/**
 * The student's AI connector links (Settings → AI connector; spec 2026-11-30-connector-links-design.md).
 * GET → { connected, links }: active links only, newest first (`connected` is read by the cram page and
 * banner). POST { name } → 201 { link, url }: a new link, its URL shown this once; 400 bad name, 409 a
 * name already in use. One link is renamed or disconnected at `/api/connector/[id]`.
 */
export const runtime = "nodejs";

export async function GET(request: Request) {
  return forStudent(request, { event: "connector.list", route: "/api/connector" }, async (student, db, log) => {
    log.provider("connector");
    const links = await log.step("list", () => listConnectorLinks(db, student.id));
    log.set({ links: links.length });
    return reply(200, { connected: links.length > 0, links });
  });
}

export async function POST(request: Request) {
  return forStudent(request, { event: "connector.create", route: "/api/connector" }, async (student, db, log) => {
    log.provider("connector");
    const refuse = (status: number, reason: string, error: string) => {
      log.set({ reason });
      return reply(status, { error });
    };
    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    const parsed = parseLinkName(body?.name);
    if ("error" in parsed) return refuse(400, "bad-name", parsed.error);
    let origin: string;
    try {
      origin = linkOrigin({ siteUrl: process.env.SITE_URL, production: process.env.NODE_ENV === "production", host: request.headers.get("host"), proto: request.headers.get("x-forwarded-proto") });
    } catch (e) {
      return refuse(503, "no-origin", e instanceof Error ? e.message : "Orca can't build the connector link.");
    }
    try {
      const made = await log.step("insert", () => createConnectorLink(db, student.id, parsed.name));
      log.set({ linkId: made.link.id });
      log.milestone("integration.connect", { feature: null }, { linkId: made.link.id });
      return reply(201, { link: made.link, url: `${origin}/api/mcp/${made.token}` });
    } catch (e) {
      if (e instanceof LinkNameTakenError) return refuse(409, "name-taken", e.message);
      throw e;
    }
  });
}
