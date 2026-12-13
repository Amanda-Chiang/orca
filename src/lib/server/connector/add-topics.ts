/**
 * The connector's `add_topics` (owner, 2026-12-13): the student's Claude builds the course's topics and
 * their objectives from what it read in the chat, so Orca's model isn't called (the chat's tokens, not
 * Orca's). Planned by `planWeakSpots` (src/lib/course/weak-spots.ts), as add_weak_spots plans: every row
 * proposed, inferred (no material in Orca anchors it), `added_by = 'connector'`; an objective the course
 * already has is reused, one the student rejected is refused. Unlike add_weak_spots nothing is flagged
 * (a topic isn't a weak point) and no questions are written. The reply lists everything made, by name,
 * so Claude tells the student, who rejects what they don't want with edit_topics or edit_objectives.
 */
import { randomUUID } from "node:crypto";
import type { AddTopicsInput, AddTopicsResult } from "@/lib/connector/mcp";
import { pendingReview } from "@/lib/course/review";
import { planWeakSpots, type WeakSpotInput } from "@/lib/course/weak-spots";
import { supabaseJobStore } from "@/lib/server/job-store";
import { logEvent } from "@/lib/server/log";
import { isEmpty, structureRows } from "@/lib/supabase/app-rows";
import type { OrcaSupabase } from "@/lib/supabase/server";

export const ADD_TOPICS_NOTE =
  "Tell the student, as a short list, every topic and objective marked created (and any refused, with why). They're in Orca's " +
  "Review for the student to keep or delete; if the student wants any gone, reject it with edit_topics or edit_objectives.";

export async function addTopics(db: OrcaSupabase, ownerId: string, courseId: string, topics: AddTopicsInput[]): Promise<AddTopicsResult | { error: string }> {
  const logged = { source: "connector", provider: "connector", userId: ownerId, courseId } as const;
  const store = supabaseJobStore(db, ownerId);
  const loaded = await store.course(courseId);
  if (!loaded) {
    logEvent("warn", "connector.add-topics", { ...logged, reason: "no-course", data: {} });
    return { error: "No such course." };
  }
  const before = loaded.structure;
  // One spot per objective, in order; a new topic's later objectives find it by name, so it's made once.
  const spots: WeakSpotInput[] = topics.flatMap((t) => t.objectives.map((objective) => ({ objective, ...("topicId" in t ? { topicId: t.topicId } : { newTopic: t.newTopic }) })));
  const { after, outcomes } = planWeakSpots(before, spots, randomUUID);
  const rows = structureRows(before, { ...before, topics: after.topics, objectives: after.objectives });
  if (!isEmpty(rows)) await store.save(courseId, rows);

  const topicName = new Map(after.topics.map((t) => [t.id, t.name]));
  let i = 0;
  const result: AddTopicsResult["topics"] = topics.map((t) => {
    const outs = t.objectives.map((name) => ({ name, outcome: outcomes[i++] }));
    // The topic the objectives were filed under (an existing objective matched elsewhere stays in its own topic).
    const placed = outs.find((o) => o.outcome.status === "created")?.outcome;
    const topicId = placed?.status === "created" ? placed.topicId : "topicId" in t ? t.topicId : null;
    return {
      topicId,
      name: topicId ? (topicName.get(topicId) ?? null) : "newTopic" in t ? t.newTopic.name : null,
      created: outs.some((o) => o.outcome.status === "created" && o.outcome.newTopic),
      objectives: outs.map(({ name, outcome }) => (outcome.status === "refused" ? { name, status: "refused" as const, reason: outcome.reason } : { name, status: outcome.status, objectiveId: outcome.objectiveId })),
    };
  });
  const counts = {
    topics: result.filter((t) => t.created).length,
    created: outcomes.filter((o) => o.status === "created").length,
    existing: outcomes.filter((o) => o.status === "existing").length,
    refused: outcomes.filter((o) => o.status === "refused").length,
  };
  logEvent("info", "connector.add-topics", { ...logged, data: counts });
  return { topics: result, toReview: pendingReview(after.topics, after.objectives).count, note: counts.created || counts.refused ? ADD_TOPICS_NOTE : "Nothing new: every objective was already in the course." };
}
