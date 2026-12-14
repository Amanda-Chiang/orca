import { expect, test, F, FIXTURE_STATE, seedState } from "./fixture";

/**
 * Canvas import, browser side. The server's own checks run for real (the site must be https and
 * reachable); the Canvas-backed answers are played back by routing Orca's own API, since no Canvas
 * site is reachable from a test (the server module is tested in tests/canvas/ and by a smoke run).
 */

test("Settings → Canvas refuses a site Orca can't send a token to, with the reason", async ({ page }) => {
  await page.goto("/settings?section=connections");
  await page.getByRole("button", { name: /Canvas/ }).click();
  // The site and token are entered in the connection's pop-up.
  await page.locator('[data-part="canvas-connection"] [data-part="canvas-setup"]').click();
  const card = page.locator('[data-part="canvas-setup-dialog"]');
  await card.locator('[data-part="canvas-site"]').fill("http://canvas.test");
  await card.locator('[data-part="canvas-token"]').fill("7~abcdefghijklmnopqrstuvwxyz0123456789");
  await card.locator('[data-part="canvas-connect"]').click();
  await expect(card.getByRole("alert")).toHaveText(/https address with no path/);
  await card.locator('[data-part="canvas-site"]').fill("https://canvas.invalid");
  await card.locator('[data-part="canvas-connect"]').click();
  await expect(card.getByRole("alert")).toHaveText(/isn't a Canvas site Orca can reach/);
  await expect(card.locator('[data-part="canvas-connect"]')).toBeEnabled();
});

test("connected, Settings says who, and offers the import; the import page lists courses and imports one", async ({ page }) => {
  // Orca's Canvas routes, as they'd answer with a connected account (Settings reads every connection at once).
  await page.route("**/api/connections", async (route) => {
    const all = await (await route.fetch()).json();
    await route.fulfill({ json: { ...all, canvas: { connected: true, baseUrl: "https://courseworks2.columbia.edu", canvasUser: "Sophia Test", lastUsedAt: null } } });
  });
  await page.route("**/api/canvas/courses", (route) =>
    route.fulfill({ json: { courses: [{ id: "77", name: "Logic Fixture", code: "ELEN 3331", term: "Fall 2026", linkedCourseId: null }, { id: "78", name: "Signals", code: "ELEN 3801", term: "Fall 2026", linkedCourseId: null }] } }),
  );
  // The picker's listing: two files in a module, one loose, one already in Orca.
  await page.route("**/api/canvas/courses/77/files", (route) =>
    route.fulfill({
      json: {
        files: [
          { id: "501", name: "L01_Fixture.pdf", module: "Week 1", assigned: "2026-09-08", type: "Lecture", size: 1200, linked: false },
          { id: "502", name: "L02_Fixture.pdf", module: "Week 1", assigned: "2026-09-10", type: "Lecture", size: 1300, linked: false },
          { id: "503", name: "Old scan.pdf", module: null, assigned: null, type: "Other", size: 90, linked: false },
          { id: "504", name: "Syllabus.pdf", module: null, assigned: null, type: "Syllabus", size: 50, linked: true },
        ],
      },
    }),
  );
  const imports: Array<{ canvasCourseId: string; fileIds: string[]; importSessionId: string; resumeExpired: boolean }> = [];
  await page.route("**/api/canvas/import", (route) => {
    const request = route.request().postDataJSON() as (typeof imports)[number];
    imports.push(request);
    return route.fulfill({
      json: {
        importSessionId: request.importSessionId,
        course: { id: F.course, slug: "logic-e2e", name: "Logic Fixture", created: false },
        exams: 1,
        events: 2,
        syllabus: true,
        // Staged summaries are cumulative; the second response must replace the first.
        files: { added: imports.length === 1 ? 1 : 2, duplicates: 0, failed: 0, skipped: 1, remaining: imports.length === 1 ? 1 : 0, skippedNames: ["Old scan.pdf"], total: 3 },
      },
    });
  });

  await page.goto("/settings?section=connections");
  const card = page.locator('[data-part="canvas-connection"]');
  await card.getByRole("button", { name: /Canvas/ }).click();
  await expect(card.locator('[data-part="canvas-status"]')).toHaveText(/Connected as Sophia Test/);
  await card.locator('[data-part="canvas-import-link"]').click();
  await expect(page).toHaveURL(/\/import\/canvas$/);

  const courses = page.locator('[data-part="canvas-course"]');
  await expect(courses).toHaveCount(2);
  await expect(courses.first()).toContainText("ELEN 3331 · Fall 2026");
  await courses.first().locator('[data-part="canvas-import"]').click();
  // The picker: every new file ticked, the one already in Orca fixed; untick the loose scan, then import.
  const picker = courses.first().locator('[data-part="canvas-files"]');
  await expect(picker.locator('[data-part="canvas-module"]')).toHaveCount(2);
  await expect(picker.locator('[data-part="canvas-file"]')).toHaveCount(4);
  await expect(picker.locator('[data-part="canvas-file"][data-id="504"]')).toBeDisabled();
  await expect(picker.locator('[data-part="canvas-import-chosen"]')).toHaveText("Import 3 files");
  await picker.locator('[data-part="canvas-file"][data-id="503"]').uncheck();
  await expect(picker.locator('[data-part="canvas-import-chosen"]')).toHaveText("Import 2 files");
  await picker.locator('[data-part="canvas-import-chosen"]').click();
  await expect(courses.first().locator('[data-part="canvas-summary"]')).toHaveText(/Updated Logic Fixture · 1 exam · 2 assignments on the calendar · syllabus · files: 2 added, 1 skipped \(Old scan\.pdf\)\./);
  const sessionId = imports[0]?.importSessionId;
  expect(sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  expect(imports).toEqual([
    { canvasCourseId: "77", fileIds: ["501", "502"], importSessionId: sessionId, resumeExpired: true },
    { canvasCourseId: "77", fileIds: ["501", "502"], importSessionId: sessionId, resumeExpired: false },
  ]);
  expect(await page.evaluate(() => sessionStorage.getItem("orca-canvas-import:77:new:501,502"))).toBeNull();
  await expect(courses.first().locator('[data-part="canvas-import"]')).toHaveText("Update");
});

test("the import page says when Canvas isn't connected", async ({ page }) => {
  await page.goto("/import/canvas");
  await expect(page.locator('[data-part="canvas-not-connected"]')).toBeVisible();
  await page.locator('[data-part="canvas-not-connected"]').getByRole("link", { name: "Connect it in Settings" }).click();
  await expect(page).toHaveURL(/\/settings\?section=connections$/);
});

test("New course offers the Canvas import", async ({ page }) => {
  await page.goto("/new-course");
  await page.locator('[data-part="import-from-canvas"]').click();
  await expect(page).toHaveURL(/\/import\/canvas$/);
});

test("a Canvas course not imported yet can go into an existing Orca course", async ({ page, student }) => {
  await seedState(student, FIXTURE_STATE);
  await page.route("**/api/canvas/courses", (route) => route.fulfill({ json: { courses: [{ id: "78", name: "Signals", code: null, term: null, linkedCourseId: null }, { id: "79", name: "Logic lab", code: null, term: null, linkedCourseId: F.course }] } }));
  await page.route("**/api/canvas/courses/*/files", (route) => route.fulfill({ json: { files: [] } }));
  const imports: Array<{ canvasCourseId: string; intoCourseId?: string }> = [];
  await page.route("**/api/canvas/import", (route) => {
    imports.push(route.request().postDataJSON());
    return route.fulfill({ json: { course: { id: F.course, slug: "logic-e2e", name: "Logic Fixture", created: false }, exams: 0, events: 0, syllabus: false, files: { added: 0, duplicates: 0, failed: 0, skipped: 0, remaining: 0, skippedNames: [], total: 0 } } });
  });

  await page.goto("/import/canvas");
  const courses = page.locator('[data-part="canvas-course"]');
  // Already linked: no choice, the import goes where it went before.
  await courses.nth(1).locator('[data-part="canvas-import"]').click();
  await expect(courses.nth(1).locator('[data-part="canvas-files"]')).toBeVisible();
  await expect(courses.nth(1).locator('[data-part="canvas-into"]')).toHaveCount(0);

  await courses.first().locator('[data-part="canvas-import"]').click();
  const into = courses.first().locator('[data-part="canvas-into"]');
  await expect(into).toHaveValue("new");
  await into.selectOption(F.course);
  await courses.first().locator('[data-part="canvas-import-chosen"]').click();
  await expect(courses.first().locator('[data-part="canvas-summary"]')).toContainText("Updated Logic Fixture");
  expect(imports).toEqual([expect.objectContaining({ canvasCourseId: "78", intoCourseId: F.course })]);
});
