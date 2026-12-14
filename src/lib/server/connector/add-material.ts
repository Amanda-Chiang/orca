/**
 * add_material (docs/superpowers/specs/2026-11-10-cram-mode-contracts.md, section 4): with text or pages
 * (material with pages of its own, stored page for page under the student's numbers, 2026-12-13),
 * the text route's result ({ material } or { duplicate }) through the same code as POST
 * /api/materials/text (`addTextMaterial`), held back as asked; with file true and no text, an
 * absolute link (SITE_URL) to /add-material?course=<slug>&type=<type>&holdBack=1, which the page
 * reads to preset the type and the hold-back.
 */
import type { AddMaterialInput, AddMaterialResult } from "@/lib/connector/mcp";
import { SiteUrlError, linkOrigin, siteUrl } from "@/lib/auth/site";
import { recordSecurityEvents } from "@/lib/server/security";
import { logEvent } from "@/lib/server/log";
import { addTextMaterial } from "@/lib/server/text-material";
import type { OrcaSupabase } from "@/lib/supabase/server";
import { type ScreenHit, screen } from "@/lib/untrusted/screen";

/** As an upload's screen keeps them: at most this many hits per material. */
const SCREEN_HITS_MAX = 40;

/** The upload page's address for a course, type and hold-back, under the site's origin. */
export function uploadLink(origin: string, slug: string, type: AddMaterialInput["type"], holdBack: boolean): string {
  const params = new URLSearchParams({ course: slug, type });
  if (holdBack) params.set("holdBack", "1");
  return `${origin}/add-material?${params.toString()}`;
}

/** What Claude does next with material it added: Orca's model doesn't read it. */
export const BUILD_NOTE = "Stored under its page numbers. Orca builds nothing from it: now build its topics and objectives with add_topics, citing this materialId and the pages (from, to) that teach each objective.";
export const BUILD_WHOLE_NOTE = "Stored whole: it has no pages. Orca builds nothing from it: now build its topics and objectives with add_topics, citing this materialId and a quote (a sentence of it, word for word, where it's taught) for each objective it teaches; no from or to.";
export const HELD_NOTE = "Stored and held back for a practice test. Build no topics from it: map the kinds of problem it asks on its exam with set_exam scope.problemTypes.";

export async function addMaterial(db: OrcaSupabase, ownerId: string, courseId: string, input: AddMaterialInput): Promise<AddMaterialResult | { error: string; code?: string }> {
  if (input.text === undefined && input.pages === undefined) {
    const { data: course, error } = await db.from("courses").select("slug").eq("owner_id", ownerId).eq("id", courseId).is("deleted_at", null).maybeSingle();
    if (error) throw new Error(`Couldn't read the course: ${error.message}`);
    if (!course) return { error: "No such course.", code: "no-course" };
    let origin: string;
    try {
      origin = linkOrigin({ siteUrl: siteUrl(), production: process.env.NODE_ENV === "production" });
    } catch (e) {
      if (e instanceof SiteUrlError) return { error: `Orca can't build an upload link: ${e.message} The student can open Add material in Orca instead.`, code: "no-site-url" };
      throw e;
    }
    return { uploadLink: uploadLink(origin, course.slug, input.type, input.holdBack) };
  }
  // Material with pages of its own keeps its numbers (a deck's slide 7 is page 7); text is cut into pages by size.
  const content = input.pages ? { pages: input.pages } : { text: (input.text ?? "").trim() };
  // Orca's model builds nothing from it (owner, 2026-12-13): the chat builds its topics and objectives with add_topics.
  const out = await addTextMaterial(db, ownerId, { courseId, type: input.type, assigned: null, due: null, ...content, heldBack: input.holdBack, build: false, whole: true, ...(input.filename ? { filename: input.filename } : {}) });
  const logged = { source: "connector", provider: "connector", userId: ownerId, courseId } as const;
  if (out.status === 201) {
    const m = out.body.material;
    // Decision 13, as an upload's job does: the material is screened for instruction-like text before anything is
    // written from it (here, before any top-up or dive reads it), each hit logged for the owner; a hit never blocks.
    const hits: ScreenHit[] = (input.pages ?? [{ n: 1, text: input.text ?? "" }])
      .flatMap((p) => screen(p.text).hits.map((h) => ({ ...h, quote: `${input.pages ? `page ${p.n}: ` : ""}${h.quote}`.slice(0, 240) })))
      .slice(0, SCREEN_HITS_MAX);
    await recordSecurityEvents(db, ownerId, "upload", hits, { materialId: m.id });
    logEvent("info", "upload.start", { ...logged, ids: { materialId: m.id }, data: { kind: "text", via: "connector", materialType: m.type, pages: out.body.pages.length, bytes: null, heldBack: m.heldBack, handwritten: false, build: "chat", screened: hits.length } });
    const whole = input.pages === undefined;
    return { material: { id: m.id, filename: m.filename, type: m.type, heldBack: m.heldBack, ...(whole ? { whole: true as const } : { pages: out.body.pages.length }) }, note: m.heldBack ? HELD_NOTE : whole ? BUILD_WHOLE_NOTE : BUILD_NOTE };
  }
  if (out.status === 200) return { duplicate: { id: out.body.duplicate.id, filename: out.body.duplicate.filename }, note: "Already in the course: nothing was added. Its topics may already be built (course_state detail full); add only what's missing with add_topics." };
  // A refusal is the same upload.start line the app's text route writes, with its status and reason; never the text.
  const reason = out.status === 429 ? "rate-limited" : out.reason;
  logEvent(out.status >= 500 ? "error" : "warn", "upload.start", { ...logged, status: out.status, reason, ...(out.status !== 429 && out.cause !== undefined ? { error: out.cause } : {}), data: { kind: "text", via: "connector", materialType: input.type, pages: input.pages?.length ?? null, bytes: null, heldBack: input.holdBack, handwritten: false } });
  return { error: out.body.error, code: reason };
}
