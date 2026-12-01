import { singleton } from "@/lib/server/staged/admission";
import { pipelineRpc, stagedPipeline } from "@/lib/server/staged/db";
import { z } from "zod";
import { UploadRequest, startUpload } from "@/lib/server/materials";
import { forStudent, reply } from "@/lib/server/student";
import { uploadRefusal, uploadReply } from "@/lib/server/upload-reply";

/**
 * POST { courseId, filename, size, mime, hash, type, assigned, due, reflect } → start an upload.
 * 201 { material, upload: { path, token } }: send the file to Storage with the token, then
 * POST /api/materials/:id/process. 200 { duplicate }: the course already has this file.
 * A duplicate also says what happens to its questions (`generation`, see upload-reply.ts).
 * 413 over 50 MB, 415 not a PDF, .pptx or .docx, 404 not your course. See `src/lib/server/materials.ts`.
 */
export const runtime = "nodejs";
// A duplicate whose questions were never built starts the job here (inline mode runs it after the response).
export const maxDuration = 300;

export async function POST(request: Request) {
  return forStudent(request, { event: "upload.start", route: "/api/materials" }, async (student, db, log) => {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      log.set({ reason: "not-json" });
      return reply(400, { error: "Send the upload's details as JSON." });
    }
    const parsed = UploadRequest.safeParse(raw);
    if (!parsed.success) {
      const issues = z.flattenError(parsed.error).fieldErrors;
      log.set({ reason: "invalid", fields: Object.keys(issues) });
      return reply(400, { error: "Those aren't an upload's details.", issues });
    }
    log.set({ courseId: parsed.data.courseId });
    if (stagedPipeline() && !parsed.data.admissionId) {
      parsed.data.admissionId = crypto.randomUUID();
      await singleton(db, student.id, parsed.data.courseId, parsed.data.admissionId, parsed.data.filename, "browser", { again: !!parsed.data.again });
      await pipelineRpc(db, "charge_item", { ownerId: student.id, itemId: parsed.data.admissionId });
    } else if (stagedPipeline() && parsed.data.admissionId) {
      // Only a browser admission may be sent from here, and it carries the upload receipt
      // (charge_item is idempotent; it no longer counts uploads): a Canvas, text or web item's id can't be sent here.
      const { data: item, error } = await db.from("pipeline_items").select("source").eq("id", parsed.data.admissionId).eq("owner_id", student.id).maybeSingle();
      if (error) throw new Error(`Couldn't read the upload admission: ${error.message}`);
      if (!item || item.source !== "browser") {
        log.set({ reason: "no-admission" });
        return reply(404, { error: "No such upload admission." });
      }
      await pipelineRpc(db, "charge_item", { ownerId: student.id, itemId: parsed.data.admissionId });
    }
    // No daily upload limit (owner, 2026-11-24): the pages and tokens a day bound the model work.
    const started = await log.step("start", () => startUpload(db, student.id, parsed.data));
    // startUpload answers with a message only (no code), so an admission refusal is told by its text.
    if (started.status >= 400) log.set({ reason: started.status === 404 && "error" in started.body && /admission/.test(started.body.error) ? "no-admission" : started.status === 429 ? "admission-cancelled" : uploadRefusal(started.status) });
    else if ("material" in started.body) log.set({ materialId: started.body.material.id });
    else if ("duplicate" in started.body) log.set({ materialId: started.body.duplicate.id, duplicate: true });
    return uploadReply(db, student.id, started, parsed.data.admissionId);
  });
}
