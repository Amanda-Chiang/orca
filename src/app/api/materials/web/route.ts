import { stagedPipeline, pipelineRpc } from "@/lib/server/staged/db";
import { singleton } from "@/lib/server/staged/admission";
import { createHash } from "node:crypto";
import { z } from "zod";
import { heldBackByDefault } from "@/lib/material/hold-back";
import { materialFromRow } from "@/lib/supabase/app-rows";
import { sanitize } from "@/lib/untrusted/sanitize";
import { startUploadJob } from "@/lib/server/jobs/start";
import { fetchPublicPage } from "@/lib/server/public-page";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";
import { ownsCourse } from "@/lib/server/student";

export const runtime = "nodejs";
export const maxDuration = 300;

const requestSchema = z.object({ courseId: z.uuid(), url: z.string().url().max(2048), type: z.enum(["Syllabus", "Lecture", "Other"]), assigned: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), heldBack: z.boolean().optional() });

function pageText(html: string) {
  const headings = [...html.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, " ").replace(/<\/(?:p|div|li|h[1-6]|tr|br)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\n\s*\n+/g, "\n").replace(/[ \t]+/g, " ").trim();
  return `${headings.length ? `Likely section headings (from the course website): ${headings.slice(0, 40).join(" | ")}\n\n` : ""}${text}`.slice(0, 180_000);
}

export async function POST(request: Request) {
  return forStudent(request, { event: "upload.start", route: "/api/materials/web" }, async (student, db, log) => {
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      log.set({ reason: "invalid", fields: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "body")))] });
      return reply(400, { error: "Enter a valid public course-page URL." });
    }
    log.set({ courseId: parsed.data.courseId });
    const url = new URL(parsed.data.url);
    if (!(await ownsCourse(db, student.id, parsed.data.courseId))) {
      log.set({ reason: "no-course" });
      return reply(404, { error: "No such course." });
    }
    const rate = await rateLimit(db, student.id, "web");
    if (!rate.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(rate);
    }
    const admissionId = stagedPipeline() ? crypto.randomUUID() : undefined;
    if (admissionId) await singleton(db, student.id, parsed.data.courseId, admissionId, "Website", "web");
    let attached = false;
    try {
    const page = await fetchPublicPage(url.href, { schemes: ["https:", "http:"], userAgent: "Orca course-material importer" });
    if (!page.ok) {
      log.set({ reason: page.reason === "blocked" ? "blocked-url" : page.reason === "unreachable" ? "unreachable" : page.reason === "too-big" ? "too-large" : "not-html" });
      if (page.reason === "blocked") return reply(400, { error: "Use a public http(s) website." });
      return reply(422, { error: page.reason === "unreachable" ? "Orca couldn't fetch that public page." : page.reason === "too-big" ? "That page is too large to read." : "That link needs to be a public HTML course page." });
    }
    // Stored as the model will see it (decision 13): invisible and control characters removed.
    const text = sanitize(pageText(page.html), 180_000).text;
    if (text.length < 80) {
      log.set({ reason: "no-text" });
      return reply(422, { error: "Orca couldn't find enough readable course text on that page." });
    }
    const id = crypto.randomUUID();
    const filename = `${url.hostname}${url.pathname === "/" ? "" : url.pathname}`.slice(0, 255);
    const hash = createHash("sha256").update(url.href).digest("hex");
    // The hash index stopped being unique on 2026-11-07 (uploading again is allowed), so the duplicate is looked up, not caught.
    const { data: same, error: sameError } = await db.from("materials").select("id").eq("owner_id", student.id).eq("course_id", parsed.data.courseId).eq("content_hash", hash).neq("status", "removed").limit(1).maybeSingle();
    if (sameError) {
      log.set({ reason: "error" });
      return reply(500, { error: "Orca couldn't check that website." });
    }
    if (same) {
      log.set({ reason: "conflict" });
      return reply(409, { error: "That course page was already added." });
    }
    const { data, error } = await db.from("materials").insert({ id, owner_id: student.id, course_id: parsed.data.courseId, filename, type: parsed.data.type, assigned: parsed.data.assigned, due: parsed.data.due, reflect: false, held_back: parsed.data.heldBack ?? heldBackByDefault(parsed.data.type), status: "ready", content_hash: hash, mime: "text/html" }).select().single();
    if (error) {
      log.set({ reason: "error" });
      return reply(500, { error: "Orca couldn't save that website." });
    }
    const pages = [{ owner_id: student.id, material_id: id, n: 1, text }];
    const inserted = await db.from("material_pages").insert(pages);
    if (inserted.error) {
      log.set({ reason: "error" });
      return reply(500, { error: "Orca saved the website but couldn't read it." });
    }
    attached = true;
    log.milestone("upload.start", { kind: "text", via: "web", materialType: parsed.data.type, pages: 1, bytes: null, heldBack: data.held_back, handwritten: false }, { materialId: id });
    return reply(201, { material: materialFromRow(data), pages: [{ n: 1, text }], generation: await startUploadJob(db, student.id, id, admissionId) });
    } finally {
      if (admissionId && !attached) await pipelineRpc(db, "ingestion", { ownerId: student.id, itemId: admissionId, action: "fail", error: "The material could not be added. Try again." });
    }
  });
}
