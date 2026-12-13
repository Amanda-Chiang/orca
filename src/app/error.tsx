"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { errorOf, pagePattern, reportClient } from "@/lib/client-log";

/** A page that crashed (2026-11-30): reported to the app's log, with a way to try again. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const pathname = usePathname();
  useEffect(() => {
    reportClient({ event: "client.crash", route: pagePattern(pathname), error: errorOf(error), data: error.digest ? { digest: error.digest } : {} });
  }, [error, pathname]);
  return (
    <div data-part="crash" className="flex min-h-screen-below-bar flex-col items-center justify-center gap-[12px] bg-parchment text-prussian">
      <h1 className="text-[28px] font-semibold">Something went wrong on this page.</h1>
      <button type="button" onClick={reset} className="pressable lip-4 lip-wisteria rounded-[14px] bg-wisteria px-[18px] py-[8px] text-[17px] font-bold text-parchment">
        Try again
      </button>
    </div>
  );
}
