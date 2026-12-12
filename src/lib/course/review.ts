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

/** A course's uploads (their pipeline runs; top-ups and dives aren't uploads), newest first. */
export function courseUploads(runs: readonly PipelineRun[], courseId: string): PipelineRun[] {
  return runs.filter((r) => r.courseId === courseId && (r.kind ?? "upload") === "upload").sort((a, b) => b.at.localeCompare(a.at));
}

/** Uploads still being built (queued, running or waiting on a limit). */
export function uploadsInProgress(runs: readonly PipelineRun[], courseId: string): number {
  return courseUploads(runs, courseId).filter((r) => r.status !== "done" && r.status !== "failed" && r.status !== "paused").length;
}
