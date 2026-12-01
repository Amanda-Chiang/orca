/**
 * How often a course's quick reviews and dives should run to clear its weak spots before the next
 * exam (owner, 2026-12-01). Pure and derived: nothing here is stored, and nothing is changed until the
 * student picks a cadence and saves it.
 *
 * The work is counted in mastery credit (MASTERY_RULES.requiredCredit per objective):
 *   need = credit still missing on the exam's open weak spots
 *        + weak spots the student usually adds a week × weeks left × requiredCredit
 * spread over the weeks until the exam's window opens (AGENDA_RULES.examWindowDays: cram mode plans
 * that week). Each kind of session delivers credit at its own rate (credit a minute × its length),
 * measured from the student's own finished sessions once there are enough, else a default marked
 * as an estimate. The two cadences are linked: quick sessions × their credit + dives × theirs must
 * cover the weekly need, so fixing one gives the other. A range comes from careful and hopeful rates.
 */
import type { Cadence, Duration, QuizResult, ReviewConfig } from "../data.ts";
import { AGENDA_RULES, addDays } from "./agenda.ts";
import { EMPTY_ACCUMULATOR, MASTERY_RULES, type ObjectiveAccumulator, type ObjectiveStateOptions, applyEvidence } from "./objective-state.ts";
import { durationSeconds } from "./session.ts";
import type { EvidenceEvent, ObjectiveState } from "./types.ts";

export const CADENCE_RULES = {
  /** History read for the rates: the last this many days. */
  historyDays: 28,
  /** The weekly rate of new weak spots is measured once the course's evidence goes back this far. */
  minHistoryDays: 14,
  /** A session kind's credit rate is measured once it has this many finished sessions in the history. */
  minSessions: 3,
  /** Assumed new weak spots a week before there's history (an estimate, shown as one). */
  defaultNewPerWeek: 2,
  /** Assumed credit a minute before there's history: about 45 s a quick question, 2 min a dive question, most answered right. */
  defaultCreditPerMinute: { quick: 0.5, deep: 0.3 },
  /** The range: rates scaled by these (careful: slower clearing, more new weak spots). */
  careful: 0.75,
  hopeful: 1.25,
} as const;

export type ReviewKind = "quick" | "deep";

/** The cadences a recommendation picks from, fewest sessions first, with sessions a week. */
export const CADENCE_STEPS: ReadonlyArray<{ cadence: Cadence; perWeek: number }> = [
  { cadence: "Never", perWeek: 0 },
  { cadence: "Weekly", perWeek: 1 },
  { cadence: "Twice a week", perWeek: 2 },
  { cadence: "3 times a week", perWeek: 3 },
  { cadence: "Daily", perWeek: 7 },
];

/** Sessions a week before the exam's window for a cadence ("1 wk before exam" runs only inside it). */
export function sessionsPerWeek(cadence: Cadence): number {
  return CADENCE_STEPS.find((s) => s.cadence === cadence)?.perWeek ?? 0;
}

export interface CadenceHistory {
  /** New weak spots a week (objectives entering rotation); null when the history is too short to say. */
  newPerWeek: number | null;
  /** Credit toward weak spots per minute of each kind of session; null with fewer than `minSessions`. */
  creditPerMinute: Record<ReviewKind, number | null>;
  sessions: Record<ReviewKind, number>;
}

export interface HistoryInput {
  /** The course's evidence, filed under the objective each counts for now. */
  events: readonly EvidenceEvent[];
  /** Fold options per objective (CourseMastery.foldOptions). */
  foldOptions: ReadonlyMap<string, ObjectiveStateOptions>;
  /** Finished sessions (any course; only this course's are read). */
  results: readonly QuizResult[];
  courseId: string;
  /** Objectives that count (the exam's scope); every objective when absent. */
  inScope?: (objectiveId: string) => boolean;
  now: Date;
}

const DAY_MS = 86_400_000;

/**
 * Replays each objective's evidence once: when it entered rotation (a new weak spot), and how much
 * credit each session's answers added while it was a weak spot not yet mastered.
 */
export function cadenceHistory(input: HistoryInput): CadenceHistory {
  const nowMs = input.now.getTime();
  const since = nowMs - CADENCE_RULES.historyDays * DAY_MS;
  const inScope = input.inScope ?? (() => true);
  const byObjective = new Map<string, EvidenceEvent[]>();
  let earliest = Infinity;
  for (const e of input.events) {
    if (e.courseId !== input.courseId) continue;
    const t = Date.parse(e.at);
    if (t < earliest) earliest = t;
    if (!inScope(e.objectiveId)) continue;
    const list = byObjective.get(e.objectiveId);
    if (list) list.push(e);
    else byObjective.set(e.objectiveId, [e]);
  }
  let entered = 0;
  const creditBySession = new Map<string, number>();
  for (const [objectiveId, list] of byObjective) {
    const options = input.foldOptions.get(objectiveId) ?? { hasMechanismQuestions: false };
    list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let acc: ObjectiveAccumulator = EMPTY_ACCUMULATOR;
    for (const e of list) {
      const next = applyEvidence(acc, e, options);
      const t = Date.parse(e.at);
      if (t >= since && t <= nowMs) {
        if (next.inRotation && !acc.inRotation) entered++;
        if (e.kind === "answer" && acc.inRotation && !acc.mastered) {
          const gained = Math.min(next.credit, MASTERY_RULES.requiredCredit) - Math.min(acc.credit, MASTERY_RULES.requiredCredit);
          if (gained > 0) creditBySession.set(e.sessionId, (creditBySession.get(e.sessionId) ?? 0) + gained);
        }
      }
      acc = next;
    }
  }
  const sessions: Record<ReviewKind, number> = { quick: 0, deep: 0 };
  const credit: Record<ReviewKind, number> = { quick: 0, deep: 0 };
  const minutes: Record<ReviewKind, number> = { quick: 0, deep: 0 };
  for (const r of input.results) {
    if (r.courseId !== input.courseId || (r.mode !== "quick" && r.mode !== "deep")) continue;
    const t = Date.parse(r.finishedAt);
    if (t < since || t > nowMs || r.seconds <= 0) continue;
    sessions[r.mode]++;
    credit[r.mode] += creditBySession.get(r.sessionId) ?? 0;
    minutes[r.mode] += r.seconds / 60;
  }
  const rate = (k: ReviewKind) => (sessions[k] >= CADENCE_RULES.minSessions && minutes[k] > 0 ? credit[k] / minutes[k] : null);
  const historyDays = Number.isFinite(earliest) ? (nowMs - earliest) / DAY_MS : 0;
  const weeks = Math.min(historyDays, CADENCE_RULES.historyDays) / 7;
  return {
    newPerWeek: historyDays >= CADENCE_RULES.minHistoryDays ? entered / weeks : null,
    creditPerMinute: { quick: rate("quick"), deep: rate("deep") },
    sessions,
  };
}

/** Credit still missing on the weak spots open now: unmastered ones need the rest of the bar, fading ones a check. */
export function openCredit(states: Iterable<Pick<ObjectiveState, "status" | "credit">>): { weakSpots: number; credit: number } {
  let weakSpots = 0;
  let credit = 0;
  for (const s of states) {
    if (s.status === "learning" || s.status === "mixed-up") {
      weakSpots++;
      credit += Math.max(1, MASTERY_RULES.requiredCredit - s.credit);
    } else if (s.status === "fading") {
      weakSpots++;
      credit += 1;
    }
  }
  return { weakSpots, credit };
}

export interface CadenceInput {
  /** Local day, YYYY-MM-DD. */
  today: string;
  exam: { title: string; date: string; cramming: boolean } | null;
  /** The exam's open weak spots (openCredit over its scope). */
  open: { weakSpots: number; credit: number };
  history: CadenceHistory;
  config: Pick<ReviewConfig, "quick" | "deep">;
}

/** The fewest sessions a week of one kind that cover what the other leaves; null when even daily doesn't. */
export interface Linked {
  careful: Cadence | null;
  hopeful: Cadence | null;
}

export type CadencePlan =
  | { kind: "no-exam" }
  /** Cramming, or inside the exam's window: the cram plan schedules the days. */
  | { kind: "cram"; exam: string; date: string }
  | {
      kind: "plan";
      exam: string;
      date: string;
      /** Weeks until the exam's window opens. */
      weeks: number;
      weakSpots: number;
      /** Credit needed a week, careful and hopeful. */
      perWeek: { careful: number; hopeful: number };
      /** True where a default stands in for the student's own history. */
      estimated: { newPerWeek: boolean; quick: boolean; deep: boolean };
      newPerWeek: number;
      /** Credit one session delivers at the configured length, at the expected rate. */
      perSession: Record<ReviewKind, number>;
      /** The pair to highlight; null when even daily quick reviews and dives don't cover it. */
      recommended: { quick: Cadence; deep: Cadence } | null;
    };

function creditPerSession(kind: ReviewKind, duration: Duration, history: CadenceHistory): number {
  const perMinute = history.creditPerMinute[kind] ?? CADENCE_RULES.defaultCreditPerMinute[kind];
  return (perMinute * durationSeconds(duration)) / 60;
}

export function cadencePlan(input: CadenceInput): CadencePlan {
  const { exam, today, history, config } = input;
  if (!exam || exam.date < today) return { kind: "no-exam" };
  const windowOpens = addDays(exam.date, -AGENDA_RULES.examWindowDays);
  if (exam.cramming || windowOpens <= today) return { kind: "cram", exam: exam.title, date: exam.date };
  const days = (Date.parse(`${windowOpens}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS;
  const weeks = days / 7;
  const newPerWeek = history.newPerWeek ?? CADENCE_RULES.defaultNewPerWeek;
  const need = (scale: number) => (input.open.credit + newPerWeek * scale * weeks * MASTERY_RULES.requiredCredit) / weeks;
  const perWeek = { careful: need(1 / CADENCE_RULES.careful), hopeful: need(1 / CADENCE_RULES.hopeful) };
  const perSession = { quick: creditPerSession("quick", config.quick.duration, history), deep: creditPerSession("deep", config.deep.duration, history) };
  const plan = { exam: exam.title, date: exam.date, weeks, weakSpots: input.open.weakSpots, perWeek, newPerWeek, perSession };
  const estimated = { newPerWeek: history.newPerWeek === null, quick: history.creditPerMinute.quick === null, deep: history.creditPerMinute.deep === null };
  return { kind: "plan", ...plan, estimated, recommended: recommendPair({ ...plan, estimated, recommended: null, kind: "plan" }) };
}

export type Plan = Extract<CadencePlan, { kind: "plan" }>;

/** The fewest sessions of `kind` a week that, beside `other` sessions of the other kind, cover the need at the given rate scale. */
function fewest(plan: Plan, kind: ReviewKind, otherPerWeek: number, need: number, scale: number): Cadence | null {
  const other: ReviewKind = kind === "quick" ? "deep" : "quick";
  const left = need - otherPerWeek * plan.perSession[other] * scale;
  for (const step of CADENCE_STEPS) if (step.perWeek * plan.perSession[kind] * scale >= left - 1e-9) return step.cadence;
  return null;
}

/** With `fixed` set to a cadence, the other kind's cadence that covers the need: careful and hopeful. */
export function linkedCadence(plan: Plan, fixed: ReviewKind, cadence: Cadence): Linked {
  const other: ReviewKind = fixed === "quick" ? "deep" : "quick";
  const n = sessionsPerWeek(cadence);
  return {
    careful: fewest(plan, other, n, plan.perWeek.careful, CADENCE_RULES.careful),
    hopeful: fewest(plan, other, n, plan.perWeek.hopeful, CADENCE_RULES.hopeful),
  };
}

/**
 * The pair to highlight: mostly quick reviews with a dive a week (harder questions make the strongest
 * checks), the quick cadence the fewest that covers the careful need, and at least weekly (mastery
 * needs credit on two days). Raise dives only when daily
 * quick reviews can't cover it. With nothing to clear, no sessions are needed for it.
 */
function recommendPair(plan: Plan): { quick: Cadence; deep: Cadence } | null {
  if (plan.perWeek.careful <= 0) return { quick: "Never", deep: "Never" };
  for (const deep of CADENCE_STEPS.slice(1)) {
    const quick = fewest(plan, "quick", deep.perWeek, plan.perWeek.careful, CADENCE_RULES.careful);
    // At least a weekly quick review beside the dive: mastery needs credit on two different days.
    if (quick) return { quick: quick === "Never" ? "Weekly" : quick, deep: deep.cadence };
  }
  return null;
}

/** "a weekly dive", "daily quick reviews": the cadence as the advice line says it. */
export function cadencePhrase(kind: ReviewKind, cadence: Cadence): string {
  const noun = kind === "quick" ? "quick review" : "dive";
  switch (cadence) {
    case "Daily":
      return `daily ${noun}s`;
    case "3 times a week":
      return `${noun}s 3 times a week`;
    case "Twice a week":
      return `${noun}s twice a week`;
    case "Weekly":
      return `a weekly ${noun}`;
    case "1 wk before exam":
      return `${noun}s only in the exam's week`;
    default:
      return `no ${noun}s`;
  }
}
