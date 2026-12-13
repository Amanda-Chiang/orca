import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";

/**
 * POST → 204: the browser's "still here", sent at most once every 5 minutes while a signed-in tab
 * is open (src/components/layout/Heartbeat.tsx). Sets `profiles.last_active_at` for the verified
 * user, which the admin view shows as "last active", and marks today in `activity_days`
 * (`touch_activity`, 2026-11-25), from which the admin view sees who dropped off and who came back.
 * Nothing waits on it; a 429 is harmless.
 */
export const runtime = "nodejs";

export async function POST(request: Request) {
  return forStudent(request, { event: "heartbeat.beat", route: "/api/heartbeat" }, async (student, db, log) => {
    const verdict = await rateLimit(db, student.id, "heartbeat");
    if (!verdict.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(verdict);
    }
    const { error } = await db.from("profiles").update({ last_active_at: new Date().toISOString() }).eq("owner_id", student.id);
    if (error) {
      log.set({ reason: "profile-update-failed" });
      return reply(500, { error: "Orca couldn't record the heartbeat." });
    }
    const marked = await db.rpc("touch_activity", { p_owner: student.id });
    if (marked.error) {
      log.set({ reason: "activity-failed" });
      return reply(500, { error: "Orca couldn't record the heartbeat." });
    }
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
