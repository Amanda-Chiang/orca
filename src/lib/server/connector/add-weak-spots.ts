/**
 * The connector's `add_weak_spots` tool (v0.7; plan docs/superpowers/plans/2026-12-11-connector-weak-spots-and-settings.md):
 * weak spots the chat found that the course has no objective for. Each becomes an objective (under an
 * existing topic, or a new one made with it), proposed and marked `added_by = 'connector'` so the
 * student sees it in Review ("From your AI chats") and keeps or deletes it; then it's flagged like
 * flag_check flags, so it's in rotation at once. No confirmation from the student first (owner,
 * 2026-12-11): the review is where they say no.
 */
import { randomUUID } from "node:crypto";
import type { AddWeakSpotsResult, FlagCheckResult } from "@/lib/connector/mcp";
import type { FlagStrength } from "@/lib/mastery/types";
import { planWeakSpots, type WeakSpotInput } from "@/lib/course/weak-spots";
import { LIMITS } from "@/lib/limits";
import { supabaseJobStore } from "@/lib/server/job-store";
import { logEvent } from "@/lib/server/log";
import { structureRows } from "@/lib/supabase/app-rows";
import type { OrcaSupabase } from "@/lib/supabase/server";

type Flag = (courseId: string, objectiveIds: string[], said: string, strength: FlagStrength) => Promise<FlagCheckResult | { error: string }>;

export async function addWeakSpots(db: OrcaSupabase, ownerId: string, courseId: string, spots: Array<WeakSpotInput & { said: string }>, strength: FlagStrength, flag: Flag, now: Date): Promise<AddWeakSpotsResult | { error: string }> {
  const store = supabaseJobStore(db, ownerId);
  const loaded = await store.course(courseId);
  if (!loaded) return { error: "No such course." };
  const before = loaded.structure;
  const { after, outcomes } = planWeakSpots(before, spots, randomUUID);
  const created = outcomes.filter((o) => o.status === "created").length;
  const logged = { source: "connector", provider: "connector", userId: ownerId, courseId } as const;

  if (created > 0) {
    // A bound on what one chat can add to a course in a day: each is a row the student has to review.
    const since = new Date(now.getTime() - 86_400_000).toISOString();
    const { count, error } = await db.from("objectives").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("course_id", courseId).eq("added_by", "connector").gte("created_at", since);
    if (error) throw new Error(`Couldn't count the weak spots: ${error.message}`);
    if ((count ?? 0) + created > LIMITS.weakSpotsPerDay) {
      logEvent("warn", "connector.weak-spots", { ...logged, reason: "daily-cap", data: { created, today: count ?? 0 } });
      return { error: `Orca takes at most ${LIMITS.weakSpotsPerDay} new weak spots a day for one course from the chat (${count ?? 0} so far). Flag existing objectives with flag_check instead, or add the rest tomorrow.` };
    }
    await store.save(courseId, structureRows(before, { ...before, topics: after.topics, objectives: after.objectives }));
  }

  // Flag each spot that has an objective now, with what the student said about it: one flag call per
  // distinct remark (each call may start a question top-up), each objective once.
  const bySaid = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const [i, o] of outcomes.entries()) {
    if (o.status === "refused" || seen.has(o.objectiveId)) continue;
    seen.add(o.objectiveId);
    bySaid.set(spots[i].said, [...(bySaid.get(spots[i].said) ?? []), o.objectiveId]);
  }
  const flaggedAs = new Map<string, string>();
  const errors: string[] = [];
  const flagNotes: string[] = [];
  const newTopics = outcomes.filter((o) => o.status === "created" && o.newTopic).length;
  const counts = { created, newTopics, existing: outcomes.filter((o) => o.status === "existing").length, refused: outcomes.filter((o) => o.status === "refused").length };
  try {
    for (const [said, ids] of bySaid) {
      const r = await flag(courseId, ids, said, strength);
      if ("error" in r) errors.push(r.error);
      else {
        for (const f of r.flagged) flaggedAs.set(f.objectiveId, f.status);
        if (r.note && !flagNotes.includes(r.note)) flagNotes.push(r.note);
      }
    }
  } catch (e) {
    // Saved but not flagged: a retry finds them as existing and flags them.
    logEvent("error", "connector.weak-spots", { ...logged, reason: "flag-threw", error: e, data: { ...counts, flagErrors: errors.length + 1 } });
    throw e;
  }
  if (errors.length) logEvent("warn", "connector.weak-spots", { ...logged, reason: "flag-failed", data: { ...counts, flagErrors: errors.length } });
  else logEvent("info", "connector.weak-spots", { ...logged, data: counts });
  const note = [
    created ? `Added ${created} weak spot(s)${newTopics ? ` (${newTopics} with a new topic)` : ""}; they're in the student's Review on Orca to keep or delete. Tell the student in one line what you added. No material in Orca teaches the new ones, so Orca writes no questions for them: write about 2 each with add_questions (no anchor needed).` : "",
    outcomes.some((o) => o.status === "existing") ? "Some already existed as objectives: they were flagged, not added again." : "",
    ...flagNotes,
    errors.length ? `Not every flag was recorded: ${errors[0]}` : "",
  ].filter(Boolean).join(" ");
  return {
    spots: outcomes.map((o) => (o.status !== "refused" && flaggedAs.has(o.objectiveId) ? { ...o, flaggedAs: flaggedAs.get(o.objectiveId) } : o)),
    note: note || "Nothing was added.",
  };
}
