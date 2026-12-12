/**
 * The connector's `edit_topics` and `edit_objectives` (v0.8): review and tidy a course's topics and
 * objectives from the chat, through the app's own operations (`applyTopicEdits`, src/lib/course/topic-edits.ts),
 * saved as a job saves (`save_structure`). All or nothing.
 */
import type { EditResult } from "@/lib/connector/mcp";
import { pendingReview } from "@/lib/course/review";
import { applyTopicEdits, type TopicEdit } from "@/lib/course/topic-edits";
import { supabaseJobStore } from "@/lib/server/job-store";
import { logEvent } from "@/lib/server/log";
import { isEmpty, structureRows } from "@/lib/supabase/app-rows";
import type { OrcaSupabase } from "@/lib/supabase/server";

export async function editStructure(db: OrcaSupabase, ownerId: string, courseId: string, kind: "topics" | "objectives", edits: TopicEdit[]): Promise<EditResult | { error: string }> {
  const logged = { source: "connector", provider: "connector", userId: ownerId, courseId } as const;
  const actions = edits.map((e) => e.action).join(",");
  const store = supabaseJobStore(db, ownerId);
  const loaded = await store.course(courseId);
  if (!loaded) {
    logEvent("warn", "connector.edit-structure", { ...logged, reason: "no-course", data: { kind, actions } });
    return { error: "No such course." };
  }
  const before = loaded.structure;
  const out = applyTopicEdits(before, edits);
  if ("refused" in out) {
    logEvent("warn", "connector.edit-structure", { ...logged, reason: out.refused.code, data: { kind, actions, index: out.refused.index } });
    return { error: `Nothing was changed: change ${out.refused.index + 1} can't be made. ${out.refused.reason}` };
  }
  const rows = structureRows(before, { ...before, ...out.after });
  // Confirming what's already confirmed changes no row: nothing to save.
  if (!isEmpty(rows)) await store.save(courseId, rows);
  logEvent("info", "connector.edit-structure", { ...logged, data: { kind, actions } });
  return { done: out.done, toReview: pendingReview(out.after.topics, out.after.objectives).count };
}
