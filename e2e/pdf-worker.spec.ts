import { makePdf } from "../tests/fixtures/pdf";
import { COURSE_SLUG, F, FIXTURE_STATE, admin, expect, seedState, test } from "./fixture";

// Older uploads have the original PDF but no saved thumbnail images. Seed that exact path,
// rather than uploading a new deck (which creates thumbnails and never starts a browser worker).
test.beforeEach(async ({ student }) => {
  const storagePath = `${student.id}/${F.material}/legacy.pdf`;
  await seedState(student, {
    ...FIXTURE_STATE,
    runs: [{
      id: crypto.randomUUID(), kind: "upload", courseId: F.course, materialId: F.material,
      at: new Date().toISOString(), model: "fixture", status: "done",
      topicsCreated: [], objectivesCreated: [], objectivesAttached: [], questionsAdded: 0, dropped: [],
    }],
  });
  // Storage paths are server-owned; seedState intentionally leaves them unset.
  expect((await admin().from("materials").update({ storage_path: storagePath })
    .eq("owner_id", student.id).eq("id", F.material)).error).toBeNull();
  const result = await admin().storage.from("materials").upload(storagePath,
    makePdf([{ runs: [], image: 32 }]), { contentType: "application/pdf" });
  expect(result.error).toBeNull();
});

test("a PDF without saved previews loads its real browser worker and paints a slide", async ({ page }) => {
  const errors: string[] = [];
  const workers: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("worker", (worker) => workers.push(worker.url()));
  await page.goto(`/course/${COURSE_SLUG}/review?tab=uploads`);
  await expect(page.locator("[data-part=hard-slides]")).toBeVisible();
  const workerResponse = page.waitForResponse((response) => /\/pdfjs\/pdf\.worker\.[\d.]+\.min\.mjs$/.test(new URL(response.url()).pathname));
  await page.locator("[data-part=hard-slides]").click();
  expect((await workerResponse).ok()).toBe(true);
  const modal = page.locator("[data-part=hard-slides-modal]");
  await expect(modal.locator("[data-part=slide-tile]")).toHaveCount(1);
  const canvas = modal.locator("[data-part=slide-canvas]");
  // A canvas existing or having dimensions doesn't prove render() succeeded. Check opaque
  // dark pixels from the fixture's image and the white page background after painting.
  await expect.poll(() => canvas.evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    let white = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] !== 255) continue;
      if (pixels[i] < 100 && pixels[i + 1] < 100 && pixels[i + 2] < 100) dark++;
      if (pixels[i] > 240 && pixels[i + 1] > 240 && pixels[i + 2] > 240) white++;
    }
    return dark > 100 && white > 100;
  }), { timeout: 30_000 }).toBe(true);
  expect(workers.some((url) => url.includes("/pdfjs/pdf.worker."))).toBe(true);
  await expect(modal.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a PDF page that cannot render shows an error instead of silently staying blank", async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value: function (this: HTMLCanvasElement, ...args: unknown[]) {
        if (this.matches("[data-part=slide-canvas]")) throw new Error("Simulated canvas failure");
        return Reflect.apply(original, this, args);
      },
    });
  });
  await page.goto(`/course/${COURSE_SLUG}/review?tab=uploads`);
  await page.locator("[data-part=hard-slides]").click();
  await expect(page.locator("[data-part=hard-slides-modal]").getByRole("alert"))
    .toContainText("Orca couldn't draw slide 1", { timeout: 30_000 });
});
