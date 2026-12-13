import { stagedPipeline, pipelineRpc } from "@/lib/server/staged/db";
/**
 * Trigger.dev tasks (`ORCA_JOBS=trigger`, production). Each calls its job and nothing else: the
 * job's logic, its store scoping and its run record are the same as inline mode, which is what the
 * tests run. Not retried, so a failed model run isn't paid for twice; the run row says why it failed
 * and the student can upload again. Deployed in Task 10 (`npx trigger.dev deploy`).
 */
import { schedules, task } from "@trigger.dev/sdk";
import { JOB_MAX_SECONDS, type DeepReviewJob, type MaterialJob, type TopUpJob } from "@/lib/jobs/start";
import { runDeepReviewJob, runMaterialJob, runTopUpJob } from "@/lib/server/jobs/run";
import { failRunFromTask, ownersWithPendingRuns, resumeNext } from "@/lib/server/jobs/start";
import { adminClient } from "@/lib/supabase/server";
import { flushLogs, logEvent } from "@/lib/server/log";
import { ensureLogSink } from "@/lib/server/log-sink";

ensureLogSink();

/**
 * A task killed at its time limit, or one that threw past the job's own handling, never reaches the
 * job's final save: the run stayed "running" for 40 minutes and blocked the student's queue until
 * the dead-run sweep (2026-11-08). The failure hook marks it failed at once.
 */
const taskFailed = async (ownerId: string, runId: string | null, error: unknown, kind: "upload" | "top-up" | "deep-review" | "staged-upload") => {
  logEvent("error", "job.step-fail", { source: "job", userId: ownerId, runId, reason: "task-failed", error, data: { job: kind, phase: null, step: null, attempt: null } });
  await flushLogs();
};
const failed = async (job: { ownerId: string; runId: string }, error: unknown, kind: "upload" | "top-up" | "deep-review") => {
  await taskFailed(job.ownerId, job.runId, error, kind);
  // Silent: the line above already says the task failed, and a run left "running" is failed by the dead-run sweep.
  await failRunFromTask(adminClient(), job.ownerId, job.runId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
};

export const processMaterialTask = task({
  id: "process-material",
  retry: { maxAttempts: 1 },
  maxDuration: JOB_MAX_SECONDS.upload,
  run: (payload: MaterialJob) => runMaterialJob(payload),
  onFailure: ({ payload, error }) => failed(payload, error, "upload"),
});

export const topUpTask = task({
  id: "top-up",
  retry: { maxAttempts: 1 },
  maxDuration: JOB_MAX_SECONDS["top-up"],
  run: (payload: TopUpJob) => runTopUpJob(payload),
  onFailure: ({ payload, error }) => failed(payload, error, "top-up"),
});

export const deepReviewTask = task({
  id: "deep-review",
  retry: { maxAttempts: 1 },
  maxDuration: JOB_MAX_SECONDS["deep-review"],
  run: (payload: DeepReviewJob) => runDeepReviewJob(payload),
  onFailure: ({ payload, error }) => failed(payload, error, "deep-review"),
});

/**
 * Runs held by a daily budget (`waiting`) resume when the student's day changes, which no job of
 * theirs may be around to notice, and a queued run whose task was lost would otherwise wait for
 * ever: once an hour, try every student with a queued or waiting run (decision 10). Inline mode
 * has no schedule; there such a run resumes when the student next starts or finishes a job.
 */
export const resumeWaitingTask = schedules.task({
  id: "resume-waiting",
  cron: "11 * * * *",
  maxDuration: 300,
  run: async () => {
    const db = adminClient();
    const started: string[] = [];
    if (stagedPipeline()) await pipelineRpc(db, "cleanup", {});
    for (const ownerId of await ownersWithPendingRuns(db)) {
      const d = await resumeNext(db, ownerId);
      if (d) started.push(d.job.runId);
    }
    return { started };
  },
});

/** A single fenced phase; a completed phase schedules its successors without retaining its lane. */
export const stagedUploadTask = task({
  id: "staged-upload",
  retry: { maxAttempts: 1 },
  maxDuration: JOB_MAX_SECONDS.upload,
  run: async (payload: import("@/lib/jobs/staged/types").StageJob) => {
    const { runPipelineStage } = await import("@/lib/server/staged/run");
    const { scheduleStages } = await import("@/lib/server/staged/schedule");
    try {
      await runPipelineStage(payload);
      await scheduleStages(adminClient(), payload.ownerId, "now");
    } finally {
      await flushLogs();
    }
  },
  // A stage job carries no run id (only its task's), and the staged pipeline fails its own runs: log only.
  onFailure: ({ payload, error }) => taskFailed(payload.ownerId, null, error, "staged-upload"),
});
