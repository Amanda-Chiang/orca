"use client";

import { useState, type ReactNode } from "react";

/** One log row and, when open, the row under it spanning every column. The time cell's button is the keyboard toggle. */
export function LogRowToggle({ level, event, time, cells, detail, span }: { level: string; event: string; time: string; cells: ReactNode[]; detail: ReactNode; span: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr
        data-part="log-row"
        data-level={level}
        data-event={event}
        data-open={open ? "true" : undefined}
        className="cursor-pointer border-t border-line align-top hover:bg-alice"
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest("a, button")) setOpen((v) => !v);
        }}
      >
        <td className="px-[10px] py-[6px]">
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="block w-full truncate text-left tabular-nums" title={time}>
            {time}
          </button>
        </td>
        {cells.map((c, i) => (
          <td key={i} className={i === cells.length - 1 ? "px-[10px] py-[6px] text-right tabular-nums" : "truncate px-[10px] py-[6px]"}>
            {c}
          </td>
        ))}
      </tr>
      {open && (
        <tr data-part="log-detail" className="bg-alice">
          <td colSpan={span} className="px-[10px] py-[8px]">
            {detail}
          </td>
        </tr>
      )}
    </>
  );
}
