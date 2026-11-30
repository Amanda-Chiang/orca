/** Everything learner-facing about one course, derived in one pass. */
import { attribution } from "./attribution.ts";
import type { QuestionRef } from "./catalogue.ts";
import { EMPTY_ACCUMULATOR, type ObjectiveAccumulator, type ObjectiveStateOptions, applyEvidence, computeObjectiveState, replayObjective, stateAt } from "./objective-state.ts";
import { masteredAt } from "./mastered-at.ts";
import { type IslandLevel, type TopicProgress, islandLevel, topicProgress } from "./progress.ts";
import type { EvidenceEvent, ObjectiveInfo, ObjectiveState } from "./types.ts";

export interface CourseMastery {
  objectives: Map<string, ObjectiveState>;
  /** topicId → its objective ids, in first-seen order. */
  topicObjectives: Map<string, string[]>;
  topics: Map<string, TopicProgress>;
  island: IslandLevel;
  /** This course's evidence, each event filed under the objective it counts for now (merges and re-sorting followed). */
  events: EvidenceEvent[];
  /** When each mastered or retired objective last became mastered (ISO), from its evidence; null when the log doesn't show it. */
  masteredAt: Map<string, string | null>;
  /** Each listed objective's fold options, to replay its evidence (the List view's History). */
  foldOptions: Map<string, ObjectiveStateOptions>;
}

export interface CourseMasteryInput {
  courseId: string;
  topicIds: readonly string[];
  /** topicId → that topic's questions. */
  bank: Readonly<Record<string, readonly QuestionRef[]>>;
  catalogue: Readonly<Record<string, ObjectiveInfo>>;
  evidence: readonly EvidenceEvent[];
  now: Date;
  dayKey?: (iso: string) => string;
  /**
   * Stored snapshots (objectiveId → accumulator), from the server's objective_state. When given,
   * objective state is read from them (an objective without one is unseen) instead of folding
   * `evidence`; `evidence` still gives the events the agenda reads.
   */
  snapshots?: ReadonlyMap<string, ObjectiveAccumulator>;
  /**
   * Ids of events in `evidence` the server hasn't confirmed yet (saves in flight). With `snapshots`,
   * they are folded onto the stored snapshot so the screen moves at once; the server's reply then
   * replaces the guess with its own snapshot (`withPending`).
   */
  pending?: ReadonlySet<string>;
}

const timeOf = (e: EvidenceEvent) => Date.parse(e.at);
const byTime = (a: EvidenceEvent, b: EvidenceEvent) => timeOf(a) - timeOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The browser's guess at an objective's snapshot while its events are being saved: the stored
 * snapshot extended by the unsaved events, the way the server extends it (`recordEvent`), or, when
 * that can't match the server (no snapshot, or an unsaved event no later than the snapshot's last),
 * the objective's events replayed from nothing, as the server rebuilds. `events` are the course's
 * events already filed under the objectives they count for now. Display only: never saved, and
 * replaced by the server's snapshot when its reply lands.
 */
export function withPending(
  objectiveId: string,
  snapshot: ObjectiveAccumulator | undefined,
  events: readonly EvidenceEvent[],
  pending: ReadonlySet<string>,
  options: ObjectiveStateOptions,
): ObjectiveAccumulator {
  const unsaved = events.filter((e) => e.objectiveId === objectiveId && pending.has(e.id)).sort(byTime);
  if (!unsaved.length) return snapshot ?? EMPTY_ACCUMULATOR;
  const last = snapshot?.lastAt ? Date.parse(snapshot.lastAt) : null;
  if (snapshot && (last === null || timeOf(unsaved[0]) > last)) return unsaved.reduce((acc, e) => applyEvidence(acc, e, options), snapshot);
  return replayObjective(objectiveId, events, options);
}

export function courseMastery({ courseId, topicIds, bank, catalogue, evidence, now, dayKey, snapshots, pending }: CourseMasteryInput): CourseMastery {
  // An answer counts toward its question's *current* objective, so re-sorting questions into
  // objectives re-files past answers too. Otherwise the objective recorded at answer time is used,
  // following merges. Answers on archived objectives (or archived topics' objectives) match no
  // listed objective, so they count for nothing (attribution.ts; the server's snapshots use it too).
  const { perTopic, refile } = attribution({ topicIds, bank, catalogue });
  const events = evidence
    .filter((e) => e.courseId === courseId)
    .map((e) => {
      const current = refile(e);
      return current !== e.objectiveId ? { ...e, objectiveId: current } : e;
    });

  const objectives = new Map<string, ObjectiveState>();
  const topicObjectives = new Map<string, string[]>();
  const topics = new Map<string, TopicProgress>();
  const mastered = new Map<string, string | null>();
  const foldOptions = new Map<string, ObjectiveStateOptions>();
  for (const { topicId, list } of perTopic) {
    for (const o of list) {
      const options = { hasMechanismQuestions: o.hasMechanismQuestions, dayKey };
      foldOptions.set(o.id, options);
      const state = snapshots
        ? stateAt(o.id, pending?.size ? withPending(o.id, snapshots.get(o.id), events, pending, options) : (snapshots.get(o.id) ?? EMPTY_ACCUMULATOR), now)
        : computeObjectiveState(o.id, events, now, options);
      objectives.set(o.id, state);
      if (state.status === "mastered" || state.status === "retired") mastered.set(o.id, masteredAt(o.id, events, options));
    }
    const ids = list.map((o) => o.id);
    topicObjectives.set(topicId, ids);
    topics.set(topicId, topicProgress(ids, objectives));
  }
  return { objectives, topicObjectives, topics, island: islandLevel([...objectives.values()]), events, masteredAt: mastered, foldOptions };
}
