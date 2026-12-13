/** Daily usage is metered per student; only the service-wide spend ceiling can hold a job. */

export interface UsageToday {
  /** Pages of material this student's uploads put through the model today. */
  pages: number;
  /** Tokens (input, output, cache) this student's calls used today. */
  tokens: number;
  /** Estimated spend of every student today, USD. */
  globalUsd: number;
}

export interface BudgetLimits {
  /** The whole service's ceiling for one day; null when none is set. */
  globalUsdPerDay: number | null;
}

export type BudgetReason = "global-budget";

export type BudgetVerdict = { ok: true } | { ok: false; reason: BudgetReason; message: string };

export const BUDGET_MESSAGES: Record<BudgetReason, string> = {
  "global-budget": "Orca's model budget for today is used up: processing resumes tomorrow.",
};

/** Pages and tokens are measured, without a per-student allowance. */
export function judgeBudget(used: UsageToday, _pages: number, limits: BudgetLimits): BudgetVerdict {
  if (limits.globalUsdPerDay !== null && used.globalUsd >= limits.globalUsdPerDay) return { ok: false, reason: "global-budget", message: BUDGET_MESSAGES["global-budget"] };
  return { ok: true };
}

/**
 * The instant the current day began in `timeZone` (the student's profile zone, decision 11), so
 * "today" in the budget queries means the student's day. Throws RangeError for an unknown zone.
 */
export function dayStartIn(timeZone: string, now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  // Seconds since local midnight, then back from now (DST shifts inside the day are covered by the
  // check below, which recomputes at the candidate and corrects by the difference).
  const sinceMidnight = (get("hour") * 3600 + get("minute") * 60 + get("second")) * 1000 + now.getMilliseconds();
  let start = new Date(now.getTime() - sinceMidnight);
  const again = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(start);
  const h = Number(again.find((p) => p.type === "hour")!.value);
  const m = Number(again.find((p) => p.type === "minute")!.value);
  if (h !== 0 || m !== 0) {
    // A DST change between midnight and now: shift by the hour(s) the clock moved.
    const drift = (h >= 12 ? h - 24 : h) * 3600_000 + m * 60_000;
    start = new Date(start.getTime() - drift);
  }
  return start;
}
