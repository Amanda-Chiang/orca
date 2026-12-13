/**
 * Objective state as a fold over evidence (docs/MASTERY-PLAN.md §2.3–2.5).
 * Spacing comes from FSRS (ts-fsrs), fed every graded answer from the first one.
 * Orca's own rules sit on top: the mastery bar, mix-ups and retirement.
 * applyAnswer is the step; stateAt reads the result against the clock.
 */
import { type Card, type Grade, Rating, type State, createEmptyCard, fsrs, generatorParameters } from "ts-fsrs";
import { evidenceKey, keepsConfirmation, validateAssessment } from "./assessment.ts";
import { flagStrength } from "./flags.ts";
import type { AnswerEvent, AssessmentEvent, ConfusionEvent, EvidenceEvent, Help, MarkEvent, ObjectiveState, ObjectiveStatus, Outcome, ObjectiveRubric, SignalEvent, UnflagEvent, WorkEvent } from "./types.ts";

export const MASTERY_RULES = {
  /** Historical policy only: credited answers needed for mastery. Adaptive policy has no count gate. */
  requiredCredit: 3,
  /** Distinct days that credit must come from. */
  requiredDays: 2,
  /** Of the credit, at least this much must come from graded answers (not self-marked). */
  requiredGradedCredit: 2,
  /** Credit for a question missed before and answered right on a later day (its answer was shown; owner, 2026-11-08). */
  retryCredit: 0.5,
  /** FSRS schedules a check when predicted recall falls to this. */
  targetRetention: 0.9,
  /** Longest gap between checks, so everything mastered is checked within a semester. */
  maxIntervalDays: 60,
  /** Retired once FSRS stability reaches this many days... */
  retireStabilityDays: 60,
  /** ...with at least this many successful spaced checks since mastery. */
  retireAfterChecks: 3,
  /**
   * A spaced check passed in a deep review sets the next check this many times further out than
   * FSRS's Good interval (still capped at maxIntervalDays). Deep review asks harder questions, and a
   * harder successful retrieval is stronger evidence. Between Anki's SM-2 easy bonus (1.3) and what
   * FSRS's own Easy rating gives after the first review (about 1.6–1.7× Good). FSRS's memory
   * estimate stays a Good, so later intervals and retirement aren't inflated.
   */
  deepReviewStretch: 1.5,
  /**
   * Weak points first: an objective that reached mastery on an answer before this time stays in
   * rotation, so nothing a student had already mastered drops off their island. The day the rules
   * shipped (move it, and record the new hash, if they ship later).
   */
  rotationSince: "2026-11-05T00:00:00.000Z",
  /** A weak spot the student marked mastered (MarkEvent) gets its first spaced check this many days later (provisional; owner, 2026-11-22). */
  markedCheckDays: 7,
  /**
   * Adaptive policy, choice and exact answers in the app (owner, 2026-12-13): correct unaided answers
   * to this many different questions on an objective, with no miss after the first, confirm mastery...
   */
  ruleConfirmQuestions: 2,
  /** ...and the first of them sets learning progress to at least this. */
  ruleFirstProgress: 50,
  /**
   * A struggled flag ("I'm lost") lowers progress to at most this, not to zero: the answers before it
   * happened, but they no longer show mastery (owner, 2026-12-13). The rule's earlier right answers
   * still count; confirming again takes a right answer to a new question after the flag.
   */
  struggledProgressCap: 50,
  /**
   * How long an app prose answer shows "Assessment pending": its judgment comes back with the save
   * within seconds, so after this a dropped one (invalid, stale, a failed save) stops showing.
   */
  assessmentWaitMs: 10 * 60_000,
} as const;

/**
 * The version of the rules stored snapshots were folded under (`objective_state.rules_version`).
 * A snapshot with an older version counts as stale and is rebuilt from the evidence log. Bump it
 * whenever the result of the fold could change: a constant in MASTERY_RULES, the FSRS parameters
 * (including a ts-fsrs upgrade that moves its default weights), or the logic of applyAnswer,
 * applyWork, applySignal, applyConfusion or a day key, or FLAG_STRENGTH (src/lib/mastery/flags.ts).
 * tests/mastery/snapshot.test.ts fails when the constants, the FSRS parameters or the flag strengths
 * change without a bump (it hashes them) and when the logic does (golden replays recorded per
 * version); record the new hash and golden accumulators there with the bump.
 * Version 4 (2026-11-10, cram mode): help (hint = assisted, shown = a miss), grader claude, work
 * and signal events, and the connector-struggled flag source.
 * Version 5 (2026-11-22, owner): the student can mark a weak spot mastered (MarkEvent, markedCheckDays).
 * Version 6 (2026-12-13, owner): the student can un-flag a weak spot (UnflagEvent, applyUnflag).
 * Version 7: adaptive assessment events separate demonstrated understanding from retention. New
 * policy-2 attempts never grant quota-based mastery; historical unversioned attempts replay unchanged.
 * Version 8 (2026-12-13, owner): app choice/exact answers confirm by rule (ruleConfirmQuestions,
 * ruleFirstProgress); assessments remember the evidence they cited (citedEvidence); misses on two
 * different questions mark it mixed-up as v1 did; a struggled flag lowers progress to
 * struggledProgressCap; an objective confirmed while not in rotation stays verified (never due).
 */
export const RULES_VERSION = 8;

/** Deterministic (no fuzz), day-based (no same-day learning steps; sessions are daily), capped at 60 days. */
export const FSRS_PARAMETERS = Object.freeze(
  generatorParameters({
    request_retention: MASTERY_RULES.targetRetention,
    maximum_interval: MASTERY_RULES.maxIntervalDays,
    enable_fuzz: false,
    enable_short_term: false,
  }),
);
const scheduler = fsrs(FSRS_PARAMETERS);

const DAY_MS = 86_400_000;

/**
 * Enforce the maximum interval ourselves. ts-fsrs applies `maximum_interval` before it forces
 * Good to be at least Hard + 1 day, so a Good answer can land one day past the cap (61 for 60).
 */
function capInterval(card: Card, t: number): Card {
  const latest = t + MASTERY_RULES.maxIntervalDays * DAY_MS;
  return card.due.getTime() > latest ? { ...card, due: new Date(latest), scheduled_days: MASTERY_RULES.maxIntervalDays } : card;
}

/** The next check `stretch` times further out than the card's interval, in whole days, capped. */
function stretchedDue(card: Card, t: number, stretch: number): string {
  const days = Math.min(MASTERY_RULES.maxIntervalDays, Math.round(card.scheduled_days * stretch));
  return new Date(t + days * DAY_MS).toISOString();
}

export interface ObjectiveStateOptions {
  /** True when the objective has a mechanism-tier question; a mix-up then needs one to clear. */
  hasMechanismQuestions: boolean;
  /** Calendar day of an ISO timestamp. Defaults to the local day. */
  dayKey?: (iso: string) => string;
}

export function localDayKey(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Day keys (YYYY-MM-DD) in an IANA timezone, for code that doesn't run in the student's own
 * clock: the server always folds with the student's profile timezone. Throws a RangeError for an
 * unknown timezone and an Error for an unparseable time, rather than guessing a day.
 */
export function dayKeyIn(timeZone: string): (iso: string) => string {
  let format = dayFormatters.get(timeZone);
  if (!format) {
    // Throws RangeError for an unknown zone, before anything is cached.
    format = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(timeZone, format);
  }
  const f = format;
  return (iso: string) => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) throw new Error(`Can't take the day of an unparseable time: "${iso}"`);
    let year = "";
    let month = "";
    let day = "";
    for (const p of f.formatToParts(t)) {
      if (p.type === "year") year = p.value;
      else if (p.type === "month") month = p.value;
      else if (p.type === "day") day = p.value;
    }
    return `${year}-${month}-${day}`;
  };
}

/** Building an Intl formatter is the slow part (tens of microseconds); one per timezone, kept for the process. */
const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/** An FSRS card as plain JSON (dates as ISO strings). */
export interface StoredCard {
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: number;
  last_review: string | null;
}

const toCard = (c: StoredCard): Card => ({
  ...c,
  due: new Date(c.due),
  state: c.state as State,
  last_review: c.last_review === null ? undefined : new Date(c.last_review),
});

const toStored = (c: Card): StoredCard => ({
  due: c.due.toISOString(),
  stability: c.stability,
  difficulty: c.difficulty,
  elapsed_days: c.elapsed_days,
  scheduled_days: c.scheduled_days,
  learning_steps: c.learning_steps,
  reps: c.reps,
  lapses: c.lapses,
  state: c.state,
  last_review: c.last_review ? c.last_review.toISOString() : null,
});

/** Saved assessment state, derived solely from events and safe to cache in snapshots. */
interface AdaptiveAccumulator {
  progress: number | null;
  confirmed: boolean;
  /** A rubric-graded app answer waits for its grader's judgment (shown "Assessment pending" until assessmentWaitMs passes). */
  pending: boolean;
  /** When that answer was given. */
  pendingAt?: string | null;
  rubric: ObjectiveRubric | null;
  assessmentId: string | null;
  assessmentAt: string | null;
  /** Event ids already fed to FSRS, so linked assessments never repeat the same retrieval. */
  retrievalEventIds: string[];
  reviewEnabled: boolean;
  /** Logical ordering handles performances and contrary evidence recorded in the same millisecond. */
  sequence: number;
  contraryRevision: number | null;
  retrievalRevisions: Record<string, number>;
  retrievalTimes: Record<string, string>;
  /** Choice/exact app questions answered right, unaided, since the last miss (the rule's count). */
  ruleQuestionIds: string[];
  /** Keys (`evidenceKey`) of every piece of evidence an accepted assessment cited. */
  citedEvidence: string[];
  /** What last set progress or confirmation: a fixed rule, an assessment, or the student's own mark. */
  progressBasis: "rule" | "assessment" | "mark" | null;
}

/** Everything the rules remember about one objective's history. Plain JSON, so it can be stored as a snapshot. */
export interface ObjectiveAccumulator {
  /** Absent for legacy histories. */
  adaptive?: AdaptiveAccumulator;
  answered: number;
  /** ISO time of the last applied answer. */
  lastAt: string | null;
  /** Questions already attempted. */
  attempted: string[];
  /** Questions that have earned credit (once each). */
  credited: string[];
  /** The day each attempted question was last attempted: a missed question earns half credit when answered right on a later day. */
  attemptDays: Record<string, string>;
  credit: number;
  /** The part of `credit` earned from graded (not self-marked) answers. */
  gradedCredit: number;
  creditDays: string[];
  /** The last two non-partial outcomes. */
  lastTwo: Outcome[];
  mixedUp: boolean;
  lastMissQuestion: string | null;
  mastered: boolean;
  /**
   * ISO due time of the current spaced check. Set when mastered, after a passed check and after a
   * miss; only a genuine pass (unaided correct at or after it) moves it forward. FSRS's own `card.due`
   * also moves on partial, self-marked or early answers, so it can't be the check by itself.
   */
  checkDueAt: string | null;
  spacedChecks: number;
  /** A check was missed after mastery and hasn't been passed since. */
  missPending: boolean;
  /** The session the last miss happened in; the retry must come from a later session. */
  missSessionId: string | null;
  retired: boolean;
  /** FSRS memory state; null before the first answer. */
  card: StoredCard | null;
  /** In rotation: a struggled flag, a wrong or partly right answer, or mastered before rotationSince. Never cleared. */
  inRotation: boolean;
  /** A check flag on an objective not in rotation, open until its next answer. */
  checkOpen: boolean;
  /** Answered fully right by Orca's own grader at least once: what "verified" means (a self-marked correct proves nothing). */
  verifiedUnaided: boolean;
  /** Mastered by the student's own mark (a MarkEvent), with no answer or flag since. */
  markedByStudent: boolean;
}

export const EMPTY_ACCUMULATOR: ObjectiveAccumulator = Object.freeze({
  answered: 0,
  lastAt: null,
  attempted: [],
  credited: [],
  attemptDays: {},
  credit: 0,
  gradedCredit: 0,
  creditDays: [],
  lastTwo: [],
  mixedUp: false,
  lastMissQuestion: null,
  mastered: false,
  checkDueAt: null,
  spacedChecks: 0,
  missPending: false,
  missSessionId: null,
  retired: false,
  card: null,
  inRotation: false,
  checkOpen: false,
  verifiedUnaided: false,
  markedByStudent: false,
}) as ObjectiveAccumulator;

function timeOf(e: Pick<EvidenceEvent, "id" | "at">) {
  const t = Date.parse(e.at);
  if (Number.isNaN(t)) throw new Error(`Evidence ${e.id} has an unparseable timestamp: "${e.at}"`);
  return t;
}

/**
 * A graded attempt as the fold sees it, whether it came from a question in the bank (an answer) or
 * a problem Claude set (work, with the event's own id as the question). `assisted`: the grade came
 * from the student or Claude alone, or a hint was given (half credit, never verifies). `help`
 * "shown" (the answer was revealed first) counts as a miss whatever the outcome says.
 */
interface GradedAttempt {
  id: string;
  at: string;
  objectiveId: string;
  questionId: string;
  tier: AnswerEvent["tier"];
  outcome: Outcome;
  assisted: boolean;
  source: AnswerEvent["source"];
  sessionId: string;
}

/** How an attempt grades for FSRS: wrong (or shown) → Again; partial, self-marked or hinted → Hard; unaided correct → Good. */
function gradeOf(a: Pick<GradedAttempt, "outcome" | "assisted">): Grade {
  if (a.outcome === "incorrect") return Rating.Again;
  if (a.outcome === "partial" || a.assisted) return Rating.Hard;
  return Rating.Good;
}

/** The outcome an attempt counts as: a miss when the answer was shown before it, else what the grader said. */
const effectiveOutcome = (outcome: Outcome, help: Help | undefined): Outcome => (help === "shown" ? "incorrect" : outcome);

/**
 * A graded attempt the student made alone, as the fold sees it: graded (not self-marked, and work
 * judged against a solution or a known answer, not by Claude alone) with no hint and no answer
 * shown first. What the agenda reads as clearing an open confusion, and what keeps the streak alive.
 */
export function unaidedAttempt(e: AnswerEvent | WorkEvent): boolean {
  const graded = e.kind === "answer" ? e.grader !== "self" : e.basis !== "claude";
  return graded && e.help !== "hint" && e.help !== "shown";
}

/** One step of the fold for an answer. Returns a new accumulator; never mutates the one it was given. */
export function applyAnswer(acc: ObjectiveAccumulator, e: AnswerEvent, options: ObjectiveStateOptions): ObjectiveAccumulator {
  if (e.policyVersion === 2 || acc.adaptive) return applyAdaptiveAttempt(acc, e);
  // Self-marked or hinted: assisted. Claude grading against the stored key (grader claude) with no
  // help, like Orca's own graders, is not.
  return applyAttempt(
    acc,
    { id: e.id, at: e.at, objectiveId: e.objectiveId, questionId: e.questionId, tier: e.tier, outcome: effectiveOutcome(e.outcome, e.help), assisted: e.grader === "self" || e.help === "hint", source: e.source, sessionId: e.sessionId },
    options,
  );
}

/**
 * One step of the fold for a piece of work (a problem Claude set during a cram): folds like an
 * answer to a question with the event's own id. Judged against an official solution or a known
 * answer it is graded; judged by Claude alone it is assisted (half credit, never verifies).
 */
export function applyWork(acc: ObjectiveAccumulator, e: WorkEvent, options: ObjectiveStateOptions): ObjectiveAccumulator {
  if (e.policyVersion === 2 || acc.adaptive) return applyAdaptiveAttempt(acc, e);
  return applyAttempt(
    acc,
    { id: e.id, at: e.at, objectiveId: e.objectiveId, questionId: e.id, tier: null, outcome: effectiveOutcome(e.outcome, e.help), assisted: e.basis === "claude" || e.help === "hint", source: e.source, sessionId: e.sessionId },
    options,
  );
}

/** The old bar is used only to preserve the last supported value on policy transition. */
function legacyProgress(acc: ObjectiveAccumulator, at: Date): number {
  if (!acc.inRotation) return !acc.verifiedUnaided && !acc.checkOpen ? 0 : Math.round(Math.max(0, Math.min(1, acc.credit / MASTERY_RULES.requiredCredit)) * 80);
  const recall = acc.card === null ? null : scheduler.get_retrievability(toCard(acc.card), at, false);
  if (acc.mastered && !acc.retired && (acc.missPending || (acc.checkDueAt !== null && at.getTime() >= Date.parse(acc.checkDueAt)))) return Math.round(Math.min(0.8, recall ?? 0.8) * 100);
  if (acc.mastered) return recall === null ? 100 : Math.round(Math.max(0, Math.min(1, recall)) * 100);
  return Math.round(Math.max(0, Math.min(1, acc.credit / MASTERY_RULES.requiredCredit)) * (acc.mixedUp ? 40 : 80));
}

/** The adaptive part, or the start v1 answers give it (their old percent). */
export function adaptiveOf(acc: ObjectiveAccumulator, at: Date): AdaptiveAccumulator {
  return acc.adaptive ?? { progress: acc.lastAt === null ? null : legacyProgress(acc, at), confirmed: acc.mastered && acc.inRotation, pending: false, rubric: null, assessmentId: null, assessmentAt: null, retrievalEventIds: [], reviewEnabled: !acc.mastered || acc.inRotation, sequence: 0, contraryRevision: acc.missPending || (acc.inRotation && !acc.mastered) ? 0 : null, retrievalRevisions: {}, retrievalTimes: {}, ruleQuestionIds: [], citedEvidence: [], progressBasis: null };
}

function ensureOrdered(acc: ObjectiveAccumulator, e: Pick<EvidenceEvent, "id" | "at">): number {
  const t = timeOf(e);
  if (acc.lastAt !== null && t < Date.parse(acc.lastAt)) throw new Error(`Evidence ${e.id} is older than the last event; rebuild from the log`);
  return t;
}

/** Policy-2 answers are performance evidence, never a hidden numerical mastery quota. */
function applyAdaptiveAttempt(acc: ObjectiveAccumulator, e: AnswerEvent | WorkEvent): ObjectiveAccumulator {
  const t = ensureOrdered(acc, e);
  const adaptive = adaptiveOf(acc, new Date(t));
  if (adaptive.retrievalEventIds.includes(e.id)) return acc;
  const sequence = adaptive.sequence + 1;
  const outcome = effectiveOutcome(e.outcome, e.help);
  const assisted = !unaidedAttempt(e);
  const card = capInterval(scheduler.next(acc.card === null ? createEmptyCard(new Date(t)) : toCard(acc.card), new Date(t), gradeOf({ outcome, assisted })).card, t);
  // Choice and exact answers in the app are judged by a fixed rule, not a model (owner, 2026-12-13):
  // prose answers wait for the grader's assessment, connector answers for the chat's.
  const byRule = e.kind === "answer" && e.source !== "connector" && (e.grader === "choice" || e.grader === "exact");
  const counted = adaptive.ruleQuestionIds ?? [];
  // Only a rubric-graded app answer waits on a judgment (the grader's, from the same call). Self-marked
  // answers and the chat's have nothing coming, so they show nothing extra (owner, 2026-12-13).
  const awaitsGrader = e.kind === "answer" && e.source !== "connector" && e.grader === "rubric";
  const ruleQuestionIds = outcome !== "correct" ? [] : byRule && !assisted && !counted.includes(e.questionId) ? [...counted, e.questionId] : counted;
  const next: ObjectiveAccumulator = {
    // Any answer is the check a check-me flag asked for (a miss puts it in rotation below).
    ...acc, answered: acc.answered + 1, lastAt: e.at, card: toStored(card), markedByStudent: false, checkOpen: false,
    adaptive: { ...adaptive, sequence, contraryRevision: outcome !== "correct" ? sequence : adaptive.contraryRevision, retrievalRevisions: { ...adaptive.retrievalRevisions, [e.id]: sequence }, retrievalTimes: { ...adaptive.retrievalTimes, [e.id]: e.at }, pending: awaitsGrader ? true : adaptive.pending, pendingAt: awaitsGrader ? e.at : adaptive.pendingAt ?? null, retrievalEventIds: [...adaptive.retrievalEventIds, e.id], reviewEnabled: adaptive.reviewEnabled || outcome !== "correct", ruleQuestionIds },
  };
  if (outcome === "correct" && !assisted) next.verifiedUnaided = true;
  if (outcome !== "correct") next.inRotation = true;
  // Mixed up, as v1: misses on two different questions in a row; a right answer ends the run and a
  // confirmation (rule or assessment) clears it. As in v1, an answer seen first ("shown") is a miss
  // that counts here; only self-marked, Claude-judged or hinted ones don't.
  const v1Assisted = e.kind === "answer" ? e.grader === "self" || e.help === "hint" : e.basis === "claude" || e.help === "hint";
  if (!acc.mastered && !v1Assisted) {
    // A problem Claude set is its own question, as v1's applyWork files it.
    const questionId = e.kind === "answer" ? e.questionId : e.id;
    if (outcome === "incorrect") {
      if (acc.lastMissQuestion !== null && acc.lastMissQuestion !== questionId) next.mixedUp = true;
      next.lastMissQuestion = questionId;
    } else next.lastMissQuestion = null;
  }
  if (acc.mastered && outcome === "incorrect") {
    next.missPending = true;
    next.missSessionId = e.sessionId;
    next.retired = false;
    next.checkDueAt = e.at;
  } else if (acc.mastered && outcome === "correct" && !assisted && acc.checkDueAt !== null && t >= Date.parse(acc.checkDueAt)) {
    next.spacedChecks += 1;
    next.missPending = false;
    next.missSessionId = null;
    next.checkDueAt = e.source === "deep-review" ? stretchedDue(card, t, MASTERY_RULES.deepReviewStretch) : card.due.toISOString();
    if (card.stability >= MASTERY_RULES.retireStabilityDays && next.spacedChecks >= MASTERY_RULES.retireAfterChecks) next.retired = true;
  }
  if (ruleQuestionIds.length > counted.length && !(adaptive.confirmed && acc.mastered)) {
    if (ruleQuestionIds.length < MASTERY_RULES.ruleConfirmQuestions) {
      next.adaptive = { ...next.adaptive!, progress: Math.max(adaptive.progress ?? 0, MASTERY_RULES.ruleFirstProgress), progressBasis: "rule" };
      return next;
    }
    next.mastered = true;
    next.mixedUp = false;
    next.lastMissQuestion = null;
    next.verifiedUnaided = true;
    next.checkOpen = false;
    next.missPending = false;
    next.missSessionId = null;
    if (!acc.mastered) next.checkDueAt = card.due.toISOString();
    next.adaptive = { ...next.adaptive!, progress: 100, confirmed: true, pending: false, reviewEnabled: true, progressBasis: "rule" };
  }
  return next;
}

/** Apply a saved objective-level judgment; replay never asks a model to judge it again. */
/**
 * `strict` (recording only): refuse a confirmation that no new independent performance supports. On
 * replay the saved judgment is applied as it was accepted, never re-checked: a merge can fold another
 * objective's evidence in between, and a throw there would fail the whole course's state.
 */
export function applyAssessment(acc: ObjectiveAccumulator, e: AssessmentEvent, strict = false): ObjectiveAccumulator {
  const t = ensureOrdered(acc, e);
  const parsed = validateAssessment(e.assessment);
  if (!parsed.ok) throw new Error(`Invalid assessment ${e.id}: ${parsed.error}`);
  const a = parsed.assessment;
  const previous = adaptiveOf(acc, new Date(t));
  const sequence = previous.sequence + 1;
  const linked = a.evidence.flatMap((item) => item.eventId ? [item.eventId] : []);
  if (strict && linked.some((id) => !previous.retrievalEventIds.includes(id))) throw new Error(`Assessment ${e.id} references performance not applied to this objective`);
  const next: ObjectiveAccumulator = {
    ...acc, lastAt: e.at,
    adaptive: { ...previous, sequence, progress: a.targetProgress ?? previous.progress, pending: false, rubric: a.rubric, assessmentId: e.id, assessmentAt: e.at, citedEvidence: [...new Set([...(previous.citedEvidence ?? []), ...a.evidence.map(evidenceKey)])], progressBasis: a.targetProgress === null ? previous.progressBasis ?? null : "assessment" },
  };
  // An inconclusive assessment changes no supported judgment or retention state.
  if (a.targetProgress === null) return next;
  // A confirmation stands while everything required is still shown under its rubric (any rubric when it
  // was made without one: the rule, a mark); taking it away needs new evidence (citesNewEvidence).
  const preservesConfirmation = previous.confirmed && keepsConfirmation(a, previous.rubric);
  next.adaptive!.confirmed = a.confirmed || preservesConfirmation;
  if (!a.confirmed) {
    if (!next.adaptive!.confirmed && acc.mastered) {
      next.mastered = false;
      next.retired = false;
      next.checkDueAt = null;
      next.inRotation = true;
      next.adaptive!.contraryRevision = sequence;
      next.markedByStudent = false;
    }
    next.checkOpen = !next.adaptive!.confirmed && !next.inRotation;
    return next;
  }
  // Only evidence that supports required independent judgments can supply a retrieval.
  // Stable evidence ids and same-session content prevent rejudging one performance from counting twice.
  const requiredIds = new Set(a.rubric.criteria.filter((c) => c.required).map((c) => c.id));
  const supportingIds = new Set(a.judgments.filter((j) => requiredIds.has(j.criterionId)).flatMap((j) => j.evidenceIds));
  const confirming = a.evidence.filter((item) => supportingIds.has(item.id) && item.help === "none");
  const textKey = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
  const directKeys = (item: (typeof confirming)[number]) => [`assessment-evidence:${item.id}`, `assessment-content:${e.sessionId}:${textKey(item.prompt)}\n${textKey(item.quote)}`];
  const isFresh = (item: (typeof confirming)[number]) => !item.eventId && directKeys(item).every((key) => !previous.retrievalEventIds.includes(key));
  const direct = confirming.filter((item) => !item.eventId);
  const keys = direct.flatMap(directKeys);
  const freshDirect = direct.some(isFresh);
  const proofRevision = (item: (typeof confirming)[number]) => item.eventId ? previous.retrievalRevisions[item.eventId] : Math.max(...directKeys(item).map((key) => previous.retrievalRevisions[key] ?? -1));
  const proofTime = (item: (typeof confirming)[number]) => item.eventId ? previous.retrievalTimes[item.eventId] : directKeys(item).map((key) => previous.retrievalTimes[key]).filter(Boolean).sort().at(-1);
  const checkDue = acc.checkDueAt !== null && t >= Date.parse(acc.checkDueAt);
  const sufficientNewProof = confirming.some((item) => {
    const revision = isFresh(item) ? sequence : proofRevision(item);
    const when = isFresh(item) ? e.at : proofTime(item);
    return revision !== undefined && (previous.contraryRevision === null || revision > previous.contraryRevision || (Boolean(item.eventId && item.reassessmentReason) && revision === previous.contraryRevision))
      && (!checkDue || (when !== undefined && Date.parse(when) >= Date.parse(acc.checkDueAt!)));
  });
  if (strict && (previous.contraryRevision !== null || checkDue) && !sufficientNewProof) throw new Error(`Invalid assessment ${e.id}: confirmation needs a new independent performance after the contrary evidence or due review`);
  // A fresh direct demonstration is one retrieval for FSRS; a replayed judgment without one keeps the card (a new card if none).
  const retrieved = freshDirect || acc.card === null;
  const card = retrieved ? toStored(capInterval(scheduler.next(acc.card === null ? createEmptyCard(new Date(t)) : toCard(acc.card), new Date(t), Rating.Good).card, t)) : acc.card!;
  next.card = card;
  next.mastered = true;
  next.mixedUp = false;
  next.lastMissQuestion = null;
  next.verifiedUnaided = true;
  next.checkOpen = false;
  next.missPending = false;
  next.missSessionId = null;
  next.markedByStudent = false;
  next.adaptive!.confirmed = true;
  next.adaptive!.reviewEnabled = true;
  next.adaptive!.retrievalEventIds = [...new Set([...previous.retrievalEventIds, ...keys])];
  next.adaptive!.retrievalRevisions = { ...previous.retrievalRevisions, ...Object.fromEntries(keys.filter((key) => previous.retrievalRevisions[key] === undefined).map((key) => [key, sequence])) };
  next.adaptive!.retrievalTimes = { ...previous.retrievalTimes, ...Object.fromEntries(keys.filter((key) => previous.retrievalTimes[key] === undefined).map((key) => [key, e.at])) };
  if (!acc.mastered || checkDue || acc.missPending) next.checkDueAt = card.due;
  if (acc.mastered && checkDue && freshDirect) {
    next.spacedChecks += 1;
    if (card.stability >= MASTERY_RULES.retireStabilityDays && next.spacedChecks >= MASTERY_RULES.retireAfterChecks) next.retired = true;
  }
  return next;
}

function applyAttempt(acc: ObjectiveAccumulator, e: GradedAttempt, options: ObjectiveStateOptions): ObjectiveAccumulator {
  const R = MASTERY_RULES;
  const t = timeOf(e);
  if (acc.lastAt !== null && t < Date.parse(acc.lastAt)) {
    throw new Error(`Evidence ${e.id} is older than the last answer applied to objective ${e.objectiveId}; rebuild its state from the log`);
  }
  const dayKey = options.dayKey ?? localDayKey;
  const assisted = e.assisted;
  const checkWasDue = acc.checkDueAt !== null && t >= Date.parse(acc.checkDueAt);
  const before = acc.card === null ? createEmptyCard(new Date(t)) : toCard(acc.card);
  const card = capInterval(scheduler.next(before, new Date(t), gradeOf(e)).card, t);
  const stored = toStored(card);
  const next: ObjectiveAccumulator = { ...acc, answered: acc.answered + 1, lastAt: e.at, card: stored, checkOpen: false, markedByStudent: false };
  if (e.outcome === "correct" && !assisted) next.verifiedUnaided = true;
  // Anything short of fully right is a weak point, wherever it was answered.
  if (e.outcome !== "correct") {
    next.inRotation = true;
    // It met the bar unflagged (practice, dives) and now slipped: its check is due now, as a miss's
    // would be (a miss after mastery is handled below; a partial there doesn't move the check).
    if (!acc.inRotation && acc.mastered && e.outcome === "partial") next.checkDueAt = e.at;
  }

  if (!next.mastered) {
    if (e.outcome === "incorrect" && !assisted) {
      if (next.lastMissQuestion !== null && next.lastMissQuestion !== e.questionId) next.mixedUp = true;
      next.lastMissQuestion = e.questionId;
    } else if (e.outcome !== "incorrect" && !assisted) {
      // Any graded answer that isn't a miss ends the "in a row" (owner, 2026-11-08); clearing a
      // mix-up still takes a fully right answer (a mechanism one where the objective has those).
      next.lastMissQuestion = null;
      if (e.outcome === "correct" && next.mixedUp && (e.tier === "mechanism" || !options.hasMechanismQuestions)) next.mixedUp = false;
    }

    // Credit once per question: in full on a first attempt; half when a question missed before is
    // answered right on a later day (its answer was shown, so it proves less; owner, 2026-11-08).
    // Credited and attempted stay apart so a retry on the same day earns nothing.
    const day = dayKey(e.at);
    const firstAttempt = !next.attempted.includes(e.questionId);
    const laterDay = !firstAttempt && next.attemptDays[e.questionId] !== undefined && next.attemptDays[e.questionId] !== day;
    if (!next.credited.includes(e.questionId) && (firstAttempt || laterDay)) {
      const value = firstAttempt ? (e.outcome === "correct" ? (assisted ? 0.5 : 1) : e.outcome === "partial" ? 0.5 : 0) : e.outcome === "correct" ? R.retryCredit : 0;
      if (value > 0) {
        next.credited = [...next.credited, e.questionId];
        next.credit += value;
        if (!assisted) next.gradedCredit += value;
        if (!next.creditDays.includes(day)) next.creditDays = [...next.creditDays, day];
      }
    }
    if (firstAttempt) next.attempted = [...next.attempted, e.questionId];
    next.attemptDays = { ...next.attemptDays, [e.questionId]: day };

    if (e.outcome !== "partial") next.lastTwo = [...next.lastTwo, e.outcome].slice(-2);
    const lastTwoCorrect = next.lastTwo.length === 2 && next.lastTwo.every((o) => o === "correct");
    const enoughCredit = next.credit >= R.requiredCredit && next.gradedCredit >= R.requiredGradedCredit;
    if (enoughCredit && next.creditDays.length >= R.requiredDays && lastTwoCorrect && !next.mixedUp) {
      next.mastered = true;
      next.checkDueAt = stored.due;
      if (t < Date.parse(R.rotationSince)) next.inRotation = true;
      // A partly right answer completed the bar and made it a weak point in the same step: check it now.
      else if (!acc.inRotation && e.outcome !== "correct") next.checkDueAt = e.at;
    }
    return next;
  }

  // After mastery only two answers change the check: any miss (the student's own "I missed it"
  // included) and a genuine pass. Partial, self-marked-correct and early answers update FSRS's
  // memory estimate but leave the check where it is. A missed check is due again at once, for the
  // course's next review session; a retry in the same session doesn't pass it.
  const sameSessionAsMiss = next.missSessionId !== null && e.sessionId === next.missSessionId;
  if (e.outcome === "incorrect") {
    next.missPending = true;
    next.missSessionId = e.sessionId;
    next.retired = false;
    next.checkDueAt = e.at;
  } else if (e.outcome === "correct" && !assisted && checkWasDue && !sameSessionAsMiss) {
    next.spacedChecks += 1;
    next.missPending = false;
    next.missSessionId = null;
    next.checkDueAt = e.source === "deep-review" ? stretchedDue(card, t, R.deepReviewStretch) : stored.due;
    if (card.stability >= R.retireStabilityDays && next.spacedChecks >= R.retireAfterChecks) next.retired = true;
  }
  return next;
}

/**
 * A struggle flag. Struggled: back to learning and into rotation (credit, credit days, attempted
 * questions and the mastery check cleared), also on an objective never answered; FSRS's memory
 * estimate is rated Again (as a miss is; owner, 2026-11-08), so an objective re-learned after "I
 * don't get this" isn't checked on its old long interval. Check: one question for an objective not
 * in rotation; on a mastered one its spaced check is due now; on one still being learned, nothing.
 */
export function applyConfusion(acc: ObjectiveAccumulator, e: ConfusionEvent): ObjectiveAccumulator {
  const t = timeOf(e);
  if (acc.lastAt !== null && t < Date.parse(acc.lastAt)) {
    throw new Error(`Evidence ${e.id} is older than the last event applied to objective ${e.objectiveId}; rebuild its state from the log`);
  }
  if (flagStrength(e) === "check") {
    if (acc.adaptive && acc.mastered) return {
      ...acc, lastAt: e.at, retired: false, checkOpen: !acc.inRotation || acc.checkOpen,
      adaptive: { ...acc.adaptive, sequence: acc.adaptive.sequence + 1, contraryRevision: acc.adaptive.sequence + 1, reviewEnabled: true },
      checkDueAt: acc.checkDueAt !== null && Date.parse(acc.checkDueAt) < t ? acc.checkDueAt : e.at,
    };
    if (!acc.inRotation) return { ...acc, lastAt: e.at, checkOpen: true };
    // The check is due now, or stays as overdue as it already was.
    if (acc.mastered) return { ...acc, lastAt: e.at, checkDueAt: acc.checkDueAt !== null && Date.parse(acc.checkDueAt) < t ? acc.checkDueAt : e.at, retired: false, markedByStudent: false };
    return { ...acc, lastAt: e.at };
  }
  return struggled(acc, e.at, t);
}

/**
 * What the student did in a cram chat. lost: exactly what a struggled flag does (in rotation, back
 * to learning, FSRS rated Again). got-it: opens a check on an objective not in rotation and not
 * mastered ("I get it" is checked, not believed), else nothing. asked-answer and asked-harder: no
 * state change (the plan and the recap read them). Signals never add credit.
 */
export function applySignal(acc: ObjectiveAccumulator, e: SignalEvent): ObjectiveAccumulator {
  const t = timeOf(e);
  if (acc.lastAt !== null && t < Date.parse(acc.lastAt)) {
    throw new Error(`Evidence ${e.id} is older than the last event applied to objective ${e.objectiveId}; rebuild its state from the log`);
  }
  if (e.signal === "lost") return struggled(acc, e.at, t);
  if (e.signal === "got-it" && !acc.inRotation && !acc.mastered) return { ...acc, lastAt: e.at, checkOpen: true };
  return acc;
}

/** Back to learning and into rotation, the bar cleared and FSRS rated Again (a struggled flag, or "lost"). */
function struggled(acc: ObjectiveAccumulator, at: string, t: number): ObjectiveAccumulator {
  const card = acc.card === null ? null : toStored(capInterval(scheduler.next(toCard(acc.card), new Date(t), Rating.Again).card, t));
  return {
    ...acc,
    ...(acc.adaptive ? { adaptive: { ...acc.adaptive, sequence: acc.adaptive.sequence + 1, contraryRevision: acc.adaptive.sequence + 1, confirmed: false, reviewEnabled: true, progress: acc.adaptive.progress === null ? null : Math.min(acc.adaptive.progress, MASTERY_RULES.struggledProgressCap) } } : {}),
    lastAt: at,
    card,
    inRotation: true,
    checkOpen: false,
    attempted: [],
    credited: [],
    attemptDays: {},
    credit: 0,
    gradedCredit: 0,
    creditDays: [],
    lastTwo: [],
    lastMissQuestion: null,
    mastered: false,
    checkDueAt: null,
    spacedChecks: 0,
    missPending: false,
    missSessionId: null,
    retired: false,
    markedByStudent: false,
  };
}

/**
 * The student marked it mastered (owner, 2026-11-22: "trust the student"): mastered and in rotation
 * at once, mix-up and missed check cleared, its spaced check MASTERY_RULES.markedCheckDays later.
 * Credit and FSRS's memory estimate are untouched (a mark isn't an answer). Already mastered and not
 * fading: nothing changes but the time.
 */
export function applyMark(acc: ObjectiveAccumulator, e: MarkEvent): ObjectiveAccumulator {
  const t = timeOf(e);
  if (acc.lastAt !== null && t < Date.parse(acc.lastAt)) {
    throw new Error(`Evidence ${e.id} is older than the last event applied to objective ${e.objectiveId}; rebuild its state from the log`);
  }
  const checkDue = acc.missPending || (acc.checkDueAt !== null && t >= Date.parse(acc.checkDueAt));
  if (acc.mastered && !checkDue) return { ...acc, ...(acc.adaptive ? { adaptive: { ...acc.adaptive, progress: 100, confirmed: true, pending: false, reviewEnabled: true, progressBasis: "mark" as const } } : {}), lastAt: e.at };
  return {
    ...acc,
    lastAt: e.at,
    ...(acc.adaptive ? { adaptive: { ...acc.adaptive, progress: 100, confirmed: true, pending: false, reviewEnabled: true, progressBasis: "mark" as const } } : {}),
    inRotation: true,
    checkOpen: false,
    mastered: true,
    mixedUp: false,
    lastMissQuestion: null,
    missPending: false,
    missSessionId: null,
    retired: false,
    checkDueAt: new Date(t + MASTERY_RULES.markedCheckDays * 86_400_000).toISOString(),
    markedByStudent: true,
  };
}

/**
 * The student un-flagged it (owner, 2026-12-13): out of rotation at once, so it reads unseen (or
 * verified, if Orca once graded it fully right) and is never due; an open check, a missed check and
 * the student's own mark go with it. Credit, the mastery bar and FSRS's memory estimate stay as they
 * were (an un-flag isn't an answer): the next miss or flag puts it back in rotation as usual.
 */
export function applyUnflag(acc: ObjectiveAccumulator, e: UnflagEvent): ObjectiveAccumulator {
  const t = timeOf(e);
  if (acc.lastAt !== null && t < Date.parse(acc.lastAt)) {
    throw new Error(`Evidence ${e.id} is older than the last event applied to objective ${e.objectiveId}; rebuild its state from the log`);
  }
  return { ...acc, ...(acc.adaptive ? { adaptive: { ...acc.adaptive, pending: false, reviewEnabled: false } } : {}), lastAt: e.at, inRotation: false, checkOpen: false, missPending: false, missSessionId: null, markedByStudent: false };
}

/** One step of the fold for any event. */
export function applyEvidence(acc: ObjectiveAccumulator, e: EvidenceEvent, options: ObjectiveStateOptions): ObjectiveAccumulator {
  switch (e.kind) {
    case "assessment":
      return applyAssessment(acc, e);
    case "answer":
      return applyAnswer(acc, e, options);
    case "confusion":
      return applyConfusion(acc, e);
    case "work":
      return applyWork(acc, e, options);
    case "signal":
      return applySignal(acc, e);
    case "mark":
      return applyMark(acc, e);
    case "unflag":
      return applyUnflag(acc, e);
  }
}

/** Read an accumulator against the clock. Fading is computed here, never by a timer. */
export function stateAt(objectiveId: string, acc: ObjectiveAccumulator, now: Date): ObjectiveState {
  let status: ObjectiveStatus;
  // Weak points first: confirmed while never flagged (a dive, a warm-up, a chat) reads as the
  // not-in-rotation states below (verified, or check-due when a check was asked for) and is never
  // due on its own; spaced checks start once it's flagged (owner, 2026-12-13).
  if (acc.adaptive?.confirmed && acc.mastered && acc.inRotation && acc.adaptive.reviewEnabled) {
    status = acc.retired ? "retired" : acc.missPending || (acc.checkDueAt !== null && now.getTime() >= Date.parse(acc.checkDueAt)) ? "fading" : "mastered";
  } else if (!acc.inRotation) status = acc.checkOpen ? "check-due" : acc.verifiedUnaided ? "verified" : "unseen";
  else if (!acc.mastered) status = acc.mixedUp ? "mixed-up" : "learning";
  else if (acc.retired) status = "retired";
  else if (acc.missPending || (acc.checkDueAt !== null && now.getTime() >= Date.parse(acc.checkDueAt))) status = "fading";
  else status = "mastered";

  return {
    objectiveId,
    status,
    ...(acc.adaptive ? {
      learningProgress: acc.adaptive.progress,
      confirmationPending: !acc.adaptive.confirmed && acc.adaptive.reviewEnabled,
      // Waits only as long as a grade's judgment can take to arrive; a dropped one stops showing.
      assessmentPending: acc.adaptive.pending && acc.adaptive.pendingAt != null && now.getTime() - Date.parse(acc.adaptive.pendingAt) < MASTERY_RULES.assessmentWaitMs,
      assessmentId: acc.adaptive.assessmentId,
      assessmentAt: acc.adaptive.assessmentAt,
      rubric: acc.adaptive.rubric,
      inRotation: acc.inRotation,
    } : {}),
    credit: acc.credit,
    creditDays: acc.creditDays.length,
    stabilityDays: acc.mastered && acc.card ? acc.card.stability : null,
    dueAt: acc.mastered && (!acc.adaptive || acc.inRotation) ? acc.checkDueAt : null,
    spacedChecks: acc.spacedChecks,
    recall: acc.card === null ? null : scheduler.get_retrievability(toCard(acc.card), now, false),
    lastEvidenceAt: acc.lastAt,
    // Snapshots folded before rules v5 lack the field (they're rebuilt as stale, but read safely meanwhile).
    markedByStudent: acc.markedByStudent === true,
  };
}

/** Rebuild one objective's accumulator from the full log (in time order). */
export function replayObjective(objectiveId: string, events: readonly EvidenceEvent[], options: ObjectiveStateOptions): ObjectiveAccumulator {
  return events
    .filter((e) => e.objectiveId === objectiveId)
    .map((e) => ({ e, t: timeOf(e) }))
    // Time order; two events in the same millisecond by id, so every replay folds them the same way.
    .sort((a, b) => a.t - b.t || (a.e.id < b.e.id ? -1 : a.e.id > b.e.id ? 1 : 0))
    .reduce((acc, { e }) => applyEvidence(acc, e, options), EMPTY_ACCUMULATOR);
}

export function computeObjectiveState(
  objectiveId: string,
  events: readonly EvidenceEvent[],
  now: Date,
  options: ObjectiveStateOptions,
): ObjectiveState {
  return stateAt(objectiveId, replayObjective(objectiveId, events, options), now);
}
