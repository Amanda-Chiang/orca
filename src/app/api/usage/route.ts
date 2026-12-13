import { globalDailyBudgetUsd } from "@/lib/limits";
import { forStudent, reply } from "@/lib/server/student";
import { timezoneOf, usageToday } from "@/lib/server/usage";

/** Today's metered usage and service-wide budget status; students have no daily allowance. */
export const runtime = "nodejs";

export function GET(request: Request) {
  return forStudent(request, { event: "usage.read", route: "/api/usage" }, async (student, db) => {
    const now = new Date();
    const timeZone = await timezoneOf(db, student.id);
    const used = await usageToday(db, student.id, now);
    const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
    const globalCap = globalDailyBudgetUsd();
    return reply(200, {
      pages: used.pages,
      tokens: used.tokens,
      resetsAt,
      timeZone,
      globalSpent: globalCap !== null && used.globalUsd >= globalCap,
    });
  });
}
