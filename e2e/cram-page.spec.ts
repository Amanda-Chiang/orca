import { admin, daysAgo, expect, F, FIXTURE_STATE, fixtureMaterial, ids, objective, seedState, stored, struggled, test } from "./fixture";
import type { AnswerEvent } from "../src/lib/mastery/types";
import { NOT_IN_FILES } from "../src/lib/course/exam-card";

/**
 * The cram page (cram mode contract, section 6 and its per-day addendum): setup asks which files
 * the exam covers (the materials picked narrow the scope) and for the time budget, hours for each
 * remaining day (0 for a day off; the days are stored, the total derived) beside the professor's
 * words and worries; Confirm stores cramming and the budget and shows the
 * plan: the budget, the line, the schedule (a column per day), the topic rows with their covered
 * state, verified share and weak spots, today, the practice test status, the vault by name, Edit
 * scope and Stop cramming. The plan is computed in the browser from the store; nothing about it is
 * stored.
 */
const SLUG = FIXTURE_STATE.courses[0].slug;
const inDays = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const PAST_EXAM = "Midterm 2024.pdf";
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });

test("setup picks the files and the hours for each day, one at 0; the page then shows the budget by day, the topic rows, the line, the vault, and Stop cramming", async ({ page, student }) => {
  // The fixture course plus a second deck (one more Two's Complement objective comes from it) and a past exam held back for a practice test (listed in the vault by name).
  const id = ids("deck2", "overflow");
  const deck2 = { ...fixtureMaterial(F.course), id: id.deck2, filename: "L02_Fixture.pdf" };
  const pastExam = { ...fixtureMaterial(F.course), id: crypto.randomUUID(), filename: PAST_EXAM, type: "Past exam" as const, heldBack: true };
  await seedState(student, {
    ...FIXTURE_STATE,
    materials: [...FIXTURE_STATE.materials, deck2, pastExam],
    objectives: { [F.course]: { ...FIXTURE_STATE.objectives[F.course], [id.overflow]: objective(id.overflow, F.twosComplement, "Detect overflow", { materialId: id.deck2 }) } },
    // A struggled flag (as Claude's flag_check leaves one), so that objective is a weak spot.
    evidence: [struggled(F.course, F.twosComplement, F.signExtend, daysAgo(1))],
  });
  const examId = crypto.randomUUID();
  const seeded = await admin()
    .from("exams")
    .insert({ id: examId, owner_id: student.id, course_id: F.course, title: "Midterm", date: inDays(5), topic_ids: [F.twosComplement], cramming: false, scope: null });
  if (seeded.error) throw new Error(`Couldn't seed the exam: ${seeded.error.message}`);

  await page.goto(`/course/${SLUG}/cram`);
  const setup = page.locator("[data-part=cram-setup]");
  await expect(page.locator("h1")).toContainText("Cram for Midterm");
  // The files: one checkbox per material; lectures ticked, the past exam shown held back and unticked. The count follows the pick.
  const files = setup.locator("[data-part=cram-materials] [data-part=cram-material]");
  await expect(files).toHaveCount(3);
  await expect(setup.locator(`[data-part=cram-material][data-id="${F.material}"]`)).toBeChecked();
  await expect(setup.locator(`[data-part=cram-material][data-id="${id.deck2}"]`)).toBeChecked();
  await expect(setup.locator(`[data-part=cram-material][data-id="${pastExam.id}"]`)).not.toBeChecked();
  await expect(setup.locator("[data-part=cram-materials]")).toContainText(`${PAST_EXAM}Past exam · held back`);
  await expect(setup.locator("[data-part=cram-scope-size]")).toHaveText("3 of 3 objectives in scope.");
  await setup.locator(`[data-part=cram-material][data-id="${id.deck2}"]`).uncheck();
  await expect(setup.locator("[data-part=cram-scope-size]")).toHaveText("2 of 3 objectives in scope.");
  await setup.locator(`[data-part=cram-material][data-id="${F.material}"]`).uncheck();
  await expect(setup.locator("[data-part=cram-scope-size]")).toHaveText("Nothing picked, so all 3 objectives are in scope.");
  await setup.locator(`[data-part=cram-material][data-id="${F.material}"]`).check();
  await expect(setup.locator("[data-part=cram-scope-size]")).toHaveText("2 of 3 objectives in scope.");
  // Hours by day: one row per remaining day (today to the day before the exam), each prefilled from the course's exam review duration (10 hours) over the 5 days; "Same for every day" fills every row.
  await expect(setup).toContainText("How much time each day?");
  await expect(setup.locator("[data-part=cram-hours]")).toHaveValue("2");
  const rowsOfDays = setup.locator("[data-part=cram-day]");
  await expect(rowsOfDays).toHaveCount(5);
  await expect(rowsOfDays.first()).toHaveAttribute("data-day", inDays(0));
  await expect(rowsOfDays.first()).toHaveAttribute("data-today", "1");
  await expect(rowsOfDays.last()).toHaveAttribute("data-day", inDays(4));
  const hoursOn = (day: string) => setup.locator(`[data-part=cram-day][data-day="${day}"] [data-part=cram-day-hours]`);
  await expect(hoursOn(inDays(3))).toHaveValue("2");
  await expect(setup.locator("[data-part=cram-hours-total]")).toHaveText(`10 hours before ${weekday(inDays(5))}, 5 study days`);
  await setup.locator("[data-part=cram-hours]").fill("3");
  await expect(hoursOn(inDays(3))).toHaveValue("3");
  await expect(setup.locator("[data-part=cram-hours-total]")).toHaveText(`15 hours before ${weekday(inDays(5))}, 5 study days`);
  // Days differ: today 2 hours, tomorrow an hour and a half, the day after off; the rest stay at 3.
  const dayOut = inDays(2);
  await hoursOn(inDays(0)).fill("2");
  await hoursOn(inDays(1)).fill("1.5");
  await hoursOn(dayOut).fill("0");
  await expect(setup.locator("[data-part=cram-hours-total]")).toHaveText(`9.5 hours before ${weekday(inDays(5))}, 4 study days`);
  // A quarter hour isn't allowed: Confirm waits for a half-hour step.
  await hoursOn(inDays(4)).fill("2.25");
  await expect(setup).toContainText("in half hours");
  await expect(setup.locator("[data-part=cram-confirm]")).toBeDisabled();
  await hoursOn(inDays(4)).fill("3");
  await expect(setup.locator("[data-part=cram-confirm]")).toBeEnabled();
  await setup.locator("[data-part=cram-worries]").fill("Sign extension");
  await setup.locator("[data-part=cram-confirm]").click();
  await expect(setup).toBeHidden();

  // The cramming view: 9.5 hours over 4 study days, today's 2 hours all on the one topic in scope (two of its three objectives: the second deck's is out); the days show their hours, today highlighted.
  const cram = page.locator("[data-part=cram-page]");
  await expect(cram).toHaveAttribute("data-cramming", "1");
  await expect(page.locator("h1")).toHaveText("Cramming for Midterm");
  // The budget is on the Your Progress tab; the page opens on Today.
  await cram.locator("[data-part=cram-tab-progress]").click();
  await expect(cram.locator("[data-part=cram-budget]")).toHaveText("9.5 of 9.5 h");
  await expect(cram.locator("[data-part=cram-budget-note]")).toHaveText("0m studied");
  await expect(cram.locator("[data-part=cram-spent]")).toHaveText("0m");
  await expect(cram.locator("[data-part=cram-spent-note]")).toHaveText("of 2h 00m · 2h 00m left");
  await expect(cram.locator("[data-part=cram-plan]")).toHaveText("0%");
  await expect(cram.locator("[data-part=cram-exam-day]")).toHaveText("In 5 days");
  await cram.locator("[data-part=cram-tab-today]").click();
  // The days and their hours are the schedule's columns (the page shows the hours once).
  const chips = cram.locator("[data-part=cram-schedule] [data-part=cram-day-col]");
  await expect(chips).toHaveCount(5);
  await expect(chips.first()).toHaveAttribute("data-today", "1");
  await expect(chips.first()).toHaveAttribute("data-hours", "2");
  await expect(cram.locator(`[data-part=cram-day-col][data-day="${dayOut}"]`)).toHaveAttribute("data-hours", "0");
  await expect(cram.locator(`[data-part=cram-day-col][data-day="${inDays(1)}"] [data-part=cram-day-col-hours]`)).toHaveText("1.5 h");
  // Weak spots on the page; the per-topic scope opens in a side panel.
  await expect(cram.locator("[data-part=cram-weak] [data-part=cram-weak-item]")).toHaveCount(1);
  await expect(cram.locator("[data-part=cram-topic]")).toHaveCount(0);
  await cram.locator("[data-part=cram-scope-open]").click();
  const rows = page.locator("[data-part=cram-scope] [data-part=cram-topic]");
  await expect(rows).toHaveCount(1);
  const row = rows.first();
  await expect(row).toHaveAttribute("data-topic", F.twosComplement);
  await expect(row).toContainText("Two's Complement");
  await expect(row.locator("[data-part=cram-topic-verified]")).toHaveText("0/2 verified");
  // Nothing answered since the cram started: a 10-minute sweep opens the day, so the topic has the other 110.
  await expect(row.locator("[data-part=cram-topic-minutes]")).toHaveText("110 min today");
  // The flagged objective is a weak spot under its topic.
  await expect(row.locator("[data-part=cram-weak-spot]")).toHaveCount(1);
  await expect(row.locator("[data-part=cram-weak-spot]")).toContainText("Sign-extend a number · Learning");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-part=cram-scope]")).toHaveCount(0);
  await expect(cram.locator("[data-part=cram-today] [data-part=cram-today-sweep]")).toHaveText("Quick sweep: one question per topic10 min");
  await expect(cram.locator("[data-part=cram-today] [data-part=cram-today-topic]")).toHaveText("then Two's Complement110 min");
  // The held-back exam is on the schedule: the last study day before the exam.
  await expect(cram.locator("[data-part=cram-mock]")).toContainText("Sit it timed on");
  await expect(cram.locator(`[data-part=cram-day-col][data-day="${inDays(4)}"] [data-part=cram-day-mock]`)).toBeVisible();
  await expect(cram.locator("[data-part=cram-vault] [data-part=cram-vault-item]")).toHaveText([PAST_EXAM]);
  await expect(cram.locator("[data-part=study-with-claude]")).toHaveAttribute("href", "/settings#connector");

  let state = await stored(page, student);
  let exam = state.exams.find((e) => e.id === examId)!;
  expect(exam.cramming).toBe(true);
  // The budget stores the days; the total and the days out derive from them.
  expect(exam.scope?.budget).toMatchObject({ hours: 9.5, daysOut: [dayOut], perDay: { [inDays(0)]: 2, [inDays(1)]: 1.5, [dayOut]: 0, [inDays(3)]: 3, [inDays(4)]: 3 } });
  const since = exam.scope?.budget?.since;
  expect(typeof since).toBe("string");
  expect(Math.abs(Date.now() - Date.parse(since!))).toBeLessThan(5 * 60_000);
  // The scope: the picked deck is stored; its objectives weigh 1 (no words, so no quote), the second deck's weighs 0 and says why.
  expect(exam.scope?.materialIds).toEqual([F.material]);
  expect(exam.scope?.objectives.map((o) => [o.objectiveId, o.weight, o.evidence]).sort()).toEqual(
    [
      [F.convert, 1, []],
      [F.signExtend, 1, []],
      [id.overflow, 0, [{ signal: "professor", strength: "strong", quote: NOT_IN_FILES }]],
    ].sort(),
  );

  // Edit scope reopens the setup prefilled (the pick, each day's hours); confirming keeps the start of the cram.
  await cram.locator("[data-part=cram-edit]").click();
  await expect(setup.locator(`[data-part=cram-material][data-id="${F.material}"]`)).toBeChecked();
  await expect(setup.locator(`[data-part=cram-material][data-id="${id.deck2}"]`)).not.toBeChecked();
  await expect(hoursOn(inDays(1))).toHaveValue("1.5");
  await expect(hoursOn(dayOut)).toHaveValue("0");
  await expect(hoursOn(inDays(4))).toHaveValue("3");
  await setup.locator("[data-part=cram-hours]").fill("3");
  await expect(hoursOn(dayOut)).toHaveValue("3");
  await expect(setup.locator("[data-part=cram-hours-total]")).toHaveText(`15 hours before ${weekday(inDays(5))}, 5 study days`);
  await setup.locator("[data-part=cram-confirm]").click();
  await cram.locator("[data-part=cram-tab-progress]").click();
  await expect(cram.locator("[data-part=cram-budget]")).toHaveText("15 of 15 h");
  state = await stored(page, student);
  exam = state.exams.find((e) => e.id === examId)!;
  expect(exam.scope?.budget).toEqual({ hours: 15, daysOut: [], since, perDay: Object.fromEntries([0, 1, 2, 3, 4].map((n) => [inDays(n), 3])) });

  // Stop cramming: the exam is no longer cramming, and the page shows the cram's results in its place.
  await cram.locator("[data-part=cram-stop]").click();
  await expect(page).toHaveURL(new RegExp(`/course/${SLUG}/cram\\?ended=${examId}&at=`));
  await expect(page.locator("[data-part=cram-results] [data-part=cram-results-report]")).toBeVisible();
  await expect(setup).toHaveCount(0);
  await expect.poll(async () => (await stored(page, student)).exams.find((e) => e.id === examId)!.cramming).toBe(false);
  // Reloaded, the results stay (the cram is over); the plan's own URL is back at setup.
  await page.reload();
  await expect(page.locator("[data-part=cram-results]")).toBeVisible();
  await page.goto(`/course/${SLUG}/cram`);
  await expect(setup).toBeVisible();
});

test("the schedule shows a column per day of the cram with its hours and topics, today highlighted, a past day marked met; a topic answered since the cram started is in progress", async ({ page, student }) => {
  // A three-day cram that started yesterday: an hour yesterday (studied in full), two hours today, half an hour tomorrow; the exam the day after.
  // Fixed times of yesterday (local), not "24 hours ago": in the hour after midnight that hour-long session would start the day before.
  const yesterday = inDays(-1);
  const since = new Date(`${yesterday}T00:00:00`).toISOString();
  const perDay = { [yesterday]: 1, [inDays(0)]: 2, [inDays(1)]: 0.5 };
  const miss: AnswerEvent = { kind: "answer", id: crypto.randomUUID(), at: new Date(Date.now() - 30 * 60_000).toISOString(), courseId: F.course, topicId: F.booleanAlgebra, objectiveId: F.simplify, questionId: F.ba1, tier: "retrieval", outcome: "incorrect", grader: "exact", source: "quiz", sessionId: "cram-1" };
  await seedState(student, {
    ...FIXTURE_STATE,
    results: [{ courseId: F.course, topicId: F.booleanAlgebra, mode: "topic", sessionId: "cram-0", correct: 1, total: 2, seconds: 3600, finishedAt: new Date(`${yesterday}T13:00:00`).toISOString() }],
    // Yesterday's session answered on Boolean Algebra: what yesterday's column shows.
    evidence: [{ ...miss, id: crypto.randomUUID(), at: new Date(`${yesterday}T12:30:00`).toISOString(), sessionId: "cram-0" }, miss],
  });
  const seeded = await admin()
    .from("exams")
    .insert({ id: crypto.randomUUID(), owner_id: student.id, course_id: F.course, title: "Quiz 3", date: inDays(2), topic_ids: [], cramming: true, scope: { objectives: [], sources: [], budget: { hours: 3.5, daysOut: [], since, perDay } } });
  if (seeded.error) throw new Error(`Couldn't seed the exam: ${seeded.error.message}`);

  await page.goto(`/course/${SLUG}/cram`);
  const cram = page.locator("[data-part=cram-page]");
  await expect(cram).toHaveAttribute("data-cramming", "1");
  await cram.locator("[data-part=cram-tab-progress]").click();
  await expect(cram.locator("[data-part=cram-budget-note]")).toHaveText("1h 00m studied");
  await expect(cram.locator("[data-part=cram-spent-note]")).toHaveText("of 2h 00m · 2h 00m left");
  await cram.locator("[data-part=cram-tab-today]").click();
  // Three columns, yesterday to tomorrow, each with its hours; today highlighted; yesterday past and met (60 minutes studied of the 60 asked).
  const cols = cram.locator("[data-part=cram-schedule] [data-part=cram-day-col]");
  await expect(cols).toHaveCount(3);
  await expect(cols.nth(0)).toHaveAttribute("data-day", yesterday);
  await expect(cols.nth(1)).toHaveAttribute("data-day", inDays(0));
  await expect(cols.nth(2)).toHaveAttribute("data-day", inDays(1));
  await expect(cols.nth(1)).toHaveAttribute("data-today", "1");
  await expect(cols.nth(0)).not.toHaveAttribute("data-today", "1");
  await expect(cols.nth(2)).not.toHaveAttribute("data-today", "1");
  await expect(cols.nth(0)).toHaveAttribute("data-past", "1");
  await expect(cols.nth(0)).toHaveAttribute("data-met", "1");
  // A past day shows what was studied, never "short".
  await expect(cols.nth(0).locator("[data-part=cram-day-col-mark]")).toHaveText("Studied 60 min");
  await expect(cols.nth(1).locator("[data-part=cram-day-col-mark]")).toHaveCount(0);
  await expect(cols.nth(0).locator("[data-part=cram-day-col-hours]")).toHaveText("1 h");
  await expect(cols.nth(1).locator("[data-part=cram-day-col-hours]")).toHaveText("2 h · today");
  await expect(cols.nth(2).locator("[data-part=cram-day-col-hours]")).toHaveText("0.5 h");
  // Today is a queue, the weak spot (Boolean Algebra, missed) first, filling today's 2 hours; yesterday shows what was studied: Boolean Algebra, its 60 minutes.
  const topicsOf = async (col: ReturnType<typeof cols.nth>) => col.locator("[data-part=cram-day-topic]").evaluateAll((els) => els.map((el) => [el.getAttribute("data-topic"), Number((el.textContent ?? "").match(/(\d+) min/)?.[1] ?? 0)] as const));
  const todayTopics = await topicsOf(cols.nth(1));
  expect(todayTopics[0][0]).toBe(F.booleanAlgebra);
  expect(todayTopics.reduce((sum, t) => sum + t[1], 0)).toBe(120);
  expect(await topicsOf(cols.nth(0))).toEqual([[F.booleanAlgebra, 60]]);
  await expect(cols.nth(0).locator("[data-part=cram-day-studied]")).toHaveCount(1);
  // The covered state: Boolean Algebra has an answer since the cram started, Two's Complement nothing yet.
  await cram.locator("[data-part=cram-scope-open]").click();
  const ba = page.locator(`[data-part=cram-scope] [data-part=cram-topic][data-topic="${F.booleanAlgebra}"]`);
  const tc = page.locator(`[data-part=cram-scope] [data-part=cram-topic][data-topic="${F.twosComplement}"]`);
  await expect(ba).toHaveAttribute("data-covered", "in-progress");
  await expect(ba.locator("[data-part=cram-topic-covered]")).toHaveText("In progress");
  await expect(tc).toHaveAttribute("data-covered", "untouched");
  await expect(tc.locator("[data-part=cram-topic-covered]")).toHaveText("Not started");
  await expect(cols.nth(1).locator(`[data-part=cram-day-topic][data-topic="${F.booleanAlgebra}"]`)).toHaveAttribute("data-covered", "in-progress");
});

test("Stop cramming's results cover only the cram: time against the hours planned so far, % ready from the start, what moved per topic", async ({ page, student }) => {
  // A cram that started yesterday (an hour yesterday, two today); a right answer since then, and a session before it that doesn't count.
  const since = new Date(Date.now() - 86_400_000 - 60_000).toISOString();
  const perDay = { [inDays(-1)]: 1, [inDays(0)]: 2, [inDays(1)]: 1 };
  const right: AnswerEvent = { kind: "answer", id: crypto.randomUUID(), at: new Date(Date.now() - 20 * 60_000).toISOString(), courseId: F.course, topicId: F.booleanAlgebra, objectiveId: F.simplify, questionId: F.ba1, tier: "retrieval", outcome: "correct", grader: "exact", source: "quiz", sessionId: "cram-1" };
  await seedState(student, {
    ...FIXTURE_STATE,
    results: [{ courseId: F.course, topicId: F.booleanAlgebra, mode: "topic", sessionId: "before", correct: 1, total: 1, seconds: 3600, finishedAt: daysAgo(3) }],
    evidence: [right],
  });
  const examId = crypto.randomUUID();
  const seeded = await admin()
    .from("exams")
    .insert({ id: examId, owner_id: student.id, course_id: F.course, title: "Quiz 3", date: inDays(2), topic_ids: [], cramming: true, scope: { objectives: [], sources: [], budget: { hours: 4, daysOut: [], since, perDay } } });
  if (seeded.error) throw new Error(`Couldn't seed the exam: ${seeded.error.message}`);

  await page.goto(`/course/${SLUG}`);
  await page.locator("[data-part=cram-banner] [data-part=cram-stop]").click();
  const report = page.locator("[data-part=cram-results-report]");
  await expect(report).toBeVisible();
  // Planned through today: yesterday's hour and today's two; the session three days ago isn't in it.
  await expect(report.locator("[data-part=cram-results-time-tile]")).toContainText("of 3h 00m planned");
  await expect(report.locator("[data-part=cram-results-time-tile]")).not.toContainText("1h 00m");
  // One objective verified during the cram: ready from 0%, Boolean Algebra moved by one, Two's Complement not.
  await expect(report.locator("[data-part=cram-results-ready-tile]")).toContainText("from 0%");
  await expect(report.locator("[data-part=cram-results-verified-tile]")).toContainText("+1");
  await expect(report.locator(`[data-part=cram-results-topic][data-topic="${F.booleanAlgebra}"]`)).toHaveAttribute("data-delta", "1");
  await expect(report.locator(`[data-part=cram-results-topic][data-topic="${F.twosComplement}"]`)).toHaveAttribute("data-delta", "0");
  await expect(report.locator("[data-part=progress-sources]")).toContainText("Since the cram started");
});

test.describe("the day's welcome", () => {
  test.use({ cramWelcome: true });

  test("the first visit of a cram day opens on the welcome: today's focus, then the schedule; See the full plan opens the tabs, and the next visit that day goes straight to them", async ({ page, student }) => {
    // A cram that started yesterday: today is day 2 of 3, so it's "Welcome back".
    const since = new Date(Date.now() - 86_400_000 - 60_000).toISOString();
    const perDay = { [inDays(-1)]: 1, [inDays(0)]: 2, [inDays(1)]: 1 };
    await seedState(student, FIXTURE_STATE);
    const seeded = await admin()
      .from("exams")
      .insert({ id: crypto.randomUUID(), owner_id: student.id, course_id: F.course, title: "Quiz 3", date: inDays(2), topic_ids: [], cramming: true, scope: { objectives: [], sources: [], budget: { hours: 4, daysOut: [], since, perDay } } });
    if (seeded.error) throw new Error(`Couldn't seed the exam: ${seeded.error.message}`);

    await page.goto(`/course/${SLUG}/cram`);
    const welcome = page.locator("[data-part=cram-welcome]");
    await expect(welcome).toBeVisible();
    await expect(welcome).not.toHaveAttribute("data-first", "1");
    await expect(welcome).toContainText("Day 2 of 3");
    await expect(welcome).toContainText("Welcome back");
    await expect(welcome.locator("[data-part=cram-welcome-line]")).not.toBeEmpty();
    await expect(welcome.locator("[data-part=cram-today]")).toContainText("Today's focus");
    await expect(welcome.locator("[data-part=cram-schedule] [data-part=cram-day-col]")).toHaveCount(3);
    await expect(page.locator("[data-part=cram-tab-today]")).toHaveCount(0);
    // Cram with Claude, track it here; no connector yet, so Connect Claude.
    await expect(welcome.locator("[data-part=cram-welcome-claude]")).toContainText("Cram with your AI, track it here");
    await expect(welcome.locator("[data-part=cram-welcome-connect]")).toHaveAttribute("href", "/settings#connector");
    // Start study timer beside the welcome: it runs for this course.
    await welcome.locator("[data-part=cram-welcome-timer]").click();
    await expect(welcome.locator("[data-part=cram-welcome-timer]")).toHaveAttribute("data-running", "1");
    await expect.poll(async () => (await admin().from("study_timers").select("course_id").eq("owner_id", student.id)).data?.map((r) => r.course_id)).toEqual([F.course]);

    await welcome.locator("[data-part=cram-welcome-go]").click();
    await expect(welcome).toHaveCount(0);
    await expect(page.locator("[data-part=cram-tab-today]")).toHaveAttribute("aria-selected", "true");

    // Seen today: the next visit goes straight to the tabs.
    await page.reload();
    await expect(page.locator("[data-part=cram-tab-today]")).toBeVisible();
    await expect(welcome).toHaveCount(0);
  });
});
