import { type Page } from "@playwright/test";
import type { QuizQuestion } from "../src/lib/data";
import { fakeCalls, fakeModel } from "./fake-model";
import { expect, test, F, FIXTURE_STATE, fixtureMaterial, ids, seedPages, seedState, stored } from "./fixture";

/** YYYY-MM-DD `days` from today in the student's timezone (the fixture gives the student this machine's zone), as Orca counts days. */
const localDay = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA");

/**
 * The Claude connector, end to end: the link minted in Settings, then the MCP route as Claude
 * calls it (one JSON-RPC message per POST) against the fixture course, and the evidence it leaves.
 */

let nextId = 1;
async function rpc(page: Page, url: string, method: string, params?: unknown) {
  const res = await page.request.post(url, { data: { jsonrpc: "2.0", id: nextId++, method, ...(params === undefined ? {} : { params }) } });
  return { status: res.status(), body: (await res.json().catch(() => null)) as { result?: { content?: Array<{ text: string }>; isError?: boolean; tools?: Array<{ name: string; description: string }>; protocolVersion?: string }; error?: { message: string } } | null };
}
const toolText = (r: Awaited<ReturnType<typeof rpc>>) => JSON.parse(r.body!.result!.content![0].text) as Record<string, unknown>;
const send = (page: Page, url: string, name: string, args: unknown) => rpc(page, url, "tools/call", { name, arguments: args });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** One chat per link, as Claude keeps one: started by course_state, set to the call's course, its id on every call. */
const chats = new Map<string, { id: string; courseId: string | null }>();
/** A tool call in the link's chat; `raw` sends the arguments as given (for the chat refusals themselves). */
async function call(page: Page, url: string, name: string, args: Record<string, unknown>, opts: { raw?: boolean } = {}) {
  if (opts.raw) return send(page, url, name, args);
  let chat = chats.get(url);
  if (!chat) {
    const opened = toolText(await send(page, url, "course_state", {})).chat as { id: string; courseId: string | null };
    chat = { id: opened.id, courseId: opened.courseId };
    chats.set(url, chat);
  }
  const courseId = typeof args.courseId === "string" && UUID.test(args.courseId) ? args.courseId.toLowerCase() : null;
  if (courseId && name !== "set_chat_course" && courseId !== chat.courseId) {
    const set = await send(page, url, "set_chat_course", { chatId: chat.id, courseId });
    if (!set.body?.result?.isError) chat.courseId = toolText(set).courseId as string | null;
  }
  return send(page, url, name, { ...args, chatId: chat.id });
}

/** Make a named link from Settings → AI connector and read its URL, shown once in the pop-up. */
async function makeLink(page: Page, name: string): Promise<string> {
  const card = page.locator('[data-part="claude-connector"]');
  const toggle = card.getByRole("button", { name: /AI chat connector/ });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await card.locator('[data-part="connector-create"]').click();
  await page.locator('[data-part="connector-name"]').fill(name);
  await page.locator('[data-part="connector-name-create"]').click();
  const url = (await page.locator('[data-part="connector-url"]').textContent())!.trim();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-part="connector-new-link"]')).toHaveCount(0);
  return url;
}

test("Settings mints the connector link once; Claude can read the course, ask a question and have Orca grade it; Disconnect revokes it", async ({ page, student }) => {
  // The fixture's exact-answer questions, plus a choice question and a prose one, so every grader is exercised.
  const id = ids("mc", "prose", "noq");
  const mc: QuizQuestion = { id: id.mc, kind: "Multiple choice", tier: "retrieval", topic: "Two's Complement", prompt: "Which 4-bit pattern is −5?", options: ["0101", "1011", "0110", "1111"], answer: 1, explanation: "Invert 0101 and add one.", anchor: { locator: "slide 7", excerpt: "fixture" }, objectiveId: F.convert };
  const prose: QuizQuestion = { id: id.prose, kind: "Short answer", tier: "mechanism", topic: "Two's Complement", prompt: "Why does sign extension copy the top bit?", options: [], answer: -1, rubric: { requiredIdeas: ["The top bit is the sign"], acceptableAlternatives: [], knownMisconceptions: [] }, explanation: "The weight of the new bits cancels.", anchor: { locator: "slide 9", excerpt: "fixture" }, objectiveId: F.signExtend };
  const bank = FIXTURE_STATE.questionBank[F.course];
  // Plus an objective with no questions yet, for next_questions to write for.
  const noq = { ...FIXTURE_STATE.objectives[F.course][F.simplify], id: id.noq, name: "Factor an expression" };
  await seedState(student, { ...FIXTURE_STATE, objectives: { [F.course]: { ...FIXTURE_STATE.objectives[F.course], [id.noq]: noq } }, questionBank: { [F.course]: { ...bank, [F.twosComplement]: [...bank[F.twosComplement], mc, prose] } } });
  await page.goto("/settings?section=connections");
  const card = page.locator('[data-part="claude-connector"]');
  const toggle = card.getByRole("button", { name: /AI chat connector/ });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await expect(card.locator('[data-part="connector-status"]')).toHaveText("0 active links");
  // The name field stops at 40 characters: typing on does nothing.
  await card.locator('[data-part="connector-create"]').click();
  await page.locator('[data-part="connector-name"]').pressSequentially("x".repeat(45));
  await expect(page.locator('[data-part="connector-name"]')).toHaveValue("x".repeat(40));
  await page.keyboard.press("Escape");
  // One link per app: the list shows their names, never a URL.
  const url = await makeLink(page, "Claude");
  expect(url).toMatch(/\/api\/mcp\/[A-Za-z0-9_-]{40,}$/);
  const other = await makeLink(page, "ChatGPT");
  await expect(card.locator('[data-part="connector-status"]')).toHaveText("2 active links");
  await expect(card.locator('[data-part="connector-link-name"]')).toHaveText(["ChatGPT", "Claude"]);
  await expect(card).not.toContainText("/api/mcp/");
  // A second link with a name already in use is refused in the pop-up.
  await card.locator('[data-part="connector-create"]').click();
  await page.locator('[data-part="connector-name"]').fill("claude");
  await page.locator('[data-part="connector-name-create"]').click();
  await expect(page.locator('[data-part="connector-new-link"] [role="alert"]')).toHaveText("You already have a link called that.");
  await page.keyboard.press("Escape");
  // Rename one in place.
  // Pinned by id: while it's being renamed the name is in a field, not the row's text.
  const chatgptId = await card.locator('[data-part="connector-link"]').filter({ hasText: "ChatGPT" }).getAttribute("data-id");
  const chatgptRow = card.locator(`[data-part="connector-link"][data-id="${chatgptId}"]`);
  await chatgptRow.locator('[data-part="connector-rename"]').click();
  await expect(chatgptRow.locator('[data-part="connector-rename-field"]')).toHaveAttribute("maxlength", "40");
  await chatgptRow.locator('[data-part="connector-rename-field"]').fill("ChatGPT work");
  await chatgptRow.locator('[data-part="connector-rename-save"]').click();
  await expect(card.locator('[data-part="connector-link-name"]')).toHaveText(["ChatGPT work", "Claude"]);

  // The handshake, as Claude's client does it.
  const init = await rpc(page, url, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude", version: "1" } });
  expect(init.status).toBe(200);
  expect(init.body!.result!.protocolVersion).toBe("2025-06-18");
  const note = await page.request.post(url, { data: { jsonrpc: "2.0", method: "notifications/initialized" } });
  expect(note.status()).toBe(202);
  const tools = await rpc(page, url, "tools/list");
  expect(tools.body!.result!.tools!.map((t) => t.name)).toEqual(["orca_help", "course_state", "next_questions", "set_exam", "set_course", "set_preferences", "send_feedback", "set_chat_course", "chat_recap", "questions_for", "check_answer", "record_assessment", "record_answer", "flag_check", "add_weak_spots", "calendar", "edit_topics", "edit_objectives", "add_topics", "study_timer", "material_for", "vault_material", "add_questions", "add_material", "log_problem", "log_session", "log_evidence"]);
  // course_state names the student's courses, so Claude finds Orca for a pasted problem without the server's instructions.
  expect(tools.body!.result!.tools!.find((t) => t.name === "course_state")!.description).toContain('courses in Orca: "Logic Fixture"');

  // The courses, then one course: every objective unseen (not flagged), each with its questions counted; weak points first, so none is due.
  const courses = toolText(await call(page, url, "course_state", {}));
  expect(courses.courses).toEqual([{ id: F.course, name: "Logic Fixture" }]);
  const state = toolText(await call(page, url, "course_state", { courseId: F.course })) as { topics: Array<{ name: string; objectives: number; askable: number }>; objectives: Array<{ id: string; status: string; questions: number }>; dueNow: string[]; exams: unknown[]; budget: { ok: boolean; resetsAt: string }; writing: unknown[]; examFocus: string[] };
  expect(state.topics.map((t) => [t.name, t.objectives, t.askable])).toEqual([["Boolean Algebra", 2, 1], ["Two's Complement", 2, 2]]);
  expect(state.objectives.map((o) => [o.id, o.status, o.questions]).sort()).toEqual(
    [
      [F.simplify, "unseen", 2],
      [F.convert, "unseen", 4],
      [F.signExtend, "unseen", 2],
      [id.noq, "unseen", 0],
    ].sort(),
  );
  expect(state.dueNow).toEqual([]);
  expect(state.exams).toEqual([]);
  expect(state.budget.ok).toBe(true);
  expect(Date.parse(state.budget.resetsAt)).toBeGreaterThan(Date.now());
  expect([state.writing, state.examFocus]).toEqual([[], []]);
  // A summary leaves the objective lines out; the session needs nothing else between answers.
  const summary = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" }));
  expect(summary).not.toHaveProperty("objectives");
  // next_questions picks for an objective (unseen questions first) and writes for one that has none.
  const next = toolText(await call(page, url, "next_questions", { courseId: F.course, objectiveIds: [F.convert], count: 2 })) as { questions: Array<{ id: string }> };
  expect(next.questions.map((q) => q.id)).toEqual([F.tc1, F.tc2]);
  const writing = toolText(await call(page, url, "next_questions", { courseId: F.course, objectiveIds: [id.noq] })) as { questions: unknown[]; pending?: { objectiveIds: string[]; state: string; retryAfterSeconds: number; reason: string } };
  expect(writing.questions).toEqual([]);
  expect(writing.pending?.objectiveIds).toEqual([id.noq]);
  expect(["started", "queued", "busy"]).toContain(writing.pending?.state);
  expect(writing.pending?.retryAfterSeconds).toBeGreaterThan(0);

  // An exam with its scope; then a question for one objective, without its key.
  // Well outside the exam week, whatever the day the suite runs: inside it the course is in a cram and prose isn't graded by Orca.
  const midterm = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  const exam = toolText(await call(page, url, "set_exam", { courseId: F.course, title: "Midterm", date: midterm, topicIds: [F.booleanAlgebra] })) as { id: string; title: string; topicIds: string[] };
  expect(exam.title).toBe("Midterm");
  expect(exam.topicIds).toEqual([F.booleanAlgebra]);
  const questions = toolText(await call(page, url, "questions_for", { courseId: F.course, objectiveIds: [F.simplify], limit: 1 })) as { questions: Array<Record<string, unknown>> };
  expect(questions.questions).toHaveLength(1);
  expect(questions.questions[0]).toMatchObject({ id: F.ba1, objectiveId: F.simplify, prompt: "Simplify x + xy." });
  for (const k of ["answer", "exact", "rubric", "explanation"]) expect(questions.questions[0]).not.toHaveProperty(k);

  // Orca grades (owner, 2026-11-08). An exact answer, right: full credit, and the key comes back; answered right unflagged, the objective is verified.
  const right = toolText(await call(page, url, "check_answer", { courseId: F.course, questionId: F.ba1, response: "it's x" }));
  expect(right).toMatchObject({ recorded: true, outcome: "correct", grader: "exact", answer: "x", exact: ["x"], explanation: "Fixture question.", objectiveId: F.simplify, status: "verified" });
  // A wrong exact answer makes the objective a weak point.
  const wrong = toolText(await call(page, url, "check_answer", { courseId: F.course, questionId: F.ba2, response: "a" })) as { outcome: string; feedback: string; status: string };
  expect(wrong).toMatchObject({ outcome: "incorrect", grader: "exact", status: "learning" });
  expect(wrong.feedback).toMatch(/a \+ c/);
  // A choice question, by the option's number as shown.
  const choice = toolText(await call(page, url, "check_answer", { courseId: F.course, questionId: id.mc, response: "2" }));
  expect(choice).toMatchObject({ outcome: "correct", grader: "choice", answer: "1011", objectiveId: F.convert, status: "verified" });
  const vague = await call(page, url, "check_answer", { courseId: F.course, questionId: id.mc, response: "one of the odd ones" });
  expect(vague.body!.result!.isError).toBe(true);
  // A prose answer goes through Orca's own grader (here the fake API, which says correct).
  const graded = toolText(await call(page, url, "check_answer", { courseId: F.course, questionId: id.prose, response: "Because the top bit is the sign bit." }));
  expect(graded).toMatchObject({ outcome: "correct", grader: "rubric", feedback: "The fake API graded it.", answer: "The top bit is the sign", objectiveId: F.signExtend, status: "verified" });
  // The List view's History (2026-11-25): the answer keeps the student's words and what the grader said.
  expect((await stored(page, student)).evidence.find((e) => e.kind === "answer" && e.questionId === id.prose)).toMatchObject({
    response: "Because the top bit is the sign bit.",
    graderNote: { feedback: "The fake API graded it.", satisfied: [], misconception: null },
  });
  // When the grader can't run, the key is handed over and Claude's own grade is recorded self-marked, with the student's words.
  await fakeModel({ fail: { step: "grade", message: "The fake API is having a bad day." } });
  const held = toolText(await call(page, url, "check_answer", { courseId: F.course, questionId: id.prose, response: "copy it" })) as { needsSelfGrade: boolean; reason: string; rubric?: { requiredIdeas: string[] } };
  expect(held.needsSelfGrade).toBe(true);
  expect(held.reason).toMatch(/bad day/);
  expect(held.rubric?.requiredIdeas).toEqual(["The top bit is the sign"]);
  // Claude graded it against the key, with a hint along the way (cram mode: grader claude, help on the event).
  const recorded = toolText(await call(page, url, "record_answer", { courseId: F.course, questionId: id.prose, outcome: "partial", response: "copy it", help: "hint", confidence: 2, errorType: "concept" }));
  expect(recorded).toMatchObject({ recorded: true, objectiveId: F.signExtend, status: "learning" });
  // The saved answer and the objective's revision, for the chat's record_assessment (eventId, expectedRevision).
  expect(recorded).toMatchObject({ eventId: expect.any(String), revision: expect.any(Number) });
  // An exact answer Claude marked right that the stored key disagrees with: Orca's result is recorded instead (corrected).
  const corrected = toolText(await call(page, url, "record_answer", { courseId: F.course, questionId: F.ba2, outcome: "correct", response: "a" }));
  expect(corrected).toMatchObject({ recorded: true, objectiveId: F.simplify, status: "learning", corrected: true });
  // The key agrees, but Claude showed the answer first: recorded as given, and the fold counts it as a miss (the objective's third: mixed up).
  const shown = toolText(await call(page, url, "record_answer", { courseId: F.course, questionId: F.ba1, outcome: "correct", response: "it is x", help: "shown" }));
  expect(shown).toMatchObject({ recorded: true, objectiveId: F.simplify, status: "mixed-up" });

  // A cram: a problem Claude set and judged, and what the student did, logged on the objective.
  const work = toolText(await call(page, url, "log_evidence", { courseId: F.course, objectiveId: F.signExtend, kind: "work", problem: "Sign-extend 1011 to 8 bits.", response: "11111011", basis: "known-answer", outcome: "correct", help: "none", confidence: 3 }));
  expect(work).toMatchObject({ recorded: true, objectiveId: F.signExtend, status: "learning" });
  const harder = toolText(await call(page, url, "log_evidence", { courseId: F.course, objectiveId: F.signExtend, kind: "signal", signal: "asked-harder", note: "wanted a 16-bit one" }));
  expect(harder).toMatchObject({ recorded: true, objectiveId: F.signExtend, status: "learning" });
  // "Got it" on an objective not in rotation opens a check.
  const gotIt = toolText(await call(page, url, "log_evidence", { courseId: F.course, objectiveId: id.noq, kind: "signal", signal: "got-it" }));
  expect(gotIt).toMatchObject({ recorded: true, objectiveId: id.noq, status: "check-due" });
  const noSuch = await call(page, url, "log_evidence", { courseId: F.course, objectiveId: "f0000000-0000-4000-8000-000000000099", kind: "signal", signal: "lost" });
  expect(noSuch.body!.result!.isError).toBe(true);

  // The student asked about conversion in the chat: a check-me flag on the verified objective, so it comes due for one question.
  const flagged = toolText(await call(page, url, "flag_check", { courseId: F.course, objectiveIds: [F.convert], said: "why does the sign bit get copied?" })) as { flagged: Array<{ objectiveId: string; status: string }>; unknown: string[]; withoutQuestions: string[] };
  expect(flagged).toEqual({ flagged: [{ objectiveId: F.convert, status: "check-due" }], unknown: [], withoutQuestions: [] });
  // A struggled flag from Claude: its own source, struggled strength.
  const struggled = toolText(await call(page, url, "flag_check", { courseId: F.course, objectiveIds: [F.signExtend], said: "I'm lost on sign extension", strength: "struggled" }));
  expect(struggled).toEqual({ flagged: [{ objectiveId: F.signExtend, status: "learning" }], unknown: [], withoutQuestions: [] });
  const after = toolText(await call(page, url, "course_state", { courseId: F.course })) as { objectives: Array<{ id: string; status: string }>; exams: Array<{ title: string }>; dueNow: string[] };
  expect(Object.fromEntries(after.objectives.map((o) => [o.id, o.status]))).toEqual({ [F.simplify]: "mixed-up", [F.convert]: "check-due", [F.signExtend]: "learning", [id.noq]: "check-due" });
  expect([...after.dueNow].sort()).toEqual([F.simplify, F.convert, F.signExtend].sort());
  expect(after.exams.map((e) => e.title)).toEqual(["Midterm"]);
  // The exam is cancelled.
  expect(toolText(await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, remove: true }))).toEqual({ removed: true });
  expect((toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { exams: unknown[] }).exams).toEqual([]);
  const s = await stored(page, student);
  const events = s.evidence.filter((e) => e.kind === "answer").sort((a, b) => a.at.localeCompare(b.at));
  expect(events.map((e) => [e.questionId, e.outcome, e.grader, e.source])).toEqual([
    [F.ba1, "correct", "exact", "connector"],
    [F.ba2, "incorrect", "exact", "connector"],
    [id.mc, "correct", "choice", "connector"],
    [id.prose, "correct", "rubric", "connector"],
    [id.prose, "partial", "claude", "connector"],
    [F.ba2, "incorrect", "claude", "connector"],
    [F.ba1, "correct", "claude", "connector"],
  ]);
  expect(events.map((e) => (e.kind === "answer" ? e.response : null))).toEqual(["it's x", "a", "2", "Because the top bit is the sign bit.", "copy it", "a", "it is x"]);
  // What Claude reported with each answer, stored on the event (record_answer's help defaults to none); Orca's own graders report nothing.
  expect(events.map((e) => (e.kind === "answer" ? [e.help ?? null, e.confidence ?? null, e.errorType ?? null] : null))).toEqual([
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [null, null, null],
    ["hint", 2, "concept"],
    ["none", null, null],
    ["shown", null, null],
  ]);
  expect(s.evidence.filter((e) => e.kind === "confusion").sort((a, b) => a.at.localeCompare(b.at))).toEqual([
    expect.objectContaining({ objectiveId: F.convert, flagSource: "connector", note: "why does the sign bit get copied?", materialId: null, page: null }),
    expect.objectContaining({ objectiveId: F.signExtend, flagSource: "connector-struggled", note: "I'm lost on sign extension", materialId: null, page: null }),
  ]);
  expect(s.evidence.filter((e) => e.kind === "work")).toEqual([expect.objectContaining({ objectiveId: F.signExtend, topicId: F.twosComplement, problem: "Sign-extend 1011 to 8 bits.", response: "11111011", basis: "known-answer", outcome: "correct", help: "none", confidence: 3, source: "connector" })]);
  expect(s.evidence.filter((e) => e.kind === "signal").sort((a, b) => a.at.localeCompare(b.at))).toEqual([
    expect.objectContaining({ objectiveId: F.signExtend, signal: "asked-harder", note: "wanted a 16-bit one", source: "connector" }),
    expect.objectContaining({ objectiveId: id.noq, signal: "got-it", note: null, source: "connector" }),
  ]);

  // Refusals are the tool's, not the protocol's: an unknown question, a name for an id.
  const bad = await call(page, url, "record_answer", { courseId: F.course, questionId: "a0000000-0000-4000-8000-000000000009", outcome: "correct" });
  expect(bad.body!.result!.isError).toBe(true);
  const named = await call(page, url, "course_state", { courseId: "Logic Fixture" });
  expect(named.body!.result!.isError).toBe(true);

  // Disconnect one link: it stops working at once, the other keeps working.
  await page.reload();
  await expect(card.locator('[data-part="connector-status"]')).toHaveText("2 active links");
  // The connections list opens collapsed after a reload.
  const reloadedToggle = card.getByRole("button", { name: /AI chat connector/ });
  if (await reloadedToggle.getAttribute("aria-expanded") === "false") await reloadedToggle.click();
  const claudeRow = card.locator('[data-part="connector-link"]').filter({ hasText: "Claude" });
  await expect(claudeRow).toContainText("Last used");
  await claudeRow.locator('[data-part="connector-revoke"]').click();
  // Disconnect asks first, in a pop-up naming the link; Keep it backs out, Yes, disconnect disconnects that link only.
  const confirm = page.locator('[data-part="connector-revoke-confirm"]');
  await expect(confirm).toContainText("Disconnect Claude?");
  await confirm.locator('[data-part="connector-revoke-cancel"]').click();
  await expect(confirm).toHaveCount(0);
  await expect(card.locator('[data-part="connector-status"]')).toHaveText("2 active links");
  await claudeRow.locator('[data-part="connector-revoke"]').click();
  await confirm.locator('[data-part="connector-revoke-yes"]').click();
  await expect(confirm).toHaveCount(0);
  await expect(card.locator('[data-part="connector-status"]')).toHaveText("1 active link");
  await expect(card.locator('[data-part="connector-link-name"]')).toHaveText(["ChatGPT work"]);
  expect((await rpc(page, url, "ping")).status).toBe(401);
  expect((await rpc(page, other, "ping")).status).toBe(200);
  await page.reload();
  await expect(card.locator('[data-part="connector-link-name"]')).toHaveText(["ChatGPT work"]);
});

test("in a cram Orca makes no model calls: prose is handed back for Claude to grade and no questions are written; a corrected answer carries no errorType", async ({ page, student }) => {
  const id = ids("prose", "noq", "untaught");
  const prose: QuizQuestion = { id: id.prose, kind: "Short answer", tier: "mechanism", topic: "Two's Complement", prompt: "Why does sign extension copy the top bit?", options: [], answer: -1, rubric: { requiredIdeas: ["The top bit is the sign"], acceptableAlternatives: [], knownMisconceptions: [] }, explanation: "The weight of the new bits cancels.", anchor: { locator: "slide 9", excerpt: "fixture" }, objectiveId: F.signExtend };
  const bank = FIXTURE_STATE.questionBank[F.course];
  const noq = { ...FIXTURE_STATE.objectives[F.course][F.simplify], id: id.noq, name: "Factor an expression" };
  // An objective from the material that no live file teaches any more (its lecture was removed): material_for has no pieces for it.
  const untaught = { ...FIXTURE_STATE.objectives[F.course][F.simplify], id: id.untaught, name: "Apply De Morgan's laws", materialId: null };
  await seedState(student, { ...FIXTURE_STATE, objectives: { [F.course]: { ...FIXTURE_STATE.objectives[F.course], [id.noq]: noq, [id.untaught]: untaught } }, questionBank: { [F.course]: { ...bank, [F.twosComplement]: [...bank[F.twosComplement], prose] } } });
  await page.goto("/settings?section=connections");
  const url = await makeLink(page, "Claude");
  await fakeModel({});

  // An exam 12 days out the student is cramming for: the course is in exam-week whatever the date.
  const far = localDay(12);
  const exam = toolText(await call(page, url, "set_exam", { courseId: F.course, title: "Final", date: far, topicIds: [], cramming: true })) as { id: string; mode: string };
  expect(exam.mode).toBe("exam-week");
  // No budget yet: the plan assumes 2 hours a study day (12 days: 24 hours) and says so.
  const assumed = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { mode: string; cramming: string; plan: { defaulted: boolean; hoursLeft: number; cut: string[] } };
  expect(assumed).toMatchObject({ mode: "exam-week", cramming: exam.id });
  expect(assumed.plan).toMatchObject({ defaulted: true, hoursLeft: 24, cut: [] });
  // Full: the course's materials, and each objective's materialIds, so Claude can map "lectures 11 to 16" to files.
  const full = toolText(await call(page, url, "course_state", { courseId: F.course })) as { materials: unknown[]; objectives: Array<{ id: string; materialIds: string[] }>; exams: Array<{ scope: unknown }> };
  expect(full.materials).toEqual([{ id: F.material, filename: fixtureMaterial(F.course).filename, type: "Lecture", heldBack: false }]);
  expect(full.objectives.find((o) => o.id === F.convert)?.materialIds).toEqual([F.material]);
  expect(full.exams[0]).toHaveProperty("scope", null);
  // The time budget (set at cram setup, or here) makes course_state carry the derived plan and the scope's coverage; the scope names the deck and excludes one objective.
  const scope = { objectives: [{ objectiveId: id.noq, weight: 0, evidence: [{ signal: "professor", quote: "not in the files the exam covers" }] }], sources: ["professor"], materialIds: [F.material], budget: { hours: 6, daysOut: [], since: new Date().toISOString() } };
  const budgeted = toolText(await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, title: "Final", date: far, topicIds: [], scope })) as { scope: { budget: { hours: number }; materialIds: string[] } };
  expect(budgeted.scope.budget.hours).toBe(6);
  expect(budgeted.scope.materialIds).toEqual([F.material]);
  expect(toolText(await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, title: "Final", date: far, topicIds: [], scope: { ...scope, materialIds: [crypto.randomUUID()] } }))).toMatchObject({ error: expect.stringMatching(/material ids/) });
  const planned = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { plan: { line: string; daysLeft: number; hoursLeft: number; minutesToday: number; defaulted: boolean; perDay: Record<string, number>; days: Array<{ day: string; hours: number; today: boolean; topics: unknown[] }>; topics: Array<{ covered: string }> }; coverage: { total: number; verified: number }; topErrors: unknown[]; exams: Array<Record<string, unknown>> };
  expect(planned.plan.line).toMatch(/days to the exam/);
  expect(planned.plan.daysLeft).toBeGreaterThan(10);
  expect(planned.plan.hoursLeft).toBe(6);
  expect(planned.plan.defaulted).toBe(false);
  expect(planned.coverage.total).toBe(4);
  expect(planned.topErrors).toEqual([]);
  // A total is spread over the days: half an hour each over the 12 days, today included.
  const today = localDay(0);
  expect(Object.keys(planned.plan.perDay)).toHaveLength(12);
  expect(planned.plan.perDay[today]).toBe(0.5);
  expect(planned.plan.minutesToday).toBe(30);
  expect(planned.plan.line).toMatch(/Today: /);
  // The schedule: a column per day of the budget, today flagged once; every topic says how far it has got.
  expect(planned.plan.days).toHaveLength(12);
  expect(planned.plan.days.filter((d) => d.today).map((d) => d.day)).toEqual([today]);
  expect(planned.plan.days.every((d) => d.hours === 0.5 && Array.isArray(d.topics))).toBe(true);
  expect(planned.plan.topics.map((t) => t.covered)).toEqual(["untouched", "untouched"]);
  // A summary carries each exam's scope by its size, not its entries (four live objectives in scope, the one excluded).
  expect(planned.exams[0]).not.toHaveProperty("scope");
  expect(planned.exams[0].scopeSummary).toMatchObject({ inScope: 4, excluded: 1, sources: ["professor"], budget: { hours: 6 } });
  // "I have no time today": the budget's today, with objectives and sources left out, keeps the scope; the plan follows the day's hours.
  const none0 = toolText(await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, title: "Final", date: far, topicIds: [], scope: { budget: { today: 0 } } })) as { scope: { objectives: unknown[]; materialIds: string[]; budget: { hours: number; daysOut: string[]; perDay: Record<string, number> } } };
  expect(none0.scope.objectives).toHaveLength(1);
  expect(none0.scope.materialIds).toEqual([F.material]);
  expect(none0.scope.budget).toMatchObject({ hours: 5.5, daysOut: [today] });
  expect(none0.scope.budget.perDay[today]).toBe(0);
  const dayOff = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { plan: { line: string; minutesToday: number; hoursLeft: number } };
  expect(dayOff.plan.minutesToday).toBe(0);
  expect(dayOff.plan.hoursLeft).toBe(5.5);
  expect(dayOff.plan.line).not.toMatch(/Today: /);
  // "I have an hour": today is an hour, the other days as they were.
  const hour = toolText(await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, title: "Final", date: far, topicIds: [], scope: { budget: { today: 1 } } })) as { scope: { budget: { hours: number; perDay: Record<string, number> } } };
  expect(hour.scope.budget.hours).toBe(6.5);
  expect(hour.scope.budget.perDay[today]).toBe(1);
  const withHour = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { plan: { line: string; minutesToday: number; hoursLeft: number } };
  expect(withHour.plan.minutesToday).toBe(60);
  expect(withHour.plan.hoursLeft).toBe(6.5);
  expect(withHour.plan.line).toMatch(/Today: /);
  expect(toolText(await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, title: "Final", date: far, topicIds: [], scope: { budget: { today: 0.75 } } }))).toMatchObject({ error: expect.stringMatching(/steps of 0.5/) });
  // A prose answer isn't graded by Orca's model: the key comes back for Claude to grade.
  const held = toolText(await call(page, url, "check_answer", { courseId: F.course, questionId: id.prose, response: "Because the top bit is the sign bit." })) as { needsSelfGrade: boolean; reason: string; rubric?: { requiredIdeas: string[] } };
  expect(held.needsSelfGrade).toBe(true);
  expect(held.reason).toMatch(/cram/);
  expect(held.rubric?.requiredIdeas).toEqual(["The top bit is the sign"]);
  // Nothing askable and nothing pending: Orca starts no top-up, and says Claude writes.
  const none = toolText(await call(page, url, "next_questions", { courseId: F.course, objectiveIds: [id.noq] })) as { questions: unknown[]; pending?: unknown; reason?: string };
  expect(none.questions).toEqual([]);
  expect(none.pending).toBeUndefined();
  expect(none.reason).toMatch(/add_questions/);
  const flagged = toolText(await call(page, url, "flag_check", { courseId: F.course, objectiveIds: [id.noq], said: "factoring is hard", strength: "struggled" })) as { withoutQuestions: string[]; note?: string };
  expect(flagged.withoutQuestions).toEqual([id.noq]);
  expect(flagged.note).toMatch(/add_questions/);
  expect((toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { writing: unknown[] }).writing).toEqual([]);
  expect(await fakeCalls()).toEqual([]);
  // Claude writes instead. Nothing live teaches the untaught objective, so its question needs no anchor and is stored as not
  // course-specific, with a note; the taught objective's anchorless question is refused as before.
  const tf = { kind: "True or false", prompt: "De Morgan's law turns (a + b)' into a'b'.", options: ["True", "False"], answer: 0, explanation: "The complement of a sum is the product of the complements." };
  expect(toolText(await call(page, url, "material_for", { courseId: F.course, objectiveIds: [id.untaught] }))).toEqual({ objectives: [{ objectiveId: id.untaught, pieces: [] }], heldBack: 0 });
  const written = toolText(await call(page, url, "add_questions", { courseId: F.course, questions: [{ ...tf, objectiveId: id.untaught }, { ...tf, objectiveId: F.convert }] })) as { added: Array<{ id: string; objectiveId: string; note?: string }>; refused: Array<{ index: number; reason: string }> };
  expect(written.added).toEqual([{ id: expect.any(String), objectiveId: id.untaught, note: "no course material teaches this objective; stored as not course-specific" }]);
  expect(written.refused).toEqual([{ index: 1, reason: "no source anchor" }]);
  const bankNow = (await stored(page, student)).questionBank[F.course][F.booleanAlgebra];
  const unanchored = bankNow.find((q) => q.id === written.added[0].id)!;
  expect(unanchored).toMatchObject({ objectiveId: id.untaught, source: "claude", kind: "True or false", unanchored: true });
  expect(unanchored.anchor).toBeUndefined();
  expect(unanchored.materialId).toBeUndefined();
  // Claude marked an exact answer wrong with a kind of mistake; the key says it's right: Orca's result wins and no errorType is stored.
  const corrected = toolText(await call(page, url, "record_answer", { courseId: F.course, questionId: F.ba1, outcome: "incorrect", response: "x", errorType: "sign" }));
  expect(corrected).toMatchObject({ recorded: true, objectiveId: F.simplify, status: "verified", corrected: true });
  const s = await stored(page, student);
  const answers = s.evidence.filter((e) => e.kind === "answer");
  expect(answers).toHaveLength(1);
  expect(answers[0]).toMatchObject({ questionId: F.ba1, outcome: "correct", grader: "claude", help: "none" });
  expect(answers[0]).not.toHaveProperty("errorType");

  // Cramming stopped (the exam is still 12 days out): Orca's grader is back.
  expect((toolText(await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, title: "Final", date: far, topicIds: [], cramming: false })) as { mode: string }).mode).toBe("normal");
  const graded = toolText(await call(page, url, "check_answer", { courseId: F.course, questionId: id.prose, response: "Because the top bit is the sign bit." }));
  expect(graded).toMatchObject({ outcome: "correct", grader: "rubric", objectiveId: F.signExtend });
  expect(await fakeCalls()).toEqual(["grade"]);
});

test("a made-up link is refused, and GET isn't served", async ({ page }) => {
  const bogus = await rpc(page, "/api/mcp/" + "x".repeat(43), "ping");
  expect(bogus.status).toBe(401);
  expect(bogus.body!.error!.message).toMatch(/isn't valid/);
  const got = await page.request.get("/api/mcp/" + "x".repeat(43));
  expect(got.status()).toBe(405);
});

test("the exam map: Claude reads a held-back exam (never the reserved one), stores the rules and the problem types, and the cram page shows them", async ({ page, student }) => {
  const id = ids("fall25", "fall23");
  const fall25 = { ...fixtureMaterial(F.course), id: id.fall25, filename: "Fall25 Quiz 2.pdf", type: "Practice exam" as const, heldBack: true };
  const fall23 = { ...fixtureMaterial(F.course), id: id.fall23, filename: "Fall23 Quiz 2.pdf", type: "Past exam" as const, heldBack: true };
  await seedState(student, { ...FIXTURE_STATE, materials: [...FIXTURE_STATE.materials, fall25, fall23] });
  await seedPages(student, { [id.fall25]: [{ n: 1, text: "Problem 1: sign-extend 0b1011 to 8 bits." }], [id.fall23]: [{ n: 1, text: "Problem 1: convert -5 to two's complement." }] });
  await page.goto("/settings?section=connections");
  const url = await makeLink(page, "Claude");

  const soon = localDay(5);
  const exam = toolText(await call(page, url, "set_exam", { courseId: F.course, title: "Quiz 2", date: soon, topicIds: [], cramming: true, scope: { reservedMaterialId: id.fall23, rules: { notes: "none", calculator: "simple", minutes: 75 } } })) as { id: string };

  // The vault is hidden from the student, not from the tutor; the reserved exam stays unread until it's sat.
  const read = toolText(await call(page, url, "vault_material", { courseId: F.course, materialId: id.fall25 })) as { doNotReveal: boolean; pages: Array<{ text: string }>; totalPages: number };
  expect(read.doNotReveal).toBe(true);
  expect(read.pages[0].text).toContain("sign-extend");
  expect(read.totalPages).toBe(1);
  const refused = await call(page, url, "vault_material", { courseId: F.course, materialId: id.fall23 });
  expect(refused.body!.result!.isError).toBe(true);
  expect((toolText(await call(page, url, "vault_material", { courseId: F.course, materialId: id.fall23, forMock: true })) as { pages: unknown[] }).pages).toHaveLength(1);
  // A lecture isn't in the vault.
  expect((await call(page, url, "vault_material", { courseId: F.course, materialId: F.material })).body!.result!.isError).toBe(true);

  // Claude maps what it read; a later budget-only update keeps the map.
  const mapped = await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, scope: { problemTypes: [{ id: "sign-extension", name: "Sign-extend a number", objectiveIds: [F.signExtend], materialIds: [id.fall25] }] } });
  expect(mapped.body!.result!.isError).toBeFalsy();
  await call(page, url, "set_exam", { courseId: F.course, examId: exam.id, scope: { budget: { today: 1 } } });
  const state = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { vault: Array<{ materialId: string; reserved: boolean }>; exams: Array<{ scopeSummary: { rules: unknown; reservedMaterialId: string; examMap: { examsMapped: number; uncertain: boolean; types: Array<{ id: string; exams: number }> } } }> };
  expect(state.vault.map((v) => [v.materialId, v.reserved]).sort()).toEqual([[id.fall25, false], [id.fall23, true]].sort());
  expect(state.exams[0].scopeSummary.rules).toEqual({ notes: "none", calculator: "simple", minutes: 75 });
  expect(state.exams[0].scopeSummary.examMap).toMatchObject({ examsMapped: 1, uncertain: true, types: [{ id: "sign-extension", exams: 1 }] });

  // The session record: a sitting Claude logs counts as time studied and leaves a bookmark for the next chat.
  const sitting = toolText(await call(page, url, "log_session", { courseId: F.course, examId: exam.id, minutes: 45, summary: "Sign extension lesson and two drills.", worked: [{ what: "Drill 1: sign extension", outcome: "with-hints", errorNote: "copied the low bit, not the top one", objectiveIds: [F.signExtend], problemTypeId: "sign-extension" }], bookmark: "Drill 2 half done", next: ["Finish Drill 2", "A timed conversion problem"] })) as { minutes: number; day: string };
  expect(sitting.minutes).toBe(45);
  const after = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { lastSession: { bookmark: string; next: string[] }; plan: { minutesToday: number } };
  expect(after.lastSession).toMatchObject({ bookmark: "Drill 2 half done", next: ["Finish Drill 2", "A timed conversion problem"] });
  expect(after.plan.minutesToday).toBe(15);

  // Readiness by kind of problem: untested until a cold exam-style problem is solved; the plan's units are the kinds.
  const before = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { readiness: { ready: number; total: number; types: Array<{ id: string; state: string }> }; plan: { unit: string; diagnostic: { topicIds: string[] } | null } };
  expect(before.readiness).toMatchObject({ ready: 0, total: 1, types: [{ id: "sign-extension", state: "untested" }] });
  expect(before.plan.unit).toBe("problem-type");
  expect(before.plan.diagnostic?.topicIds).toEqual(["sign-extension"]);
  expect((await call(page, url, "log_problem", { courseId: F.course, examId: exam.id, problemTypeId: "no-such-kind", outcome: "solved", cold: true })).body!.result!.isError).toBe(true);
  const guided = toolText(await call(page, url, "log_problem", { courseId: F.course, examId: exam.id, problemTypeId: "sign-extension", outcome: "with-hints", cold: false, errorNote: "copied the low bit" })) as { state: string };
  expect(guided.state).toBe("shaky");
  const cold = toolText(await call(page, url, "log_problem", { courseId: F.course, examId: exam.id, problemTypeId: "sign-extension", outcome: "solved", cold: true, minutes: 9 })) as { state: string; ready: number };
  expect([cold.state, cold.ready]).toEqual(["ready", 1]);
  const readyNow = toolText(await call(page, url, "course_state", { courseId: F.course, detail: "summary" })) as { readiness: { ready: number; share: number }; plan: { diagnostic: unknown; verified: { done: number; total: number } } };
  expect(readyNow.readiness).toMatchObject({ ready: 1, share: 1 });
  expect(readyNow.plan.diagnostic).toBeNull();
  expect(readyNow.plan.verified).toMatchObject({ done: 1, total: 1 });

  await page.goto(`/course/${FIXTURE_STATE.courses[0].slug}/cram`);
  const left = page.locator("[data-part=cram-last-session]");
  await expect(left.locator("[data-part=cram-bookmark]")).toHaveText("Drill 2 half done");
  await expect(left.locator("[data-part=cram-next-steps] li")).toHaveText(["Finish Drill 2", "A timed conversion problem"]);
  await page.locator("[data-part=cram-tab-progress]").click();
  await expect(page.locator("[data-part=cram-budget-note]")).toContainText("45m studied");
  const map = page.locator("[data-part=cram-exam-map]");
  await expect(map).toHaveAttribute("data-mapped", "1");
  await expect(map.locator("[data-part=cram-rules]")).toHaveText("Closed book · simple calculator · 75 min");
  await expect(map.locator("[data-part=cram-problem-type]")).toContainText(["Sign-extend a number"]);
  await expect(map.locator("[data-part=cram-type-state]")).toHaveText(["Ready"]);
  await expect(page.locator("[data-part=cram-plan-note]")).toHaveText("1 of 1 kinds of problem");
  await expect(map.locator("[data-part=cram-map-uncertain]")).toBeVisible();
  // The reserved exam is marked; reserving the other one moves the mark and is saved.
  await expect(page.locator('[data-part=cram-vault-item][data-reserved="1"]')).toContainText("Fall23 Quiz 2.pdf");
  await page.locator("[data-part=cram-vault-item]", { hasText: "Fall25 Quiz 2.pdf" }).locator("[data-part=cram-reserve]").click();
  await expect(page.locator('[data-part=cram-vault-item][data-reserved="1"]')).toContainText("Fall25 Quiz 2.pdf");
  expect((await stored(page, student)).exams.find((e) => e.id === exam.id)!.scope?.reservedMaterialId).toBe(id.fall25);
});
