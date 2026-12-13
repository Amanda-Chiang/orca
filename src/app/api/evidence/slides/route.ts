import { forStudent, reply } from "@/lib/server/student";
import { SlideFlagsBody, SlideFlagsError, saveSlideFlags } from "@/lib/server/slide-flags";
import { NewerRulesError } from "@/lib/mastery/snapshots";
import { topUpAfterFlagJob } from "@/lib/server/flag-top-up";

export const runtime = "nodejs";
export const maxDuration = 300;

/** One popup selection: all flags and mastery snapshots commit together. Model work follows. */
export async function POST(request: Request) {
  return forStudent(request, { event: "evidence.record", route: "/api/evidence/slides" }, async (student, db, log) => {
    const parsed = SlideFlagsBody.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      log.set({ reason: "invalid-slide-batch" });
      return reply(400, { error: "Send the upload and its selected weak spots." });
    }
    log.set({ courseId: parsed.data.courseId, materialId: parsed.data.materialId, count: parsed.data.items.length });
    try {
      const result = await saveSlideFlags(db, student.id, parsed.data);
      const objectives = [...new Set(result.records.map((r) => r.objectiveId ?? r.event.objectiveId))];
      // Enqueue once after commit; model writing runs in a worker/after-response. Returning its
      // ID lets the existing watcher follow it without another browser top-up request.
      const topUp = await topUpAfterFlagJob(db, student.id, parsed.data.courseId, objectives);
      return reply(result.replayed ? 200 : 201, { ...result, topUpRunId: topUp.runId ?? null });
    } catch (error) {
      if (error instanceof SlideFlagsError) {
        log.set({ reason: "slide-batch-refused" });
        return reply(error.status, { error: error.message });
      }
      if (error instanceof NewerRulesError) return reply(503, { error: "Orca is being updated. Try saving again in a moment." });
      // A failed transport may have lost a successful commit's reply. Never claim nothing was
      // saved: the same submission ID will safely discover/reuse that commit on retry.
      log.fail(error);
      return reply(503, { error: "Couldn't confirm the weak spots were saved. Try saving this selection again; it won't be recorded twice." });
    }
  });
}
