import { checkRuns } from "@/lib/server/jobs/start";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";

/**
 * POST → check the signed-in student's runs. Called by a page following a run that has been going
 * longer than its job could take: the server marks such runs failed by its own clock ("Orca's job
 * stopped without finishing…"), never on the browser's say-so, and starts their next queued job.
 * 200 { started: runId | null }.
 */
export const runtime = "nodejs";
// With ORCA_JOBS=inline a queued job behind the dead one runs after the response, within this budget.
export const maxDuration = 300;

export async function POST(request: Request) {
  return forStudent(request, { event: "runs.check", route: "/api/runs/check" }, async (student, db, log) => {
    // Each check can claim and hand off queued phases, so it is bounded per student.
    const rate = await rateLimit(db, student.id, "runsCheck");
    if (!rate.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(rate);
    }
    const next = await log.step("check", () => checkRuns(db, student.id, { logSource: "api" }));
    if (next) log.set({ runId: next.job.runId });
    return reply(200, { started: next?.job.runId ?? null });
  });
}
