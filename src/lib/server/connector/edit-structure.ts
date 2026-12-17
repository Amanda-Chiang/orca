/**
 * The connector's `edit_topics` and `edit_objectives` (v0.8): review and tidy a course's topics and
 * objectives from the chat, through the app's own operations (`applyTopicEdits`, src/lib/course/topic-edits.ts),
 * saved as a job saves (`save_structure`). All or nothing.
 *
 * The student confirms every change first (owner, 2026-12-13): without `confirmToken` nothing is saved and
 * the reply is a preview of what would change with a token for exactly those changes
 * (src/lib/connector/confirm-token.ts); the same changes with that token apply.
 */
import { hkdfSync } from "node:crypto";
import { checkToken, confirmToken, structureState } from "@/lib/connector/confirm-token";
import type { EditResult } from "@/lib/connector/mcp";
import { pendingReview } from "@/lib/course/review";
import { applyTopicEdits, type TopicEdit } from "@/lib/course/topic-edits";
import { withFreshStructure } from "@/lib/jobs/jobs";
import { supabaseJobStore } from "@/lib/server/job-store";
import { logEvent } from "@/lib/server/log";
import { serverSupabaseEnv } from "@/lib/supabase/env";
import { isEmpty, structureRows } from "@/lib/supabase/app-rows";
import type { OrcaSupabase } from "@/lib/supabase/server";

/** The key the confirmation tokens are signed with, derived from the server's secret (as Canvas's is). */
function confirmKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", serverSupabaseEnv().secretKey, "orca", "connector-confirm", 32));
}

export const PREVIEW_NOTE =
  "Nothing has changed yet. Tell the student exactly these changes and ask whether to make them. Only after they say yes, " +
  "call again with the same changes and this confirmToken. If they change their mind, send the new changes without a token for a new preview.";

/** Saved against the course as read (see addTopics); a retry reads the course again, so a token from a preview of the course before the other write is refused, as the token says. */
export function editStructure(db: OrcaSupabase, ownerId: string, courseId: string, kind: "topics" | "objectives", edits: TopicEdit[], token?: string): Promise<EditResult | { error: string; code: string }> {
  return withFreshStructure(() => editStructureOnce(db, ownerId, courseId, kind, edits, token),
  (n) => logEvent("warn", "connector.structure-retry", { source: "connector", provider: "connector", userId: ownerId, courseId, reason: "structure-changed", data: { tool: kind === "topics" ? "edit_topics" : "edit_objectives", attempt: n } }));
}

async function editStructureOnce(db: OrcaSupabase, ownerId: string, courseId: string, kind: "topics" | "objectives", edits: TopicEdit[], token?: string): Promise<EditResult | { error: string; code: string }> {
  const logged = { source: "connector", provider: "connector", userId: ownerId, courseId } as const;
  const actions = edits.map((e) => e.action).join(",");
  const store = supabaseJobStore(db, ownerId);
  const loaded = await store.course(courseId);
  if (!loaded) {
    logEvent("warn", "connector.edit-structure", { ...logged, reason: "no-course", data: { kind, actions } });
    return { error: "No such course.", code: "no-course" };
  }
  const before = loaded.structure;
  const out = applyTopicEdits(before, edits);
  if ("refused" in out) {
    logEvent("warn", "connector.edit-structure", { ...logged, reason: out.refused.code, data: { kind, actions, index: out.refused.index } });
    return { error: `Nothing was changed: change ${out.refused.index + 1} can't be made. ${out.refused.reason}`, code: out.refused.code };
  }
  // The token holds only for the course as the preview saw it: changed since, the student is asked again.
  const subject = { ownerId, courseId, kind, edits, state: structureState(before) };
  if (token === undefined) {
    logEvent("info", "connector.edit-structure", { ...logged, data: { kind, actions, phase: "preview" } });
    return { preview: out.done, confirmToken: confirmToken(confirmKey(), subject), note: PREVIEW_NOTE };
  }
  const checked = checkToken(confirmKey(), subject, token);
  if (checked !== "ok") {
    logEvent("warn", "connector.edit-structure", { ...logged, reason: `token-${checked}`, data: { kind, actions } });
    return {
      error:
        checked === "expired"
          ? "Nothing was changed: that confirmToken has expired (a preview holds 30 minutes). Send the changes without a token for a new preview, and ask the student again."
          : "Nothing was changed: that confirmToken isn't for these changes, or the course's topics or objectives changed since the preview. Send the changes without a token for a new preview, and ask the student again.",
      code: `token-${checked}`,
    };
  }
  const rows = structureRows(before, { ...before, ...out.after });
  // Confirming what's already confirmed changes no row: nothing to save.
  if (!isEmpty(rows)) await store.save(courseId, rows, loaded.revision);
  logEvent("info", "connector.edit-structure", { ...logged, data: { kind, actions, phase: "apply" } });
  return { done: out.done, toReview: pendingReview(out.after.topics, out.after.objectives).count };
}
