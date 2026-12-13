/** What in a course still needs the student's review. */
import type { Objective, PipelineRun, Topic } from "../data.ts";

export interface PendingReview {
  /** New topics the student hasn't confirmed or rejected (an upload's; the chat's come with their weak spots). */
  topics: Topic[];
  /** Weak spots the AI chat added, waiting for the student to keep or delete them. */
  fromChat: Objective[];
  /** Topics reconciliation couldn't tell apart from an existing one. */
  uncertainTopics: Topic[];
  /** Objectives reconciliation couldn't tell apart from an existing one. */
  uncertainObjectives: Objective[];
  count: number;
}

export function pendingReview(topics: readonly Topic[], objectives: Readonly<Record<string, Objective>>): PendingReview {
  const live = topics.filter((t) => t.review !== "archived");
  const liveTopicIds = new Set(live.map((t) => t.id));
  const fromChat = Object.values(objectives).filter((o) => o.addedBy === "connector" && o.review === "proposed" && !o.mergedInto && liveTopicIds.has(o.topicId));
  // A topic the chat made is reviewed with its weak spots while one of them still waits (Keep or Delete
  // settles the topic too); with none waiting, or holding an upload's objectives, it's listed as a topic.
  const chatOnly = (t: Topic) => {
    if (t.addedBy !== "connector") return false;
    const live = Object.values(objectives).filter((o) => o.topicId === t.id && o.review !== "archived" && !o.mergedInto);
    return live.every((o) => o.addedBy === "connector") && live.some((o) => o.review === "proposed");
  };
  const proposed = live.filter((t) => t.review === "proposed" && !chatOnly(t));
  const uncertainTopics = live.filter((t) => t.uncertain);
  const uncertainObjectives = Object.values(objectives).filter((o) => o.uncertain && o.review !== "archived" && liveTopicIds.has(o.topicId));
  return { topics: proposed, fromChat, uncertainTopics, uncertainObjectives, count: proposed.length + fromChat.length + uncertainTopics.length + uncertainObjectives.length };
}

/** What waits for review, as the AI connector lists it (`course_state.toReview`): names and ids, at most `limit` of each. */
export interface ReviewList {
  count: number;
  topics: Array<{ id: string; name: string; objectives: Array<{ id: string; name: string }> }>;
  duplicates: Array<{ kind: "topic" | "objective"; id: string; name: string; candidateId: string; candidate: string; reasoning: string }>;
  fromChat: Array<{ objectiveId: string; name: string; topicId: string; topic: string }>;
}

export function reviewList(topics: readonly Topic[], objectives: Readonly<Record<string, Objective>>, limit = 20): ReviewList {
  const p = pendingReview(topics, objectives);
  const topicName = (id: string) => topics.find((t) => t.id === id)?.name ?? "a topic no longer in the course";
  return {
    count: p.count,
    topics: p.topics.slice(0, limit).map((t) => ({ id: t.id, name: t.name, objectives: Object.values(objectives).filter((o) => o.topicId === t.id && o.review !== "archived").map((o) => ({ id: o.id, name: o.name })) })),
    duplicates: [
      ...p.uncertainTopics.map((t) => ({ kind: "topic" as const, id: t.id, name: t.name, candidateId: t.uncertain!.candidateId, candidate: topicName(t.uncertain!.candidateId), reasoning: t.uncertain!.reasoning })),
      ...p.uncertainObjectives.map((o) => ({ kind: "objective" as const, id: o.id, name: o.name, candidateId: o.uncertain!.candidateId, candidate: objectives[o.uncertain!.candidateId]?.name ?? "an objective no longer in the course", reasoning: o.uncertain!.reasoning })),
    ].slice(0, limit),
    fromChat: p.fromChat.slice(0, limit).map((o) => ({ objectiveId: o.id, name: o.name, topicId: o.topicId, topic: topicName(o.topicId) })),
  };
}

/** A course's uploads (their pipeline runs; top-ups and dives aren't uploads), newest first. */
export function courseUploads(runs: readonly PipelineRun[], courseId: string): PipelineRun[] {
  return runs.filter((r) => r.courseId === courseId && (r.kind ?? "upload") === "upload").sort((a, b) => b.at.localeCompare(a.at));
}

/** Uploads still being built (queued, running or waiting on a limit). */
export function uploadsInProgress(runs: readonly PipelineRun[], courseId: string): number {
  return courseUploads(runs, courseId).filter((r) => r.status !== "done" && r.status !== "failed" && r.status !== "paused").length;
}
