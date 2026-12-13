import { stagedPipeline, pipelineRpc } from "@/lib/server/staged/db";
import { singleton } from "@/lib/server/staged/admission";
import { scheduleStages } from "@/lib/server/staged/schedule";
/**
 * Starting jobs from routes (Phase 4 plan, decision 8). The decisions (what runs, what's already
 * built, dead runs, a failed hand-off) are in `src/lib/jobs/start.ts`; this wires in the server's
 * model and where the job runs:
 *
 * - `ORCA_JOBS=inline` (local dev, tests, CI; allowed in production only on a host that keeps the
 *   function alive until `after()` settles, as Vercel does): the job runs in this server process
 *   after the response is sent (`after()`), so the browser follows it like any other. A job the
 *   finishing job starts (`resumeNext`) is awaited by it, so it is inside the same `after()`.
 * - `ORCA_JOBS=trigger` (production): the job is sent to Trigger.dev (`src/trigger/jobs.ts`); its
 *   Trigger.dev run id is kept on the row.
 *
 * Either way the browser follows `pipeline_runs` through Realtime. Unset, ORCA_JOBS is inline in
 * development and an error in production, so a deploy can't silently run long jobs inside requests.
 * The mode is checked before any run row is written, so a bad setting leaves nothing queued.
 */
import { after } from "next/server";
import { configure, runs, tasks } from "@trigger.dev/sdk";
import type { deepReviewTask, processMaterialTask, topUpTask } from "@/trigger/jobs";
import * as core from "@/lib/jobs/start";
import type { Dispatch, Generation, StartDeps, TopUpStart } from "@/lib/jobs/start";
import type { OrcaSupabase } from "@/lib/supabase/server";
import { serverModel } from "@/lib/server/model";
import { checkBudget } from "@/lib/server/usage";
import { runDeepReviewJob, runMaterialJob, runTopUpJob } from "./run";

export type { DeepReviewStart, Generation, TopUpStart } from "@/lib/jobs/start";

export type JobsMode = "inline" | "trigger";

export function jobsMode(): JobsMode {
  const mode = process.env.ORCA_JOBS;
  if (mode === "inline" || mode === "trigger") return mode;
  if (!mode && process.env.NODE_ENV !== "production") return "inline";
  throw new Error(`ORCA_JOBS must be "inline" or "trigger" (it is ${mode ? `"${mode}"` : "unset"}); see .env.example.`);
}

/**
 * On Vercel the SDK reads VERCEL_GIT_COMMIT_REF (the deployed branch, "backend-implementation")
 * and sends it as a preview branch with every request; Trigger.dev then looks for a branch
 * environment of that name and refuses ("No matching branch env", 2026-11-05). Orca's jobs only
 * ever run in the key's own environment (prod), so no branch is sent. Empty means none to the SDK.
 */
let triggerConfigured = false;
function configureTrigger() {
  if (triggerConfigured) return;
  configure({ previewBranch: "" });
  triggerConfigured = true;
}

function deps(db: OrcaSupabase, run: "after-response" | "now" = "after-response"): StartDeps {
  const mode = jobsMode();
  if (mode === "trigger") configureTrigger();
  return {
    db,
    protocol: stagedPipeline() ? 2 : 1,
    model: serverModel(),
    budget: (ownerId, pages) => checkBudget(db, ownerId, pages),
    async dispatch(d: Dispatch) {
      if (mode === "inline") {
        const work = () => (d.kind === "material" ? runMaterialJob(d.job) : d.kind === "top-up" ? runTopUpJob(d.job) : runDeepReviewJob(d.job)).then(() => undefined);
        // From a route: after its response. From a finishing job (already after a response): right
        // away, and awaited, so the enclosing after() covers the chained job too.
        if (run === "after-response") after(work);
        else await work();
        return;
      }
      const handle =
        d.kind === "material"
          ? await tasks.trigger<typeof processMaterialTask>("process-material", d.job)
          : d.kind === "top-up"
            ? await tasks.trigger<typeof topUpTask>("top-up", d.job)
            : await tasks.trigger<typeof deepReviewTask>("deep-review", d.job);
      const { error } = await db.from("pipeline_runs").update({ job_id: handle.id }).eq("owner_id", d.job.ownerId).eq("id", d.job.runId);
      if (error) throw new Error(error.message);
    },
  };
}

/** See `startUploadJob` in src/lib/jobs/start.ts. */
export async function startUploadJob(db: OrcaSupabase, ownerId: string, materialId: string, admissionId?: string): Promise<Generation> {
  if (!stagedPipeline()) return core.startUploadJob(deps(db), ownerId, materialId);
  // An admission handed in is attached to a run below, or failed here: never left ingesting until it expires.
  const release = async (error: string) => { if (admissionId) await pipelineRpc(db, "ingestion", { ownerId, itemId: admissionId, action: "fail", error }); };
  const model = serverModel();
  if (!model) { await release("No AI is connected, so nothing was generated from this material."); return { state: "no-model" }; }
  const { data: material, error } = await db.from("materials").select("id,course_id,filename").eq("owner_id", ownerId).eq("id", materialId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!material) { await release("The material wasn't found."); return { state: "no-text" }; }
  const { data: prior } = await db.from("pipeline_runs").select("id,status,protocol_version").eq("owner_id", ownerId).eq("material_id", materialId).order("at", { ascending: false }).limit(1).maybeSingle();
  if (prior?.protocol_version === 2 && prior.status === "failed") {
    await pipelineRpc(db, "control_run", { ownerId, runId: prior.id, action: "retry" });
    if (!admissionId) {
      await scheduleStages(db, ownerId);
      return { state: "queued", runId: prior.id };
    }
    // With an admission, attach it below: the requeued run is live again, so the item becomes its alias.
  }
  if (prior && !admissionId) {
    if (prior.status === "done") return { state: "built", runId: prior.id };
    if (prior.protocol_version === 2) {
      if (prior.status === "paused") await pipelineRpc(db, "control_run", { ownerId, runId: prior.id, action: "resume" });
      await scheduleStages(db, ownerId);
      return { state: prior.status === "running" ? "running" : prior.status === "waiting" ? "waiting" : "queued", runId: prior.id };
    }
  }
  let itemId = admissionId;
  if (!itemId) {
    const { data: item } = await db.from("pipeline_items").select("id").eq("owner_id", ownerId).eq("material_id", materialId).eq("state", "ingesting").limit(1).maybeSingle();
    itemId = item?.id;
  }
  if (!itemId) { itemId = crypto.randomUUID(); await singleton(db, ownerId, material.course_id, itemId, material.filename); await pipelineRpc(db, "charge_item", { ownerId, itemId }); }
  const attached = await attach(db, { ownerId, itemId, materialId, model });
  await scheduleStages(db, ownerId);
  return { state: prior?.status === "done" ? "built" : "queued", runId: attached.runId };
}

/** `pipeline_attach`, tried again while a duplicate's canonical upload is still being attached (40001, a moment's race). */
async function attach(db: OrcaSupabase, input: { ownerId: string; itemId: string; materialId: string; model: string }): Promise<{ runId: string }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await pipelineRpc<{ runId: string }>(db, "attach", input);
    } catch (e) {
      if (attempt >= ATTACH_TRIES || (e as { code?: string }).code !== "40001") throw e;
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
}
const ATTACH_TRIES = 4;

/** See `startTopUpJob` in src/lib/jobs/start.ts. */
export function startTopUpJob(db: OrcaSupabase, ownerId: string, req: { courseId: string; sessionId: string; objectiveIds: string[] }): Promise<TopUpStart> {
  return core.startTopUpJob(deps(db), ownerId, req);
}

/** See `startFlagTopUpJob` in src/lib/jobs/start.ts. */
export function startFlagTopUpJob(db: OrcaSupabase, ownerId: string, req: { courseId: string; objectiveIds: string[] }): Promise<TopUpStart> {
  return core.startFlagTopUpJob(deps(db), ownerId, req);
}

/** See `queueFlagTopUp` in src/lib/jobs/start.ts: from a finishing job, whose `resumeNext` dispatches it. */
export function queueFlagTopUp(db: OrcaSupabase, ownerId: string, req: { courseId: string; objectiveIds: string[] }): Promise<TopUpStart> {
  return core.queueFlagTopUp(deps(db, "now"), ownerId, req);
}

/** See `startDeepReviewJob` in src/lib/jobs/start.ts. */
export function startDeepReviewJob(db: OrcaSupabase, ownerId: string, req: { courseId: string; minutes: number; objectiveIds: string[] }): Promise<import("@/lib/jobs/start").DeepReviewStart> {
  return core.startDeepReviewJob(deps(db), ownerId, req);
}

/**
 * Start the student's next queued or resumable waiting job (see `resumeNext`). Called by a job
 * that just finished (`src/lib/server/jobs/run.ts`), so the next one runs at once, not after a
 * response that already went out.
 */
export async function resumeNext(db: OrcaSupabase, ownerId: string): Promise<Dispatch | null> {
  if (stagedPipeline()) await scheduleStages(db, ownerId, "now");
  return core.resumeNext(deps(db, "now"), ownerId);
}

/**
 * Check the student's runs from a route (POST /api/runs/check): a run past its job's limit
 * (`DEAD_RUN_MS`, judged by the server's clock) is marked failed, and their next queued or resumable
 * job starts after the response.
 */
export async function checkRuns(db: OrcaSupabase, ownerId: string, log: Pick<core.StartDeps, "logSource" | "onDead"> = {}): Promise<Dispatch | null> {
  if (stagedPipeline()) await scheduleStages(db, ownerId);
  return core.resumeNext({ ...deps(db, "after-response"), ...log }, ownerId);
}

/**
 * Pause the student's queued uploads, or resume paused ones and start the next job after the
 * response if nothing of theirs is running (POST /api/runs/pause). Returns how many runs changed.
 */
export async function pauseRuns(db: OrcaSupabase, ownerId: string, target: core.PauseTarget, paused: boolean): Promise<number> {
  if (stagedPipeline()) {
    let query = db.from("pipeline_runs").select("id").eq("owner_id", ownerId).eq("protocol_version", 2).eq("kind", "upload").in("status", ["queued", "running", "waiting", "paused"]);
    query = "runId" in target ? query.eq("id", target.runId) : query.eq("course_id", target.courseId);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    for (const run of data ?? []) await pipelineRpc(db, "control_run", { ownerId, runId: run.id, action: paused ? "pause" : "resume" });
    await scheduleStages(db, ownerId);
    return data?.length ?? 0;
  }
  const changed = await core.pauseUploadRuns(deps(db, "after-response"), ownerId, target, paused);
  if (!paused && changed > 0) await core.resumeNext(deps(db, "after-response"), ownerId);
  return changed;
}

/** Stop an upload's run now (POST /api/runs/stop) and start the student's next job after the response. */
export async function stopRun(db: OrcaSupabase, ownerId: string, runId: string): Promise<boolean> {
  if (stagedPipeline()) {
    const { data } = await db.from("pipeline_runs").select("protocol_version").eq("owner_id", ownerId).eq("id", runId).maybeSingle();
    if (data?.protocol_version === 2) {
      await pipelineRpc(db, "control_run", { ownerId, runId, action: "stop" });
      await scheduleStages(db, ownerId);
      return true;
    }
  }
  const stopped = await core.stopRun(deps(db, "after-response"), ownerId, runId);
  if (stopped) {
    await cancelJobs(db, ownerId, [runId]);
    await core.resumeNext(deps(db, "after-response"), ownerId);
  }
  return stopped;
}

export const COURSE_DELETED_ERROR = "Stopped: the course was deleted.";

/**
 * Stop every unfinished job of a course the student deleted (uploads, top-ups, dives; queued,
 * waiting, paused or running): failed with `COURSE_DELETED_ERROR`, their Trigger.dev runs
 * cancelled, and the student's next job (in another course) started. Returns how many stopped.
 */
export async function stopCourseRuns(db: OrcaSupabase, ownerId: string, courseId: string): Promise<number> {
  const { data, error } = await db
    .from("pipeline_runs")
    .update({ status: "failed", error: COURSE_DELETED_ERROR, progress: null })
    .eq("owner_id", ownerId)
    .eq("course_id", courseId)
    .in("status", ["queued", "waiting", "running", "paused"])
    .select("id");
  if (error) throw new Error(`Couldn't stop the course's jobs: ${error.message}`);
  if (data.length) {
    await cancelJobs(db, ownerId, data.map((r) => r.id));
    await core.resumeNext(deps(db, "after-response"), ownerId);
  }
  return data.length;
}

/**
 * Cancel the Trigger.dev runs behind these pipeline runs (their stored `job_id`), after they were
 * stopped or their material removed: until 2026-11-08 the task kept calling the model for up to 30
 * minutes until its final save was refused. Inline mode has nothing to cancel. A run Trigger no
 * longer knows (finished, never claimed) is ignored; `cancel` is injectable for the test.
 */
export async function cancelJobs(db: OrcaSupabase, ownerId: string, runIds: readonly string[], cancel: (jobId: string) => Promise<unknown> = (id) => runs.cancel(id)): Promise<number> {
  if (!runIds.length || jobsMode() !== "trigger") return 0;
  configureTrigger();
  const { data, error } = await db.from("pipeline_runs").select("id, job_id").eq("owner_id", ownerId).in("id", [...runIds]);
  if (error) throw new Error(`Couldn't read the runs' jobs: ${error.message}`);
  let cancelled = 0;
  for (const r of data) {
    if (!r.job_id) continue;
    try {
      await cancel(r.job_id);
      cancelled++;
    } catch {
      // Already finished or unknown to Trigger: nothing to cancel.
    }
  }
  return cancelled;
}

/**
 * Mark a run failed from a task's failure hook: the process was killed at its time limit or threw
 * outside the job's own handling, so the job's final save never happened (2026-11-08). A run that
 * already finished is left alone.
 */
export async function failRunFromTask(db: OrcaSupabase, ownerId: string, runId: string, message: string): Promise<void> {
  const { error } = await db.from("pipeline_runs").update({ status: "failed", error: `Orca's job stopped: ${message}`.slice(0, 500), progress: null }).eq("owner_id", ownerId).eq("id", runId).in("status", ["queued", "running"]);
  if (error) throw new Error(`Couldn't mark the run failed: ${error.message}`);
}

/** Every student with a live run (queued, waiting or running: a running one may have died), for the scheduled sweeps. */
export async function ownersWithPendingRuns(db: OrcaSupabase): Promise<string[]> {
  const { data, error } = await db.from("pipeline_runs").select("owner_id").in("status", ["queued", "waiting", "running"]);
  if (error) throw new Error(`Couldn't read the pending runs: ${error.message}`);
  const owners = data.map((r) => r.owner_id);
  if (stagedPipeline()) {
    const { data: pending, error: pendingError } = await db.from("pipeline_items").select("owner_id").eq("state", "ingesting").lt("expires_at", new Date().toISOString());
    if (pendingError) throw new Error(pendingError.message);
    owners.push(...(pending ?? []).map((i) => i.owner_id));
  }
  return [...new Set(owners)];
}
