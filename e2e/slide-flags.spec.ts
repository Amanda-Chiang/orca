import { test, expect, seedState, seedPages, admin, FIXTURE_STATE, F, COURSE_SLUG } from "./fixture";

// Mock only the new save endpoint: exercise the real popup/store, including save-queue recovery.
// The pgTAP suite separately tests the real transaction and rollback.
test("weak-spot popup sends one batch, waits for commit, and retries the same submission after failure", async ({ page, student }) => {
  await seedState(student, {
    ...FIXTURE_STATE,
    materials: FIXTURE_STATE.materials.map((m) => ({ ...m, filename: "slides.pptx" })),
    runs: [{ id: crypto.randomUUID(), kind: "upload", courseId: F.course, materialId: F.material, at: new Date().toISOString(), model: "fixture", status: "done", topicsCreated: [], objectivesCreated: [], objectivesAttached: [], questionsAdded: 0, dropped: [] }],
  });
  expect((await admin().from("materials").update({ storage_path: `${student.id}/${F.material}` }).eq("id", F.material)).error).toBeNull();
  await seedPages(student, { [F.material]: Array.from({ length: 6 }, (_, i) => ({ n: i + 1, text: `Slide ${i + 1}\nAdders` })) });
  const requests: Array<{ submissionId: string; courseId: string; materialId: string; items: Array<{ objectiveId: string; page: number }> }> = [];
  const unwanted: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && /\/api\/(evidence|top-up)$/.test(r.url())) unwanted.push(r.url()); });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/evidence/slides", async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if (requests.length === 1) {
      await held;
      await route.fulfill({ status: 503, json: { error: "Temporary save failure. Try again." } });
    } else {
      await route.fulfill({ status: 201, json: { replayed: false, topUpRunId: null, records: body.items.map((item: { objectiveId: string; page: number }) => ({
        event: { id: crypto.randomUUID(), kind: "confusion", at: new Date().toISOString(), courseId: F.course, topicId: FIXTURE_STATE.objectives[F.course][item.objectiveId].topicId, objectiveId: item.objectiveId, materialId: F.material, flagSource: "slide", page: item.page, note: null },
        objectiveId: null, accumulator: null, version: null, rebuilt: false, retried: false,
      })) } });
    }
  });
  await page.goto(`/course/${COURSE_SLUG}/review?tab=uploads`);
  await page.locator("[data-part=hard-slides]").click();
  const modal = page.locator("[data-part=hard-slides-modal]");
  await expect(modal.locator("[data-part=slide-tile]")).toHaveCount(6);
  await modal.locator("[data-part=select-all-slides]").click();
  const save = modal.locator("[data-part=flag-slides]");
  await save.click();
  await expect(save).toHaveText("Saving…");
  await expect(save).toBeDisabled();
  await expect(modal.locator("[data-part=slides-flagged]")).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0].items).toHaveLength(3);
  expect(new Set(requests[0].items.map((i) => i.objectiveId)).size).toBe(3);
  release();
  await expect(modal.getByRole("alert")).toContainText("Temporary save failure");
  await expect(page.locator("html")).toHaveAttribute("data-saving", "0");
  await save.click();
  await expect(modal.locator("[data-part=slides-flagged]")).toHaveText("Orca will practise these with you.");
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(unwanted).toEqual([]);
});
