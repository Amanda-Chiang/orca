import { PipelineDeferred } from "../jobs/staged/types.ts";
/**
 * Topping up the question stock after a session (docs/MASTERY-PLAN.md §4): objectives with fewer
 * than 3 questions the student hasn't seen get new ones, written from the material that teaches
 * them like an upload's. Also the targets for a deep review's questions (`deepTargets`). Model
 * calls are injected; nothing here touches the store.
 */
import type { FlaggedQuestion, Material, MaterialPages, Objective, PipelineRun, QuizQuestion, Topic } from "../data.ts";
import { locatorPages } from "../course/study.ts";
import { pagesIn } from "../course/places.ts";
import { excerptAround, locatorChars } from "../material/quote.ts";
import { type RunDeps, type WriteTarget, writeQuestions } from "./run.ts";
import type { OrcaNotes } from "./notes.ts";
import { topicsOnly } from "./questions.ts";

export const TOP_UP_RULES = {
  /** Top up an objective the student is still working on (the session sends only those) when it has fewer unseen questions than this... */
  minUnseen: 2,
  /** ...by writing this many more (owner, 2026-10-18: questions follow practice instead of a stock of 6). */
  add: 2,
  /** Pages either side of an anchored page sent along for context. */
  neighbours: 1,
  /** With no anchored pages, the whole material is sent only if it is at most this long... */
  wholeMaterialMaxPages: 60,
  /**
   * ...and at most this many characters (the most 60 pages could ever hold): a material stored whole as one
   * page (text from the chat, 2026-12-13) is bounded like a paged one.
   */
  wholeMaterialMaxChars: 60 * 12_000,
} as const;

export interface TopUpInput {
  course: { id: string; name: string; short: string; topics: Topic[] };
  objectives: Readonly<Record<string, Objective>>;
  bank: Readonly<Record<string, QuizQuestion[]>>;
  materials: readonly Material[];
  materialPages: Readonly<Record<string, MaterialPages>>;
  /** Objectives to consider (the ones a session asked about). */
  objectiveIds: readonly string[];
  /** Every question the student has answered. */
  answered: ReadonlySet<string>;
  /** The course's thumbs-down questions (cleaned, newest first), for question writing. */
  flagged?: readonly FlaggedQuestion[];
  /** Notes for Orca, cleaned (./notes.ts); null or absent when the student has none. */
  notes?: OrcaNotes | null;
  runId: string;
  model: string;
  /** ISO time. */
  now: string;
}

export interface TopUpSkip {
  objectiveId: string;
  reason: string;
}

export interface TopUpPlan {
  /** topicId → new questions. */
  questions: Record<string, QuizQuestion[]>;
  /**
   * The top-up's one run record: every material it wrote from (named when there was exactly one),
   * every objective it tried, and what was left out, including objectives it couldn't write for.
   */
  run: PipelineRun;
  /** Objectives that needed questions but couldn't get them, and why. */
  skipped: TopUpSkip[];
}

/** How a skipped objective reads in the run's left-out list (the end card shows the first one). */
export const SKIPPED_PREFIX = "skipped: ";

function survivorId(id: string, objectives: Readonly<Record<string, Objective>>) {
  let current = id;
  for (let i = 0; i < 50 && objectives[current]?.mergedInto; i++) current = objectives[current].mergedInto!;
  return current;
}

/** The materials an objective is taught in, most coverage first, then the upload that created it. */
export function materialsFor(o: Objective): string[] {
  const bySignal = [...o.signals].sort((a, b) => b.places.length - a.places.length).map((s) => s.materialId);
  return [...new Set([...bySignal, ...(o.materialId ? [o.materialId] : [])])];
}

/**
 * The pages to write an objective's questions from: the places its uploads anchored it to in this
 * material (plus a page either side; in a material stored whole, the text around the places quoted in
 * it), else its topic's slide range when the topic came from this
 * material, else the whole material when it is short. Null when none applies (a long material
 * with no anchors): the caller says so rather than sending a whole book.
 */
export function pagesFor(o: Objective, topic: Topic | undefined, material: Material, pages: MaterialPages): MaterialPages | null {
  const wanted = new Set<number>();
  const quoted = quotedIn(o, material.id);
  // A material stored whole, at the places Claude quoted (src/lib/material/quote.ts): the text around them, never the whole.
  if (quoted.length && material.storedWhole && pages.length === 1) return [{ ...pages[0], text: excerptAround(pages[0].text, quoted) }];
  for (const s of o.signals) {
    if (s.materialId !== material.id) continue;
    for (const place of s.places) for (const n of locatorPages(place.locator)) for (let d = -TOP_UP_RULES.neighbours; d <= TOP_UP_RULES.neighbours; d++) wanted.add(n + d);
  }
  if (wanted.size === 0) for (const n of pagesIn(topic?.source ?? [], material.id)) wanted.add(n);
  if (wanted.size === 0) return pages.length <= TOP_UP_RULES.wholeMaterialMaxPages && pages.reduce((n, p) => n + p.text.length, 0) <= TOP_UP_RULES.wholeMaterialMaxChars ? pages : null;
  const picked = pages.filter((p) => wanted.has(p.n));
  return picked.length ? picked : null;
}

/** The character ranges quoted for an objective in one material (material stored whole; src/lib/material/quote.ts). */
function quotedIn(o: Objective, materialId: string): Array<[number, number]> {
  return o.signals.filter((s) => s.materialId === materialId).flatMap((s) => s.places.flatMap((p) => { const c = locatorChars(p.locator); return c ? [c] : []; }));
}

/**
 * What one model call sends for several objectives written from the same material: the pages each one's
 * `pagesFor` picked. A material stored whole is one page whose picks are excerpts, so it's cut again around
 * every objective's quotes together (overlaps joined), or sent whole when one of them is quoted nowhere.
 */
export function pagesForAll(stored: MaterialPages, material: Material, picks: ReadonlyArray<{ objective: Objective; pages: MaterialPages }>): MaterialPages {
  if (material.storedWhole && stored.length === 1) {
    const ranges = picks.map((p) => quotedIn(p.objective, material.id));
    if (ranges.every((r) => r.length)) return [{ ...stored[0], text: excerptAround(stored[0].text, ranges.flat()) }];
    return stored;
  }
  const wanted = new Set(picks.flatMap((p) => p.pages.map((x) => x.n)));
  return stored.filter((p) => wanted.has(p.n));
}

/**
 * The material to write an objective's questions from and its pages there, or why there's none.
 * A material that teaches it comes before a syllabus, which only names it (`topicsOnly`).
 * A held-back material (a past or practice exam kept for a practice test) is never written from
 * (contract section 5), so an objective taught only there is skipped with that reason.
 */
function sourceFor(o: Objective, input: Pick<TopUpInput, "course" | "materials" | "materialPages">): { material: Material; pages: MaterialPages } | { reason: string } {
  const sources = materialsFor(o);
  const stored = sources.filter((m) => input.materialPages[m] && input.materials.some((x) => x.id === m));
  const usable = stored.filter((m) => !input.materials.find((x) => x.id === m)!.heldBack);
  const source = usable.find((m) => !topicsOnly(input.materials.find((x) => x.id === m)!)) ?? usable[0];
  if (!source) return { reason: stored.length ? "its material is held back for a practice test, so Orca writes nothing from it" : sources.length ? "its material's text isn't stored (it was added without its file); upload the file again" : "no course material to write from" };
  const material = input.materials.find((m) => m.id === source)!;
  const topic = input.course.topics.find((t) => t.id === o.topicId);
  const pages = pagesFor(o, topic, material, input.materialPages[source]);
  if (!pages) return { reason: `Orca doesn't know where in ${material.filename} it's taught, and the file is too long to send whole` };
  return { material, pages };
}

/** Which objectives need questions, grouped by the material to write them from. */
export function topUpTargets(input: Omit<TopUpInput, "runId" | "model" | "now">): {
  byMaterial: Map<string, WriteTarget[]>;
  /** materialId → only the pages the targets are taught on, in page order. */
  pages: Map<string, MaterialPages>;
  skipped: TopUpSkip[];
} {
  const all = Object.values(input.bank).flat();
  const byMaterial = new Map<string, WriteTarget[]>();
  const picks = new Map<string, Array<{ objective: Objective; pages: MaterialPages }>>();
  const skipped: TopUpSkip[] = [];
  for (const id of new Set(input.objectiveIds.map((id) => survivorId(id, input.objectives)))) {
    const o = input.objectives[id];
    if (!o || o.review === "archived") continue;
    // The quick-review stock: deep-review questions are written when a deep review starts.
    const existing = all.filter((q) => !q.deep && q.objectiveId !== undefined && survivorId(q.objectiveId, input.objectives) === id);
    const unseen = existing.filter((q) => !input.answered.has(q.id)).length;
    if (unseen >= TOP_UP_RULES.minUnseen) continue;
    const found = sourceFor(o, input);
    if ("reason" in found) {
      skipped.push({ objectiveId: id, reason: found.reason });
      continue;
    }
    const source = found.material.id;
    const pages = found.pages;
    const list = byMaterial.get(source) ?? [];
    list.push({ objective: o, existing, need: TOP_UP_RULES.add });
    byMaterial.set(source, list);
    picks.set(source, [...(picks.get(source) ?? []), { objective: o, pages }]);
  }
  const pages = new Map([...picks].map(([m, list]) => [m, pagesForAll(input.materialPages[m], input.materials.find((x) => x.id === m)!, list)]));
  return { byMaterial, pages, skipped };
}

export async function runTopUp(input: TopUpInput, deps: Pick<RunDeps, "call" | "newId" | "onProgress" | "claimWriting">): Promise<TopUpPlan> {
  const { byMaterial, pages, skipped } = topUpTargets(input);
  const questions: Record<string, QuizQuestion[]> = {};
  const dropped: PipelineRun["dropped"] = [];
  const attached: string[] = [];
  const topics = new Map(input.course.topics.map((t) => [t.id, t]));
  // Questions written from one material count as "already in the course" for the next.
  const bank: Record<string, QuizQuestion[]> = { ...input.bank };
  for (const [materialId, targets] of byMaterial) {
    const material = input.materials.find((m) => m.id === materialId)!;
    attached.push(...targets.map((t) => t.objective.id));
    let written: Awaited<ReturnType<typeof writeQuestions>>;
    try {
      written = await writeQuestions({ course: input.course, material, pages: pages.get(materialId)!, topics, targets, bank, ...(input.flagged ? { flagged: input.flagged } : {}), ...(input.notes ? { notes: input.notes } : {}) }, deps);
    } catch (e) {
    if (e instanceof PipelineDeferred) throw e;
      for (const t of targets) skipped.push({ objectiveId: t.objective.id, reason: `couldn't write questions: ${e instanceof Error ? e.message : String(e)}` });
      continue;
    }
    for (const [topicId, qs] of Object.entries(written.questions)) {
      questions[topicId] = [...(questions[topicId] ?? []), ...qs];
      bank[topicId] = [...(bank[topicId] ?? []), ...qs];
    }
    dropped.push(...written.dropped);
  }
  for (const s of skipped) dropped.push({ prompt: `Objective "${input.objectives[s.objectiveId]?.name ?? s.objectiveId}"`, reason: `${SKIPPED_PREFIX}${s.reason}`, objectiveId: s.objectiveId });
  const used = [...byMaterial.keys()];
  const run: PipelineRun = {
    id: input.runId,
    kind: "top-up",
    courseId: input.course.id,
    materialId: used.length === 1 ? used[0] : null,
    at: input.now,
    model: input.model,
    status: "done",
    topicsCreated: [],
    objectivesCreated: [],
    objectivesAttached: [...new Set(attached)],
    questionsAdded: Object.values(questions).flat().length,
    dropped,
  };
  return { questions, run, skipped };
}

/* ── Deep review: harder questions written when it starts ─────────────── */

export interface DeepInput extends Pick<TopUpInput, "course" | "objectives" | "bank" | "materials" | "materialPages" | "flagged" | "notes"> {
  /** The objectives to cover, most urgent first. */
  objectiveIds: readonly string[];
  /** Questions to write in all. */
  count: number;
}

/**
 * Write a deep review's questions: `count` of them spread over the objectives in priority order
 * (one each down the list, then round again), each from the pages
 * its objective is taught on, marked `deep`. Objectives with nothing to write from are skipped.
 */
export async function runDeepReview(input: DeepInput, deps: Pick<RunDeps, "call" | "newId" | "claimWriting">): Promise<{ questions: Record<string, QuizQuestion[]>; dropped: PipelineRun["dropped"]; skipped: TopUpSkip[] }> {
  const all = Object.values(input.bank).flat();
  const skipped: TopUpSkip[] = [];
  const writable: Array<{ o: Objective; material: Material; pages: MaterialPages }> = [];
  for (const id of new Set(input.objectiveIds.map((id) => survivorId(id, input.objectives)))) {
    const o = input.objectives[id];
    if (!o || o.review === "archived") continue;
    const found = sourceFor(o, input);
    if ("reason" in found) skipped.push({ objectiveId: id, reason: found.reason });
    else writable.push({ o, ...found });
  }
  const need = new Map<string, number>();
  for (let assigned = 0; assigned < input.count && writable.length; ) {
    for (const w of writable) {
      if (assigned >= input.count) break;
      need.set(w.o.id, (need.get(w.o.id) ?? 0) + 1);
      assigned++;
    }
  }
  const byMaterial = new Map<string, { material: Material; targets: WriteTarget[]; picks: Array<{ objective: Objective; pages: MaterialPages }> }>();
  for (const w of writable) {
    const n = need.get(w.o.id);
    if (!n) continue;
    const group = byMaterial.get(w.material.id) ?? { material: w.material, targets: [], picks: [] };
    group.targets.push({ objective: w.o, existing: all.filter((q) => q.objectiveId === w.o.id), need: n });
    group.picks.push({ objective: w.o, pages: w.pages });
    byMaterial.set(w.material.id, group);
  }
  const topics = new Map(input.course.topics.map((t) => [t.id, t]));
  const questions: Record<string, QuizQuestion[]> = {};
  const dropped: PipelineRun["dropped"] = [];
  const written = await Promise.all(
    [...byMaterial.values()].map(({ material, targets, picks }) =>
      writeQuestions({ course: input.course, material, pages: pagesForAll(input.materialPages[material.id], material, picks), topics, targets, bank: input.bank, deep: true, ...(input.flagged ? { flagged: input.flagged } : {}), ...(input.notes ? { notes: input.notes } : {}) }, deps),
    ),
  );
  for (const w of written) {
    for (const [topicId, qs] of Object.entries(w.questions)) questions[topicId] = [...(questions[topicId] ?? []), ...qs];
    dropped.push(...w.dropped);
  }
  return { questions, dropped, skipped };
}

/**
 * Dive questions written earlier and never answered, for these objectives (merged ones followed),
 * picked the way a dive is ordered: one per objective in priority order, then round again, `count`
 * in all. A dive asks these before any new ones are written.
 */
export function unansweredDeepQuestions(
  input: Pick<DeepInput, "objectives" | "bank" | "objectiveIds" | "count">,
  answered: ReadonlySet<string>,
): Array<{ topicId: string; question: QuizQuestion }> {
  const byObjective = new Map<string, Array<{ topicId: string; question: QuizQuestion }>>();
  for (const [topicId, questions] of Object.entries(input.bank)) {
    for (const question of questions) {
      if (!question.deep || answered.has(question.id)) continue;
      const id = survivorId(question.objectiveId, input.objectives);
      byObjective.set(id, [...(byObjective.get(id) ?? []), { topicId, question }]);
    }
  }
  const order = [...new Set(input.objectiveIds.map((id) => survivorId(id, input.objectives)))].filter((id) => input.objectives[id] && input.objectives[id].review !== "archived");
  const picked: Array<{ topicId: string; question: QuizQuestion }> = [];
  const rounds = Math.max(0, ...order.map((id) => byObjective.get(id)?.length ?? 0));
  for (let round = 0; round < rounds && picked.length < input.count; round++) {
    for (const id of order) {
      if (picked.length >= input.count) break;
      const next = byObjective.get(id)?.[round];
      if (next) picked.push(next);
    }
  }
  return picked;
}
