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
  await expect(list.locator('[data-part="connection-summary"]')).toHaveText(["1 active link", "Connected", "Calendar connected", "Not connected", "Feed active"]);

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
  await list.getByRole("button", { name: "AI chat connector 1 active link" }).click();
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


test("connector requests require an edited note and reuse the feedback dialog", async ({ page }) => {
  const sent: Array<Record<string, unknown>> = [];
  await page.route("**/api/connections", (route) => route.fulfill({ json: connections }));
  await page.route("**/api/feedback", async (route) => {
    if (route.request().method() === "POST") {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { id: "connector-request" } });
    }
    return route.fulfill({ json: { spots: {}, dismissals: 2 } });
  });
  await page.goto("/settings?section=connections");
  await page.getByRole("button", { name: "Request a connector", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Leave feedback for Orca", exact: true });
  const note = dialog.getByRole("textbox", { name: "Feedback note" });
  const send = dialog.getByRole("button", { name: "Send", exact: true });
  await expect(note).toHaveValue("Request connector for ");
  await expect(note).toBeFocused();
  await expect.poll(() => note.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual(["Request connector for ".length, "Request connector for ".length]);
  await expect(send).toBeDisabled();
  await expect(dialog).not.toContainText("How is Orca working for you?");
  await dialog.getByRole("button", { name: "Good", exact: true }).click();
  await expect(send).toBeDisabled();
  await dialog.getByRole("button", { name: "Not good", exact: true }).click();
  await expect(send).toBeDisabled();
  for (const unchanged of ["", "   ", "Request connector for", "  request   connector FOR  "]) {
    await note.fill(unchanged);
    await expect(send).toBeDisabled();
  }
  expect(sent).toHaveLength(0);
  await note.fill("Request connector for Obsidian");
  await expect(send).toBeEnabled();
  await send.click();
  await expect(dialog.locator('[data-part="feedback-thanks"]')).toBeVisible();
  expect(sent).toEqual([{ spot: "settings", rating: "down", note: "Request connector for Obsidian", page: "/settings" }]);
  await dialog.getByRole("button", { name: "Send another" }).click();
  await expect(note).toHaveValue("Request connector for ");
  await expect(send).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Request a connector", exact: true }).click();
  await expect(note).toHaveValue("Request connector for ");
  await expect(send).toBeDisabled();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Request a connector", exact: true })).toBeFocused();
});


test("Settings feedback shares the popup layout and the global popup closes with its X", async ({ page }) => {
  await page.route("**/api/connections", (route) => route.fulfill({ json: connections }));
  await page.goto("/settings?section=feedback");
  const card = page.locator('[data-part="feedback-card"]');
  const header = card.locator('[data-part="feedback-header"]');
  await expect(header.getByRole("heading", { name: "Leave feedback for Orca" })).toBeVisible();
  await expect(header.getByRole("button", { name: "Good", exact: true })).toBeVisible();
  await expect(header.getByRole("button", { name: "Not good", exact: true })).toBeVisible();
  await expect(card.getByRole("textbox", { name: "Feedback note" })).toHaveAttribute("rows", "5");
  const prompt = card.locator('[data-part="feedback-prompt"]');
  await expect(prompt).toHaveCSS("border-top-width", "0px");
  await page.goto("/");
  await page.getByRole("button", { name: "Leave feedback", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Leave feedback for Orca", exact: true });
  await expect(dialog.locator('[data-part="feedback-header"]')).toBeVisible();
  await expect(dialog.locator('[data-part="feedback-prompt"]')).toHaveCSS("border-top-width", "0px");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Leave feedback", exact: true })).toBeFocused();
});
