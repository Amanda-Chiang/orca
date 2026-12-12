import test from "node:test";
import assert from "node:assert/strict";
import { calendarDays } from "../../src/lib/calendar/days.ts";

// 2026-12-14 is a Monday.
const courses = [
  { id: "c1", name: "Circuits", schedule: { meetings: [{ day: 2 as const, start: "9:00", end: "10:15" }], quickDays: null, deepDays: [5 as const] } },
  { id: "c2", name: "Data Structures", schedule: null },
];

test("a range of days: exams, due dates, classes, the day-before-class review and dive days, empty days left out", () => {
  const days = calendarDays({
    courses,
    exams: [
      { id: "e1", courseId: "c1", title: "Midterm", date: "2026-12-17", cramming: true },
      { id: "e2", courseId: "gone", title: "Deleted course's exam", date: "2026-12-16", cramming: false },
      { id: "e3", courseId: "c2", title: "Final", date: "2027-01-30", cramming: false },
    ],
    dues: [
      { id: "d1", courseId: "c2", kind: "hw", title: "HW 4", date: "2026-12-14" },
      { id: "d2", courseId: null, kind: "hw", title: "Loose", date: "2026-12-18" },
    ],
    from: "2026-12-14",
    to: "2026-12-20",
  });
  assert.deepEqual(days, [
    { day: "2026-12-14", items: [{ kind: "due", courseId: "c2", course: "Data Structures", title: "HW 4", type: "hw" }, { kind: "review", courseId: "c1", course: "Circuits" }] },
    { day: "2026-12-15", items: [{ kind: "class", courseId: "c1", course: "Circuits", start: "09:00", end: "10:15" }] },
    { day: "2026-12-17", items: [{ kind: "exam", examId: "e1", courseId: "c1", course: "Circuits", title: "Midterm", cramming: true }] },
    { day: "2026-12-18", items: [{ kind: "due", courseId: null, course: null, title: "Loose", type: "hw" }, { kind: "dive", courseId: "c1", course: "Circuits" }] },
  ]);
});

test("a backwards or malformed range throws", () => {
  assert.throws(() => calendarDays({ courses, exams: [], dues: [], from: "2026-12-20", to: "2026-12-14" }));
  assert.throws(() => calendarDays({ courses, exams: [], dues: [], from: "soon", to: "2026-12-14" }));
});
