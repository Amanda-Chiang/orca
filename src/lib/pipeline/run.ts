import { PipelineDeferred } from "../jobs/staged/types.ts";
/**
 * The upload pipeline: extract → match duplicates → write questions. Model calls are
 * injected (`call`), so the orchestration is tested with fakes; the result is a plan that
 * `applyUploadPlan` merges into the course. Nothing here touches the store.
 */
import type { FlaggedQuestion, Material, MaterialPages, Objective, ObjectiveSignal, PipelineRun, QuizQuestion, Relation, Topic, TopicPlace } from "../data.ts";
import { type Named, exactMatch, shortlist } from "../course/match.ts";
import { isExpressionAnswer } from "../grading.ts";
import { locatorInPages } from "../course/study.ts";
import { type PageRange, addRanges, describePlaces } from "../course/places.ts";
import { pagesFor } from "./topup.ts";
import { sanitize } from "../untrusted/sanitize.ts";
import { screen } from "../untrusted/screen.ts";
import { urlsIn, validateFields } from "../untrusted/validate.ts";
import { linkReason, linkTopics, liveDirectional } from "./link.ts";
import { flaggedFor } from "./flagged.ts";
import { struggledItemOk } from "./marked.ts";
import type { OrcaNotes } from "./notes.ts";
import { DIRECTIONAL, KIND_RANK, LOOP_REASON, closesLoop, pairKey } from "../course/links.ts";
import { QUESTIONS_PER_OBJECTIVE, promptKey, topicsOnly } from "./questions.ts";
import { mathProblem } from "../math-text.ts";
import { courseObjectiveWeights } from "../course/weights.ts";
import { WARM_UP_WRITES } from "../mastery/warmup.ts";
import { DEEP_TEXT, type GeneratedQuestion, HINT, MAX_HINTS, OPTION_NOTE, type MapOutput, type ObjectivesOutput, type StepInput, type StepName, type StepOutput } from "./schemas.ts";
import { logLine } from "../server/log.ts";

export type CallStep = <S extends StepName>(step: S, input: StepInput<S>) => Promise<StepOutput<S>>;

export type Progress =
  | { stage: "transcribing"; pages: number }
  | { stage: "figures-reading"; slides: number }
  /** Mapping the file; `part` (of `parts`, pages `from`–`to`) once the parts are known. */
  | { stage: "mapping"; part?: number; parts?: number; from?: number; to?: number }
  | { stage: "objectives"; topic: string }
  | { stage: "writing"; objectives: number }
  | { stage: "figures"; slides: number };

export interface RunInput {
  course: { id: string; name: string; short: string; topics: Topic[] };
  objectives: Readonly<Record<string, Objective>>;
  bank: Readonly<Record<string, QuizQuestion[]>>;
  relations: readonly Relation[];
  material: Material;
  /** The course's materials, so the table of contents can say where each topic is taught by file name. */
  materials: ReadonlyArray<{ id: string; filename: string }>;
  /** The file's pages; `source` "vision" marks a page read from its image (only those can carry marked passages). */
  pages: MaterialPages;
  /**
   * How the student marks confusion in their notes (screened), when they've said: the objectives
   * step's `struggled` items are kept only then (no description, nothing is looked for).
   */
  markers?: string | null;
  /** What hidden text the server dropped when it read the file; recorded on the run (decision 13). */
  hiddenText?: { items: number; pages: number[] };
  /** The course's thumbs-down questions (cleaned, newest first), for question writing. */
  flagged?: readonly FlaggedQuestion[];
  /** Notes for Orca, cleaned (./notes.ts); null or absent when the student has none. */
  notes?: OrcaNotes | null;
  runId: string;
  model: string;
  /** ISO time of the run. */
  now: string;
}

export interface RunDeps {
  call: CallStep;
  newId: () => string;
  /** Render one slide as an image URL for a figure question; null when it can't be. */
  renderFigure?: (slide: number) => Promise<string | null>;
  onProgress?: (p: Progress) => void;
  /** Stop after the structure (topics, objectives, relations): no questions are written or checked. */
  structureOnly?: boolean;
  /** Durable writers reserve objective stock before paying for it. */
  claimWriting?: (input: WriteInput) => Promise<WriteTarget[]>;
}

export interface UploadPlan {
  newTopics: Topic[];
  /** Existing topics this upload taught: their source with this file's ranges added. */
  topicSources: Record<string, TopicPlace[]>;
  newObjectives: Objective[];
  /** Existing objectives this upload covered: this upload's signal. */
  objectiveUpdates: Record<string, { signal: ObjectiveSignal | null }>;
  relations: Relation[];
  /** topicId → new questions. */
  questions: Record<string, QuizQuestion[]>;
  /** Marked passages (weak points first, Plan B): struggle flags to record once the objectives are saved. */
  flags: Array<{ objectiveId: string; page: number; quote: string }>;
  run: PipelineRun;
}

const OBJECTIVES_PER_CALL = 8;
/** Questions one writing call is asked for: a batch size, not a limit (more are written over several rounds). */
const QUESTIONS_PER_CALL = { generate: 16, deep: 8 } as const;

/** Run `fn` over `items`, at most `limit` at a time, keeping order. */
async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  const failed = settled.find((r) => r.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
  return out;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Course items as the matcher and the prompts see them; a merged-away item stands for its survivor. */
function asNamed<T extends { id: string; name: string; review: Topic["review"]; mergedInto?: string; description?: string }>(items: readonly T[]): Named[] {
  return items.map((i) => ({ id: i.id, name: i.name, review: i.review, mergedInto: i.mergedInto, description: i.description }));
}

function survivor<T extends { id: string; mergedInto?: string }>(id: string, byId: ReadonlyMap<string, T>): T | undefined {
  let current = byId.get(id);
  for (let n = 0; n < 50 && current?.mergedInto; n++) current = byId.get(current.mergedInto);
  return current;
}

type Resolution = { kind: "existing"; id: string } | { kind: "new"; uncertain?: { candidateId: string; reasoning: string } } | { kind: "dropped"; reason: string };

/**
 * Decide whether an extracted item is an existing one: the id the model reused, then exact names,
 * then (only if anything is close) one reconciliation call.
 */
async function resolve(
  kind: "topic" | "objective",
  candidate: { existingId: string | null; name: string; description: string },
  existing: readonly Named[],
  call: CallStep,
): Promise<Resolution> {
  const byId = new Map(existing.map((e) => [e.id, e]));
  const verdict = (id: string): Resolution => {
    const s = survivor(id, byId);
    if (!s) return { kind: "new" };
    return s.review === "archived" ? { kind: "dropped", reason: `the same as rejected ${kind} "${s.name}"` } : { kind: "existing", id: s.id };
  };
  if (candidate.existingId && byId.has(candidate.existingId)) return verdict(candidate.existingId);
  const exact = exactMatch([candidate.name], existing);
  if (exact) return exact.kind === "live" ? { kind: "existing", id: exact.id } : { kind: "dropped", reason: `the same as rejected ${kind} "${byId.get(exact.id)?.name}"` };
  const close = shortlist(candidate, existing);
  if (!close.length) return { kind: "new" };
  try {
    const r = await call("reconcile", {
      kind,
      candidate: { name: candidate.name, description: candidate.description },
      existing: close.map((c) => ({ id: c.id, name: c.name, description: c.description ?? "", rejected: c.review === "archived" })),
    });
    const match = r.matchId && byId.has(r.matchId) ? r.matchId : null;
    if (r.decision === "same" && match) return verdict(match);
    // Model prose shown on the review screen: sanitised like every generated string (decision 13).
    if (r.decision === "uncertain") return { kind: "new", uncertain: { candidateId: match ?? close[0].id, reasoning: shown(r.reasoning) } };
    return { kind: "new" };
  } catch (e) {
    if (e instanceof PipelineDeferred) throw e;
    return { kind: "new", uncertain: { candidateId: close[0].id, reasoning: `Couldn't check for a duplicate: ${errorText(e)}` } };
  }
}

/** Problems that make a generated question unusable, before any model checks it. */
/** The shape rules of a question Orca stores (also applied to one Claude writes, src/lib/connector/question-check.ts). */
export function structuralProblem(q: GeneratedQuestion, inferred: boolean): string | null {
  if (q.kind === "Multiple choice" && (q.options.length !== 4 || q.answer < 0 || q.answer > 3)) return "multiple choice needs four options and a valid answer";
  if (q.kind === "True or false" && (q.options.length !== 2 || q.answer < 0 || q.answer > 1)) return "true/false needs two options and a valid answer";
  if (q.kind === "Short answer" && !(q.exact && q.exact.length) && !q.rubric) return "short answer with neither an exact answer nor a rubric";
  // Exact answers are compared with what the student types, so they stay plain text.
  if (q.exact?.some((e) => /\\[(\[]/.test(e))) return "an exact answer is written as LaTeX";
  // Exact matching can't tell "a+c" from "c+a" (owner, 2026-11-08): an expression needs a rubric or choices.
  if (q.kind === "Short answer" && q.exact?.some(isExpressionAnswer)) return "an algebraic or Boolean expression as an exact answer (give a rubric or make it multiple choice)";
  if (!inferred && !q.anchor) return "no source anchor";
  return null;
}

/**
 * A choice question's notes for wrong picks (optionNotes, owner 2026-11-29), when it has them: one
 * per option in the options' order, empty for the right one, written for every wrong one, each at most
 * OPTION_NOTE characters. Null, an empty list and any short answer's are fine (no notes: the question
 * shows only its explanation). A problem costs the notes, not the question (the explanation still teaches).
 */
export function optionNotesProblem(q: Pick<GeneratedQuestion, "kind" | "options" | "answer" | "optionNotes">): string | null {
  if (q.kind === "Short answer" || !q.optionNotes?.length) return null;
  const long = q.optionNotes.findIndex((n) => n.length > OPTION_NOTE);
  if (long >= 0) return `option notes: option ${long + 1}'s note is over ${OPTION_NOTE} characters`;
  if (q.optionNotes.length !== q.options.length) return `option notes: ${q.optionNotes.length} for ${q.options.length} options`;
  if (q.optionNotes[q.answer]?.trim()) return "option notes: the right option has a note";
  const missing = q.optionNotes.findIndex((n, i) => i !== q.answer && !n.trim());
  if (missing >= 0) return `option notes: option ${missing + 1} (a wrong one) has no note`;
  return null;
}

/**
 * A question's hints (owner, 2026-12-01), when it has them: at most MAX_HINTS, none blank, each at
 * most HINT characters, their math renders. A problem costs the hints, not the question (it can
 * still be answered without them). Null and an empty list are fine (no Hint button).
 */
export function hintsProblem(q: { hints?: string[] | null }): string | null {
  if (!q.hints?.length) return null;
  if (q.hints.length > MAX_HINTS) return `hints: ${q.hints.length}, at most ${MAX_HINTS}`;
  for (const [i, h] of q.hints.entries()) {
    if (!h.trim()) return `hints: hint ${i + 1} is blank`;
    if (h.length > HINT) return `hints: hint ${i + 1} is over ${HINT} characters`;
    const math = mathProblem(h);
    if (math) return `hint ${i + 1} ${math}`;
  }
  return null;
}

/** The validators' field names for a question's hints. */
export const hintFields = (q: { hints?: string[] | null }): Record<string, string> => Object.fromEntries((q.hints ?? []).map((h, i) => [`hint ${i + 1}`, h]));

/** The stored hints, from the validated fields. */
export const keptHints = (q: { hints?: string[] | null }, values: Record<string, string>): string[] | undefined =>
  q.hints?.length ? q.hints.map((_, i) => values[`hint ${i + 1}`]) : undefined;

/** The validators' field names for a choice question's notes on its wrong options. */
export const optionNoteFields = (q: Pick<GeneratedQuestion, "kind" | "answer" | "optionNotes">): Record<string, string> =>
  q.kind === "Short answer" || !q.optionNotes?.length ? {} : Object.fromEntries(q.optionNotes.flatMap((n, i) => (i === q.answer ? [] : [[`option note ${i + 1}`, n]])));

/** The stored notes, from the validated fields: aligned with the options, "" for the right one. */
export const keptOptionNotes = (q: Pick<GeneratedQuestion, "kind" | "answer" | "optionNotes">, values: Record<string, string>): string[] | undefined =>
  q.kind === "Short answer" || !q.optionNotes?.length ? undefined : q.optionNotes.map((_, i) => (i === q.answer ? "" : values[`option note ${i + 1}`]));

/** Dropped-list reasons that begin like this were refused by the output validators (decision 13). */
export const REFUSED_PREFIX = "refused: ";

/** Model text that is only shown (a dropped prompt, a check's reasoning): sanitised, never trusted to be short. */
const shown = (text: string, max = 240) => sanitize(text, max).text;

/** What the validators need to know about the material: which slides exist and which URLs it contains. */
export interface MaterialFacts {
  pages: ReadonlySet<number>;
  allowedUrls: ReadonlySet<string>;
}

export function materialFacts(pages: ReadonlyArray<{ n: number; text: string }>): MaterialFacts {
  return { pages: new Set(pages.map((p) => p.n)), allowedUrls: urlsIn(pages.map((p) => p.text).join("\n")) };
}

/** An anchor that names slides must name ones the material has; one that names something else (a problem number) can't be checked and is kept. */
function anchorExists(locator: string, facts: MaterialFacts): boolean {
  return locatorInPages(locator, facts.pages);
}

/** How a refusal for a page the material lacks ends (places, relation anchors, question anchors, figure slides). */
const MISSING_PAGE = "which this material doesn't have";

/**
 * A run's refusals for pages the material doesn't have: logged with the run (upload.finish) so this class of
 * failure (2026-12-13: a deck sent as one text, the model citing its slide numbers) shows without reading runs.
 */
export function missingPageRefusals(dropped: ReadonlyArray<{ reason: string }>): number {
  return dropped.filter((d) => d.reason.startsWith(REFUSED_PREFIX) && d.reason.endsWith(MISSING_PAGE)).length;
}

const TEXT_RULE = (facts: MaterialFacts, maxChars = 1200) => ({ maxChars, allowedUrls: facts.allowedUrls });
/** Extracted text (topics, objectives, their excerpts) has no length limit (2026-10-25): only what it contains is checked. */
const EXTRACTED_RULE = (facts: MaterialFacts) => ({ allowedUrls: facts.allowedUrls });

/** The pattern screen over every page of the material, each hit tagged with its slide and its severity. */
export function screenMaterial(pages: ReadonlyArray<{ n: number; text: string }>): NonNullable<PipelineRun["security"]>["screen"] {
  const hits: NonNullable<PipelineRun["security"]>["screen"] = [];
  for (const p of pages) {
    for (const h of screen(p.text).hits) {
      if (hits.length >= 40) return hits;
      hits.push({ check: h.check, severity: h.severity, quote: `slide ${p.n}: ${h.quote}`.slice(0, 240) });
    }
  }
  return hits;
}

/** The fewest letters and digits a reported quote needs before it can be matched to the notes. */
const FROM_NOTES_MIN = 20;

/** Letters and digits only, lowercased: a quote matches the notes whatever its quote marks, spacing or punctuation. */
const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * A reported "instruction" that is really the student's own Notes for Orca, which the map call sees
 * beside the material: theirs, not the file's, so never a warning about the file (2026-11-24).
 */
export function fromNotes(quote: string, notes: OrcaNotes | null | undefined): boolean {
  const q = bare(quote);
  // A short phrase could match the notes by chance and hide a real finding in the file: only a
  // quote of some length is taken as the notes themselves.
  if (q.length < FROM_NOTES_MIN || !notes) return false;
  return [notes.forThisClass, notes.forAllClasses].some((n) => n != null && bare(n).includes(q));
}

/** Characters of page text in one part of a file: a batch size, not a limit (a long file is mapped in several parts). */
export const PART_CHARS = 60_000;

/** Consecutive pages up to `maxChars` of text each; a page is never split, and a page over the budget is a part of its own. */
export function splitParts<P extends { n: number; text: string }>(pages: readonly P[], maxChars = PART_CHARS): P[][] {
  const parts: P[][] = [];
  let current: P[] = [];
  let size = 0;
  for (const p of pages) {
    if (current.length && size + p.text.length > maxChars) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(p);
    size += p.text.length;
  }
  if (current.length) parts.push(current);
  return parts;
}

const pagesLabel = (from: number, to: number) => (from === to ? `Page ${from}` : `Pages ${from}–${to}`);

/**
 * Build an upload's structure and questions. The file is read part by part (`splitParts`): each
 * part's `map` call sees its pages and the course's table of contents (every topic, what it is and
 * where it's taught), then one `objectives` call per topic the part teaches sees only that topic's
 * objectives and pages. A later part sees what earlier parts added. Questions are then written from
 * each objective's own pages (`pagesFor`). A part or a topic whose call fails is listed in `dropped`
 * and the rest is kept; when no part could be mapped, the upload fails with the last error.
 */
export async function runUpload(input: RunInput, deps: RunDeps): Promise<UploadPlan> {
  const { call, newId } = deps;
  const progress = deps.onProgress ?? (() => {});
  const dropped: PipelineRun["dropped"] = [];
  const refuse = (what: string, reason: string) => dropped.push({ prompt: what, reason: `${REFUSED_PREFIX}${reason}` });
  const flags: UploadPlan["flags"] = [];
  // A marked passage about an objective, checked against the pages that objectives call was sent.
  const keepFlags = (objectiveId: string, items: ReadonlyArray<{ page: number; quote: string }>, name: string, sent: RunInput["pages"]) => {
    if (!input.markers) return;
    for (const item of items) {
      if (!struggledItemOk(item, sent)) {
        dropped.push({ prompt: `A marked passage for "${shown(name, 120)}"`, reason: `skipped: it isn't inside a marked passage on page ${item.page}` });
        continue;
      }
      if (!flags.some((f) => f.objectiveId === objectiveId && f.page === item.page)) flags.push({ objectiveId, page: item.page, quote: sanitize(item.quote, 300).text });
    }
  };
  const signalFor = (places: ObjectiveSignal["places"], emphasis: ObjectiveSignal["emphasis"] | null): ObjectiveSignal | null =>
    places.length || emphasis ? { materialId: input.material.id, materialType: input.material.type, places, ...(emphasis ? { emphasis } : {}) } : null;
  const course = { name: input.course.name, short: input.course.short };
  const material = { filename: input.material.filename, type: input.material.type };
  const notes = input.notes ? { notes: input.notes } : {};
  const filenames = new Map([...input.materials.map((m) => [m.id, m.filename] as const), [input.material.id, input.material.filename] as const]);
  const facts = materialFacts(input.pages);
  // Decision 13: the material is screened for instruction-like text before anything is built from it; a hit never blocks.
  const materialScreen = screenMaterial(input.pages);
  const instructionsFound: string[] = [];

  const newTopics: Topic[] = [];
  /** Existing topics this upload taught: their source with this file's ranges added. */
  const topicSources: Record<string, TopicPlace[]> = {};
  const newObjectives: Objective[] = [];
  const objectiveUpdates: UploadPlan["objectiveUpdates"] = {};
  const relations: Relation[] = [];
  const allTopics = () => [...input.course.topics, ...newTopics];
  const sourceOf = (id: string): TopicPlace[] => newTopics.find((t) => t.id === id)?.source ?? topicSources[id] ?? input.course.topics.find((t) => t.id === id)?.source ?? [];
  const addSource = (id: string, ranges: readonly PageRange[]) => {
    const fresh = newTopics.find((t) => t.id === id);
    if (fresh) fresh.source = addRanges(fresh.source ?? [], input.material.id, ranges);
    else topicSources[id] = addRanges(sourceOf(id), input.material.id, ranges);
  };
  const objectivesOf = (topicId: string) => [...Object.values(input.objectives), ...newObjectives].filter((o) => o.topicId === topicId);
  // Items archived because their material was removed aren't the student's rejections: they're left out, so this upload may create them afresh.
  const listed = <T extends Named>(items: T[]) => items.filter((i) => !i.mergedInto && !i.archivedWithMaterial).map((i) => ({ id: i.id, name: i.name, description: i.description, rejected: i.review === "archived" }));
  const liveTopic = (id: string) => newTopics.some((t) => t.id === id) || input.course.topics.some((t) => t.id === id && t.review !== "archived");
  const confirmedTopic = (id: string) => input.course.topics.some((t) => t.id === id && t.review === "confirmed");
  // One link per pair of topics: a pair the course links already is skipped; within this upload the most specific kind comes first.
  const linkedPairs = new Set(input.relations.filter((r) => r.review !== "archived").map((r) => pairKey(r.from, r.to)));
  const directional = liveDirectional(input.relations, input.course.topics);

  const parts = splitParts(input.pages);
  let mappedParts = 0;
  let lastFailure: unknown = null;
  for (const [i, part] of parts.entries()) {
    const first = part[0].n;
    const last = part.at(-1)!.n;
    progress({ stage: "mapping", part: i + 1, parts: parts.length, from: first, to: last });
    const toc = allTopics()
      .filter((t) => !t.mergedInto && !t.archivedWithMaterial)
      .map((t) => ({
        id: t.id,
        name: t.name,
        summary: t.summary ?? "",
        objectives: objectivesOf(t.id).filter((o) => o.review !== "archived").length,
        taught: describePlaces(sourceOf(t.id), filenames),
        rejected: t.review === "archived",
      }));
    let mapped: MapOutput;
    try {
      mapped = await call("map", { course, material, pages: part, part: { index: i + 1, count: parts.length }, toc, ...notes });
    } catch (e) {
    if (e instanceof PipelineDeferred) throw e;
      dropped.push({ prompt: pagesLabel(first, last), reason: `couldn't be mapped: ${errorText(e)}` });
      lastFailure = e;
      continue;
    }
    mappedParts++;
    instructionsFound.push(...mapped.instructionsFound.map((q) => sanitize(q, 240).text).filter((q) => q.length > 0 && !fromNotes(q, input.notes)));

    /* Topics: the table of contents first (exact name, then reconciliation with the closest topics) */
    const topicByRef = new Map<string, { kind: "topic"; id: string } | { kind: "dropped" }>();
    /** topicId → its pages in this part. */
    const taught = new Map<string, PageRange[]>();
    const known = asNamed(allTopics().filter((t) => !t.archivedWithMaterial)); // removed material's topics aren't rejections
    const topicTexts = mapped.topics.map((t) => validateFields({ name: t.name, summary: t.summary }, EXTRACTED_RULE(facts)));
    const topicResolutions = await pool(mapped.topics, 4, (t, k) =>
      topicTexts[k].ok ? resolve("topic", { existingId: t.existingId, name: t.name, description: t.summary }, known, call) : Promise.resolve<Resolution>({ kind: "dropped", reason: "" }),
    );
    mapped.topics.forEach((t, k) => {
      const r = topicResolutions[k];
      const text = topicTexts[k];
      if (!text.ok) {
        refuse(`Topic "${sanitize(t.name, 60).text}"`, text.reason);
        topicByRef.set(t.localId, { kind: "dropped" });
        return;
      }
      if (r.kind === "dropped") {
        dropped.push({ prompt: `Topic "${t.name}"`, reason: `skipped: ${r.reason}` });
        topicByRef.set(t.localId, { kind: "dropped" });
        return;
      }
      // Ranges are kept to this part's pages; a topic naming none of them is refused, never guessed.
      const ranges = t.pages.map((p) => ({ from: Math.max(Math.min(p.from, p.to), first), to: Math.min(Math.max(p.from, p.to), last) })).filter((p) => p.from <= p.to);
      if (!ranges.length) {
        refuse(`Topic "${sanitize(t.name, 60).text}"`, `names pages this part (${first}–${last}) doesn't have`);
        topicByRef.set(t.localId, { kind: "dropped" });
        return;
      }
      // Two topics with the same name in one upload are one topic.
      const id = r.kind === "existing" ? r.id : (exactMatch([t.name], asNamed(newTopics))?.id ?? null);
      if (id) {
        addSource(id, ranges);
        taught.set(id, [...(taught.get(id) ?? []), ...ranges]);
        topicByRef.set(t.localId, { kind: "topic", id });
        return;
      }
      const topic: Topic = {
        id: newId(),
        name: t.name,
        review: "proposed",
        materialId: input.material.id,
        pos: { x: 0, y: 0 },
        summary: t.summary,
        source: addRanges([], input.material.id, ranges),
        ...(r.kind === "new" && r.uncertain ? { uncertain: r.uncertain } : {}),
      };
      newTopics.push(topic);
      taught.set(topic.id, ranges);
      topicByRef.set(t.localId, { kind: "topic", id: topic.id });
    });

    /* Relations between topics (new and existing; a merged topic's links go to its survivor) */
    const linkTopic = (ref: string): string | null => {
      const r = topicByRef.get(ref);
      if (r) return r.kind === "topic" ? r.id : null;
      const s = survivor(ref, new Map(allTopics().map((t) => [t.id, t])));
      return s && liveTopic(s.id) ? s.id : null;
    };
    for (const r of [...mapped.relations].sort((a, b) => KIND_RANK[a.type] - KIND_RANK[b.type])) {
      const from = linkTopic(r.from);
      const to = linkTopic(r.to);
      if (!from || !to || from === to) continue;
      if (linkedPairs.has(pairKey(from, to))) continue;
      const reason = linkReason(r.reason);
      if (!reason.ok) {
        refuse(`A ${r.type} relation`, reason.reason);
        continue;
      }
      if (DIRECTIONAL.has(r.type) && closesLoop(directional, from, to)) {
        dropped.push({ prompt: `A ${r.type} relation`, reason: LOOP_REASON });
        continue;
      }
      if (r.anchor) {
        const v = validateFields({ excerpt: r.anchor.excerpt }, EXTRACTED_RULE(facts));
        if (!v.ok || !anchorExists(r.anchor.locator, facts)) {
          refuse(`A ${r.type} relation`, v.ok ? `its anchor names ${r.anchor.locator}, ${MISSING_PAGE}` : v.reason);
          continue;
        }
      }
      linkedPairs.add(pairKey(from, to));
      if (DIRECTIONAL.has(r.type)) directional.push({ from, to, type: r.type });
      relations.push({ id: newId(), from, to, type: r.type, anchor: r.anchor, review: "proposed", materialId: input.material.id, reason: reason.text });
    }

    /* Objectives: one topic at a time, against that topic's objectives only */
    await pool([...taught].filter(([id]) => liveTopic(id)), 4, async ([topicId, ranges]) => {
      const topic = allTopics().find((t) => t.id === topicId)!;
      progress({ stage: "objectives", topic: topic.name });
      const wanted = new Set(ranges.flatMap((r) => Array.from({ length: r.to - r.from + 1 }, (_, k) => r.from + k)));
      const own = asNamed(objectivesOf(topicId).filter((o) => !o.archivedWithMaterial)); // removed material's objectives aren't rejections
      let found: ObjectivesOutput;
      const sent = part.filter((p) => wanted.has(p.n));
      try {
        found = await call("objectives", { course, material, pages: sent.map(({ n, text }) => ({ n, text })), topic: { id: topic.id, name: topic.name, summary: topic.summary ?? "" }, existingObjectives: listed(own), ...notes });
      } catch (e) {
    if (e instanceof PipelineDeferred) throw e;
        dropped.push({ prompt: `Objectives for "${topic.name}"`, reason: `couldn't be found: ${errorText(e)}` });
        return;
      }
      const texts = found.objectives.map((o) =>
        validateFields(
          { name: o.name, description: o.description, ...Object.fromEntries(o.places.map((pl, k) => [`place ${k + 1}`, pl.excerpt])), ...(o.emphasis ? { emphasis: o.emphasis.quote } : {}) },
          EXTRACTED_RULE(facts),
        ),
      );
      const resolutions = await pool(found.objectives, 4, (o, k) =>
        texts[k].ok ? resolve("objective", { existingId: o.existingId, name: o.name, description: o.description }, own, call) : Promise.resolve<Resolution>({ kind: "dropped", reason: "" }),
      );
      found.objectives.forEach((o, k) => {
        const r = resolutions[k];
        const text = texts[k];
        if (!text.ok) {
          refuse(`Objective "${sanitize(o.name, 120).text}"`, text.reason);
          return;
        }
        // A place that names slides the material doesn't have is left out (the objective stays).
        const places = o.places.filter((pl) => {
          const ok = anchorExists(pl.locator, facts);
          if (!ok) refuse(`A place of objective "${o.name}"`, `names ${pl.locator}, ${MISSING_PAGE}`);
          return ok;
        });
        const signal = o.origin === "material" ? signalFor(places, o.emphasis) : signalFor([], o.emphasis);
        if (r.kind === "dropped") {
          dropped.push({ prompt: `Objective "${o.name}"`, reason: `skipped: ${r.reason}` });
          return;
        }
        const twin = r.kind === "existing" ? null : exactMatch([o.name], asNamed(newObjectives.filter((x) => x.topicId === topicId)));
        if (r.kind === "existing" && !newObjectives.some((x) => x.id === r.id)) {
          keepFlags(r.id, o.struggled ?? [], o.name, sent);
          const update = (objectiveUpdates[r.id] ??= { signal: null });
          if (signal) update.signal = update.signal ? { ...update.signal, places: [...update.signal.places, ...signal.places], emphasis: signal.emphasis ?? update.signal.emphasis } : signal;
          return;
        }
        // One made earlier in this upload (an earlier part, or the same name twice): it gains this signal.
        const earlier = newObjectives.find((x) => x.id === (r.kind === "existing" ? r.id : twin?.id));
        if (earlier) {
          keepFlags(earlier.id, o.struggled ?? [], o.name, sent);
          if (signal) earlier.signals = [...earlier.signals, signal];
          return;
        }
        const id = newId();
        keepFlags(id, o.struggled ?? [], o.name, sent);
        newObjectives.push({
          id,
          topicId,
          name: o.name,
          description: o.description,
          origin: o.origin,
          review: confirmedTopic(topicId) && r.kind === "new" && !r.uncertain ? "confirmed" : "proposed",
          materialId: input.material.id,
          runId: input.runId,
          signals: signal ? [signal] : [],
          ...(r.kind === "new" && r.uncertain ? { uncertain: r.uncertain } : {}),
        });
      });
    });
  }

  // Nothing could be mapped: the upload fails with why, rather than finishing with nothing in it.
  if (!mappedParts && lastFailure) throw lastFailure;

  /* The link step: this upload's new topics against every topic. The map calls link only what the
     pages spell out; this one may use the subject. A failure costs only the links. */
  if (newTopics.length) {
    try {
      const linked = await linkTopics(
        {
          course: input.course,
          topics: allTopics(),
          newIds: new Set(newTopics.map((t) => t.id)),
          existing: input.relations,
          fromThisRun: relations,
          materialId: input.material.id,
        },
        { call, newId },
      );
      const replaced = new Set(linked.replaced);
      relations.splice(0, relations.length, ...relations.filter((r) => !replaced.has(r.id)), ...linked.links);
      dropped.push(...linked.dropped);
    } catch (e) {
    if (e instanceof PipelineDeferred) throw e;
      dropped.push({ prompt: "Links between topics", reason: `couldn't be found: ${errorText(e)}` });
    }
  }

  const runRecord = (questions: UploadPlan["questions"]): PipelineRun => ({
    id: input.runId,
    courseId: input.course.id,
    materialId: input.material.id,
    at: input.now,
    model: input.model,
    status: "done",
    topicsCreated: newTopics.map((t) => t.id),
    objectivesCreated: newObjectives.map((o) => o.id),
    objectivesAttached: Object.keys(objectiveUpdates),
    questionsAdded: Object.values(questions).flat().length,
    dropped,
    ...(input.hiddenText ? { hiddenText: input.hiddenText } : {}),
    security: {
      screen: materialScreen,
      instructionsFound,
      refused: dropped.filter((d) => d.reason.startsWith(REFUSED_PREFIX)).length,
      // Each refusal is logged as a `generated` security event by the database trigger (decision 13).
      refusedItems: dropped.filter((d) => d.reason.startsWith(REFUSED_PREFIX)).slice(0, 40).map((d) => ({ what: d.prompt.slice(0, 120), reason: d.reason.slice(REFUSED_PREFIX.length, REFUSED_PREFIX.length + 110) })),
    },
  });
  if (deps.structureOnly) return { newTopics, topicSources, newObjectives, objectiveUpdates, relations, questions: {}, flags, run: runRecord({}) };
  /* Hold-back (contract section 5): a past or practice exam is mapped (objectives, coverage, emphasis)
     but never written from, so it stays fresh for a practice test: no targets, no warm-up. */
  if (input.material.heldBack) {
    dropped.push({ prompt: `Questions from ${input.material.filename}`, reason: "skipped: the file is held back for a practice test, so Orca mapped its objectives but wrote nothing from it" });
    return { newTopics, topicSources, newObjectives, objectiveUpdates, relations, questions: {}, flags, run: runRecord({}) };
  }

  /* Questions only for objectives marked in this upload (weak points first), from their own pages:
     every other objective gets them when it's flagged (a top-up) or practised (a dive). */
  const { byTopic, topicsNow } = uploadWritingTargets(input, { newTopics, topicSources, newObjectives, objectiveUpdates, relations, flags }, dropped);
  const questions: UploadPlan["questions"] = {};
  const written = await pool([...byTopic.values()], 2, ({ targets, pages }) =>
    writeQuestions(
      // Written from the objectives' own pages, checked against the whole file (an anchor may name a page beside them).
      { course: input.course, material: input.material, pages: input.pages.filter((p) => pages.has(p.n)), facts, topics: topicsNow, targets, bank: input.bank, ...(input.flagged ? { flagged: input.flagged } : {}), ...notes },
      deps,
    ),
  );
  for (const w of written) {
    dropped.push(...w.dropped);
    for (const [topicId, qs] of Object.entries(w.questions)) questions[topicId] = [...(questions[topicId] ?? []), ...qs];
  }

  return { newTopics, topicSources, newObjectives, objectiveUpdates, relations, questions, flags, run: runRecord(questions) };
}

/** Select writing targets independently of extraction. Staged jobs persist these before releasing the structure lane. */
export function uploadWritingTargets(input: RunInput, plan: Pick<UploadPlan, "newTopics" | "topicSources" | "newObjectives" | "objectiveUpdates" | "relations" | "flags">, dropped: PipelineRun["dropped"] = []) {
  const { newTopics, newObjectives, objectiveUpdates, relations, flags } = plan;
  const allTopics = () => [...input.course.topics, ...newTopics];
  const sourceOf = (id: string) => newTopics.find((t) => t.id === id)?.source ?? plan.topicSources[id] ?? input.course.topics.find((t) => t.id === id)?.source ?? [];
  const objectiveById = new Map<string, Objective>([...Object.values(input.objectives), ...newObjectives].map((o) => [o.id, o]));
  for (const [id, update] of Object.entries(objectiveUpdates)) {
    const o = objectiveById.get(id);
    if (o && update.signal) objectiveById.set(id, { ...o, signals: [...o.signals, update.signal] });
  }
  const liveQuestions = (id: string) => Object.values(input.bank).flat().filter((q) => survivor(q.objectiveId, objectiveById)?.id === id);
  const topicsNow = new Map(allTopics().map((t) => [t.id, { ...t, source: sourceOf(t.id) }]));
  const byTopic = new Map<string, { targets: WriteTarget[]; pages: Set<number> }>();
  if (input.material.heldBack) return { byTopic, topicsNow };
  for (const id of new Set(flags.map((f) => f.objectiveId))) {
    const o = objectiveById.get(id)!;
    if (o.review === "archived") continue;
    const need = QUESTIONS_PER_OBJECTIVE - liveQuestions(o.id).length;
    if (need <= 0) continue;
    const pages = pagesFor(o, topicsNow.get(o.topicId), input.material, input.pages);
    if (!pages) {
      dropped.push({ prompt: `Objective "${o.name}"`, reason: `skipped: Orca doesn't know where in ${input.material.filename} it's taught, and the file is too long to send whole` });
      continue;
    }
    const group = byTopic.get(o.topicId) ?? { targets: [], pages: new Set<number>() };
    group.targets.push({ objective: o, existing: liveQuestions(o.id), need });
    for (const p of pages) group.pages.add(p.n);
    byTopic.set(o.topicId, group);
  }
  /* Warm-up (owner, 2026-11-08): the course's first upload also gets one
     ordinary question for its heaviest objectives, so the student has something to try before
     anything is flagged. Later uploads don't: by then flags, dives and the warm-up's misses do the writing. */
  if (Object.values(input.bank).flat().length === 0) {
    const live = { ...input.objectives, ...Object.fromEntries(newObjectives.map((o) => [o.id, o])) };
    const weights = courseObjectiveWeights(live, allTopics(), [...input.relations, ...relations]);
    const targeted = new Set([...byTopic.values()].flatMap((g) => g.targets.map((t) => t.objective.id)));
    const heaviest = [...new Set([...newObjectives.map((o) => o.id), ...Object.keys(objectiveUpdates)])]
      .map((id) => objectiveById.get(id))
      .filter((o): o is Objective => !!o && o.review !== "archived" && !targeted.has(o.id) && liveQuestions(o.id).length === 0)
      .sort((a, b) => (weights.get(b.id) ?? 0) - (weights.get(a.id) ?? 0))
      .slice(0, WARM_UP_WRITES);
    for (const o of heaviest) {
      const pages = pagesFor(o, topicsNow.get(o.topicId), input.material, input.pages);
      if (!pages) continue;
      const group = byTopic.get(o.topicId) ?? { targets: [], pages: new Set<number>() };
      group.targets.push({ objective: o, existing: [], need: 1 });
      for (const p of pages) group.pages.add(p.n);
      byTopic.set(o.topicId, group);
    }
  }
  return { byTopic, topicsNow };
}

export interface WriteTarget {
  objective: Objective;
  /** Its questions so far, so the model doesn't repeat them. */
  existing: readonly QuizQuestion[];
  need: number;
}

export interface WriteInput {
  course: { name: string; short: string };
  material: Material;
  pages: Array<{ n: number; text: string }>;
  topics: ReadonlyMap<string, Topic>;
  targets: readonly WriteTarget[];
  /** Every question the course has (topicId → questions), for spotting duplicates. */
  bank: Readonly<Record<string, readonly QuizQuestion[]>>;
  /** Deep-review questions (the "deep" step: longer, harder short answers), marked `deep`. */
  deep?: boolean;
  /** The course's thumbs-down questions (cleaned, newest first), so new ones avoid their problems. */
  flagged?: readonly FlaggedQuestion[];
  /** What anchors and URLs are checked against when `pages` is only part of the material (default: `pages`). */
  facts?: MaterialFacts;
  /** Notes for Orca, cleaned (./notes.ts); null or absent when the student has none. */
  notes?: OrcaNotes | null;
}

/**
 * Write questions for objectives from one material. They aren't checked by a second model call
 * (owner's decision, 2026-10-06); code still refuses what breaks the rules (wrong objective, bad
 * structure, untrusted-text rules, anchors to slides the material lacks), and duplicates of a
 * question the course has or questions whose figure can't be rendered are dropped with a reason.
 */
export async function writeQuestions(
  input: WriteInput,
  deps: Pick<RunDeps, "call" | "newId" | "renderFigure" | "onProgress" | "claimWriting">,
): Promise<{ questions: Record<string, QuizQuestion[]>; dropped: PipelineRun["dropped"] }> {
  const { call, newId } = deps;
  const progress = deps.onProgress ?? (() => {});
  const dropped: PipelineRun["dropped"] = [];
  const facts = input.facts ?? materialFacts(input.pages);
  // From a syllabus every question is general knowledge on the topic: no anchor, not course-specific.
  const general = topicsOnly(input.material);
  /* Write */
  const targets = deps.claimWriting ? await deps.claimWriting(input) : input.targets;
  const touched = targets.map((t) => ({ o: t.objective, asked: t.existing.map((q) => q.prompt), need: t.need }));
  progress({ stage: "writing", objectives: touched.length });
  const topicsById = input.topics;
  const perCall = QUESTIONS_PER_CALL[input.deep ? "deep" : "generate"];
  // Each round asks every objective with questions still to write for up to a call's worth, in calls
  // of at most OBJECTIVES_PER_CALL objectives and `perCall` questions; a later round sees what the
  // earlier ones wrote, so an objective that needs many questions gets different ones.
  const left = new Map(touched.map((x) => [x.o.id, x.need]));
  const generated: Array<{ topicId: string; q: QuizQuestion; figureSlide: number | null }> = [];
  while (touched.some((x) => left.get(x.o.id)! > 0)) {
    const byTopic = new Map<string, Array<{ o: Objective; asked: string[]; need: number }>>();
    for (const x of touched) {
      const need = Math.min(perCall, left.get(x.o.id)!);
      if (need <= 0) continue;
      left.set(x.o.id, left.get(x.o.id)! - need);
      byTopic.set(x.o.topicId, [...(byTopic.get(x.o.topicId) ?? []), { o: x.o, asked: [...x.asked], need }]);
    }
    const jobs: Array<{ topicId: string; xs: Array<{ o: Objective; asked: string[]; need: number }> }> = [];
    for (const [topicId, xs] of byTopic) {
      for (const x of xs) {
        const last = jobs.at(-1);
        if (last && last.topicId === topicId && last.xs.length < OBJECTIVES_PER_CALL && last.xs.reduce((n, y) => n + y.need, 0) + x.need <= perCall) last.xs.push(x);
        else jobs.push({ topicId, xs: [x] });
      }
    }
    const round = (
      await pool(jobs, 3, async ({ topicId, xs }) => {
        const topic = topicsById.get(topicId)!;
        try {
          const out = await call(input.deep ? "deep" : "generate", {
            course: { name: input.course.name, short: input.course.short },
            material: { filename: input.material.filename, type: input.material.type },
            pages: input.pages,
            topic: { name: topic.name, summary: topic.summary ?? "" },
            objectives: xs.map(({ o, asked, need }) => ({ id: o.id, name: o.name, description: o.description, origin: general ? "inferred" : o.origin, need, existingPrompts: asked })),
            ...(input.flagged?.length ? { flagged: flaggedFor(input.flagged, new Set(xs.map((x) => x.o.id))) } : {}),
            ...(input.notes ? { notes: input.notes } : {}),
          });
          const wanted = new Map(xs.map((x) => [x.o.id, x]));
          const kept: Array<{ topicId: string; q: QuizQuestion; figureSlide: number | null }> = [];
          const count = new Map<string, number>();
          for (let g of out.questions) {
            const target = wanted.get(g.objectiveId);
            if (!target) {
              dropped.push({ prompt: shown(g.prompt, 1200), reason: "written for an objective it wasn't asked about" });
              continue;
            }
            if ((count.get(g.objectiveId) ?? 0) >= target.need) continue;
            const inferred = general || target.o.origin === "inferred";
            const problem = structuralProblem(g, inferred);
            if (problem) {
              dropped.push({ prompt: shown(g.prompt, 1200), reason: problem });
              continue;
            }
            // Malformed notes are dropped on their own and the question stays (the explanation still teaches).
            // Not the run's dropped list: the upload card shows that to the student as "left out".
            const notesProblem = optionNotesProblem(g);
            if (notesProblem) {
              // No student id in this pure step's scope: the course and material ids name it.
              logLine("warn", "pipeline.option-notes-dropped", { courseId: input.material.courseId, materialId: input.material.id, objectiveId: g.objectiveId, deep: Boolean(input.deep), reason: "option-notes-invalid", problem: notesProblem });
              g = { ...g, optionNotes: null };
            }
            const hintsBad = hintsProblem(g);
            if (hintsBad) {
              logLine("warn", "pipeline.hints-dropped", { courseId: input.material.courseId, materialId: input.material.id, objectiveId: g.objectiveId, deep: Boolean(input.deep), reason: "hints-invalid", problem: hintsBad });
              g = { ...g, hints: null };
            }
            // Decision 13: every string the model wrote is sanitised and refused for a URL the material
            // doesn't have, HTML, a link or instruction-like text; an anchor must name slides that exist.
            const texts = validateFields(
              {
                prompt: g.prompt,
                explanation: g.explanation,
                ...Object.fromEntries(g.options.map((o, i) => [`option ${i + 1}`, o])),
                ...optionNoteFields(g),
                ...hintFields(g),
                ...Object.fromEntries((g.exact ?? []).map((e, i) => [`exact answer ${i + 1}`, e])),
                ...Object.fromEntries((g.rubric?.requiredIdeas ?? []).map((e, i) => [`required idea ${i + 1}`, e])),
                ...Object.fromEntries((g.rubric?.acceptableAlternatives ?? []).map((e, i) => [`alternative ${i + 1}`, e])),
                ...Object.fromEntries((g.rubric?.knownMisconceptions ?? []).flatMap((m, i) => [[`misconception ${i + 1}`, m.description], ...m.indicativePhrasing.map((ph, j) => [`misconception ${i + 1} phrasing ${j + 1}`, ph])])),
                ...(g.anchor ? { "anchor excerpt": g.anchor.excerpt } : {}),
              },
              TEXT_RULE(facts, input.deep ? DEEP_TEXT : undefined),
            );
            if (!texts.ok) {
              dropped.push({ prompt: shown(g.prompt, 1200), reason: `${REFUSED_PREFIX}${texts.reason}` });
              continue;
            }
            // Math is checked only in what the question shows (not the excerpt, quoted from the material, nor exact answers).
            const math = Object.entries(texts.values).flatMap(([name, text]) => {
              if (name === "anchor excerpt" || name.startsWith("exact answer")) return [];
              const problem = mathProblem(text);
              return problem ? [`${name} ${problem}`] : [];
            })[0];
            if (math) {
              dropped.push({ prompt: shown(g.prompt, 1200), reason: `${REFUSED_PREFIX}${math}` });
              continue;
            }
            if (g.anchor && !anchorExists(g.anchor.locator, facts)) {
              dropped.push({ prompt: shown(g.prompt, 1200), reason: `${REFUSED_PREFIX}its anchor names ${shown(g.anchor.locator, 60)}, ${MISSING_PAGE}` });
              continue;
            }
            if (g.figureSlide !== null && !facts.pages.has(g.figureSlide)) {
              dropped.push({ prompt: shown(g.prompt, 1200), reason: `${REFUSED_PREFIX}needs slide ${g.figureSlide}, ${MISSING_PAGE}` });
              continue;
            }
            count.set(g.objectiveId, (count.get(g.objectiveId) ?? 0) + 1);
            const short = g.kind === "Short answer";
            const v = texts.values;
            const optionNotes = keptOptionNotes(g, v);
            const hints = keptHints(g, v);
            kept.push({
              topicId,
              figureSlide: g.figureSlide,
              q: {
                id: newId(),
                ...(general ? {} : { materialId: input.material.id }),
                objectiveId: g.objectiveId,
                ...(general && target.o.origin !== "inferred" ? { unanchored: true as const } : {}),
                ...(input.deep ? { deep: true } : {}),
                kind: g.kind,
                tier: g.tier,
                topic: topic.name,
                prompt: v.prompt,
                options: short ? [] : g.options.map((_, i) => v[`option ${i + 1}`]),
                answer: short ? -1 : g.answer,
                exact: short && g.exact && g.exact.length ? g.exact.map((_, i) => v[`exact answer ${i + 1}`]) : undefined,
                rubric:
                  short && !(g.exact && g.exact.length) && g.rubric
                    ? {
                        requiredIdeas: g.rubric.requiredIdeas.map((_, i) => v[`required idea ${i + 1}`]),
                        acceptableAlternatives: g.rubric.acceptableAlternatives.map((_, i) => v[`alternative ${i + 1}`]),
                        knownMisconceptions: g.rubric.knownMisconceptions.map((m, i) => ({ description: v[`misconception ${i + 1}`], indicativePhrasing: m.indicativePhrasing.map((_, j) => v[`misconception ${i + 1} phrasing ${j + 1}`]) })),
                      }
                    : undefined,
                explanation: v.explanation,
                ...(optionNotes ? { optionNotes } : {}),
                ...(hints ? { hints } : {}),
                // Questions for inferred objectives must not present themselves as course-specific.
                anchor: inferred ? undefined : g.anchor ? { locator: g.anchor.locator, excerpt: v["anchor excerpt"] } : undefined,
              },
            });
          }
          return kept;
        } catch (e) {
    if (e instanceof PipelineDeferred) throw e;
          dropped.push({ prompt: `Questions for "${topic.name}"`, reason: `couldn't be written: ${errorText(e)}` });
          return [];
        }
      })
    ).flat();
    for (const g of round) touched.find((x) => x.o.id === g.q.objectiveId)?.asked.push(g.q.prompt);
    generated.push(...round);
  }

  const slideText = new Map(input.pages.map((p) => [p.n, p.text]));

  /* Duplicates and figures */
  const seen = new Set(Object.values(input.bank).flat().map((q) => promptKey(q.prompt)));
  const passed: typeof generated = [];
  for (const g of generated) {
    const key = promptKey(g.q.prompt);
    if (seen.has(key)) {
      dropped.push({ prompt: g.q.prompt, reason: "the course already has this question" });
      continue;
    }
    seen.add(key);
    passed.push(g);
  }
  const slides = [...new Set(passed.map((p) => p.figureSlide).filter((n): n is number => n !== null && slideText.has(n)))];
  if (slides.length) progress({ stage: "figures", slides: slides.length });
  const figures = new Map<number, string | null>();
  await pool(slides, 4, async (n) => figures.set(n, deps.renderFigure ? await deps.renderFigure(n).catch(() => null) : null));
  const questions: Record<string, QuizQuestion[]> = {};
  for (const p of passed) {
    if (p.figureSlide !== null) {
      const src = figures.get(p.figureSlide);
      if (!src) {
        dropped.push({ prompt: p.q.prompt, reason: `needs slide ${p.figureSlide} as a figure, which couldn't be rendered` });
        continue;
      }
      p.q.figure = { src, alt: `Slide ${p.figureSlide} of ${input.material.filename}` };
    }
    (questions[p.topicId] ??= []).push(p.q);
  }

  return { questions, dropped };
}
