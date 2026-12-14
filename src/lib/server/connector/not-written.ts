/**
 * Why Orca's last top-up wrote nothing for an objective, so the chat hears it instead of asking Orca to
 * write again and again (2026-12-13). A top-up skips an objective it has nothing to write from (no material
 * it may read, or no place in a long one); the skip is recorded on the run's `dropped` with the objective's
 * id. The newest finished top-up that took an objective decides: a skip there is still true; questions
 * written there clear it. A model failure ("couldn't write questions") is passing, never kept.
 */
import { SKIPPED_PREFIX } from "@/lib/pipeline/topup";
import type { PipelineRun } from "@/lib/data";
import type { OrcaSupabase } from "@/lib/supabase/server";

/** Top-ups older than this no longer speak for an objective. */
const LOOKBACK_DAYS = 7;
const PASSING = "couldn't write questions";

export async function notWritten(db: OrcaSupabase, ownerId: string, courseId: string, objectiveIds: readonly string[], now: Date): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!objectiveIds.length) return out;
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString();
  const { data, error } = await db
    .from("pipeline_runs")
    .select("objective_ids, dropped")
    .eq("owner_id", ownerId)
    .eq("course_id", courseId)
    .eq("kind", "top-up")
    .eq("status", "done")
    .gte("at", since)
    .overlaps("objective_ids", [...objectiveIds])
    .order("at", { ascending: false })
    .limit(20);
  if (error) throw new Error(`Couldn't read the course's question writing: ${error.message}`);
  const decided = new Set<string>();
  for (const run of data ?? []) {
    const dropped = (run.dropped as PipelineRun["dropped"] | null) ?? [];
    for (const id of run.objective_ids ?? []) {
      if (decided.has(id) || !objectiveIds.includes(id)) continue;
      decided.add(id);
      const skip = dropped.find((d) => d.objectiveId === id && d.reason.startsWith(SKIPPED_PREFIX));
      const reason = skip?.reason.slice(SKIPPED_PREFIX.length);
      if (reason && !reason.startsWith(PASSING)) out.set(id, reason);
    }
  }
  return out;
}
