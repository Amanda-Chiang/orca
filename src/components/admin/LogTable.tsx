import Link from "next/link";
import type { LogRow } from "@/lib/server/admin-queries";
import { LogRowToggle } from "./LogRowToggle";

const firstLine = (s: string | null | undefined) => (s ?? "").split("\n")[0];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLUMNS = [
  { label: "Time", width: "w-[170px]" },
  { label: "Level", width: "w-[70px]" },
  { label: "Event", width: "w-[230px]" },
  { label: "Provider", width: "w-[100px]" },
  { label: "User", width: "w-[150px]" },
  { label: "Course", width: "w-[150px]" },
  { label: "Status · Reason", width: "w-[190px]" },
  { label: "Duration", width: "w-[90px]", num: true },
] as const;

/** How long the request took; job steps, browser reports and one-off events have none. */
const duration = (ms: number | null | undefined) => (ms == null ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

const Cut = ({ children }: { children: string }) => <span title={children}>{children}</span>;

/** Log rows, newest first, in fixed columns; a row opens to the whole error, stack and metadata. */
export function LogTable({ rows, users, courses }: { rows: LogRow[]; users: Map<string, string>; courses: Map<string, { name: string; deleted: boolean }> }) {
  if (rows.length === 0) return <p data-part="log-empty" className="text-[15px] text-wisteria-deep">No log rows match.</p>;
  return (
    <div className="overflow-x-auto rounded-[14px] border-2 border-alice-deep bg-card">
      <table data-part="log-table" className="w-full min-w-[1130px] table-fixed border-collapse text-[14px]">
        <colgroup>
          {COLUMNS.map((c) => (
            <col key={c.label} className={c.width} />
          ))}
        </colgroup>
        <thead>
          <tr className="bg-alice text-left">
            {COLUMNS.map((c) => (
              <th key={c.label} scope="col" className={`whitespace-nowrap px-[10px] py-[8px] text-[12px] font-semibold uppercase tracking-[1px] text-wisteria-deep ${"num" in c ? "text-right" : ""}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const course = r.courseId ? courses.get(r.courseId) : undefined;
            const courseText = course ? `${course.name}${course.deleted ? " (deleted)" : ""}` : "";
            const status = [r.status, r.reason].filter((x) => x !== null).join(" · ");
            const err = r.metadata.error ? firstLine(r.metadata.error.message) : "";
            const time = r.at.replace("T", " ").slice(0, 19);
            return (
              <LogRowToggle
                key={r.logId}
                level={r.level}
                event={r.event}
                time={time}
                span={COLUMNS.length}
                cells={[
                  <span key="l" className={r.level === "error" ? "font-bold text-prussian" : "font-semibold text-wisteria-deep"}>
                    {r.level}
                  </span>,
                  <span key="e" className="flex flex-col">
                    <span className="truncate font-semibold" title={r.event}>
                      {r.event}
                    </span>
                    {err && (
                      <span className="truncate text-[13px] text-wisteria-deep" title={err}>
                        {err}
                      </span>
                    )}
                  </span>,
                  <Cut key="p">{r.provider ?? ""}</Cut>,
                  r.userId && users.has(r.userId) ? (
                    <Link key="u" href={`/admin/users/${r.userId}`} title={users.get(r.userId)} className="underline-offset-2 hover:underline">
                      {users.get(r.userId)}
                    </Link>
                  ) : r.userId ? (
                    <span key="u" title={r.userId} className="text-wisteria-deep">
                      Account deleted
                    </span>
                  ) : (
                    "—"
                  ),
                  <Cut key="c">{courseText}</Cut>,
                  <Cut key="s">{status}</Cut>,
                  duration(r.metadata.request?.ms),
                ]}
                detail={
                  <div className="flex flex-col gap-[6px] text-[13px]">
                    {r.requestId && <p>Request id {r.requestId}</p>}
                    {Object.entries(r.metadata.ids).map(([k, v]) => (
                      <p key={k}>
                        {k}: {UUID.test(v) && k === "userId" ? <Link href={`/admin/users/${v}`}>{v}</Link> : v}
                      </p>
                    ))}
                    <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-[10px] bg-parchment p-[8px]">{JSON.stringify(r.metadata, null, 2)}</pre>
                  </div>
                }
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
