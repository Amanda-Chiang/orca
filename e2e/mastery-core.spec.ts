import type { Page } from "@playwright/test";
import type { QuizQuestion } from "../src/lib/data";
import type { AnswerEvent } from "../src/lib/mastery/types";
import { type Student, expect, test, F, FIXTURE_STATE, daysAgo, ids, pastMiss, seedFixtureCourse, seedState, stored, struggled } from "./fixture";

const SLUG = FIXTURE_STATE.courses[0].slug;

/** The evidence the app saved (through POST /api/evidence), read back from the database. */
async function storedEvidence(page: Page, student: Student) {
  return (await stored(page, student)).evidence as AnswerEvent[];
}

async function answerShort(page: Page, text: string) {
  await page.getByPlaceholder("Type your answer").fill(text);
  await page.getByRole("button", { name: "Check" }).click();
}

/** The empty states and the first course are one flow in first-day.spec.ts; the onboarding screen isn't on it. */
test("onboarding shows all four island looks", async ({ page }) => {
  await page.goto("/welcome");
  for (const level of ["thriving", "growing", "sprouting", "uncharted"]) {
    await expect(page.locator(`[data-level="${level}"]`).first()).toBeVisible();
  }
});

test.describe("a course with uploaded questions", () => {
  test.beforeEach(async ({ student }) => seedFixtureCourse(student));

  test("the warm-up asks one question per objective; a miss makes a weak point and the warm-up is over", async ({ page, student }) => {
    await page.goto("/course/logic-e2e");
    await page.locator("[data-part=warmup-start]").click();
    await expect(page).toHaveURL(/\/session\/logic-e2e\?kind=quick&warmup=1$/);
    await expect(page.getByText("1 / 3")).toBeVisible();
    // Each miss brings back another question on its objective where there is one (Simplify and
    // Convert have more; Sign-extend has one), so the run grows to five.
    for (let i = 0; i < 5; i++) {
      await answerShort(page, "nope");
      await expect(page.getByText("Not quite.", { exact: true })).toBeVisible();
      await pastMiss(page);
      await page.getByRole("button", { name: i === 4 ? "Finish" : "Continue" }).click();
    }
    await expect(page.locator("[data-part=quiz-end-summary]")).toBeVisible();
    await page.locator("[data-part=session-feedback]").getByRole("button", { name: "Leave feedback" }).click();
    const feedback = page.getByRole("dialog", { name: "Leave feedback for Orca", exact: true });
    await expect(feedback.locator('[data-spot="session-end"]')).toBeVisible();
    await expect(feedback.getByRole("heading", { name: "Leave feedback for Orca" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(feedback).toBeHidden();
    const evidence = await storedEvidence(page, student);
    expect(evidence.map((e) => [e.outcome, e.source])).toEqual(Array.from({ length: 5 }, () => ["incorrect", "quick-review"]));
    expect(new Set(evidence.map((e) => e.objectiveId)).size).toBe(3);
    // Every objective is a weak point now: the trail shows both topics, and the warm-up isn't offered again.
    await page.goto("/course/logic-e2e");
    await expect(page.locator("[data-visual]")).toHaveCount(2);
    await expect(page.locator("[data-part=warmup-start]")).toHaveCount(0);
    await expect(page.locator('[data-todo="warmup"]')).toHaveCount(0);
  });

  test("answering quiz questions records evidence, and a miss makes a weak point that moves the trail, island and streak", async ({ page, student }) => {
    await page.goto(`/quiz/logic-e2e/${F.booleanAlgebra}`);
    await answerShort(page, "nope");
    await expect(page.getByText("Not quite.", { exact: true })).toBeVisible();
    await pastMiss(page);
    await page.getByRole("button", { name: "Continue" }).click();
    // Back shows the answered question again, read-only: the answer and its solution, then back to this one.
    await page.locator("[data-part=quiz-back]").click();
    await expect(page.locator("[data-part=past-response]")).toContainText("nope");
    await expect(page.locator("[data-part=past-question] [data-part=feedback]")).toBeVisible();
    await expect(page.getByPlaceholder("Type your answer")).toHaveCount(0);
    await page.locator("[data-part=quiz-back-return]").click();
    await expect(page.getByText(/^2 \/ \d+$/)).toBeVisible();
    await answerShort(page, "a + c");
    await expect(page.getByText("Correct.")).toBeVisible();

    const evidence = await storedEvidence(page, student);
    expect(evidence.map((e) => [e.questionId, e.objectiveId, e.outcome, e.grader])).toEqual([
      [F.ba1, F.simplify, "incorrect", "exact"],
      [F.ba2, F.simplify, "correct", "exact"],
    ]);
    expect(new Set(evidence.map((e) => e.sessionId)).size, "one session per quiz visit").toBe(1);

    await page.goto("/");
    await expect(page.getByText("1 day streak")).toBeVisible();
    await expect(page.locator("[data-level]")).toHaveAttribute("data-level", "sprouting");

    await page.goto("/course/logic-e2e");
    const current = page.locator('[data-visual="current"]');
    await expect(current).toContainText("Boolean Algebra");
    await expect(current).toContainText("0 of 1 mastered");
  });

  test("misses on two topics show weak points on both trail nodes", async ({ page, student }) => {
    await page.goto(`/quiz/logic-e2e/${F.booleanAlgebra}`);
    await answerShort(page, "nope");
    await expect(page.getByText("Not quite.", { exact: true })).toBeVisible();
    await page.goto(`/quiz/logic-e2e/${F.twosComplement}`);
    await answerShort(page, "nope");
    await expect(page.getByText("Not quite.", { exact: true })).toBeVisible();

    const evidence = await storedEvidence(page, student);
    expect(evidence.map((e) => e.objectiveId)).toEqual([F.simplify, F.convert]);
    expect(new Set(evidence.map((e) => e.sessionId)).size, "each quiz visit is its own session").toBe(2);

    await page.goto("/course/logic-e2e");
    // Both topics have weak spots now, so both are on the trail without Show all.
    await expect(page.locator("[data-visual]")).toHaveCount(2);
    for (const name of ["Boolean Algebra", "Two's Complement"]) {
      const label = page.locator('[data-part="label"]').filter({ hasText: name });
      await expect(label).toContainText(/\d+ of \d+ mastered/);
    }
  });
});

/**
 * A miss on a choice question answers the student's own pick (optionNotes, owner 2026-11-29): the
 * solution leads with the note for each wrong option they submitted, first try first, whatever order
 * the options were shuffled into. A second-try tap left behind by "Show solution" was never checked
 * and gets no note.
 */
test.describe("notes on wrong options", () => {
  const id = ids("mc");
  const notes = { "0101": "0101 is +5: the sign still needs flipping.", "0110": "0110 is +6: inverting alone is one's complement, so add one.", "1111": "1111 is −1: invert 0101, then add one." };
  const mc: QuizQuestion = {
    id: id.mc, kind: "Multiple choice", tier: "retrieval", topic: "Two's Complement", prompt: "Which 4-bit pattern is −5?",
    options: ["0101", "1011", "0110", "1111"], answer: 1, optionNotes: [notes["0101"], "", notes["0110"], notes["1111"]],
    explanation: "Two's complement negates by inverting every bit and adding one: 0101 → 1010 → 1011.", anchor: { locator: "slide 7", excerpt: "fixture" }, objectiveId: F.convert,
  };
  const bank = FIXTURE_STATE.questionBank[F.course];
  // The flagged objective's only question is the choice one, so the quick review asks it.
  test.beforeEach(({ student }) => seedState(student, { ...FIXTURE_STATE, evidence: [struggled(F.course, F.twosComplement, F.convert, daysAgo(1))], questionBank: { [F.course]: { ...bank, [F.twosComplement]: [...bank[F.twosComplement].filter((q) => q.objectiveId !== F.convert), mc] } } }));
  const option = (page: Page, text: string) => page.locator("button", { hasText: text });

  test("two wrong tries: both notes, first try first", async ({ page }) => {
    await page.goto(`/session/${SLUG}?kind=quick`);
    await option(page, "0110").click();
    await page.getByRole("button", { name: "Check" }).click();
    await option(page, "1111").click();
    await page.locator("[data-part=retry-check]").click();
    await page.locator("[data-part=spot-skip]").click();
    const pickNotes = page.locator("[data-part=feedback-pick-note]");
    await expect(pickNotes).toHaveCount(2);
    await expect(pickNotes.nth(0)).toContainText("0110");
    await expect(pickNotes.nth(0)).toContainText(notes["0110"]);
    await expect(pickNotes.nth(1)).toContainText(notes["1111"]);
  });

  test("a second-try tap left unchecked by Show solution gets no note", async ({ page }) => {
    await page.goto(`/session/${SLUG}?kind=quick`);
    await option(page, "0101").click();
    await page.getByRole("button", { name: "Check" }).click();
    await option(page, "1111").click();
    await pastMiss(page);
    const pickNotes = page.locator("[data-part=feedback-pick-note]");
    await expect(pickNotes).toHaveCount(1);
    await expect(pickNotes).toContainText(notes["0101"]);
  });

  // The 0% → 0% flash (owner, 2026-11-30): the browser folds the answer onto its snapshot, so the card
  // moves before the server replies, and the server's reply (which wins) says the same.
  test("a right answer moves the percent before the server replies, and the reply agrees", async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/evidence", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/session/${SLUG}?kind=quick`);
    await option(page, "1011").click();
    await page.getByRole("button", { name: "Check" }).click();
    const line = page.getByText(/^\d+% → \d+% mastered/);
    await expect(line).toHaveText(/^0% → [1-9]\d*% mastered/);
    const guessed = (await line.textContent())!.match(/→ (\d+)%/)![1];
    release();
    await expect(page.locator("html")).toHaveAttribute("data-saving", "0");
    await expect(line).toContainText(`→ ${guessed}% mastered`);
  });

  // The guess is never kept: when the save fails, the reload after it takes the guess away again.
  test("a right answer that couldn't be saved: the guess goes with the reload", async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/evidence", async (route) => {
      await held;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "test: refused" }) });
    });
    await page.goto(`/session/${SLUG}?kind=quick`);
    await option(page, "1011").click();
    await page.getByRole("button", { name: "Check" }).click();
    const line = page.getByText(/^\d+% → \d+% mastered/);
    await expect(line).toHaveText(/^0% → [1-9]\d*% mastered/);
    release();
    await expect(page.getByText(/Couldn't save/)).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-saving", "0");
    await expect(line).toHaveText(/^0% → 0% mastered/);
  });
});

/**
 * Hints (owner, 2026-12-01): a question with hints offers them one at a time before answering, and an
 * answer given after one is saved as helped (help "hint", half credit). A question without hints has
 * no Hint button.
 */
test.describe("hints", () => {
  const id = ids("hinted");
  const hints = ["Two's complement: invert every bit, then add one.", "Invert 0101 first."];
  const mc: QuizQuestion = {
    id: id.hinted, kind: "Multiple choice", tier: "retrieval", topic: "Two's Complement", prompt: "Which 4-bit pattern is −5?",
    options: ["0101", "1011", "0110", "1111"], answer: 1, hints,
    explanation: "Invert 0101 to 1010, then add one: 1011.", anchor: { locator: "slide 7", excerpt: "fixture" }, objectiveId: F.convert,
  };
  const bank = FIXTURE_STATE.questionBank[F.course];
  const seed = (student: Student, q: QuizQuestion) =>
    seedState(student, { ...FIXTURE_STATE, evidence: [struggled(F.course, F.twosComplement, F.convert, daysAgo(1))], questionBank: { [F.course]: { ...bank, [F.twosComplement]: [...bank[F.twosComplement].filter((x) => x.objectiveId !== F.convert), q] } } });

  test("open one at a time; the answer after them is saved as helped", async ({ page, student }) => {
    await seed(student, mc);
    await page.goto(`/session/${SLUG}?kind=quick`);
    const texts = page.locator("[data-part=hint-text]");
    await expect(texts).toHaveCount(0);
    await page.locator("[data-part=hint]").click();
    await expect(texts).toHaveCount(1);
    await expect(texts.nth(0)).toContainText(hints[0]);
    await page.locator("[data-part=hint]").click();
    await expect(texts).toHaveCount(2);
    await expect(page.locator("[data-part=hint]")).toHaveCount(0);
    await page.locator("button", { hasText: "1011" }).click();
    await page.getByRole("button", { name: "Check" }).click();
    const state = await stored(page, student);
    const answer = state.evidence.find((e) => e.kind === "answer" && e.questionId === id.hinted);
    expect(answer && "help" in answer ? answer.help : undefined).toBe("hint");
  });

  test("a question without hints has no Hint button", async ({ page, student }) => {
    await seed(student, { ...mc, hints: undefined });
    await page.goto(`/session/${SLUG}?kind=quick`);
    await expect(page.locator("[data-part=question-prompt]")).toBeVisible();
    await expect(page.locator("[data-part=hint]")).toHaveCount(0);
  });
});
