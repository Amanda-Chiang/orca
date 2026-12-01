import { z } from "zod";
import { UPLOAD_MIMES } from "@/lib/material/kind";
import { processUpload } from "@/lib/server/materials";
import { forStudent, reply } from "@/lib/server/student";
import { uploadRefusal, uploadReply } from "@/lib/server/upload-reply";

/**
 * POST → read an uploaded file on the server into its pages (`material_pages`), once it's in
 * Storage, then start building its questions. 200 { material, pages, hidden, generation } (again
 * on a repeat; `generation` in src/lib/server/jobs/start.ts), 200 { duplicate } when the course
 * already has this file (unless the body says { again: true }: then it's a new copy), 404 not yours, 409 not uploaded yet or being read, 413/415/422 a file Orca
 * won't read (the material is marked failed with why). See `src/lib/server/materials.ts`.
 */
export const runtime = "nodejs";
// Reading a 150-page deck takes a few seconds; with ORCA_JOBS=inline the job that builds the
// questions then runs after the response, within this budget (production uses Trigger.dev).
export const maxDuration = 300;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return forStudent(request, { event: "upload.start", route: "/api/materials/[id]/process" }, async (student, db, log) => {
    if (!z.uuid().safeParse(id).success) {
      log.set({ reason: "no-material" });
      return reply(404, { error: "No such upload." });
    }
    log.set({ materialId: id });
    // { again: true }: the student chose "Upload again" for a file the course already has.
    const body = (await request.json().catch(() => null)) as { again?: unknown; admissionId?: unknown } | null;
    // The material's latest upload run before this call: a failed one is requeued by the job start below, so this is a retry.
    const { data: prior, error: priorError } = await db.from("pipeline_runs").select("status").eq("owner_id", student.id).eq("material_id", id).eq("kind", "upload").order("at", { ascending: false }).limit(1).maybeSingle();
    if (priorError) throw new Error(`Couldn't read the material's runs: ${priorError.message}`);
    const out = await log.step("process", () => processUpload(db, student.id, id, { again: body?.again === true }));
    if (out.status !== 200) {
      log.set({ reason: out.status === 404 ? "no-material" : uploadRefusal(out.status) });
    } else if ("pages" in out.body) {
      // The row now holds what was read: its size and mime are the real ones.
      const { data: m, error: mError } = await db.from("materials").select("course_id, type, mime, size_bytes, held_back, handwritten").eq("owner_id", student.id).eq("id", id).maybeSingle();
      if (mError) throw new Error(`Couldn't read the material: ${mError.message}`);
      log.set({ courseId: m?.course_id });
      const kind = (Object.keys(UPLOAD_MIMES) as Array<keyof typeof UPLOAD_MIMES>).find((k) => UPLOAD_MIMES[k] === m?.mime);
      if (prior?.status === "failed") log.milestone("upload.retry", { scope: "run" }, { materialId: id });
      // A run already exists and didn't fail: a repeated request for a file already read, not a start.
      else if (!prior && m && kind) log.milestone("upload.start", { kind, via: "file", materialType: m.type, pages: out.body.pages.length, bytes: m.size_bytes ?? null, heldBack: m.held_back, handwritten: m.handwritten }, { materialId: id });
    } else if ("duplicate" in out.body) log.set({ duplicate: true });
    return uploadReply(db, student.id, out, z.uuid().safeParse(body?.admissionId).success ? String(body?.admissionId) : undefined);
  });
}
