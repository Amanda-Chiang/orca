"use client";

import { useEffect } from "react";
import { isFinished, useRun } from "@/hooks/useRun";
import { useOrca } from "@/lib/store";
import { browserSupabase } from "@/lib/supabase/browser";

/**
 * Loads the questions a batch of struggle flags had written, without a reload (weak points first).
 * - The top-up this tab's flags started (`flagTopUpRun`) is followed with `useRun`, which refreshes
 *   the store once it finishes.
 * - A follow-up top-up (queued by a finishing one for flags that arrived meanwhile) is in the store's
 *   runs after that refresh, so every unfinished top-up the store knows is read every 20 s and the
 *   store refreshed once one finishes (no Realtime since 2026-12-15: its change feed starved the
 *   production database).
 * Renders nothing.
 */
const POLL_MS = 20_000;

export function FlagTopUpWatcher() {
  const { flagTopUpRun, refresh, runs } = useOrca();
  useRun(flagTopUpRun);
  const waiting = runs.filter((r) => r.kind === "top-up" && !isFinished(r)).map((r) => r.id).join(",");
  useEffect(() => {
    if (!waiting) return;
    const ids = waiting.split(",");
    const poll = window.setInterval(async () => {
      const { data } = await browserSupabase().from("pipeline_runs").select("id, status").in("id", ids);
      if (data?.some((r) => r.status === "done" || r.status === "failed")) void refresh();
    }, POLL_MS);
    return () => window.clearInterval(poll);
  }, [waiting, refresh]);
  return null;
}
