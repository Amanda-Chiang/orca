import { expect, test, F, FIXTURE_STATE, fixtureMaterial, ids, seedPages, seedState } from "./fixture";

/**
 * A material that was saved and read but never got a job shows on the Uploads tab by what links to it
 * (2026-12-16): one with nothing built (its request died before a job was recorded) reads "not built yet"
 * with Build, which starts the job; one with objectives linked reads as built, with counts and no Build
 * (material the AI connector added has no job by design: the chat builds it); one the chat added with
 * nothing built yet asks the AI to build, with no Build (Orca's model doesn't build chat material).
 */
test("a saved material with no job is listed on the Uploads tab by what it built, and Build starts a job for one that built nothing", async ({ page, student }) => {
  const id = ids("lone", "chat");
  const lone = { ...fixtureMaterial(F.course), id: id.lone, filename: "Lone notes.pdf" };
  const chat = { ...fixtureMaterial(F.course), id: id.chat, filename: "From chat.txt", type: "Other" as const, storedWhole: true as const };
  await seedState(student, { ...FIXTURE_STATE, materials: [...FIXTURE_STATE.materials, lone, chat] });
  await seedPages(student, {
    [F.material]: [{ n: 1, text: "Boolean algebra: x + xy = x by absorption. Two's complement: invert and add one." }],
    [id.lone]: [{ n: 1, text: "Boolean algebra: x + xy = x by absorption. Two's complement: invert and add one." }],
    [id.chat]: [{ n: 1, text: "Energy is conserved throughout a closed system." }],
  });
  await page.goto("/course/logic-e2e/review?tab=uploads");

  // The fixture deck's objectives link to it: built, no Build.
  const built = page.locator(`[data-part="unbuilt-card"][data-material="${F.material}"]`);
  await expect(built).toHaveAttribute("data-built", "yes");
  await expect(built.locator('[data-part="material-built"]')).toHaveText("Built: 2 topics · 3 objectives · 6 questions");
  await expect(built.locator('[data-part="build-material"]')).toHaveCount(0);
  // It lists what it built as an upload's card does, from the same component.
  await built.locator('[data-part="what-it-added"] summary').click();
  await expect(built.locator('[data-part="added-topic"]')).toHaveCount(2);

  // The chat's material with nothing built: the AI builds it, not Orca.
  const fromChat = page.locator(`[data-part="unbuilt-card"][data-material="${id.chat}"]`);
  await expect(fromChat.locator('[data-part="material-built"]')).toHaveText("Not built yet: ask your AI to build topics from it.");
  await expect(fromChat.locator('[data-part="build-material"]')).toHaveCount(0);
  await expect(fromChat.locator('[data-part="what-it-added"]')).toHaveCount(0);

  const card = page.locator(`[data-part="unbuilt-card"][data-material="${id.lone}"]`);
  await expect(card).toContainText("Lone notes.pdf");
  await expect(card).toContainText("no topics or questions were built from it yet");
  await card.locator('[data-part="build-material"]').click();
  await expect(page).toHaveURL(/\/course\/logic-e2e\/review\?run=/);
  // The job it started is now the material's upload card; its "not built" card is gone.
  await expect(page.locator(`[data-part="unbuilt-card"][data-material="${id.lone}"]`)).toHaveCount(0);
});
