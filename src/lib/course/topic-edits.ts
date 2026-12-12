/**
 * Changes to a course's topics and objectives asked for from the AI chat (the connector's
 * `edit_topics`, v0.8): the review the app's Review tab and Objectives page do (confirm, reject,
 * restore, merge) and renaming a topic, through the same operations (`ops.ts`), so a change from the
 * chat is exactly the change the app would make. Pure; applied in order, all or nothing.
 */
import type { CourseStructure } from "./ops.ts";
import { confirmObjective, confirmTopic, deleteChatSpot, keepChatSpot, mergeObjectives, mergeTopics, rejectObjective, rejectTopic, renameTopic, resolveUncertainTopic, restoreObjective, restoreTopic } from "./ops.ts";

export type TopicEdit =
  | { action: "confirm" | "reject" | "restore"; topicId: string }
  | { action: "confirm" | "reject" | "restore"; objectiveId: string }
  | { action: "rename"; topicId: string; name: string }
  | { action: "merge"; topicId: string; intoTopicId: string }
  | { action: "merge"; objectiveId: string; intoObjectiveId: string };

export type EditsResult = { after: CourseStructure; done: string[] } | { refused: { index: number; reason: string } };

/** An id's current item: merges followed (for a merge's target). */
function survivor<T extends { id: string; mergedInto?: string }>(byId: ReadonlyMap<string, T>, id: string): T | undefined {
  let x = byId.get(id);
  for (let n = 0; x?.mergedInto && n < 50; n++) x = byId.get(x.mergedInto);
  return x;
}

/** One change, or why it can't be made. */
function applyOne(s: CourseStructure, e: TopicEdit): { s: CourseStructure; done: string } | { reason: string } {
  const topics = new Map(s.topics.map((t) => [t.id, t]));
  const objectives = new Map(Object.entries(s.objectives));
  if ("topicId" in e) {
    const t = topics.get(e.topicId);
    if (!t) return { reason: "No such topic in this course; use a topic id from course_state." };
    if (t.mergedInto) return { reason: `"${t.name}" was merged into "${topics.get(t.mergedInto)?.name ?? "another topic"}"; use that one.` };
    switch (e.action) {
      case "confirm":
        if (t.review === "archived") return { reason: `"${t.name}" was rejected; restore it first.` };
        return { s: confirmTopic(t.uncertain ? resolveUncertainTopic(s, t.id, "separate") : s, t.id), done: `Confirmed the topic "${t.name}".` };
      case "reject":
        if (t.review === "archived") return { reason: `"${t.name}" is already rejected.` };
        return { s: rejectTopic(s, t.id), done: `Rejected the topic "${t.name}" and its objectives.` };
      case "restore":
        if (t.review !== "archived") return { reason: `"${t.name}" isn't rejected.` };
        return { s: restoreTopic(s, t.id), done: `Restored the topic "${t.name}" (unreviewed again).` };
      case "rename":
        if (t.review === "archived") return { reason: `"${t.name}" was rejected; restore it first.` };
        return { s: renameTopic(s, t.id, e.name), done: `Renamed "${t.name}" to "${e.name}".` };
      case "merge": {
        const into = survivor(topics, e.intoTopicId);
        if (!into) return { reason: "intoTopicId isn't a topic in this course." };
        if (into.id === t.id) return { reason: "A topic can't be merged into itself." };
        if (into.review === "archived") return { reason: `"${into.name}" was rejected; merge into a live topic.` };
        if (t.review === "archived") return { reason: `"${t.name}" was rejected; restore it first.` };
        return { s: mergeTopics(s, t.id, into.id), done: `Merged the topic "${t.name}" into "${into.name}" (can't be undone).` };
      }
    }
  }
  const o = objectives.get(e.objectiveId);
  if (!o) return { reason: "No such objective in this course; use an objective id from course_state." };
  if (o.mergedInto && e.action !== "restore") return { reason: `"${o.name}" was merged into "${objectives.get(o.mergedInto)?.name ?? "another objective"}"; use that one.` };
  const topic = survivor(topics, o.topicId);
  const fromChat = o.addedBy === "connector" && o.review === "proposed";
  switch (e.action) {
    case "confirm":
      if (o.review === "archived") return { reason: `"${o.name}" was rejected; restore it first.` };
      if (topic?.review === "archived") return { reason: `Its topic "${topic.name}" was rejected; restore the topic first.` };
      return { s: fromChat ? keepChatSpot(s, o.id) : confirmObjective(s, o.id), done: `Confirmed "${o.name}".` };
    case "reject":
      if (o.review === "archived") return { reason: `"${o.name}" is already rejected.` };
      return { s: fromChat ? deleteChatSpot(s, o.id) : rejectObjective(s, o.id), done: `Rejected "${o.name}".` };
    case "restore":
      if (o.review !== "archived") return { reason: `"${o.name}" isn't rejected or merged.` };
      if (topic?.review === "archived") return { reason: `Its topic "${topic.name}" was rejected; restore the topic first.` };
      return { s: restoreObjective(s, o.id), done: `Restored "${o.name}".` };
    case "merge": {
      const into = survivor(objectives, e.intoObjectiveId);
      if (!into) return { reason: "intoObjectiveId isn't an objective in this course." };
      if (into.id === o.id) return { reason: "An objective can't be merged into itself." };
      if (into.review === "archived") return { reason: `"${into.name}" was rejected; merge into a live objective.` };
      if (o.review === "archived") return { reason: `"${o.name}" was rejected; restore it first.` };
      return { s: mergeObjectives(s, o.id, into.id), done: `Merged "${o.name}" into "${into.name}" (its answers count for it now).` };
    }
  }
}

/** Apply every change in order; the first that can't be made refuses the whole list (nothing changes). */
export function applyTopicEdits(before: CourseStructure, edits: readonly TopicEdit[]): EditsResult {
  let s = before;
  const done: string[] = [];
  for (const [index, e] of edits.entries()) {
    let r: ReturnType<typeof applyOne>;
    try {
      r = applyOne(s, e);
    } catch (err) {
      // An operation's own guard (a merge cycle, say): its message is already plain.
      r = { reason: err instanceof Error ? err.message : String(err) };
    }
    if ("reason" in r) return { refused: { index, reason: r.reason } };
    s = r.s;
    done.push(r.done);
  }
  return { after: s, done };
}
