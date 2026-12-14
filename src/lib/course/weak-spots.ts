/**
 * Weak spots the AI connector found in a chat (add_weak_spots; plan
 * docs/superpowers/plans/2026-12-11-connector-weak-spots-and-settings.md), planned against the
 * course's structure. Pure: the server loads the structure, applies the plan, saves it and flags the
 * objectives.
 *
 * Every objective has a topic (objectives.topic_id is not null), so a new topic is only ever made
 * with its first objective. Names are matched as uploads match them (`exactMatch`), objectives across
 * the whole course (merges can cross topics, and a deletion holds wherever the chat files it again): a
 * live match is reused (flagged, not duplicated); a match the student rejected is refused, so the chat
 * can't bring back what they deleted. New rows are proposed (the student keeps or deletes them in Review),
 * inferred (no material teaches them yet) and marked `addedBy: "connector"`.
 */
import type { MaterialType, Objective, Topic } from "../data.ts";
import { laidOut } from "./layout.ts";
import { exactMatch, type Named } from "./match.ts";
import { survivingTopic } from "./weights.ts";
import { charsLocator } from "../material/quote.ts";

export interface WeakSpotInput {
  /** A "can do X" statement, already cleaned and screened. */
  objective: string;
  /** An existing topic of the course. */
  topicId?: string;
  /** A topic to make when none fits (name and a one-line summary), already cleaned and screened. */
  newTopic?: { name: string; summary: string };
  /**
   * Where a stored material of the course teaches it (add_topics, 2026-12-13): the objective is then the
   * material's (origin material, with a signal naming those pages) instead of inferred, and a new topic
   * records the pages as where it's taught. In a material stored whole, `quoted` is where the quote Claude
   * sent was found (src/lib/material/quote.ts), kept as a character range with the quote as its excerpt.
   * Checked against the material by the caller.
   */
  taught?: { materialId: string; materialType: MaterialType; from?: number; to?: number; quoted?: { from: number; to: number; quote: string } };
}

/** The place of an objective taught in a material that has no pages of its own: names the material, no page (`locatorPages` reads none). */
export const THROUGHOUT = "throughout";

/** A locator `locatorPages` reads back ("page 4", "pages 4–6"), or `THROUGHOUT` without pages. */
export const pagesLocator = (from?: number, to?: number) => (from === undefined ? THROUGHOUT : from === (to ?? from) ? `page ${from}` : `pages ${from}–${to}`);

export type WeakSpotOutcome =
  | { status: "created"; objectiveId: string; topicId: string; newTopic: boolean }
  | { status: "existing"; objectiveId: string; topicId: string }
  | { status: "refused"; reason: string };

export interface WeakSpotStructure {
  topics: Topic[];
  objectives: Record<string, Objective>;
}

/** Topics and objectives the student didn't reject, for matching: removed material isn't a rejection. */
const matchable = <T extends Named>(items: readonly T[]) => items.filter((i) => !i.archivedWithMaterial);

/**
 * Apply the spots in order (a later spot sees what an earlier one made, so a repeat in one call is
 * reused, not duplicated). Returns the new structure and one outcome per spot, in order.
 */
export function planWeakSpots(before: WeakSpotStructure, spots: readonly WeakSpotInput[], newId: () => string): { after: WeakSpotStructure; outcomes: WeakSpotOutcome[] } {
  let topics = [...before.topics];
  const objectives: Record<string, Objective> = { ...before.objectives };
  const outcomes: WeakSpotOutcome[] = [];

  for (const spot of spots) {
    // The objective first, course-wide: one the course already has is flagged where it is (no topic is made for it).
    const match = exactMatch([spot.objective], matchable(Object.values(objectives)));
    if (match?.kind === "rejected") {
      outcomes.push({ status: "refused", reason: `The student deleted "${spot.objective}" from this course; don't add it again.` });
      continue;
    }
    if (match) {
      outcomes.push({ status: "existing", objectiveId: match.id, topicId: objectives[match.id].topicId });
      continue;
    }

    // Then its topic: an existing one, a live topic with the new topic's name, or a new one.
    let topicId: string;
    let madeTopic = false;
    if (spot.topicId) {
      const t = survivingTopic(spot.topicId, new Map(topics.map((x) => [x.id, x])));
      if (!t) {
        outcomes.push({ status: "refused", reason: "No such topic in this course; use a topicId from course_state, or newTopic." });
        continue;
      }
      if (t.review === "archived") {
        outcomes.push({ status: "refused", reason: t.archivedWithMaterial ? `The topic "${t.name}" went with the material that taught it; use newTopic.` : `The student removed the topic "${t.name}" from this course.` });
        continue;
      }
      topicId = t.id;
    } else if (spot.newTopic) {
      const topicMatch = exactMatch([spot.newTopic.name], matchable(topics));
      if (topicMatch?.kind === "rejected") {
        outcomes.push({ status: "refused", reason: `The student removed a topic called "${spot.newTopic.name}" from this course.` });
        continue;
      }
      if (topicMatch) topicId = topicMatch.id;
      else {
        topicId = newId();
        madeTopic = true;
        topics.push({ id: topicId, name: spot.newTopic.name, review: "proposed", pos: { x: 0, y: 0 }, summary: spot.newTopic.summary, addedBy: "connector", ...(spot.taught ? { materialId: spot.taught.materialId } : {}) });
      }
    } else {
      outcomes.push({ status: "refused", reason: "Give a topicId or a newTopic." });
      continue;
    }

    const id = newId();
    const t = spot.taught;
    objectives[id] = t
      ? { id, topicId, name: spot.objective, description: "", origin: "material", review: "proposed", materialId: t.materialId, runId: null, signals: [{ materialId: t.materialId, materialType: t.materialType, places: [t.quoted ? { locator: charsLocator(t.quoted.from, t.quoted.to), excerpt: t.quoted.quote } : { locator: pagesLocator(t.from, t.to), excerpt: "" }] }], addedBy: "connector" }
      : { id, topicId, name: spot.objective, description: "", origin: "inferred", review: "proposed", materialId: null, runId: null, signals: [], addedBy: "connector" };
    // A topic the chat made records where it's taught (as an upload's does), so the course's index and pages follow it.
    if (t?.from !== undefined) {
      const from = t.from;
      const to = t.to ?? t.from;
      const at = topics.findIndex((x) => x.id === topicId);
      const topic = topics[at];
      if (topic.addedBy === "connector" && topic.review === "proposed") {
        const source = [...(topic.source ?? [])];
        const same = source.findIndex((p) => p.materialId === t.materialId);
        if (same < 0) source.push({ materialId: t.materialId, from, to });
        else source[same] = { materialId: t.materialId, from: Math.min(source[same].from, from), to: Math.max(source[same].to, to) };
        topics[at] = { ...topic, source };
      }
    }
    outcomes.push({ status: "created", objectiveId: id, topicId, newTopic: madeTopic });
  }

  // New topics get their place on the trail, as an upload's do.
  if (topics.length !== before.topics.length) topics = laidOut(topics);
  return { after: { topics, objectives }, outcomes };
}
