import { SupabaseNotConfiguredError } from "@/lib/supabase/env";
import { adminClient } from "@/lib/supabase/server";
import { feedForToken } from "@/lib/server/calendar-feed";
import { markLogged, requestLog } from "@/lib/server/log";
import { scheduleFlush } from "@/lib/server/log-sink";

/**
 * GET /api/calendar/feed/<token>.ics → the student's calendar as iCalendar (2026-11-25). The token
 * is the only credential (as the connector's link is): a calendar app polls it with no sign-in.
 * An unknown token answers 404 with no body, so the route doesn't say what it is.
 */
export const runtime = "nodejs";

export async function GET(request: Request, ctx: { params: Promise<{ token: string }> }) {
  // One line per fetch; the route is the literal pattern and the token never goes in it.
  const log = requestLog("calendar-feed.fetch", {}, { source: "api", route: "/api/calendar/feed/[token]", method: "GET", provider: "calendar-feed", requestId: request.headers.get("x-request-id") });
  const refuse = (status: number, reason: string) => {
    log.set({ reason });
    log.end(status);
    return new Response(null, { status });
  };
  try {
    const raw = (await ctx.params).token;
    const token = raw.endsWith(".ics") ? raw.slice(0, -4) : raw;
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return refuse(404, "bad-token");
    let ics: string | null;
    try {
      ics = await log.step("feed", () => feedForToken(adminClient(), token));
    } catch (e) {
      if (e instanceof SupabaseNotConfiguredError) return refuse(503, "not-configured");
      throw e;
    }
    if (ics === null) return refuse(404, "bad-token");
    log.end(200);
    return new Response(ics, {
      status: 200,
      headers: {
        "content-type": "text/calendar; charset=utf-8",
        "content-disposition": 'inline; filename="orca.ics"',
        "cache-control": "private, max-age=300",
      },
    });
  } catch (e) {
    log.event("calendar-feed.fail");
    log.fail(e);
    log.end(500);
    markLogged(e);
    throw e;
  } finally {
    scheduleFlush();
  }
}
