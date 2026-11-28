/**
 * The student's Google Calendar used for planning (owner, 2026-11-28), pure: how many hours each day
 * leaves free, for cram setup's suggested hours, and the weekly class times a course's recurring
 * events show, for the course's Class times. Both only suggest: the student edits or ignores them.
 * Events are read for the moment (`GET /api/google/calendar/events`), never stored.
 */
import type { ClassMeeting, Weekday } from "../data.ts";
import type { GoogleCalendarEvent } from "./events.ts";

/** The waking day a suggestion counts free time in ("HH:MM", local). */
export const WAKING = { start: "08:00", end: "23:00" } as const;
/** Of a day's free time, the share suggested for studying, and the most suggested in a day. */
export const STUDY_SHARE = 0.5;
export const MAX_SUGGESTED_HOURS = 6;

function parts(instant: string, timeZone: string): { day: string; minutes: number; weekday: Weekday } {
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) throw new Error(`Not a time: ${instant}`);
  const f = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) as Weekday;
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekday };
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Busy minutes of `day` inside the waking window, overlapping events counted once. */
function busyMinutes(events: readonly GoogleCalendarEvent[], day: string, timeZone: string): number {
  const from = toMinutes(WAKING.start);
  const to = toMinutes(WAKING.end);
  const spans: [number, number][] = [];
  for (const e of events) {
    if (!e.busy || e.allDay) continue;
    const s = parts(e.start, timeZone);
    const en = parts(e.end, timeZone);
    if (s.day > day || en.day < day) continue;
    const start = s.day < day ? from : Math.max(from, s.minutes);
    const end = en.day > day ? to : Math.min(to, en.minutes);
    if (end > start) spans.push([start, end]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let reach = from;
  for (const [s, e] of spans) {
    const start = Math.max(s, reach);
    if (e > start) total += e - start;
    reach = Math.max(reach, e);
  }
  return total;
}

export interface DayFree {
  /** Free waking hours (rounded down to half hours). */
  free: number;
  /** Hours suggested for studying: half the free time, at most MAX_SUGGESTED_HOURS, in half hours. */
  suggested: number;
}

/** Each day's free time and suggested study hours. An all-day event marked Busy leaves no time. */
export function freeTime(events: readonly GoogleCalendarEvent[], days: readonly string[], timeZone: string): Record<string, DayFree> {
  const waking = toMinutes(WAKING.end) - toMinutes(WAKING.start);
  const halves = (minutes: number) => Math.floor(minutes / 30) / 2;
  return Object.fromEntries(
    days.map((day) => {
      const blocked = events.some((e) => e.allDay && e.busy && day >= e.start && day < e.end);
      const freeMinutes = blocked ? 0 : waking - busyMinutes(events, day, timeZone);
      return [day, { free: halves(freeMinutes), suggested: Math.min(MAX_SUGGESTED_HOURS, halves(freeMinutes * STUDY_SHARE)) }];
    }),
  );
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Whether an event's title names the course: its full name, or its short name as a word. */
export function namesCourse(title: string, course: { name: string; short: string }): boolean {
  const t = ` ${norm(title)} `;
  const name = norm(course.name);
  const short = norm(course.short);
  return (name.length >= 3 && t.includes(` ${name} `)) || (short.length >= 2 && t.includes(` ${short} `));
}

/**
 * The weekly class times a course's events show: timed events whose title names the course,
 * grouped by weekday and local start and end; a slot seen on at least two different days is a
 * class meeting. Sorted Monday first, at most `max`.
 */
export function classMeetingsFrom(events: readonly GoogleCalendarEvent[], course: { name: string; short: string }, timeZone: string, max: number): ClassMeeting[] {
  const slots = new Map<string, { meeting: ClassMeeting; days: Set<string> }>();
  for (const e of events) {
    if (e.allDay || !namesCourse(e.title, course)) continue;
    const s = parts(e.start, timeZone);
    const en = parts(e.end, timeZone);
    if (en.day !== s.day || en.minutes <= s.minutes) continue;
    const meeting: ClassMeeting = { day: s.weekday, start: hhmm(s.minutes), end: hhmm(en.minutes) };
    const key = `${meeting.day} ${meeting.start} ${meeting.end}`;
    const slot = slots.get(key) ?? { meeting, days: new Set<string>() };
    slot.days.add(s.day);
    slots.set(key, slot);
  }
  const mondayFirst = (d: Weekday) => (d + 6) % 7;
  return [...slots.values()]
    .filter((s) => s.days.size >= 2)
    .map((s) => s.meeting)
    .sort((a, b) => mondayFirst(a.day) - mondayFirst(b.day) || a.start.localeCompare(b.start))
    .slice(0, max);
}

/** A busy event still ahead today, as the student's Claude asks about it ("2:00 PM"). */
export interface TodayEvent {
  title: string;
  start: string;
  end: string;
}

/** Timed Busy events on the student's local day of `now` that haven't ended yet, in order, at most `max`. */
export function eventsLeftToday(events: readonly GoogleCalendarEvent[], now: Date, timeZone: string, max = 8): TodayEvent[] {
  const today = parts(now.toISOString(), timeZone).day;
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  return events
    .filter((e) => e.busy && !e.allDay && parts(e.start, timeZone).day === today && new Date(e.end).getTime() > now.getTime())
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(0, max)
    .map((e) => ({ title: e.title, start: clock.format(new Date(e.start)), end: clock.format(new Date(e.end)) }));
}
