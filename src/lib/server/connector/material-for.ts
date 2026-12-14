/**
 * material_for (docs/superpowers/specs/2026-11-10-cram-mode-contracts.md, section 4): each
 * objective's anchored pages (pagesFor in src/lib/pipeline/topup.ts, the same materials order), at
 * most 6 per objective, each page's text cut at 2,500 characters, never from a held-back or removed
 * material; heldBack counts the held-back materials skipped. No model calls. Only the pages of the
 * live materials the objectives need are read (`materialsToRead`), never a held-back one's.
 *
 * A material stored whole (one page: text from the chat, 2026-12-13) is sent once in `materials`, however
 * many objectives cite it, all the reply's whole materials sharing `REPLY_CHARS`; one that doesn't fit
 * carries `nextChar`, and `continueFrom` ({ materialId, fromChar }) reads on from there.
 */
import type { MaterialFor } from "@/lib/connector/mcp";
import { type MaterialPiece, heldBackAmong, materialsToRead, piecesFor } from "@/lib/connector/material-pieces";
import { REPLY_CHARS, jsonChars, textWindow } from "@/lib/connector/text-window";
import { QUOTE_CONTEXT, excerptAround } from "@/lib/material/quote";
import type { MaterialPages, Objective } from "@/lib/data";
import { LIMITS } from "@/lib/limits";
import { materialFromRow, objectiveFromRow, topicFromRow } from "@/lib/supabase/app-rows";
import type { OrcaSupabase } from "@/lib/supabase/server";

/** A merged objective's survivor (its pages are the survivor's); the objective itself when it isn't merged. */
function survivor(id: string, byId: ReadonlyMap<string, Objective>): Objective | undefined {
  let o = byId.get(id);
  for (let i = 0; o?.mergedInto && i < 50; i++) o = byId.get(o.mergedInto);
  return o;
}

/** A whole material's share of a reply: its text from `fromChar`, and `nextChar` when more follows. */
function wholeLine(materialId: string, filename: string, text: string, fromChar: number, budget: number): NonNullable<MaterialFor["materials"]>[number] {
  const w = textWindow(text, fromChar, budget);
  return { materialId, filename, fromChar, totalChars: text.length, text: w.text, ...(w.nextChar !== undefined ? { nextChar: w.nextChar } : {}) };
}

/** How much text a quoted excerpt keeps around each quote, tried in turn until an objective's pieces fit a reply. */
const CONTEXTS = [QUOTE_CONTEXT, 2_000, 1_000, 400, 0];

/** One objective's line made to fit `budget`: its quoted excerpts cut again with less text around each quote. */
function fitted(line: { objectiveId: string; pieces: MaterialPiece[] }, budget: number, pages: Readonly<Record<string, MaterialPages>>): { objectiveId: string; pieces: MaterialPiece[] } {
  for (const context of CONTEXTS) {
    const pieces = line.pieces.map((p) => ("quoted" in p ? { ...p, text: excerptAround(pages[p.materialId][0].text, p.quoted, context) } : p));
    const out = { ...line, pieces };
    if (jsonChars(out) + 1 <= budget || context === 0) return out;
  }
  return line;
}

export async function materialFor(db: OrcaSupabase, ownerId: string, courseId: string, objectiveIds: string[], continueFrom?: { materialId: string; fromChar: number }): Promise<MaterialFor | { error: string } | null> {
  const { data: course, error } = await db.from("courses").select("id").eq("owner_id", ownerId).eq("id", courseId).is("deleted_at", null).maybeSingle();
  if (error) throw new Error(`Couldn't read the course: ${error.message}`);
  if (!course) return null;
  const [objectives, topics, materials] = await Promise.all([
    db.from("objectives").select().eq("owner_id", ownerId).eq("course_id", courseId),
    db.from("topics").select().eq("owner_id", ownerId).eq("course_id", courseId),
    // Ready materials only: a removed one has no pages and is never read.
    db.from("materials").select().eq("owner_id", ownerId).eq("course_id", courseId).eq("status", "ready").order("created_at"),
  ]);
  for (const r of [objectives, topics, materials]) if (r.error) throw new Error(`Couldn't read the course: ${r.error.message}`);

  const byId = new Map((objectives.data ?? []).map((o) => [o.id, objectiveFromRow(o)]));
  const topicById = new Map((topics.data ?? []).map((t) => [t.id, topicFromRow(t)]));
  const live = (materials.data ?? []).map(materialFromRow);
  // Each requested id resolved to a live objective (a merged one to its survivor); archived or unknown ones get no pieces.
  const resolved = objectiveIds.map((id) => {
    const o = survivor(id, byId);
    return { id, objective: o && o.review !== "archived" ? o : undefined };
  });
  const wanted = resolved.flatMap((r) => (r.objective ? [r.objective] : []));

  // Reading on in one material sent whole: only a live, not held-back material of this course stored as one page.
  if (continueFrom) {
    const m = live.find((x) => x.id === continueFrom.materialId);
    if (!m || m.heldBack) return { error: "That isn't a live material of this course (held-back exams are read with vault_material)." };
    const { data, error: pagesError } = await db.from("material_pages").select("n, text").eq("owner_id", ownerId).eq("material_id", m.id).order("n").limit(2);
    if (pagesError) throw new Error(`Couldn't read the material's pages: ${pagesError.message}`);
    if (!m.storedWhole || data.length !== 1) return { error: "That material has pages: its pieces come by objective, with their page numbers." };
    if (continueFrom.fromChar > data[0].text.length) return { error: `fromChar is past the material's end (${data[0].text.length} characters): use a reply's nextChar.` };
    return { objectives: [], materials: [wholeLine(m.id, m.filename, data[0].text, continueFrom.fromChar, REPLY_CHARS)], heldBack: 0 };
  }

  const pages: Record<string, MaterialPages> = {};
  await Promise.all(
    materialsToRead(wanted, live).map(async (materialId) => {
      const { data, error: pagesError } = await db.from("material_pages").select("n, text").eq("owner_id", ownerId).eq("material_id", materialId).order("n").limit(LIMITS.pagesPerFile);
      if (pagesError) throw new Error(`Couldn't read the material's pages: ${pagesError.message}`);
      if (data.length) pages[materialId] = data.map((p) => ({ n: p.n, text: p.text }));
    }),
  );
  const src = { materials: live, pages };
  const all = resolved.map(({ id, objective }) => ({ objectiveId: id, pieces: objective ? piecesFor(objective, topicById.get(objective.topicId), src) : [] }));
  // One reply holds what MCP clients take (REPLY_CHARS, as JSON): objectives whose pieces don't fit after the first are
  // named in `moreObjectiveIds`, to ask for again, never cut off unsaid. The first always goes: when even it is too
  // big (many quoted places), its excerpts keep less text around each quote, down to the quotes themselves.
  const lines: typeof all = [];
  let budget = REPLY_CHARS - jsonChars({ objectives: [], materials: [], moreObjectiveIds: all.map((l) => l.objectiveId), heldBack: 0 });
  for (const l of all) {
    const line = lines.length ? l : fitted(l, budget, pages);
    if (lines.length && jsonChars(line) + 1 > budget) break;
    lines.push(line);
    budget -= jsonChars(line) + 1;
  }
  const more = all.slice(lines.length).map((l) => l.objectiveId);
  // Each material sent whole goes in once, in the order first cited, with what's left of the reply's budget.
  budget = Math.max(0, budget);
  const whole: NonNullable<MaterialFor["materials"]> = [];
  for (const piece of lines.flatMap((l) => l.pieces)) {
    if (!("whole" in piece) || whole.some((x) => x.materialId === piece.materialId)) continue;
    const frame = jsonChars({ ...wholeLine(piece.materialId, piece.filename, "", 0, 0), totalChars: 1e7, nextChar: 1e7 }) + 1;
    const line = wholeLine(piece.materialId, piece.filename, pages[piece.materialId][0].text, 0, Math.max(0, budget - frame));
    budget -= frame + jsonChars(line.text) - 2;
    whole.push(line);
  }
  return { objectives: lines, ...(whole.length ? { materials: whole } : {}), ...(more.length ? { moreObjectiveIds: more } : {}), heldBack: heldBackAmong(wanted, live) };
}
