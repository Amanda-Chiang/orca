import { expect, test } from "./fixture";

const connections = {
  connector: { links: [{ id: "test-link", name: "Claude", createdAt: "2026-12-01T12:00:00Z", lastUsedAt: null }] },
  canvas: { connected: true, baseUrl: "https://canvas.example.edu", canvasUser: "Test Student", lastUsedAt: null },
  google: { configured: true, pickerReady: true, email: "student@example.edu", calendar: { connected: true }, drive: { connected: false }, needsReconnect: false },
  notion: { connected: false, workspaceName: null, botName: null, lastUsedAt: null },
  calendarFeed: { connected: true },
};

test("connections are a compact list; keyboard expansion reveals details and existing setup", async ({ page }) => {
  await page.route("**/api/connections", (route) => route.fulfill({ json: connections }));
  await page.goto("/settings?section=connections");
  const list = page.locator('[data-part="connections-list"]');
  const toggles = list.locator('[data-part="connection-toggle"]');
  await expect(toggles).toHaveCount(5);
  for (const toggle of await toggles.all()) await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(list.locator('[data-part="connection-details"]:visible')).toHaveCount(0);
  await expect(list.locator('[data-part="connection-summary"]')).toHaveText(["1 link", "Connected", "Calendar connected", "Not connected", "Feed active"]);

  const canvas = list.getByRole("button", { name: "Canvas Connected" });
  await canvas.focus();
  await page.keyboard.press("Enter");
  await expect(canvas).toHaveAttribute("aria-expanded", "true");
  await expect(list.locator('[data-part="canvas-status"]')).toContainText("Test Student");
  await expect(list.getByRole("link", { name: "Import a course" })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(canvas).toHaveAttribute("aria-expanded", "false");
  await expect(list.getByRole("link", { name: "Import a course" })).toBeHidden();

  await list.getByRole("button", { name: "Notion Not connected" }).click();
  await list.getByRole("button", { name: "Connect Notion", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Connect Notion" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await list.getByRole("button", { name: "Google Calendar connected" }).click();
  await expect(list.locator('[data-part="google-email"]')).toHaveText("student@example.edu");
  await expect(list.getByRole("link", { name: "Connect Drive" })).toBeVisible();
  await list.getByRole("button", { name: "AI connector 1 link" }).click();
  await expect(list.locator('[data-part="connector-link-name"]')).toHaveText("Claude");
});

test("connection errors remain visible while rows are collapsed", async ({ page }) => {
  await page.route("**/api/connections", (route) => route.fulfill({ status: 500, json: { error: "Unavailable" } }));
  await page.goto("/settings?section=connections");
  const list = page.locator('[data-part="connections-list"]');
  await expect(list.getByRole("alert")).toHaveCount(5);
  await expect(list.getByRole("button", { name: "Canvas Needs attention" })).toHaveAttribute("aria-expanded", "false");
  await expect(list.getByRole("alert").filter({ hasText: "Couldn't read the Canvas connection." })).toBeVisible();
});
