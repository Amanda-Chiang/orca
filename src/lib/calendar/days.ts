/**
 * The student's calendar for a range of days, as the AI connector's `calendar` tool returns it (plan
 * docs/superpowers/plans/2026-12-11-connector-weak-spots-and-settings.md): exams, due dates, class
 * meetings and review and dive days, day by day. Pure. Review and dive days follow the course's review
 * settings as the app's agenda does: a weekday cadence on its weekdays (`reviewWeekdays`), Daily every
 * day, "1 wk before exam" the week before each of the course's exams, Never none. A weekday cadence
 * with no days picked and no class meetings rolls on from the last session, so it has no fixed day.
 */
import type { Cadence, ClassMeeting, CourseSchedule, ReviewConfig, Weekday } from "../data.ts";
import { addDays, AGENDA_RULES } from "../mastery/agenda.ts";
import { reviewWeekdays } from "../mastery/review-days.ts";
import { clockTime } from "./ics.ts";

export interface CalendarCourse {
  id: string;
  name: string;
  schedule: CourseSchedule | null;
  /** The review settings the course runs on (its own or the account's); null when they can't be read (no review or dive days then). */
  review: ReviewConfig | null;
}

export interface CalendarExam {
  id: string;
  courseId: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  cramming: boolean;
}

export interface CalendarDue {
  id: string;
  courseId: string | null;
  kind: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
}

export type CalendarItem =
  | { kind: "exam"; examId: string; courseId: string; course: string; title: string; cramming: boolean }
  | { kind: "due"; courseId: string | null; course: string | null; title: string; type: string }
  | { kind: "class"; courseId: string; course: string; start: string; end: string }
  | { kind: "review" | "dive"; courseId: string; course: string };

export interface CalendarDay {
  day: string;
  items: CalendarItem[];
}

const DAY_MS = 86_400_000;

/**
 * Whether a session on `cadence` falls on `day`. On "1 wk before exam" a quick review runs every day of
 * an exam's week, a dive once, a week before the exam (as the agenda schedules them).
 */
function onDay(kind: "quick" | "deep", cadence: Cadence, picked: readonly Weekday[] | null, meetings: readonly ClassMeeting[], day: string, weekday: Weekday, examDays: readonly string[]): boolean {
  if (cadence === "Never") return false;
  if (cadence === "Daily") return true;
  if (cadence === "1 wk before exam") {
    const window = (e: string) => addDays(e, -AGENDA_RULES.examWindowDays);
    return examDays.some((e) => (kind === "deep" ? window(e) === day : e >= day && window(e) <= day));
  }
  return (reviewWeekdays(cadence, picked, meetings) ?? []).includes(weekday);
}
const parse = (day: string) => Date.parse(`${day}T00:00:00Z`);
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Every day from `from` to `to` (inclusive, YYYY-MM-DD), each with what falls on it; days with nothing are left out. */
export function calendarDays(input: { courses: readonly CalendarCourse[]; exams: readonly CalendarExam[]; dues: readonly CalendarDue[]; from: string; to: string }): CalendarDay[] {
  const start = parse(input.from);
  const end = parse(input.to);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) throw new Error(`Not a range of days: ${input.from} to ${input.to}`);
  const byId = new Map(input.courses.map((c) => [c.id, c]));
  const days = new Map<string, CalendarItem[]>();
  const add = (day: string, item: CalendarItem) => {
    const t = parse(day);
    if (t < start || t > end) return;
    const list = days.get(day) ?? [];
    list.push(item);
    days.set(day, list);
  };

  for (const e of input.exams) {
    const c = byId.get(e.courseId);
    // An exam of a deleted course isn't on the calendar.
    if (c) add(e.date, { kind: "exam", examId: e.id, courseId: c.id, course: c.name, title: e.title, cramming: e.cramming });
  }
  for (const d of input.dues) {
    const c = d.courseId ? byId.get(d.courseId) : undefined;
    if (d.courseId && !c) continue;
    add(d.date, { kind: "due", courseId: c?.id ?? null, course: c?.name ?? null, title: d.title, type: d.kind });
  }
  for (let t = start; t <= end; t += DAY_MS) {
    const day = fmt(t);
    const weekday = new Date(t).getUTCDay() as Weekday;
    for (const c of input.courses) {
      const meetings = c.schedule?.meetings ?? [];
      const examDays = input.exams.filter((e) => e.courseId === c.id).map((e) => e.date);
      for (const m of meetings) if (m.day === weekday) add(day, { kind: "class", courseId: c.id, course: c.name, start: clockTime(m.start), end: clockTime(m.end) });
      if (c.review && onDay("quick", c.review.quick.cadence, c.schedule?.quickDays ?? null, meetings, day, weekday, examDays)) add(day, { kind: "review", courseId: c.id, course: c.name });
      if (c.review && onDay("deep", c.review.deep.cadence, c.schedule?.deepDays ?? null, meetings, day, weekday, examDays)) add(day, { kind: "dive", courseId: c.id, course: c.name });
    }
  }
  return [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, items]) => ({ day, items }));
}
