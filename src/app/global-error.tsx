"use client";

import { useEffect } from "react";
import { errorOf, pagePattern, reportClient } from "@/lib/client-log";

/** The root layout itself crashed: it renders its own document (2026-11-30). */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClient({ event: "client.crash", route: typeof window === "undefined" ? "/" : pagePattern(window.location.pathname), error: errorOf(error), data: error.digest ? { digest: error.digest } : {} });
  }, [error]);
  return (
    <html lang="en">
      <body>
        <p>Something went wrong.</p>
        <button type="button" onClick={reset}>Try again</button>
      </body>
    </html>
  );
}
