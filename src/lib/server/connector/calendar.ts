/**
 * The connector's `calendar` tool (v0.7): the student's exams, due dates, class meetings and review
 * and dive days over a range of their days, read as the calendar feed reads them (every live course,
 * its exams and calendar entries) and laid out day by day by `calendarDays`. From today for 30 days
 * when no range is given; at most 92 days at once.
 */
import type { CalendarResult } from "@/lib/connector/mcp";
import { calendarDays } from "@/lib/calendar/days";
import { localDay } from "@/lib/server/calendar-feed";
import { CourseScheduleSchema } from "@/lib/supabase/app-rows";
import type { CourseSchedule } from "@/lib/data";
import type { OrcaSupabase } from "@/lib/supabase/server";

export const CALENDAR_DEFAULT_DAYS = 30;
export const CALENDAR_MAX_DAYS = 92;

const DAY_MS = 86_400_000;
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const span = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;

export async function calendar(db: OrcaSupabase, ownerId: string, range: { from?: string; to?: string }, now: Date): Promise<CalendarResult | { error: string }> {
  const { data: profile, error } = await db.from("profiles").select("timezone").eq("owner_id", ownerId).maybeSingle();
  if (error) throw new Error(`Couldn't read the account: ${error.message}`);
  const timezone = profile?.timezone ?? "UTC";
  const today = localDay(now, timezone);
  const from = range.from ?? (range.to && range.to < today ? shift(range.to, -(CALENDAR_DEFAULT_DAYS - 1)) : today);
  const to = range.to ?? shift(from, CALENDAR_DEFAULT_DAYS - 1);
  if (to < from) return { error: "to is before from." };
  if (span(from, to) > CALENDAR_MAX_DAYS) return { error: `At most ${CALENDAR_MAX_DAYS} days at once; ask for the rest in another call.` };

  const [courses, exams, events] = await Promise.all([
    db.from("courses").select("id, name, schedule").eq("owner_id", ownerId).is("deleted_at", null),
    db.from("exams").select("id, course_id, title, date, cramming").eq("owner_id", ownerId).gte("date", from).lte("date", to),
    db.from("calendar_events").select("id, course_id, kind, title, date").eq("owner_id", ownerId).gte("date", from).lte("date", to),
  ]);
  for (const r of [courses, exams, events]) if (r.error) throw new Error(`Couldn't read the calendar: ${r.error.message}`);
  const days = calendarDays({
    courses: (courses.data ?? []).map((c) => {
      const parsed = c.schedule === null ? null : CourseScheduleSchema.safeParse(c.schedule);
      return { id: c.id, name: c.name, schedule: parsed?.success ? (parsed.data as CourseSchedule) : null };
    }),
    // A cram ends by itself the day after its exam (crammingExam in src/lib/course/exam-card.ts).
    exams: (exams.data ?? []).map((e) => ({ id: e.id, courseId: e.course_id, title: e.title, date: e.date, cramming: e.cramming && e.date >= today })),
    dues: (events.data ?? []).map((e) => ({ id: e.id, courseId: e.course_id, kind: e.kind, title: e.title, date: e.date })),
    from,
    to,
  });
  return { from, to, timezone, days };
}
