import { test as base, expect, type BrowserContext, type Route } from "@playwright/test";

/** Keep a server-side response handle even when navigation discards the browser document.
 * Chromium can drop requestfinished/response events for old-document keepalive requests; simply
 * counting those events either misses writes or waits forever. Forwarding with route.fetch lets
 * teardown await the real response before deleting the student. Page-specific mocks take priority.
 */
export async function browserLifetime(context: BrowserContext): Promise<() => Promise<void>> {
  const pending = new Map<Route, string>();
  await context.route("**/api/**", async (route) => {
    pending.set(route, `${route.request().method()} ${new URL(route.request().url()).pathname}`);
    try {
      const response = await route.fetch({ maxRedirects: 0 });
      await route.fulfill({ response });
    } finally {
      pending.delete(route);
    }
  });
  let closed = false;
  return async () => {
    if (closed) return;
    for (const page of context.pages()) {
      if (!page.isClosed()) {
        // UI assertions can pass on optimistic state. Finish its save queue before closing it.
        // Failure-path tests assert their own save-error message; teardown only waits here.
        await page.waitForFunction(() => (document.documentElement.dataset.saving ?? "0") === "0", undefined, { timeout: 30_000 });
      }
    }
    await expect.poll(() => [...pending.values()], {
      message: "API work must finish before deleting its student",
      timeout: 30_000,
    }).toEqual([]);
    // Prevent a fresh heartbeat/read from starting while the student's server jobs drain.
    await context.close();
    closed = true;
  };
}

export const test = base.extend<{ finishBrowser: () => Promise<void> }>({
  finishBrowser: [async ({ context }, use) => {
    const finish = await browserLifetime(context);
    await use(finish);
    await finish();
  }, { auto: true }],
});
