import { feedStatus, mintFeed, revokeFeed } from "@/lib/server/calendar-feed";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";

/**
 * The student's calendar feed (Settings → Calendar, 2026-11-25).
 * GET → { connected }. POST → 201 { url }: a new subscription link (the old one stops working; the
 * link is shown once). DELETE → { disconnected: true }.
 */
export const runtime = "nodejs";

function siteUrl(request: Request): string {
  const configured = process.env.SITE_URL?.trim();
  if (configured) return configured;
  return new URL(request.url).origin;
}

export async function GET(request: Request) {
  return forStudent(request, { event: "integration.status", route: "/api/calendar-feed" }, async (student, db) => reply(200, await feedStatus(db, student.id)));
}

export async function POST(request: Request) {
  return forStudent(request, { event: "integration.connect", route: "/api/calendar-feed" }, async (student, db, log) => {
    log.provider("calendar-feed");
    const rate = await log.step("rate", () => rateLimit(db, student.id, "calendarFeed"));
    if (!rate.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(rate);
    }
    // Read only for the log (whether a link existed); a failed read leaves it unknown and changes nothing else.
    const existed = await log.step("existing", () => feedStatus(db, student.id)).then((s) => s.connected, () => null);
    const minted = await log.step("mint", () => mintFeed(db, student.id, siteUrl(request)));
    // Unknown (the read failed) is logged as a new connection: the link was made either way.
    if (existed === true) log.milestone("integration.token-replaced", {});
    else log.milestone("integration.connect", { feature: null });
    return reply(201, minted);
  });
}

export async function DELETE(request: Request) {
  return forStudent(request, { event: "integration.disconnect", route: "/api/calendar-feed" }, async (student, db, log) => {
    log.provider("calendar-feed");
    await log.step("revoke", () => revokeFeed(db, student.id));
    log.milestone("integration.disconnect", { feature: null });
    return reply(200, { disconnected: true });
  });
}
