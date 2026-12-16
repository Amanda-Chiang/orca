/**
 * course_state's cram fields (docs/superpowers/specs/2026-11-10-cram-mode-contracts.md, section 6):
 * `plan` (the derived cram plan over the cramming exam, src/lib/mastery/cram-plan.ts: the same
 * calculation the cram page reads in the browser; from an assumed budget, `defaulted`, until the
 * student sets one), `coverage` (how much of the scoping exam's scope
 * is verified) and `topErrors` (the kinds of mistake made most). No model calls; two reads beyond
 * what course_state already holds: the sessions finished and the evidence recorded since the cram
 * started (or the last 30 days), each put on the student's day so the plan knows what was spent
 * on each day, before today and today (the per-day and schedule addenda), and which objectives
 * have evidence since the cram started (the topics' `covered`).
 */
import type { CourseState, CoverageLine, ExamLine, ObjectiveLine, TopError } from "@/lib/connector/mcp";
import { claudeMinutesByDay, connectorMinutesByDay as sharedConnectorMinutes } from "@/lib/course/cram-page";
import { loggedMinutesByDay } from "@/lib/server/connector/study-sessions";
import { typePlanTopics, typesTouchedSince, type ExamReadiness, type ProblemAttempt } from "@/lib/course/readiness";
import { scopingExam } from "@/lib/course/weights";
import { ERROR_TYPES } from "@/lib/grading";
import { cramPlan, defaultBudget, type CramPlanInput, type SpentMinutes } from "@/lib/mastery/cram-plan";
import { dayKeyIn } from "@/lib/mastery/objective-state";
import type { ErrorType, ObjectiveStatus } from "@/lib/mastery/types";
import type { OrcaSupabase } from "@/lib/supabase/server";

/** topErrors look back this far when no cram sets `budget.since`. */
export const TOP_ERRORS_DAYS = 30;
const TOP_ERRORS_LIMIT = 6;

export interface CramFieldsInput {
  courseId: string;
  at: Date;
  timezone: string;
  /** YYYY-MM-DD in the student's timezone. */
  today: string;
  exams: readonly ExamLine[];
  /** The course's live topics, in order. */
  topics: ReadonlyArray<{ id: string; name: string }>;
  /** Every live objective with its derived status. */
  objectives: readonly ObjectiveLine[];
  /** The agenda's effective weights (course × scope inside the window), by objective id. */
  weights: ReadonlyMap<string, number>;
  /** The vault (held-back exams): the practice tests the plan places on days. */
  vault?: ReadonlyArray<{ materialId: string; filename: string }>;
  /** The mapped exam's readiness and attempts: when it's the exam being crammed for, the plan's units are its problem types. */
  byType?: { examId: string; readiness: ExamReadiness; attempts: readonly ProblemAttempt[] };
}

/** Minutes of study with Claude by the student's day: `connectorMinutesByDay` (stretches of connector evidence), as the cram page counts it. */
export function connectorMinutesByDay(events: ReadonlyArray<{ at: string; source: string | null; flag_source?: string | null }>, timezone: string): Map<string, number> {
  return sharedConnectorMinutes(events.map((e) => ({ at: e.at, source: e.source, flagSource: e.flag_source ?? null })), dayKeyIn(timezone));
}

/** The connector estimate over every day. */
export function connectorMinutes(events: ReadonlyArray<{ at: string; source: string | null }>, timezone: string): number {
  let minutes = 0;
  for (const m of connectorMinutesByDay(events, timezone).values()) minutes += m;
  return minutes;
}

/**
 * The minutes studied on each day (the student's) since the cram started (the plan's `spentByDay`):
 * the course's finished sessions by the day they finished, plus the connector estimate by day.
 */
export function spentMinutesByDay(sessions: ReadonlyArray<{ finished_at: string; seconds: number }>, events: ReadonlyArray<{ at: string; source: string | null }>, timezone: string, logged: Readonly<Record<string, number>> = {}): Record<string, number> {
  const dayKey = dayKeyIn(timezone);
  const byDay: Record<string, number> = {};
  const add = (day: string, minutes: number) => {
    byDay[day] = (byDay[day] ?? 0) + minutes;
  };
  for (const s of sessions) add(dayKey(s.finished_at), s.seconds / 60);
  // Time with Claude: what it logged for the day (log_session) or the estimate from its evidence, whichever is more.
  for (const [day, minutes] of claudeMinutesByDay(connectorMinutesByDay(events, timezone), logged)) add(day, minutes);
  return byDay;
}

/** The minutes studied since the cram started, split at the start of today (the plan's `spentMinutes`), from `spentMinutesByDay`. */
export function spentMinutesSplit(sessions: ReadonlyArray<{ finished_at: string; seconds: number }>, events: ReadonlyArray<{ at: string; source: string | null }>, timezone: string, today: string, logged: Readonly<Record<string, number>> = {}): SpentMinutes {
  const spent = { beforeToday: 0, today: 0 };
  for (const [day, minutes] of Object.entries(spentMinutesByDay(sessions, events, timezone, logged))) {
    if (day === today) spent.today += minutes;
    else if (day < today) spent.beforeToday += minutes;
  }
  return spent;
}

/** The objectives with any evidence at or after `since` (the plan's `touchedObjectiveIds`): a topic with one is in progress. */
export function touchedSince(events: ReadonlyArray<{ at: string; objective_id: string }>, since: string): string[] {
  return [...new Set(events.filter((e) => e.at >= since).map((e) => e.objective_id))];
}

/** The kinds of mistake on answer and work events, most frequent first (ties by name), at most six. */
export function topErrorsOf(events: ReadonlyArray<{ kind: string; error_type: string | null }>): TopError[] {
  const counts = new Map<ErrorType, number>();
  for (const e of events) {
    if ((e.kind !== "answer" && e.kind !== "work") || !e.error_type || !(ERROR_TYPES as readonly string[]).includes(e.error_type)) continue;
    const type = e.error_type as ErrorType;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts]
    .map(([errorType, count]) => ({ errorType, count }))
    .sort((a, b) => b.count - a.count || a.errorType.localeCompare(b.errorType))
    .slice(0, TOP_ERRORS_LIMIT);
}

/** The exam's topics as the plan reads them: the ones it names (every live topic when it names none), each with its in-scope objectives' weights and statuses. */
function planTopics(exam: ExamLine, input: Pick<CramFieldsInput, "topics" | "objectives" | "weights">): CramPlanInput["topics"] {
  const named = new Set(exam.topicIds);
  return input.topics
    .filter((t) => named.size === 0 || named.has(t.id))
    .map((t) => ({
      id: t.id,
      name: t.name,
      objectives: input.objectives.filter((o) => o.topicId === t.id).map((o) => ({ id: o.id, name: o.name, weight: input.weights.get(o.id) ?? 0, status: o.status as ObjectiveStatus })),
    }));
}

const VERIFIED: ReadonlySet<ObjectiveStatus> = new Set(["verified", "mastered"]);

function coverageOf(topics: CramPlanInput["topics"]): CoverageLine {
  const byTopic = topics.map((t) => {
    const inScope = t.objectives.filter((o) => o.weight > 0);
    return { topicId: t.id, verified: inScope.filter((o) => VERIFIED.has(o.status)).length, total: inScope.length };
  });
  const verified = byTopic.reduce((n, t) => n + t.verified, 0);
  const total = byTopic.reduce((n, t) => n + t.total, 0);
  return { verified, total, share: total ? verified / total : 0, byTopic };
}

/** The vault's exams as the plan's practice tests, with the exam's length when its scope knows it. */
function mocksOf(exam: ExamLine, input: CramFieldsInput): NonNullable<CramPlanInput["mocks"]> {
  const minutes = exam.scope?.format?.minutes;
  // The reserved exam is the one to sit: it goes first, so it gets the last study day.
  const reserved = exam.scope?.reservedMaterialId;
  return [...(input.vault ?? [])].sort((a, b) => Number(b.materialId === reserved) - Number(a.materialId === reserved)).map((v) => ({ materialId: v.materialId, name: v.filename, ...(minutes ? { minutes } : {}) }));
}

export async function cramFields(db: OrcaSupabase, ownerId: string, input: CramFieldsInput): Promise<Pick<CourseState, "plan" | "coverage" | "topErrors">> {
  const scoped = input.exams.map((e) => ({ ...e, courseId: input.courseId, scope: e.scope ?? null }));
  const scoping = scopingExam(scoped, input.courseId, input.today);
  const cramming = scoped.find((e) => e.cramming) ?? null;
  const budget = cramming?.scope?.budget ?? null;
  const since = budget?.since ?? new Date(input.at.getTime() - TOP_ERRORS_DAYS * 86_400_000).toISOString();

  const [sessions, events] = await Promise.all([
    budget ? db.from("session_results").select("finished_at, seconds").eq("owner_id", ownerId).eq("course_id", input.courseId).gte("finished_at", since) : Promise.resolve({ data: [], error: null }),
    db.from("evidence_events").select("at, kind, source, flag_source, error_type, objective_id").eq("owner_id", ownerId).eq("course_id", input.courseId).gte("at", since),
  ]);
  for (const r of [sessions, events]) if (r.error) throw new Error(`Couldn't read the course: ${r.error.message}`);

  // The plan's units: the cramming exam's problem types once it has a map (touched = attempted since), else its topics.
  const unitsOf = (exam: ExamLine, sinceIso: string): Pick<CramPlanInput, "topics" | "touchedObjectiveIds" | "touches" | "unit"> =>
    input.byType && input.byType.examId === exam.id
      ? { topics: typePlanTopics(input.byType.readiness), touchedObjectiveIds: typesTouchedSince(input.byType.attempts, sinceIso), touches: input.byType.attempts.filter((a) => a.at >= sinceIso).map((a) => ({ objectiveId: a.typeId, at: a.at })), unit: "problem-type" }
      : { topics: planTopics(exam, input), touchedObjectiveIds: touchedSince(events.data ?? [], sinceIso), touches: (events.data ?? []).filter((e) => e.at >= sinceIso).map((e) => ({ objectiveId: e.objective_id, at: e.at })), unit: "topic" };
  const coverage = scoping ? coverageOf(planTopics(scoping, input)) : null;
  let plan: CourseState["plan"] = null;
  if (cramming && budget) {
    const logged = await loggedMinutesByDay(db, ownerId, input.courseId, budget.since);
    const spentByDay = spentMinutesByDay(sessions.data ?? [], events.data ?? [], input.timezone, logged);
    plan = cramPlan({ today: input.today, dayOf: dayKeyIn(input.timezone), examDate: cramming.date, budget, ...unitsOf(cramming, budget.since), spentMinutes: spentMinutesSplit(sessions.data ?? [], events.data ?? [], input.timezone, input.today, logged), spentByDay, mocks: mocksOf(cramming, input) });
  } else if (cramming) {
    // No budget set yet: the plan assumes one (2 hours a study day from now, nothing spent, nothing touched) and says so, so Claude can ask.
    const assumed = defaultBudget(input.today, cramming.date, input.at.toISOString());
    plan = cramPlan({ today: input.today, dayOf: dayKeyIn(input.timezone), examDate: cramming.date, budget: assumed, ...unitsOf(cramming, assumed.since), touchedObjectiveIds: [], spentMinutes: { beforeToday: 0, today: 0 }, spentByDay: {}, defaulted: true, mocks: mocksOf(cramming, input) });
  }
  return { plan, coverage, topErrors: topErrorsOf(events.data ?? []) };
}
