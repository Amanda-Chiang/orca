import Link from "next/link";
import type { LogRow } from "@/lib/server/admin-queries";

const firstLine = (s: string | null | undefined) => (s ?? "").split("\n")[0];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Log rows, newest first; each opens (native <details>) to the whole error, stack and metadata. */
export function LogTable({ rows, users, courses }: { rows: LogRow[]; users: Map<string, string>; courses: Map<string, { name: string; deleted: boolean }> }) {
  if (rows.length === 0) return <p data-part="log-empty" className="text-[15px] text-wisteria-deep">No log rows match.</p>;
  return (
    <div data-part="log-table" className="flex flex-col divide-y-2 divide-alice-deep rounded-[14px] border-2 border-alice-deep">
      {rows.map((r) => {
        const course = r.courseId ? courses.get(r.courseId) : undefined;
        return (
          <details key={r.logId} data-part="log-row" data-level={r.level} data-event={r.event} className="px-[12px] py-[8px]">
            <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-[12px] text-[14px]">
              <span className="tabular-nums">{r.at.replace("T", " ").slice(0, 19)}</span>
              <span className={r.level === "error" ? "font-bold text-prussian" : "font-semibold text-wisteria-deep"}>{r.level}</span>
              <span className="font-semibold">{r.event}</span>
              <span>{r.provider ?? ""}</span>
              <span>{r.userId ? <Link href={`/admin/users/${r.userId}`}>{users.get(r.userId) ?? "deleted"}</Link> : "—"}</span>
              <span>{course ? `${course.name}${course.deleted ? " (deleted)" : ""}` : ""}</span>
              <span>{[r.status, r.reason].filter((x) => x !== null).join(" · ")}</span>
              <span className="tabular-nums">{r.metadata.request?.ms ?? ""}</span>
              {r.metadata.error && <span className="basis-full text-wisteria-deep">{firstLine(r.metadata.error.message)}</span>}
            </summary>
            <div className="mt-[8px] flex flex-col gap-[6px] text-[13px]">
              {r.requestId && <p>Request id {r.requestId}: search it in the Vercel or Trigger.dev runtime logs.</p>}
              {Object.entries(r.metadata.ids).map(([k, v]) => (
                <p key={k}>
                  {k}: {UUID.test(v) && k === "userId" ? <Link href={`/admin/users/${v}`}>{v}</Link> : v}
                </p>
              ))}
              <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-[10px] bg-alice p-[8px]">{JSON.stringify(r.metadata, null, 2)}</pre>
            </div>
          </details>
        );
      })}
    </div>
  );
}
