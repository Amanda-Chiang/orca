import { stagedPipeline } from "@/lib/server/staged/db";
import { coordinatedStore } from "@/lib/server/staged/legacy-writing";
/**
 * Running a job, wherever it runs: inline inside a route (`ORCA_JOBS=inline`) or in a Trigger.dev
 * task (`src/trigger/`, `ORCA_JOBS=trigger`). Builds the service-role store scoped to the job's
 * student and Orca's step caller, then calls the job, then starts the student's next queued job if
 * there is one (one runs at a time, decision 10). The jobs check the budgets once at their start
 * (and go waiting), so the step caller doesn't guard each call here.
 */
import { deepReview, type JobOutcome, processMaterial, topUp } from "@/lib/jobs/jobs";
import type { DeepReviewJob, MaterialJob, TopUpJob } from "@/lib/jobs/start";
import { missingPageRefusals } from "@/lib/pipeline/run";
import { pdfRenderers } from "@/lib/server/figures";
import { supabaseJobStore } from "@/lib/server/job-store";
import { makeThumbnails } from "@/lib/server/thumbnails";
import { stepCaller } from "@/lib/server/model";
import { flushLogs, logEvent } from "@/lib/server/log";
import { ensureLogSink } from "@/lib/server/log-sink";
import { adminClient } from "@/lib/supabase/server";
import { queueFlagTopUp, resumeNext } from "./start";

export type { DeepReviewJob, MaterialJob, TopUpJob } from "@/lib/jobs/start";

type JobRef = { kind: "upload" | "top-up" | "deep-review"; ownerId: string; runId: string; courseId?: string; materialId?: string | null; trigger?: "session" | "flag" | "connector" };

/**
 * One row per finished job (2026-11-30): its milestone when done, an error when failed. The jobs carry
 * no course id or trigger: the course comes from the finished run, the trigger stays null (unknown).
 */
export function logJobOutcome(job: JobRef, outcome: JobOutcome): void {
  const base = { source: "job" as const, userId: job.ownerId, runId: job.runId, courseId: job.courseId ?? (outcome.status === "done" ? outcome.run.courseId : null), ids: job.materialId ? { materialId: job.materialId } : undefined };
  if (outcome.status === "failed") {
    // A plain object: an Error built here would carry the logger's stack, not the job's.
    const error = { name: "JobFailed", message: outcome.error };
    if (job.kind === "upload") logEvent("error", "upload.fail", { ...base, reason: "job-failed", error, data: { protocol: "legacy", phase: null, step: null, attempt: null } });
    else if (job.kind === "top-up") logEvent("error", "topup.fail", { ...base, reason: "job-failed", error, data: { trigger: job.trigger ?? null, step: null } });
    else logEvent("error", "dive.fail", { ...base, reason: "job-failed", error, data: { step: null } });
    return;
  }
  if (outcome.status !== "done") return;
  const run = outcome.run;
  if (job.kind === "upload") logEvent("info", "upload.finish", { ...base, data: { protocol: "legacy", pages: null, topics: run.topicsCreated.length, objectives: run.objectivesCreated.length, questions: run.questionsAdded, dropped: run.dropped.length, missingPages: missingPageRefusals(run.dropped), costUsd: null } });
  else if (job.kind === "top-up") logEvent("info", "topup.finish", { ...base, data: { trigger: job.trigger ?? null, objectives: run.objectivesCreated.length, questions: run.questionsAdded } });
  else logEvent("info", "dive.finish", { ...base, data: { questions: run.questionIds?.length ?? run.questionsAdded } });
}

async function guarded(job: JobRef, work: (store: ReturnType<typeof supabaseJobStore>, db: ReturnType<typeof adminClient>) => Promise<JobOutcome>): Promise<JobOutcome> {
  ensureLogSink();
  const { ownerId, runId } = job;
  const db = adminClient();
  const store = supabaseJobStore(db, ownerId);
  let outcome: JobOutcome;
  try {
    outcome = await work(store, db);
  } catch (e) {
    // Something outside the pipeline (the database) failed: the run still says so, never stays "running".
    const error = `Orca's job stopped: ${e instanceof Error ? e.message : String(e)}`;
    // Silent: the outcome below is logged as the failure, and a run left "running" is failed by the dead-run sweep.
    await store.fail(runId, error).catch(() => undefined);
    outcome = { status: "failed", error };
  }
  // Flags recorded while it ran, on objectives still without questions: one more top-up, queued here
  // and dispatched by the resumeNext below (handing it off too would start it twice).
  if (outcome.status === "done" && outcome.followUp?.length) {
    try {
      await queueFlagTopUp(db, ownerId, { courseId: outcome.run.courseId, objectiveIds: outcome.followUp });
    } catch (e) {
      logEvent("error", "job.step-fail", { source: "job", userId: ownerId, runId, reason: "follow-up-top-up", error: e, data: { job: job.kind, phase: null, step: null, attempt: null } });
    }
  }
  // This job is out of the way (done, failed or waiting): the student's next one may start.
  if (outcome.status !== "skipped") {
    try {
      await resumeNext(db, ownerId);
    } catch (e) {
      logEvent("error", "job.step-fail", { source: "job", userId: ownerId, runId, reason: "resume-next", error: e, data: { job: job.kind, phase: null, step: null, attempt: null } });
    }
  }
  logJobOutcome(job, outcome);
  await flushLogs();
  return outcome;
}

export function runMaterialJob(job: MaterialJob): Promise<JobOutcome> {
  return guarded({ kind: "upload", ownerId: job.ownerId, runId: job.runId, materialId: job.materialId }, async (store, db) => {
    const call = stepCaller({ ownerId: job.ownerId, kind: "upload", runId: job.runId }, { guard: "none" });
    if (!call) throw new Error("the server has no model key");
    // One open copy of the file for both page reading and figures.
    const pdfs = pdfRenderers(db, job.ownerId);
    try {
      return await processMaterial({ store, call, newId: () => crypto.randomUUID(), renderFigure: pdfs.renderFigure, renderPage: pdfs.renderPage }, job);
    } finally {
      await pdfs.close();
      // Slide previews after the pipeline, never beside it (2026-11-29: both at once doubled the memory a
      // large scan needs); they never fail it (makeThumbnails logs instead).
      await makeThumbnails(db, job.ownerId, job.materialId);
    }
  });
}

export function runTopUpJob(job: TopUpJob): Promise<JobOutcome> {
  return guarded({ kind: "top-up", ownerId: job.ownerId, runId: job.runId }, async (store) => {
    const coordinated = stagedPipeline() ? coordinatedStore(adminClient(), store, job.ownerId, job.runId, "top-up") : { store, dispose: () => {}, getToken: () => "" };
    const call = stepCaller({ ownerId: job.ownerId, kind: "top-up", runId: job.runId, writingToken: coordinated.getToken }, { guard: "none" });
    if (!call) throw new Error("the server has no model key");
    try { return await topUp({ ...coordinated, call, newId: () => crypto.randomUUID() }, job); } finally { coordinated.dispose(); }
  });
}

export function runDeepReviewJob(job: DeepReviewJob): Promise<JobOutcome> {
  return guarded({ kind: "deep-review", ownerId: job.ownerId, runId: job.runId }, async (store) => {
    const coordinated = stagedPipeline() ? coordinatedStore(adminClient(), store, job.ownerId, job.runId, "deep-review") : { store, dispose: () => {}, getToken: () => "" };
    const call = stepCaller({ ownerId: job.ownerId, kind: "deep-review", runId: job.runId, writingToken: coordinated.getToken }, { guard: "none" });
    if (!call) throw new Error("the server has no model key");
    try { return await deepReview({ ...coordinated, call, newId: () => crypto.randomUUID() }, job); } finally { coordinated.dispose(); }
  });
}
