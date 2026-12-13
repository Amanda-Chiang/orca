import { matchUsers } from "@/lib/admin/log-filter";
import { isUserSort } from "@/lib/admin/stats";
import { forAdmin } from "@/lib/server/admin";
import { users } from "@/lib/server/admin-queries";
import { reply } from "@/lib/server/student";

/** GET ?sort=joined|spend|active, ?q=… → one row per profile (with q, those whose name or email contains it). Admins only (404 to anyone else). */
export const runtime = "nodejs";

export async function GET(request: Request) {
  return forAdmin(request, async (_admin, db) => {
    const params = new URL(request.url).searchParams;
    const sort = params.get("sort") ?? undefined;
    const all = await users(db, isUserSort(sort) ? sort : "joined");
    const q = params.get("q");
    return reply(200, { users: q === null ? all : matchUsers(all, q).slice(0, 20) });
  });
}
