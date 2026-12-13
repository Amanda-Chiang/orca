"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { useOrca } from "@/lib/store";

interface Usage {
  pages: number;
  tokens: number;
  resetsAt: string;
  timeZone: string;
  globalSpent: boolean;
}

/** Metered use in the stats popover; service budget holds also appear on the map. */
export function DailyUsage({ placement }: { placement: "floating" | "inline" }) {
  const { runs, hydrated } = useOrca();
  const held = runs.filter((r) => r.status === "waiting").length;
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    let live = true;
    fetch("/api/usage", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<Usage>) : null))
      .then((u) => {
        if (live && u) setUsage(u);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [hydrated, held]);
  if (!usage) return null;

  const spent = usage.globalSpent;
  const resets = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: usage.timeZone }).format(new Date(usage.resetsAt));
  const line = spent ? "Orca's budget for today is used up" : `Today's AI usage: ${usage.pages} pages · ${Math.round(usage.tokens / 1000)}k tokens`;
  if (placement === "floating" && !spent) return null;
  return (
    <div
      className={cn(
        "flex flex-col gap-[6px]",
        placement === "floating" && "rounded-[16px] border-2 border-alice-deep bg-parchment px-[14px] py-[8px] lip-3 lip-alice",
      )}
      data-part="daily-usage"
      data-spent={spent ? "1" : "0"}
    >
      <div className="flex items-center gap-[10px] text-[13px] font-bold text-prussian">
        <span>{line}</span>
        {spent && <span className="font-semibold text-wisteria-deep">· resets at {resets}</span>}
      </div>
      {spent && held > 0 && (
        <span className="text-[12px] font-semibold text-wisteria-deep" data-part="daily-usage-held">
          {held === 1 ? "1 task is waiting for it" : `${held} tasks are waiting for it`}
        </span>
      )}
    </div>
  );
}
