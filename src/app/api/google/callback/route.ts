import { NextResponse } from "next/server";
import { readOAuthCookie, safeNext, withOutcome } from "@/lib/google/oauth";
import { GoogleError, finishConsent, redirectUri } from "@/lib/server/google";
import { logEvent } from "@/lib/server/log";
import { forStudent } from "@/lib/server/student";

/**
 * Google's redirect after the consent screen (2026-11-27): checks the state against the cookie
 * `/api/google/connect` set (same student, same request), trades the code for tokens, saves the
 * refresh token encrypted. Then back to
 * the page the student came from, with `?google=connected|denied|error|reconnect`.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const COOKIE = "orca_google_oauth";

export async function GET(request: Request) {
  // The URL carries Google's code and state: the route is the literal pattern, and neither goes in the line.
  return forStudent(request, { event: "integration.connect", route: "/api/google/callback" }, async (student, db, log) => {
    log.provider("google");
    const url = new URL(request.url);
    const cookie = readOAuthCookie(request.headers.get("cookie")?.match(/(?:^|;\s*)orca_google_oauth=([^;]+)/)?.[1]);
    const next = cookie?.next ?? safeNext(null);
    const feature = cookie?.feature ?? null;
    const done = (outcome: string) => {
      const res = NextResponse.redirect(new URL(withOutcome(next, outcome, cookie?.feature), url.origin), 303);
      res.cookies.set(COOKIE, "", { path: "/api/google", maxAge: 0 });
      return res;
    };
    // Every answer is a 303, which the request line would keep only as a milestone; a failure is also stored as its own warning.
    const failed = (reason: string, outcome: string, error?: unknown) => {
      log.event("integration.connect-failed");
      log.set({ reason, ...(feature ? { feature } : {}) });
      logEvent("warn", "integration.connect-failed", { source: "api", provider: "google", userId: student.id, reason, route: "/api/google/callback", method: "GET", ...(error !== undefined ? { error } : {}), data: { feature } });
      return done(outcome);
    };
    if (!cookie || cookie.owner !== student.id || url.searchParams.get("state") !== cookie.state) return failed("invalid-token", "error");
    if (url.searchParams.get("error")) return failed("denied", "denied");
    const code = url.searchParams.get("code");
    if (!code) return failed("invalid-token", "error");
    try {
      const { features } = await log.step("google", () => finishConsent(db, student.id, code, cookie.verifier, redirectUri(request)));
      // A student can untick a permission on Google's screen; then the feature they asked for isn't granted.
      if (!features.includes(cookie.feature)) return failed("denied", "denied");
      log.milestone("integration.connect", { feature: cookie.feature });
      return done("connected");
    } catch (e) {
      // reconnect: Google refused the code (invalid_grant); otherwise Google or the server's setup refused the exchange.
      if (e instanceof GoogleError) return failed(e.reconnect ? "invalid-token" : e.status === 503 ? "not-configured" : "google-error", e.reconnect ? "reconnect" : "error", e);
      throw e;
    }
  });
}
