import { z } from "zod";
import { stableUuid } from "@/lib/mastery/ids";
import { recordEvent, type Recorded, type SnapshotStore } from "@/lib/mastery/snapshots";
import type { ConfusionEvent } from "@/lib/mastery/types";
import { RULES_VERSION } from "@/lib/mastery/objective-state";
import { courseView, eventFromRow, eventToRow, snapshotFromRow, type EvidenceRow, type SnapshotRow } from "@/lib/supabase/rows";
import type { Json } from "@/lib/supabase/database.types";
import type { OrcaSupabase } from "@/lib/supabase/server";
import { supabaseSnapshotStore } from "./snapshot-store";

export const SlideFlagsBody = z.object({
  submissionId: z.uuid(), courseId: z.uuid(), materialId: z.uuid(),
  items: z.array(z.object({ objectiveId: z.uuid(), page: z.number().int().positive() })).min(1).max(1000),
}).refine((b) => new Set(b.items.map((i) => i.objectiveId)).size === b.items.length, "Send each objective once.");
export type SlideFlagsInput = z.infer<typeof SlideFlagsBody>;
export type SlideFlagRecord = Recorded & { event: ConfusionEvent };
export interface SlideFlagsReply { records: SlideFlagRecord[]; replayed: boolean; topUpRunId?: string | null }

export class SlideFlagsError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

interface Context {
  revision: number;
  structure: Parameters<typeof courseView>[0];
  snapshots: SnapshotRow[];
  existing: EvidenceRow[];
  pages: number[];
}

/** One shared read, an in-memory fold using the existing mastery rules, then one atomic commit.
 * Stable event IDs make retrying a lost response safe without a separate submission table.
 */
export async function saveSlideFlags(db: OrcaSupabase, ownerId: string, input: SlideFlagsInput): Promise<SlideFlagsReply> {
  const { courseId, materialId } = input;
  const items = [...input.items].sort((a, b) => a.objectiveId.localeCompare(b.objectiveId));
  const ids = items.map((i) => stableUuid("slide-batch", ownerId, input.submissionId, i.objectiveId));
  for (let attempt = 0; attempt < 3; attempt++) {
    const read = await db.rpc("slide_flags_context", { owner: ownerId, course: courseId, material: materialId, event_ids: ids });
    if (read.error) throw new Error(`Couldn't load the weak spots: ${read.error.message}`);
    if (!read.data) throw new SlideFlagsError(404, "No such course or readable upload.");
    const context = read.data as unknown as Context;
    // Check saved IDs before current eligibility: a successful submission remains retryable after
    // an objective is merged or archived. A partial/mismatched replay must never create more flags.
    if (context.existing.length) {
      const existing = new Map(context.existing.map((e) => [e.id, e]));
      if (existing.size !== ids.length || items.some((item, i) => {
        const e = existing.get(ids[i]);
        return !e || e.kind !== "confusion" || e.flag_source !== "slide" || e.course_id !== courseId || e.material_id !== materialId || e.objective_id !== item.objectiveId || e.page !== item.page;
      })) throw new SlideFlagsError(409, "This submission was already used for a different selection. Close and reopen the dialog.");
      return { records: context.existing.map((row) => ({ event: eventFromRow(row) as ConfusionEvent, objectiveId: null, accumulator: null, version: null, rebuilt: false, retried: false })), replayed: true };
    }
    const view = courseView(context.structure);
    const objectives = new Map(context.structure.objectives.map((o) => [o.id, o]));
    const pages = new Set(context.pages);
    const snapshots = new Map(context.snapshots.map((s) => [s.objective_id, snapshotFromRow(s)]));
    const source = supabaseSnapshotStore(db, ownerId, courseId);
    let history: ReturnType<SnapshotStore["log"]> | undefined;
    const writes: Array<{ event: ReturnType<typeof eventToRow>; objective: string; accumulator: Json; rules_version: number; expected_version: number }> = [];
    const store: SnapshotStore = {
      view: async () => view,
      snapshot: async (id) => snapshots.get(id) ?? null,
      snapshots: async () => [...snapshots.values()],
      log: () => history ??= source.log(),
      async record(event, write) {
        if (!write) throw new SlideFlagsError(409, "These topics changed. Reload the page and select your weak spots again.");
        writes.push({ event: eventToRow(event), objective: write.objectiveId, accumulator: write.accumulator as unknown as Json, rules_version: RULES_VERSION, expected_version: write.expectedVersion });
        snapshots.set(write.objectiveId, { objectiveId: write.objectiveId, accumulator: write.accumulator, version: write.expectedVersion + 1, rulesVersion: RULES_VERSION, stale: false });
        // A merged target can receive two events in the same millisecond. A rebuild for the second
        // must include the first buffered event even though neither is in the database yet.
        return true;
      },
      save: async () => { throw new Error("A slide batch only records events"); },
    };
    const records: SlideFlagRecord[] = [];
    const at = new Date().toISOString();
    const buffered: ConfusionEvent[] = [];
    const log = store.log;
    store.log = async () => [...await log(), ...buffered];
    for (const [i, item] of items.entries()) {
      const objective = objectives.get(item.objectiveId);
      if (!objective || !pages.has(item.page)) throw new SlideFlagsError(400, "A selected objective or slide is not in this upload's course.");
      const event: ConfusionEvent = { kind: "confusion", id: ids[i], at, courseId, topicId: objective.topic_id, objectiveId: objective.id, materialId, note: null, flagSource: "slide", page: item.page };
      const result = await recordEvent(store, event);
      records.push({ ...result, event });
      buffered.push(event);
    }
    const committed = await db.rpc("commit_slide_flags", { owner: ownerId, course: courseId, material: materialId, revision: context.revision, structure: context.structure as unknown as Json, writes: writes as unknown as Json });
    if (!committed.error) return { records, replayed: false };
    // Any conflict rolls back the ENTIRE batch. Re-read and fold again, never overwrite a newer
    // answer or a structure edit. A concurrent retry is recognized by the next shared read.
    if (!["40001", "23505", "40P01"].includes(committed.error.code)) throw new Error(`Couldn't save the weak spots: ${committed.error.message}`);
  }
  throw new SlideFlagsError(409, "Your course was changing while these weak spots were saved. Try again.");
}
