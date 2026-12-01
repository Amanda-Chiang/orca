import { timingSafeEqual } from "node:crypto";
import { catchUpFlags } from "@/lib/server/flag-top-up";
import { checkRuns, ownersWithPendingRuns } from "@/lib/server/jobs/start";
import { adminClient } from "@/lib/supabase/server";
import { NO_STORE } from "@/lib/server/student";
import { markLogged, requestLog } from "@/lib/server/log";
import { ensureLogSink, scheduleFlush } from "@/lib/server/log-sink";

/**
 * GET → the scheduled sweep (a Vercel cron job; Vercel sends `Authorization: Bearer $CRON_SECRET`):
 * for every student with a live run, runs past their job's limit are marked failed and the next
 * queued or resumable job starts, as POST /api/runs/check does for one student. Catches dead runs no
 * page is watching. 503 without `CRON_SECRET`, 401 with the wrong one.
 */
export const runtime = "nodejs";
export const maxDuration = 300;

const json = (status: number, body: unknown) => Response.json(body, { status, headers: NO_STORE });

function authorized(header: string | null, secret: string): boolean {
  const given = Buffer.from(header ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export async function GET(request: Request) {
  ensureLogSink();
  const log = requestLog("cron.runs", {}, { source: "cron", route: "/api/cron/runs", method: "GET" });
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret) {
      log.set({ reason: "no-secret" });
      log.end(503);
      return json(503, { error: "CRON_SECRET isn't set, so the sweep is off." });
    }
    if (!authorized(request.headers.get("authorization"), secret)) {
      log.set({ reason: "bad-secret" });
      log.end(401);
      return json(401, { error: "Not the scheduler." });
    }
    const db = adminClient();
    const owners = await log.step("owners", () => ownersWithPendingRuns(db));
    const failures: string[] = [];
    let started = 0;
    let killed = 0;
    const onDead = (n: number) => { killed += n; };
    for (const ownerId of owners) {
      try {
        if (await log.step("check", () => checkRuns(db, ownerId, { logSource: "cron", onDead }))) started++;
      } catch (e) {
        // One student's trouble doesn't stop the sweep for the rest (the line's `failures` counts it).
        failures.push(e instanceof Error ? e.message : String(e));
      }
    }
    // Then the other promise: flagged objectives still without questions get a top-up asked for (2026-11-10).
    let flags: Awaited<ReturnType<typeof catchUpFlags>> = { courses: 0, started: 0, failures: [] };
    try {
      flags = await log.step("flags", () => catchUpFlags(db));
    } catch (e) {
      failures.push(`flags: ${e instanceof Error ? e.message : String(e)}`);
    }
    failures.push(...flags.failures.map((f) => `flags ${f}`));
    // Each dead run has its own `run.dead` row (failDeadRuns); staged uploads' dead tasks are the database's cleanup, not counted here.
    log.milestone("cron.runs", { killed, resumed: started });
    log.set({ students: owners.length, topUps: flags.started, failures: failures.length });
    if (failures.length) {
      log.fail(new Error(failures.join("\n")));
      log.set({ reason: "sweep-failures" });
    }
    log.end(failures.length ? 500 : 200);
    return json(failures.length ? 500 : 200, { students: owners.length, started, flaggedCourses: flags.courses, topUps: flags.started, failures });
  } catch (e) {
    log.fail(e);
    log.end(500);
    markLogged(e);
    throw e;
  } finally {
    scheduleFlush();
  }
}
