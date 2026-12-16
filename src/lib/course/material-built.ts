/**
 * What a material has built in the course, counted from what links to it rather than from an upload run:
 * material the AI connector added has no run (Orca's model doesn't build it; the chat does, with
 * add_topics and add_questions), so the Uploads tab can't tell "built" from the run. Live objectives
 * taught in it (its id, or a signal citing it), their topics, and the questions on them or anchored to
 * it. Rejected and merged-away objectives don't count. Pure.
 */
import type { Objective, QuizQuestion, Topic } from "../data.ts";

export interface MaterialBuilt {
  topics: number;
  objectives: number;
  questions: number;
  /** Some of it was made by the AI connector. */
  byChat: boolean;
}

export function builtFromMaterial(
  materialId: string,
  topics: readonly Topic[],
  objectives: Readonly<Record<string, Objective>>,
  questionsByTopic: Readonly<Record<string, readonly QuizQuestion[]>>,
): MaterialBuilt {
  const live = Object.values(objectives).filter(
    (o) => o.review !== "archived" && !o.mergedInto && (o.materialId === materialId || o.signals.some((s) => s.materialId === materialId)),
  );
  const objectiveIds = new Set(live.map((o) => o.id));
  const liveTopics = new Set(topics.filter((t) => t.review !== "archived").map((t) => t.id));
  const topicIds = new Set(live.map((o) => o.topicId).filter((id) => liveTopics.has(id)));
  for (const t of topics) if (t.materialId === materialId && liveTopics.has(t.id)) topicIds.add(t.id);
  const questions = Object.values(questionsByTopic)
    .flat()
    .filter((q) => objectiveIds.has(q.objectiveId) || q.materialId === materialId).length;
  return {
    topics: topicIds.size,
    objectives: live.length,
    questions,
    byChat: live.some((o) => o.addedBy === "connector") || topics.some((t) => t.materialId === materialId && t.addedBy === "connector"),
  };
}
