import test from "node:test";
import assert from "node:assert/strict";
import type { Material, Objective, QuizQuestion, Topic } from "../../src/lib/data.ts";
import type { CallStep } from "../../src/lib/pipeline/run.ts";
import { type TopUpInput, pagesFor, runDeepReview, runTopUp, topUpTargets, unansweredDeepQuestions } from "../../src/lib/pipeline/topup.ts";
import { deepQuestionCount } from "../../src/lib/deep-review.ts";
import { locatorPages } from "../../src/lib/course/study.ts";
import type { GeneratedQuestion, StepInput } from "../../src/lib/pipeline/schemas.ts";

const material = (id: string, extra: Partial<Material> = {}): Material => ({ id, courseId: "c", filename: `${id}.pdf`, type: "Lecture", assigned: null, due: null, reflect: false, heldBack: false, ...extra });
const topic: Topic = { id: "t", name: "Two's complement", review: "confirmed", pos: { x: 0, y: 0 }, summary: "Signed numbers" };
const objective = (id: string, extra: Partial<Objective> = {}): Objective => ({
  id,
  topicId: "t",
  name: `Objective ${id}`,
  description: "",
 
  origin: "material",
  review: "confirmed",
  materialId: "L1",
  runId: "r",
  signals: [{ materialId: "L1", materialType: "Lecture", places: [{ locator: "slide 2", excerpt: "x" }] }],
  ...extra,
});
const q = (id: string, objectiveId: string, prompt = `Question ${id}?`): QuizQuestion => ({
  id,
  kind: "Short answer",
  tier: "retrieval",
  topic: "Two's complement",
  prompt,
  options: [],
  answer: -1,
  exact: ["1"],
  explanation: "",
  anchor: { locator: "slide 2", excerpt: "x" },
  objectiveId,
});

const base = (over: Partial<TopUpInput> = {}): TopUpInput => ({
  course: { id: "c", name: "Logic", short: "LOG", topics: [topic] },
  objectives: { a: objective("a"), b: objective("b") },
  bank: { t: [q("a1", "a"), q("a2", "a"), q("a3", "a"), q("a4", "a"), q("b1", "b"), q("b2", "b"), q("b3", "b")] },
  materials: [material("L1")],
  materialPages: { L1: [{ n: 2, text: "Two's complement: invert and add one." }] },
  objectiveIds: ["a", "b"],
  // a has one unseen question left (under 2), b has three.
  answered: new Set(["a1", "a2", "a3"]),
  runId: "top1",
  model: "test-model",
  now: "2026-10-05T12:00:00Z",
  ...over,
});

test("only objectives under 2 unseen questions are topped up, with 2 more", () => {
  const { byMaterial, skipped } = topUpTargets(base());
  assert.deepEqual(skipped, []);
  assert.deepEqual(byMaterial.get("L1")!.map((t) => [t.objective.id, t.need, t.existing.length]), [["a", 2, 4]]);
});

test("merged objectives top up their survivor; archived ones never", () => {
  const objectives = { a: objective("a"), old: objective("old", { mergedInto: "a", review: "archived" }), b: objective("b", { review: "archived" }) };
  const { byMaterial } = topUpTargets(base({ objectives, objectiveIds: ["old", "b"], bank: { t: [q("x1", "old")] }, answered: new Set() }));
  assert.deepEqual(byMaterial.get("L1")!.map((t) => [t.objective.id, t.need]), [["a", 2]]);
});

test("the material that covers it most is used; without kept text the student is told why", () => {
  const covered = objective("a", {
    signals: [
      { materialId: "L1", materialType: "Lecture", places: [{ locator: "slide 2", excerpt: "x" }] },
      { materialId: "L2", materialType: "Lecture", places: [{ locator: "slide 5", excerpt: "y" }, { locator: "slide 6", excerpt: "z" }] },
    ],
  });
  const input = base({ objectives: { a: covered }, materials: [material("L1"), material("L2")], materialPages: { L1: [{ n: 2, text: "" }], L2: [{ n: 5, text: "" }, { n: 6, text: "" }] }, objectiveIds: ["a"] });
  assert.deepEqual([...topUpTargets(input).byMaterial.keys()], ["L2"]);
  assert.deepEqual(topUpTargets({ ...input, materialPages: {} }).skipped, [{ objectiveId: "a", reason: "its material's text isn't stored (it was added without its file); upload the file again" }]);
  const authored = objective("a", { materialId: null, signals: [] });
  assert.deepEqual(topUpTargets({ ...input, objectives: { a: authored } }).skipped, [{ objectiveId: "a", reason: "no course material to write from" }]);
});

const generated = (objectiveId: string, prompt: string, exact: string): GeneratedQuestion => ({
  objectiveId,
  kind: "Short answer",
  tier: "retrieval",
  prompt,
  options: [],
  answer: -1,
  exact: [exact],
  rubric: null,
  explanation: "Because.",
  optionNotes: null,
  hints: null,
  anchor: { locator: "slide 2", excerpt: "invert and add one" },
  figureSlide: null,
});

test("runTopUp writes questions, drops duplicates, and records a top-up run", async () => {
  const calls: string[] = [];
  const call = (async (step: string, input: unknown) => {
    calls.push(step);
    if (step === "generate") {
      const g = input as StepInput<"generate">;
      assert.equal(g.objectives[0].need, 2);
      assert.ok(g.objectives[0].existingPrompts.includes("Question a1?"));
      assert.equal(g.pages[0].text, "Two's complement: invert and add one.");
      return { questions: [generated("a", "Negate 0101 in 4 bits.", "1011"), generated("a", "Question a1?", "1")] };
    }
    throw new Error(`unexpected ${step}`);
  }) as CallStep;
  let n = 0;
  const plan = await runTopUp(base(), { call, newId: () => `new${++n}` });
  assert.deepEqual(plan.questions.t.map((x) => x.prompt), ["Negate 0101 in 4 bits."]);
  assert.equal(plan.questions.t[0].materialId, "L1");
  assert.equal(plan.run.kind, "top-up");
  assert.equal(plan.run.id, "top1");
  assert.equal(plan.run.materialId, "L1");
  assert.equal(plan.run.status, "done");
  assert.equal(plan.run.questionsAdded, 1);
  assert.deepEqual(plan.run.objectivesAttached, ["a"]);
  assert.deepEqual(plan.run.dropped.map((d) => d.reason), ["the course already has this question"]);
  assert.deepEqual(calls, ["generate"]);
});

test("math in what the question shows must render; the excerpt quoted from the material isn't checked", async () => {
  const call = (async (step: string) => {
    if (step !== "generate") throw new Error(`unexpected ${step}`);
    const ok = generated("a", "What is \\(-x\\) for \\(x = 0101\\) in 4 bits?", "1011");
    ok.anchor = { locator: "slide 2", excerpt: "the regex \\( matches a parenthesis" };
    return { questions: [generated("a", "Negate \\(\\frac{1}{\\) in 4 bits.", "1011"), ok] };
  }) as CallStep;
  let n = 0;
  const plan = await runTopUp(base(), { call, newId: () => `new${++n}` });
  assert.deepEqual(plan.questions.t.map((x) => x.prompt), ["What is \\(-x\\) for \\(x = 0101\\) in 4 bits?"]);
  assert.match(plan.run.dropped[0].reason, /^refused: prompt has math that doesn't render/);
});

test("nothing needed, nothing called", async () => {
  const call = (async () => {
    throw new Error("no calls expected");
  }) as CallStep;
  const plan = await runTopUp(base({ answered: new Set() }), { call, newId: () => "x" });
  assert.deepEqual(plan.questions, {});
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual([plan.run.materialId, plan.run.questionsAdded, plan.run.dropped], [null, 0, []]);
});

test("an objective that can't be topped up is in the run's left-out list, saying why", async () => {
  const call = (async () => {
    throw new Error("no calls expected");
  }) as CallStep;
  const plan = await runTopUp(base({ materialPages: {} }), { call, newId: () => "x" });
  assert.deepEqual(plan.run.dropped, [{ prompt: 'Objective "Objective a"', reason: "skipped: its material's text isn't stored (it was added without its file); upload the file again", objectiveId: plan.skipped[0].objectiveId }]);
  assert.ok(plan.skipped[0].objectiveId, "the skip names its objective, so the connector can say why");
});

test("locators name pages or slides; anything else names none", () => {
  assert.deepEqual(locatorPages("slide 14"), [14]);
  assert.deepEqual(locatorPages("Slides 3–5"), [3, 4, 5]);
  assert.deepEqual(locatorPages("p. 212"), [212]);
  assert.deepEqual(locatorPages("pages 40-41"), [40, 41]);
  assert.deepEqual(locatorPages("problem 3"), []);
});

test("a top-up sends only the anchored pages and their neighbours, never a whole long file", () => {
  const book = Array.from({ length: 100 }, (_, i) => ({ n: i + 1, text: `page ${i + 1}` }));
  const anchored = objective("a", { signals: [{ materialId: "L1", materialType: "Lecture", places: [{ locator: "slide 10", excerpt: "" }, { locator: "slides 40-41", excerpt: "" }] }] });
  assert.deepEqual(pagesFor(anchored, topic, material("L1"), book)!.map((p) => p.n), [9, 10, 11, 39, 40, 41, 42]);

  const unanchored = objective("a", { signals: [] });
  const fromTopic = { ...topic, source: [{ materialId: "L1", from: 20, to: 22 }] };
  assert.deepEqual(pagesFor(unanchored, fromTopic, material("L1"), book)!.map((p) => p.n), [20, 21, 22], "its topic's range in this file");
  assert.equal(pagesFor(unanchored, topic, material("L1"), book), null, "a long file with no anchors is not sent whole");
  assert.equal(pagesFor(unanchored, topic, material("L1"), book.slice(0, 30))!.length, 30, "a short one is");

  const plan = topUpTargets(base({ objectives: { a: anchored }, objectiveIds: ["a"], materialPages: { L1: book } }));
  assert.deepEqual(plan.pages.get("L1")!.map((p) => p.n), [9, 10, 11, 39, 40, 41, 42]);
  const skipped = topUpTargets(base({ objectives: { a: unanchored }, objectiveIds: ["a"], materialPages: { L1: book } })).skipped;
  assert.deepEqual(skipped, [{ objectiveId: "a", reason: "Orca doesn't know where in L1.pdf it's taught, and the file is too long to send whole" }]);
});

test("a deep review's length sets how many questions it writes", () => {
  assert.equal(deepQuestionCount(10), 3);
  assert.equal(deepQuestionCount(1), 1);
  assert.equal(deepQuestionCount(600), 150, "no upper limit");
});

test("a long dive into one objective writes every question it needs over several rounds, each seeing what the last wrote", async () => {
  const calls: Array<{ need: number; asked: string[] }> = [];
  const call = (async (_step: string, input: unknown) => {
    const g = input as StepInput<"deep">;
    const o = g.objectives[0];
    calls.push({ need: o.need, asked: o.existingPrompts });
    const round = calls.length;
    return { questions: Array.from({ length: o.need }, (_, i) => ({ objectiveId: o.id, kind: "Short answer", tier: "application", prompt: `Round ${round} problem ${i}?`, options: [], answer: -1, exact: ["1"], rubric: null, explanation: "Steps.", anchor: { locator: "slide 2", excerpt: "x" }, figureSlide: null })) };
  }) as CallStep;
  const out = await runDeepReview({ ...base({ bank: { t: [] } }), objectiveIds: ["a"], count: deepQuestionCount(48) }, { call, newId: (() => { let n = 0; return () => `d${++n}`; })() });
  assert.equal(out.questions.t.length, 12);
  assert.deepEqual(calls.map((c) => c.need), [8, 4]);
  assert.equal(calls[1].asked.length, 8, "the second round is told the first round's questions");
});

test("a deep review writes harder questions through the deep step, spread over objectives in priority order, marked deep", async () => {
  const calls: Array<{ step: string; need: Record<string, number> }> = [];
  const call = (async (step: string, input: unknown) => {
    const g = input as StepInput<"deep">;
    calls.push({ step, need: Object.fromEntries(g.objectives.map((o) => [o.id, o.need])) });
    return {
      questions: g.objectives.flatMap((o) =>
        Array.from({ length: o.need }, (_, i) => ({ objectiveId: o.id, kind: "Short answer", tier: "application", prompt: `Design for ${o.id} #${i}?`, options: [], answer: -1, exact: ["1"], rubric: null, explanation: "Steps.", anchor: { locator: "slide 2", excerpt: "x" }, figureSlide: null })),
      ),
    };
  }) as CallStep;
  // b first (more urgent); 3 questions over two objectives: b, a, then b again.
  const out = await runDeepReview({ ...base(), objectiveIds: ["b", "a"], count: 3 }, { call, newId: (() => { let n = 0; return () => `d${++n}`; })() });
  assert.deepEqual(calls, [{ step: "deep", need: { b: 2, a: 1 } }]);
  const qs = out.questions.t;
  assert.equal(qs.length, 3);
  assert.ok(qs.every((x) => x.deep === true && x.materialId === "L1"));
  assert.deepEqual(out.skipped, []);
});

test("unanswered dive questions are picked one per objective in priority order, then round again, up to the count", () => {
  const deep = (id: string, objectiveId: string): QuizQuestion => ({ ...q(id, objectiveId), deep: true });
  const bank = { t: [deep("a1", "a"), deep("a2", "a"), deep("b1", "b"), q("plain", "b"), deep("b2", "b")] };
  const picked = unansweredDeepQuestions({ objectives: { a: objective("a"), b: objective("b") }, bank, objectiveIds: ["b", "a"], count: 3 }, new Set(["b1"]));
  // b first (more urgent): b2 (b1 answered; "plain" isn't a dive question), then a1, then round two: a2.
  assert.deepEqual(picked.map((p) => p.question.id), ["b2", "a1", "a2"]);
});

test("a dive question may be a long multi-step problem: a 1,500-character prompt and a 2,500-character solution parse", async () => {
  const { DeepOutput } = await import("../../src/lib/pipeline/schemas.ts");
  const question = { objectiveId: "a", kind: "Short answer", tier: "application", prompt: "x".repeat(1500), options: [], answer: -1, exact: ["1"], rubric: null, explanation: "y".repeat(2500), optionNotes: null, hints: null, anchor: null, figureSlide: null };
  assert.equal(DeepOutput.safeParse({ questions: [question] }).success, true);
  assert.equal(DeepOutput.safeParse({ questions: [{ ...question, prompt: "x".repeat(4001) }] }).success, false);
});

test("a held-back material is never written from: an objective taught only there is skipped with that reason; another material that teaches it is used instead", async () => {
  const held: Material = { ...material("L1"), type: "Practice exam", heldBack: true };
  const reason = "its material is held back for a practice test, so Orca writes nothing from it";
  assert.deepEqual(topUpTargets(base({ materials: [held] })).skipped, [{ objectiveId: "a", reason }]);
  // The same objective also anchored in a lecture: written from the lecture, never the exam.
  const twice = objective("a", { signals: [{ materialId: "L1", materialType: "Practice exam", places: [{ locator: "slide 2", excerpt: "x" }] }, { materialId: "L2", materialType: "Lecture", places: [{ locator: "slide 2", excerpt: "x" }] }] });
  const both = topUpTargets(base({ objectives: { a: twice, b: objective("b") }, materials: [held, material("L2")], materialPages: { L1: [{ n: 2, text: "exam" }], L2: [{ n: 2, text: "lecture" }] } }));
  assert.deepEqual(both.skipped, []);
  assert.deepEqual([...both.byMaterial.keys()], ["L2"]);
  // A deep review skips it the same way, without a model call.
  const call: CallStep = async () => { throw new Error("no call expected"); };
  const deep = await runDeepReview({ ...base({ materials: [held] }), objectiveIds: ["a"], count: 2 }, { call, newId: () => "d1" });
  assert.deepEqual(deep.skipped, [{ objectiveId: "a", reason }]);
  assert.deepEqual(deep.questions, {});
});

test("a syllabus only names a topic: a lecture that teaches the objective is used even when the syllabus names it more; with the syllabus alone, a dive writes general questions with no anchor, never about the syllabus", async () => {
  const syllabus: Material = { ...material("S"), type: "Syllabus" };
  const named = objective("a", { materialId: "S", signals: [{ materialId: "S", materialType: "Syllabus", places: [{ locator: "page 1", excerpt: "LEC 10: CAPACITORS & INDUCTORS" }, { locator: "page 2", excerpt: "x" }] }] });
  const only = base({ objectives: { a: named }, objectiveIds: ["a"], bank: {}, materials: [syllabus], materialPages: { S: [{ n: 1, text: "LEC 10" }, { n: 2, text: "x" }] } });
  const taught = objective("a", { materialId: "S", signals: [...named.signals, { materialId: "L1", materialType: "Lecture", places: [{ locator: "slide 2", excerpt: "x" }] }] });
  const both = topUpTargets({ ...only, objectives: { a: taught }, materials: [syllabus, material("L1")], materialPages: { ...only.materialPages, L1: [{ n: 2, text: "Capacitors store charge." }] } });
  assert.deepEqual([...both.byMaterial.keys()], ["L1"]);
  assert.deepEqual([...topUpTargets(only).byMaterial.keys()], ["S"]);

  const seen: StepInput<"deep">[] = [];
  const call = (async (_step: string, input: unknown) => {
    const g = input as StepInput<"deep">;
    seen.push(g);
    // The model is told the objective is inferred; an anchor it adds anyway is dropped with it.
    return { questions: [{ objectiveId: "a", kind: "Short answer", tier: "application", prompt: "In the circuit described, which elements store energy?", options: [], answer: -1, exact: ["capacitor"], rubric: null, explanation: "Capacitors and inductors store energy.", optionNotes: null, anchor: null, figureSlide: null }] };
  }) as CallStep;
  const deep = await runDeepReview({ ...only, count: 1 }, { call, newId: () => "d1" });
  assert.deepEqual(seen[0].objectives.map((o) => o.origin), ["inferred"]);
  const [question] = deep.questions.t;
  assert.equal(question.anchor, undefined);
  assert.equal(question.unanchored, true, "stored and shown as not course-specific");
  assert.equal(question.materialId, undefined);
  const { deepPrompt } = await import("../../src/lib/pipeline/prompts.ts");
  assert.match(deepPrompt(seen[0]).prompt, /Never quote, cite or ask about the syllabus/);
});

test("notes stored whole: top-ups and dives send the model the text around every objective's quote, never the whole notes", async () => {
  const text = `${"filler ".repeat(6_000)}FIRST quoted line. ${"filler ".repeat(6_000)}SECOND quoted line. ${"filler ".repeat(6_000)}`;
  const at = (s: string) => `chars ${text.indexOf(s)}–${text.indexOf(s) + s.length}`;
  const quoted = (id: string, s: string) => objective(id, { materialId: "N", signals: [{ materialId: "N", materialType: "Typed notes", places: [{ locator: at(s), excerpt: s }] }] });
  const input = base({ objectives: { a: quoted("a", "FIRST quoted line."), b: quoted("b", "SECOND quoted line.") }, bank: { t: [] }, answered: new Set(), materials: [material("N", { storedWhole: true })], materialPages: { N: [{ n: 1, text }] } });
  const sent = topUpTargets(input).pages.get("N")!;
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes("FIRST quoted line.") && sent[0].text.includes("SECOND quoted line.") && sent[0].text.length < 20_000, `${sent[0].text.length} characters`);
  const seen: string[] = [];
  const call = (async (_step: string, step: unknown) => {
    seen.push(JSON.stringify(step));
    return { questions: [] };
  }) as CallStep;
  await runTopUp(input, { call, newId: () => "x" });
  await runDeepReview({ ...input, count: 2 }, { call, newId: () => "y" });
  assert.equal(seen.length, 2);
  for (const s of seen) assert.ok(s.includes("FIRST quoted line.") && s.includes("SECOND quoted line.") && s.length < 30_000 && s.length < text.length, `a model call sent ${s.length} characters`);
  // One objective quoted nowhere needs the whole notes: the shared call sends them whole, not a cut that leaves it out.
  const mixed = topUpTargets({ ...input, objectives: { ...input.objectives, b: objective("b", { materialId: "N", signals: [{ materialId: "N", materialType: "Typed notes", places: [{ locator: "throughout", excerpt: "" }] }] }) } }).pages.get("N")!;
  assert.equal(mixed[0].text, text);
});
