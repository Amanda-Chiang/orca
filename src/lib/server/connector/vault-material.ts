/**
 * vault_material (plan `docs/superpowers/plans/2026-11-22-tutor-memory-and-exam-map.md`, Phase 1):
 * a held-back past or practice exam's pages for the student's Claude to plan from, marked
 * do-not-reveal. "Hidden from the student" isn't "hidden from the tutor" (owner, 2026-11-22: a day
 * and a half of the Circuit Analysis cram went to the wrong topics because Claude couldn't read the
 * practice exam). The one exam an exam's scope reserves stays unread until the student sits it
 * timed (`forMock`). Only held-back, ready materials of the student's own course are returned. No
 * model calls.
 */
import type { VaultMaterial } from "@/lib/connector/mcp";
import type { ExamScope, MaterialType } from "@/lib/data";
import { REPLY_CHARS, jsonChars, textWindow } from "@/lib/connector/text-window";
import { LIMITS } from "@/lib/limits";
import type { OrcaSupabase } from "@/lib/supabase/server";

/**
 * A reply carries the exam from `fromPage` (and `fromChar` in it) for as much as one tool reply holds
 * (`REPLY_CHARS`, the bound every connector reply shares, set by what MCP clients accept), whole pages
 * while they fit. A page that doesn't fit ends the reply, in part when it's the reply's first, with
 * `nextPage` / `nextChar` to go on from (2026-12-13: replaced 8 pages a call, each cut at 4,000
 * characters, which lost the rest of a long page and nearly all of an exam stored whole).
 */

export const DO_NOT_REVEAL =
  "For your planning only. Don't show the student these problems or their solutions, quote them, or walk through them: " +
  "name the kinds of problem, record them as scope.problemTypes, and write your own problems of the same kinds.";

export async function vaultMaterial(db: OrcaSupabase, ownerId: string, courseId: string, materialId: string, options: { fromPage?: number; fromChar?: number; forMock?: boolean }): Promise<VaultMaterial | { error: string }> {
  const { data: course, error } = await db.from("courses").select("id").eq("owner_id", ownerId).eq("id", courseId).is("deleted_at", null).maybeSingle();
  if (error) throw new Error(`Couldn't read the course: ${error.message}`);
  if (!course) return { error: "No such course." };
  const { data: material, error: materialError } = await db.from("materials").select("id, filename, type, held_back, status").eq("owner_id", ownerId).eq("course_id", courseId).eq("id", materialId).maybeSingle();
  if (materialError) throw new Error(`Couldn't read the material: ${materialError.message}`);
  if (!material || material.status !== "ready" || !material.held_back) return { error: "That isn't a held-back exam in this course's vault. Use a materialId from course_state's vault; other materials come through material_for." };

  const { data: exams, error: examsError } = await db.from("exams").select("scope").eq("owner_id", ownerId).eq("course_id", courseId);
  if (examsError) throw new Error(`Couldn't read the exams: ${examsError.message}`);
  const reserved = (exams ?? []).some((e) => (e.scope as unknown as ExamScope | null)?.reservedMaterialId === materialId);
  if (reserved && !options.forMock) return { error: "This exam is reserved: it stays unread until the student sits it timed, so their score on it is a real measure. Read the other exams in the vault, or pass forMock true when the student is sitting it now." };

  const from = options.fromPage ?? 1;
  const [{ data: pages, error: pagesError }, { count, error: countError }] = await Promise.all([
    db.from("material_pages").select("n, text").eq("owner_id", ownerId).eq("material_id", materialId).gte("n", from).order("n").limit(LIMITS.pagesPerFile),
    db.from("material_pages").select("n", { count: "exact", head: true }).eq("owner_id", ownerId).eq("material_id", materialId),
  ]);
  if (pagesError || countError) throw new Error(`Couldn't read the material's pages: ${(pagesError ?? countError)!.message}`);
  const totalPages = count ?? 0;
  // Whole pages while they fit; a page that doesn't is the reply's last, in part when it's the first (nextChar says where it stops).
  // The budget is the reply's JSON size: what the note, ids and each page's own fields take comes off it first.
  const note = options.forMock ? "The student is sitting this timed: give the problems as written, no hints, then grade it and record each problem with log_evidence." : DO_NOT_REVEAL;
  const out: VaultMaterial["pages"] = [];
  let budget = REPLY_CHARS - jsonChars({ materialId, filename: material.filename, type: material.type, pages: [], nextPage: 1e6, nextChar: 1e7, totalPages, doNotReveal: true, note });
  let next: { nextPage: number; nextChar?: number } | null = null;
  for (const [i, p] of (pages ?? []).entries()) {
    const start = i === 0 && p.n === from ? (options.fromChar ?? 0) : 0;
    const frame = jsonChars({ n: p.n, text: "", fromChar: start }) + 1;
    const rest = jsonChars(p.text.slice(start)) - 2;
    if (rest + frame > budget && out.length) {
      next = { nextPage: p.n };
      break;
    }
    const w = textWindow(p.text, start, budget - frame);
    out.push({ n: p.n, text: w.text, ...(start ? { fromChar: start } : {}) });
    budget -= frame + jsonChars(w.text) - 2;
    if (w.nextChar !== undefined) {
      next = { nextPage: p.n, nextChar: w.nextChar };
      break;
    }
  }
  return {
    materialId,
    filename: material.filename,
    type: material.type as MaterialType,
    pages: out,
    ...(next ?? {}),
    totalPages,
    doNotReveal: true,
    note,
  };
}
