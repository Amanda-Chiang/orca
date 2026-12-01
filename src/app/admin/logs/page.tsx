import Link from "next/link";
import { AdminPage, Section, Tiles } from "@/components/admin/AdminPage";
import { LogTable } from "@/components/admin/LogTable";
import { UserSearch } from "@/components/admin/UserSearch";
import { int } from "@/components/admin/format";
import { filterHref, parseLogFilter } from "@/lib/admin/log-filter";
import { requireAdmin } from "@/lib/server/admin";
import { courseNames, logSummary, logs, users } from "@/lib/server/admin-queries";

/** /admin/logs: the app's log (2026-11-30), filtered by the URL. Admins only; anyone else sees the app's 404. */
export const dynamic = "force-dynamic";

const AREAS = ["upload", "job", "model", "auth", "course", "material", "run", "topup", "dive", "session", "cram", "exam", "grade", "evidence", "integration", "calendar-feed", "connector", "client", "admin", "server"];

export default async function AdminLogsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const f = parseLogFilter(params);
  const { db } = await requireAdmin(filterHref(f, {}));
  const [summary, page, people] = await Promise.all([logSummary(db), logs(db, f), users(db, "joined")]);
  const names = new Map(people.map((u) => [u.id, u.name ?? u.email ?? u.id]));
  const courses = await courseNames(db, page.rows.flatMap((r) => (r.courseId ? [r.courseId] : [])));
  // A well-formed id that names no account: said plainly, not an empty log that looks like a quiet user.
  const noSuchUser = f.userInvalid || (f.user !== null && !names.has(f.user));
  const picked = f.user ? { id: f.user, label: names.get(f.user) ?? "Unknown user" } : null;
  const chip = (label: string, href: string, on: boolean) => (
    <Link key={label} href={href} aria-current={on ? "true" : undefined} className={on ? "rounded-[10px] bg-prussian px-[10px] py-[4px] text-[14px] text-parchment" : "rounded-[10px] border-2 border-alice-deep bg-alice px-[10px] py-[4px] text-[14px]"}>
      {label}
    </Link>
  );
  return (
    <AdminPage title="Logs" current="/admin/logs">
      <Tiles tiles={[{ label: "Errors, 24 hours", value: int(summary.errors24h) }, { label: "Errors, 7 days", value: int(summary.errors7d) }]} />
      <Section title="Top reasons, 7 days">
        <div className="flex flex-wrap gap-[8px]">{summary.topReasons.map((r) => chip(`${r.reason} · ${int(r.count)}`, filterHref(f, { reason: r.reason, since: "7d" }), f.reason === r.reason))}</div>
      </Section>
      <Section title="Log" aside={f.ignored.length ? `Ignored: ${f.ignored.join(", ")}` : undefined}>
        <div data-part="log-filters" className="flex flex-wrap items-center gap-[8px]">
          {chip("All", filterHref(f, { level: "all" }), f.level === "all")}
          {chip("Warnings + errors", filterHref(f, { level: "problems" }), f.level === "problems")}
          {chip("Errors", filterHref(f, { level: "errors" }), f.level === "errors")}
          <UserSearch current={picked} base={filterHref(f, { user: null, userInvalid: false })} />
          {(["24h", "7d", "30d", "all"] as const).map((s) => chip(s, filterHref(f, { since: s }), f.since === s))}
        </div>
        <div className="flex flex-wrap gap-[8px]">
          {chip("Any area", filterHref(f, { area: null }), f.area === null)}
          {AREAS.map((a) => chip(a, filterHref(f, { area: a }), f.area === a))}
          {f.provider && chip(`${f.provider} ×`, filterHref(f, { provider: null }), true)}
          {f.reason && chip(`${f.reason} ×`, filterHref(f, { reason: null }), true)}
        </div>
        {noSuchUser ? <p data-part="log-no-user">No such user.</p> : <LogTable rows={page.rows} users={names} courses={courses} />}
        <div className="flex gap-[12px] text-[14px]">
          {f.before && <Link href={filterHref(f, { before: null })}>Newest</Link>}
          {page.older && <Link data-part="log-older" href={filterHref(f, { before: page.older })}>Older</Link>}
        </div>
      </Section>
    </AdminPage>
  );
}
