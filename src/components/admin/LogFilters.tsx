"use client";

import { useRouter } from "next/navigation";

export interface FilterSelect {
  part: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  /** option value -> the page's URL with that option chosen (built on the server). */
  hrefs: Record<string, string>;
}

/** The Logs tab's Type, Time and Area dropdowns; the URL is their only state. */
export function LogFilters({ selects }: { selects: FilterSelect[] }) {
  const router = useRouter();
  return (
    <>
      {selects.map((s) => (
        <label key={s.part} className="flex items-center gap-[6px] text-[13px] font-semibold text-wisteria-deep">
          {s.label}
          <select
            data-part={s.part}
            aria-label={s.label}
            value={s.value}
            onChange={(e) => router.push(s.hrefs[e.target.value])}
            className="rounded-[10px] border-2 border-alice-deep bg-parchment px-[8px] py-[4px] text-[14px] font-normal text-prussian"
          >
            {s.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      ))}
    </>
  );
}
