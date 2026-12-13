/**
 * course_state's `calendarToday` (owner, 2026-11-28): the Busy events still ahead in the student's
 * day, from their Google Calendar, so their Claude can ask "You have lab from 2 to 5. Are you
 * attending?" before laying out a cram day. Read from Google now and never stored; nothing at all
 * when Calendar isn't connected, so the session runs as before.
 */
import { eventsLeftToday } from "@/lib/google/planning";
import { dayStartIn } from "@/lib/jobs/budget";
import { googleConfig, GoogleError, googleEvents, googleStatus } from "@/lib/server/google";
import type { OrcaSupabase } from "@/lib/supabase/server";
import type { CourseState } from "@/lib/connector/mcp";

export async function calendarToday(db: OrcaSupabase, ownerId: string, now: Date, timezone: string): Promise<Pick<CourseState, "calendarToday">> {
  if (!googleConfig()) return {};
  if (!(await googleStatus(db, ownerId)).calendar.connected) return {};
  try {
    const end = new Date(dayStartIn(timezone, now).getTime() + 86_400_000);
    const events = await googleEvents(db, ownerId, now.toISOString(), end.toISOString());
    return { calendarToday: { events: eventsLeftToday(events, now, timezone) } };
  } catch (e) {
    if (e instanceof GoogleError) return { calendarToday: { error: e.reconnect ? "Google Calendar needs reconnecting in Orca's Settings." : "Google Calendar couldn't be read." } };
    throw e;
  }
}
