import assert from "node:assert/strict";
import { test } from "node:test";
import type { GoogleCalendarEvent } from "../../src/lib/google/events.ts";
import { classMeetingsFrom, freeTime, namesCourse } from "../../src/lib/google/planning.ts";

const NY = "America/New_York";
const ev = (id: string, title: string, start: string, end: string, more: Partial<GoogleCalendarEvent> = {}): GoogleCalendarEvent => ({ id, calendar: "Me", title, allDay: false, start, end, busy: true, ...more });

test("free time is the waking day minus busy events, overlaps once; half of it is suggested, at most 6 h", () => {
  const events = [
    ev("a", "Lecture", "2026-12-01T14:10:00Z", "2026-12-01T15:25:00Z"), // 9:10–10:25
    ev("b", "Club", "2026-12-01T15:00:00Z", "2026-12-01T16:00:00Z"), // 10:00–11:00, overlaps a
    ev("c", "Gym", "2026-12-01T22:00:00Z", "2026-12-01T23:00:00Z", { busy: false }), // marked Free
    ev("d", "Late", "2026-12-02T03:30:00Z", "2026-12-02T05:00:00Z"), // 22:30–24:00, half inside the day
    { id: "e", calendar: "Me", title: "Trip", allDay: true, start: "2026-12-03", end: "2026-12-04", busy: true },
  ];
  const free = freeTime(events, ["2026-12-01", "2026-12-02", "2026-12-03"], NY);
  // 15 h waking; busy 9:10–11:00 (110 min) and 22:30–23:00 (30 min) → 12 h 40 min → 12.5 h free.
  assert.deepEqual(free["2026-12-01"], { free: 12.5, suggested: 6 });
  assert.deepEqual(free["2026-12-02"], { free: 15, suggested: 6 });
  assert.deepEqual(free["2026-12-03"], { free: 0, suggested: 0 });
  const busyDay = freeTime([ev("x", "Shift", "2026-12-01T13:00:00Z", "2026-12-02T01:00:00Z")], ["2026-12-01"], NY); // 8:00–20:00
  assert.deepEqual(busyDay["2026-12-01"], { free: 3, suggested: 1.5 });
});

test("a course's weekly class times come from events named after it, seen on two days or more", () => {
  const course = { name: "Data Structures", short: "COMS 3134" };
  assert.ok(namesCourse("COMS 3134 Lecture", course));
  assert.ok(namesCourse("Data Structures (recitation)", course));
  assert.ok(!namesCourse("COMS 31345", course));
  const events = [
    ev("1", "COMS 3134 Lecture", "2026-11-30T14:10:00Z", "2026-11-30T15:25:00Z"), // Mon 9:10
    ev("2", "COMS 3134 Lecture", "2026-12-07T14:10:00Z", "2026-12-07T15:25:00Z"),
    ev("3", "COMS 3134 Lecture", "2026-12-02T14:10:00Z", "2026-12-02T15:25:00Z"), // Wed
    ev("4", "COMS 3134 Lecture", "2026-12-09T14:10:00Z", "2026-12-09T15:25:00Z"),
    ev("5", "Data Structures office hours", "2026-12-03T20:00:00Z", "2026-12-03T21:00:00Z"), // once: not weekly
    ev("6", "Lunch", "2026-12-01T17:00:00Z", "2026-12-01T18:00:00Z"),
    ev("7", "Lunch", "2026-12-08T17:00:00Z", "2026-12-08T18:00:00Z"),
  ];
  assert.deepEqual(classMeetingsFrom(events, course, NY, 14), [
    { day: 1, start: "09:10", end: "10:25" },
    { day: 3, start: "09:10", end: "10:25" },
  ]);
  assert.deepEqual(classMeetingsFrom(events, course, NY, 1).length, 1);
});

test("the events still ahead today, for Claude to ask about: Busy, timed, not ended, in order", async () => {
  const { eventsLeftToday } = await import("../../src/lib/google/planning.ts");
  const now = new Date("2026-12-01T18:30:00Z"); // 1:30 PM in New York
  const events = [
    ev("lab", "ELEN Lab", "2026-12-01T19:00:00Z", "2026-12-01T22:00:00Z"), // 2–5 PM
    ev("done", "Lecture", "2026-12-01T14:00:00Z", "2026-12-01T15:00:00Z"), // over
    ev("now", "Office hours", "2026-12-01T18:00:00Z", "2026-12-01T19:00:00Z"), // running
    ev("free", "Gym", "2026-12-01T23:00:00Z", "2026-12-02T00:00:00Z", { busy: false }),
    ev("tomorrow", "Seminar", "2026-12-02T15:00:00Z", "2026-12-02T16:00:00Z"),
  ];
  assert.deepEqual(eventsLeftToday(events, now, NY), [
    { title: "Office hours", start: "1:00 PM", end: "2:00 PM" },
    { title: "ELEN Lab", start: "2:00 PM", end: "5:00 PM" },
  ]);
});
