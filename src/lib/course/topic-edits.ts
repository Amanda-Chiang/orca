/**
 * Changes to a course's topics and objectives asked for from the AI chat (the connector's
 * `edit_topics` and `edit_objectives`, v0.8): the review the app's Review tab and Objectives page do
 * (confirm, reject, restore, merge) and renaming a topic, through the same operations (`ops.ts`), so a
 * change from the chat is the change the app would make. Pure; applied in order, all or nothing.
 */
import type { Objective, Topic } from "../data.ts";
import type { CourseStructure } from "./ops.ts";
import { confirmObjective, confirmTopic, deleteChatSpot, keepChatSpot, mergeObjectives, mergeTopics, rejectObjective, rejectTopic, renameTopic, resolveUncertain, resolveUncertainTopic, restoreObjective, restoreTopic } from "./ops.ts";

export type TopicEdit =
  | { action: "confirm" | "reject" | "restore"; topicId: string }
  | { action: "confirm" | "reject" | "restore"; objectiveId: string }
  | { action: "rename"; topicId: string; name: string }
  | { action: "merge"; topicId: string; intoTopicId: string }
  | { action: "merge"; objectiveId: string; intoObjectiveId: string };

/** Why a change can't be made, as a stable code (for counting in logs) and in words (for the chat). */
export type EditRefusal = { code: "no-item" | "merged" | "archived" | "not-archived" | "self-merge" | "op-guard"; reason: string };

export type EditsResult = { after: CourseStructure; done: string[] } | { refused: { index: number } & EditRefusal };

/** An id's current item: merges followed (for a merge's target). */
function survivor<T extends { id: string; mergedInto?: string }>(byId: ReadonlyMap<string, T>, id: string): T | undefined {
  let x = byId.get(id);
  for (let n = 0; x?.mergedInto && n < 50; n++) x = byId.get(x.mergedInto);
  return x;
}

/** Archived: rejected by the student, or gone with the material that taught it. */
const archived = (x: Topic | Objective, what: string): EditRefusal => ({ code: "archived", reason: x.archivedWithMaterial ? `"${x.name}" went with the material that taught it; ${what}.` : `"${x.name}" was rejected; ${what}.` });

/**
 * After merging `loser` into `into`, a possible-duplicate question that named the loser names the
 * survivor now, and one that asked whether `into` is the loser is settled (it was: they're one).
 */
function retargetTopics(s: CourseStructure, loser: string, into: string): CourseStructure {
  let next = s;
  if (next.topics.find((t) => t.id === into)?.uncertain?.candidateId === loser) next = resolveUncertainTopic(next, into, "separate");
  return { ...next, topics: next.topics.map((t) => (t.uncertain?.candidateId === loser ? { ...t, uncertain: { ...t.uncertain, candidateId: into } } : t)) };
}
function retargetObjectives(s: CourseStructure, loser: string, into: string): CourseStructure {
  let next = s;
  if (next.objectives[into]?.uncertain?.candidateId === loser) next = resolveUncertain(next, into, "separate");
  const objectives = { ...next.objectives };
  for (const [id, o] of Object.entries(objectives)) if (o.uncertain?.candidateId === loser) objectives[id] = { ...o, uncertain: { ...o.uncertain, candidateId: into } };
  return { ...next, objectives };
}

/** One change, or why it can't be made. */
function applyOne(s: CourseStructure, e: TopicEdit): { s: CourseStructure; done: string } | EditRefusal {
  const topics = new Map(s.topics.map((t) => [t.id, t]));
  const objectives = new Map(Object.entries(s.objectives));
  if ("topicId" in e) {
    const t = topics.get(e.topicId);
    if (!t) return { code: "no-item", reason: "No such topic in this course; use a topic id from course_state." };
    if (t.mergedInto) return { code: "merged", reason: `"${t.name}" was merged into "${survivor(topics, t.id)?.name ?? "another topic"}"; use that one.` };
    switch (e.action) {
      case "confirm":
        if (t.review === "archived") return archived(t, "restore it first");
        return { s: confirmTopic(t.uncertain ? resolveUncertainTopic(s, t.id, "separate") : s, t.id), done: `Confirmed the topic "${t.name}".` };
      case "reject":
        if (t.review === "archived") return { code: "archived", reason: `"${t.name}" is already rejected.` };
        return { s: rejectTopic(s, t.id), done: `Rejected the topic "${t.name}" and its objectives.` };
      case "restore":
        if (t.review !== "archived") return { code: "not-archived", reason: `"${t.name}" isn't rejected.` };
        return { s: restoreTopic(s, t.id), done: `Restored the topic "${t.name}" (unreviewed again).` };
      case "rename":
        if (t.review === "archived") return archived(t, "restore it first");
        return { s: renameTopic(s, t.id, e.name), done: `Renamed "${t.name}" to "${e.name}".` };
      case "merge": {
        const into = survivor(topics, e.intoTopicId);
        if (!into) return { code: "no-item", reason: "intoTopicId isn't a topic in this course." };
        if (into.id === t.id) return { code: "self-merge", reason: e.intoTopicId === t.id ? "A topic can't be merged into itself." : `"${topics.get(e.intoTopicId)?.name}" was already merged into "${t.name}".` };
        if (into.review === "archived") return archived(into, "merge into a live topic");
        if (t.review === "archived") return archived(t, "restore it first");
        // The duplicate Review asks about, answered "Same": exactly Review's merge.
        const merged = t.uncertain?.candidateId === into.id ? resolveUncertainTopic(s, t.id, "same") : mergeTopics(s, t.id, into.id);
        return { s: retargetTopics(merged, t.id, into.id), done: `Merged the topic "${t.name}" into "${into.name}" (can't be undone).` };
      }
    }
  }
  const o = objectives.get(e.objectiveId);
  if (!o) return { code: "no-item", reason: "No such objective in this course; use an objective id from course_state." };
  if (o.mergedInto && e.action !== "restore") return { code: "merged", reason: `"${o.name}" was merged into "${survivor(objectives, o.id)?.name ?? "another objective"}"; use that one.` };
  const topic = survivor(topics, o.topicId);
  const fromChat = o.addedBy === "connector" && o.review === "proposed";
  switch (e.action) {
    case "confirm":
      if (o.review === "archived") return archived(o, "restore it first");
      if (topic?.review === "archived") return archived(topic, "restore the topic first");
      return { s: fromChat ? keepChatSpot(s, o.id) : confirmObjective(s, o.id), done: `Confirmed "${o.name}".` };
    case "reject":
      if (o.review === "archived") return { code: "archived", reason: `"${o.name}" is already rejected.` };
      return { s: fromChat ? deleteChatSpot(s, o.id) : rejectObjective(s, o.id), done: `Rejected "${o.name}".` };
    case "restore":
      if (o.review !== "archived") return { code: "not-archived", reason: `"${o.name}" isn't rejected or merged.` };
      if (topic?.review === "archived") return archived(topic, "restore the topic first");
      return { s: restoreObjective(s, o.id), done: `Restored "${o.name}".` };
    case "merge": {
      const into = survivor(objectives, e.intoObjectiveId);
      if (!into) return { code: "no-item", reason: "intoObjectiveId isn't an objective in this course." };
      if (into.id === o.id) return { code: "self-merge", reason: e.intoObjectiveId === o.id ? "An objective can't be merged into itself." : `"${objectives.get(e.intoObjectiveId)?.name}" was already merged into "${o.name}".` };
      if (into.review === "archived") return archived(into, "merge into a live objective");
      if (o.review === "archived") return archived(o, "restore it first");
      const merged = o.uncertain?.candidateId === into.id ? resolveUncertain(s, o.id, "same") : mergeObjectives(s, o.id, into.id);
      return { s: retargetObjectives(merged, o.id, into.id), done: `Merged "${o.name}" into "${into.name}" (its answers count for it now).` };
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
      // An operation's own guard (a merge cycle, say): its message is already plain. Returned, and logged by the caller.
      r = { code: "op-guard", reason: err instanceof Error ? err.message : String(err) };
    }
    if ("reason" in r) return { refused: { index, ...r } };
    s = r.s;
    done.push(r.done);
  }
  return { after: s, done };
}
