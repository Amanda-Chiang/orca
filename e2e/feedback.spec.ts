import type { AnswerEvent } from "../src/lib/mastery/types";
import { admin, expect, test, FIXTURE_STATE, fixtureFlags, seedState } from "./fixture";

/** Thumbs up / down on questions: saved per student, and a thumbs down before answering skips the question. */
const SLUG = FIXTURE_STATE.courses[0].slug;
const bank = Object.values(FIXTURE_STATE.questionBank[FIXTURE_STATE.courses[0].id]).flat();
const answers = new Map(bank.map((q) => [q.prompt, q.exact![0]]));

test.beforeEach(async ({ student, page }) => {
  // Weak points first: the quick review asks only flagged objectives.
  await seedState(student, { ...FIXTURE_STATE, evidence: fixtureFlags() });
  await page.route("**/api/llm/status", (route) => route.fulfill({ json: { serverModel: null } }));
});

test("corner feedback opens the existing form, saves a note, and can be opened again", async ({ page, student }) => {
  await page.goto(`/course/${SLUG}`);
  const button = page.getByRole("button", { name: "Leave feedback", exact: true });
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Leave feedback for Orca", exact: true });
  await expect(dialog.getByRole("textbox", { name: "Feedback note" })).toBeFocused();
  await dialog.getByRole("textbox", { name: "Feedback note" }).fill("I'd like a clearer course overview.");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(dialog.locator("[data-part=feedback-thanks]")).toBeVisible();
  await expect.poll(async () => (await admin().from("app_feedback").select("spot, note, page").eq("owner_id", student.id)).data).toEqual([
    { spot: "settings", note: "I'd like a clearer course overview.", page: `/course/${SLUG}` },
  ]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
  await button.click();
  await expect(dialog.getByRole("textbox", { name: "Feedback note" })).toHaveValue("");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("a thumbs down before answering opens the popup (reason and note), skips the question without recording an answer, and is saved", async ({ page, student }) => {
  await page.goto(`/session/${SLUG}?kind=quick`);
  await expect(page.getByPlaceholder("Type your answer")).toBeEnabled();
  const first = (await page.locator("h1").first().textContent())!.trim();
  await page.getByRole("button", { name: "Flag as a bad question" }).click();
  const dialog = page.locator("[data-part=flag-dialog]");
  await dialog.getByRole("button", { name: "Unclear" }).click();
  await dialog.getByPlaceholder(/The key says/).fill("It never says how many bits to use.");
  await dialog.getByRole("button", { name: "Save and skip" }).click();
  await expect(page.locator("h1").first()).not.toHaveText(first);
  await expect.poll(async () => (await student.db.from("question_feedback").select("question_id, rating, reason, note")).data).toEqual([
    { question_id: bank.find((q) => q.prompt === first)!.id, rating: "down", reason: "unclear", note: "It never says how many bits to use." },
  ]);
  const { data: evidence } = await student.db.from("evidence_events").select("question_id").eq("kind", "answer");
  expect((evidence ?? []).map((e) => e.question_id)).not.toContain(bank.find((q) => q.prompt === first)!.id);
});

test("after answering, a thumbs up is saved; tapping it again clears it", async ({ page, student }) => {
  await page.goto(`/session/${SLUG}?kind=quick`);
  await expect(page.getByPlaceholder("Type your answer")).toBeEnabled();
  const prompt = (await page.locator("h1").first().textContent())!.trim();
  await page.getByPlaceholder("Type your answer").fill(answers.get(prompt)!);
  await page.getByRole("button", { name: "Check" }).click();
  await page.getByRole("button", { name: "Good question" }).click();
  await expect.poll(async () => (await student.db.from("question_feedback").select("rating")).data).toEqual([{ rating: "up" }]);
  await page.getByRole("button", { name: "Good question" }).click();
  await expect.poll(async () => (await student.db.from("question_feedback").select("rating")).data).toEqual([]);
  const { data: evidence } = await student.db.from("evidence_events").select("kind").eq("kind", "answer");
  expect((evidence as Array<Pick<AnswerEvent, "kind">>).length).toBe(1);
});

test("Don't know counts as a wrong answer, recorded as the student's own, and shows the solution", async ({ page, student }) => {
  await page.goto(`/session/${SLUG}?kind=quick`);
  await expect(page.getByPlaceholder("Type your answer")).toBeEnabled();
  await page.locator("[data-part=dont-know]").click();
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
  await expect.poll(async () => (await student.db.from("evidence_events").select("outcome, grader").eq("kind", "answer")).data).toEqual([{ outcome: "incorrect", grader: "self" }]);
});

test("Not relevant for the whole objective removes it from the course (restorable) and skips its other questions in the session", async ({ page, student }) => {
  await page.goto(`/session/${SLUG}?kind=quick`);
  await expect(page.getByPlaceholder("Type your answer")).toBeEnabled();
  const first = (await page.locator("h1").first().textContent())!.trim();
  const question = bank.find((q) => q.prompt === first)!;
  await page.getByRole("button", { name: "Flag as a bad question" }).click();
  const dialog = page.locator("[data-part=flag-dialog]");
  await dialog.getByRole("button", { name: "Not relevant" }).click();
  // Just this question is the default; the choice names the objective.
  await expect(dialog.locator("[data-part=scope-question]")).toBeChecked();
  await dialog.locator("[data-part=scope-objective]").check();
  await dialog.getByRole("button", { name: "Save and skip" }).click();
  await expect.poll(async () => (await student.db.from("question_feedback").select("question_id, rating, reason")).data).toEqual([{ question_id: question.id, rating: "down", reason: "not-relevant" }]);
  await expect.poll(async () => (await student.db.from("objectives").select("review").eq("id", question.objectiveId)).data).toEqual([{ review: "archived" }]);
  // Whatever comes next (if anything) is on another objective.
  const next = page.locator("h1").first();
  await expect(next).not.toHaveText(first);
  const shown = (await next.textContent())!.trim();
  const after = bank.find((q) => q.prompt === shown);
  if (after) expect(after.objectiveId).not.toBe(question.objectiveId);
});
