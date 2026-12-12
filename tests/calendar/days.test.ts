import test from "node:test";
import assert from "node:assert/strict";
import { calendarDays, type CalendarCourse } from "../../src/lib/calendar/days.ts";
import type { Cadence, ReviewConfig } from "../../src/lib/data.ts";

const review = (quick: Cadence, deep: Cadence): ReviewConfig => ({ quick: { duration: "10 min", cadence: quick }, deep: { duration: "30 min", cadence: deep }, exam: { duration: "1 hour", cadence: "1 wk before exam" } });

// 2026-12-14 is a Monday.
const courses: CalendarCourse[] = [
  { id: "c1", name: "Circuits", schedule: { meetings: [{ day: 2, start: "9:00", end: "10:15" }], quickDays: null, deepDays: [5] }, review: review("Weekly", "Weekly") },
  { id: "c2", name: "Data Structures", schedule: null, review: review("Twice a week", "Never") },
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

test("review and dive days follow the course's cadence, as the agenda does", () => {
  const meetings = [{ day: 2 as const, start: "9:00", end: "10:15" }, { day: 4 as const, start: "9:00", end: "10:15" }];
  const kinds = (r: ReviewConfig, exams: Array<{ id: string; courseId: string; title: string; date: string; cramming: boolean }> = []) =>
    calendarDays({ courses: [{ id: "c", name: "C", schedule: { meetings, quickDays: null, deepDays: null }, review: r }], exams, dues: [], from: "2026-12-14", to: "2026-12-20" })
      .flatMap((d) => d.items.filter((i) => i.kind === "review" || i.kind === "dive").map((i) => `${d.day} ${i.kind}`));
  assert.deepEqual(kinds(review("Weekly", "Never")), ["2026-12-14 review"], "Weekly with two class days: one review, the day before the first class; Never: no dive");
  assert.deepEqual(kinds(review("Twice a week", "Never")), ["2026-12-14 review", "2026-12-16 review"]);
  assert.equal(kinds(review("Daily", "Never")).length, 7, "Daily: every day");
  const final = [{ id: "e", courseId: "c", title: "Final", date: "2026-12-24", cramming: false }];
  assert.deepEqual(kinds(review("1 wk before exam", "Never"), final), ["2026-12-17 review", "2026-12-18 review", "2026-12-19 review", "2026-12-20 review"], "the exam cadence: quick reviews every day of the exam's week");
  assert.deepEqual(kinds(review("Never", "1 wk before exam"), final), ["2026-12-17 dive"], "a dive once, a week before the exam");
  assert.deepEqual(calendarDays({ courses: [{ id: "c", name: "C", schedule: null, review: review("Weekly", "Weekly") }], exams: [], dues: [], from: "2026-12-14", to: "2026-12-20" }), [], "a weekday cadence with no days and no classes has no fixed day");
});

test("a course whose review settings can't be read has its classes but no review or dive days", () => {
  const days = calendarDays({ courses: [{ id: "c", name: "C", schedule: { meetings: [{ day: 2, start: "9:00", end: "10:15" }], quickDays: [1], deepDays: [5] }, review: null }], exams: [], dues: [], from: "2026-12-14", to: "2026-12-20" });
  assert.deepEqual(days.flatMap((d) => d.items.map((i) => i.kind)), ["class"]);
});
