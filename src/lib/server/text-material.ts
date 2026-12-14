import { stagedPipeline, pipelineRpc } from "./staged/db";
import { singleton } from "./staged/admission";
/**
 * Pasted text (or a public AI-chat link) as material: what `POST /api/materials/text` does once the
 * request is parsed, shared with the connector's `add_material` (docs/superpowers/specs/
 * 2026-11-10-cram-mode-contracts.md, section 4) so both store the text the same way. Owner,
 * 2026-11-07: one paste box; the type decides how it's read. Only an "AI chat" gets the transcript
 * treatment (speakers labelled, the header that tells the model how to weigh them); any other text
 * is stored as it was pasted. The result carries the HTTP status the route answers with.
 */
import { createHash } from "node:crypto";
import type { Material, MaterialType } from "@/lib/data";
import { aiChatFilename, chatPages, chatTextFromHtml, isAIChatHost, isPublicAIChatUrl, normaliseAIChatTranscript, pastedFilename, spokenChars, textPages } from "@/lib/material/ai-chat";
import { LIMITS } from "@/lib/limits";
import { sanitize } from "@/lib/untrusted/sanitize";
import { materialFromRow } from "@/lib/supabase/app-rows";
import { type Generation, startUploadJob } from "@/lib/server/jobs/start";
import { fetchPublicPage } from "@/lib/server/public-page";
import { rateLimit, type RateVerdict } from "@/lib/server/rate-limit";
import { ownsCourse } from "@/lib/server/student";
import { addMaterialWithPages } from "@/lib/server/material-insert";
import type { OrcaSupabase } from "@/lib/supabase/server";

export interface TextMaterialInput {
  courseId: string;
  type: MaterialType;
  assigned: string | null;
  due: string | null;
  /** The text as pasted (trimmed); or `url`, a public AI-chat link. */
  text?: string;
  /**
   * Material with pages of its own (the connector's add_material, 2026-12-13): stored page for page under
   * the numbers given (ascending, unique), so the pipeline's places and anchors cite the pages the student
   * sees. Text, by contrast, is cut into pages by size (`textPages`). Not for an AI chat.
   */
  pages?: Array<{ n: number; text: string }>;
  url?: string;
  /** Kept for a practice test: mapped to objectives, never used to write questions, never shown (section 5, hold-back). */
  heldBack: boolean;
  /** What to call it; else named after the type and the day ("Syllabus (pasted), Nov 7"). */
  filename?: string;
  /**
   * false: store the material and its pages, start no upload job (the connector's add_material, owner
   * 2026-12-13: the student's Claude builds the topics and objectives with add_topics, so Orca's model isn't
   * spent on it). Default true.
   */
  build?: boolean;
  /**
   * true: the text is stored whole, as one page, never cut by length (the connector's add_material, owner
   * 2026-12-13: text with no pages of its own gets no artificial ones; citations name the material, not a
   * page). Bounded like a paged material (`pagesPerFile` × `pageChars`). Default false.
   */
  whole?: boolean;
}

export type TextMaterialOutcome =
  | { status: 201; body: { material: Material; pages: Array<{ n: number; text: string }>; generation: Generation | null } }
  | { status: 200; body: { duplicate: { id: string; filename: string }; generation: Generation | null } }
  | { status: 429; body: { error: string; retryAfterSeconds: number }; verdict: Extract<RateVerdict, { ok: false }> }
  /** `reason`: the refusal's code for the log line (no-course, chat-pages, pages-order, too-large, ...). */
  | { status: 400 | 404 | 413 | 422 | 500; body: { error: string }; reason: TextMaterialRefusal; /** A database failure behind a 500, for the log line's error fields. */ cause?: unknown };

export type TextMaterialRefusal = "no-course" | "not-chat-link" | "unreadable" | "too-large" | "chat-pages" | "pages-order" | "page-too-long" | "pages-empty" | "save-failed" | "error";

export async function addTextMaterial(db: OrcaSupabase, ownerId: string, input: TextMaterialInput): Promise<TextMaterialOutcome> {
  if (!(await ownsCourse(db, ownerId, input.courseId))) return { status: 404, body: { error: "No such course." }, reason: "no-course" };
  const rate = await rateLimit(db, ownerId, "text");
  if (!rate.ok) return { status: 429, body: { error: rate.message, retryAfterSeconds: rate.retryAfterSeconds }, verdict: rate };

  // Named before admission, so the upload list shows the material's own name from the start.
  const filename = input.filename ? sanitize(input.filename, 255).text.trim() || pastedFilename(input.url ? "AI chat" : input.type) : input.url ? aiChatFilename(input.url) : pastedFilename(input.type);
  const build = input.build !== false;
  const admissionId = build && stagedPipeline() ? crypto.randomUUID() : undefined;
  if (admissionId) await singleton(db, ownerId, input.courseId, admissionId, filename, "text");
  let attached = false;
  try {
  let text: string;
  let sourceUrl: string | undefined;
  let type = input.type;
  let given: Array<{ n: number; text: string }> | null = null;
  if (input.pages) {
    if (type === "AI chat") return { status: 400, body: { error: "An AI chat has no pages: send its transcript as text." }, reason: "chat-pages" };
    // Stored as the model will see it (decision 13), page by page.
    given = input.pages.map((p) => ({ n: p.n, text: sanitize(p.text).text }));
    if (given.some((p, i) => !Number.isInteger(p.n) || p.n < 1 || (i > 0 && p.n <= given![i - 1].n))) return { status: 400, body: { error: "Pages go in order, each number once, from 1." }, reason: "pages-order" };
    // A page no longer than pasted text's pages, so material either way is bounded alike.
    if (given.some((p) => p.text.length > LIMITS.pageChars)) return { status: 413, body: { error: `A page is over ${LIMITS.pageChars.toLocaleString("en-US")} characters, longer than any page: send one entry per page.` }, reason: "page-too-long" };
    if (given.every((p) => p.text.trim().length === 0)) return { status: 422, body: { error: "Every page is empty: there's nothing for Orca to read." }, reason: "pages-empty" };
    // Hashed with its numbers, so the same deck sent again is found as a duplicate.
    text = given.map((p) => `[page ${p.n}]\n${p.text}`).join("\n");
  } else if (input.url) {
    if (!isPublicAIChatUrl(input.url)) return { status: 400, body: { error: "Use a public ChatGPT, Claude, or Gemini shared-chat link, or paste the text instead." }, reason: "not-chat-link" };
    sourceUrl = input.url;
    type = "AI chat";
    const page = await fetchPublicPage(sourceUrl, { allowHost: isAIChatHost, userAgent: "Orca AI-chat material importer" });
    if (!page.ok) return { status: 422, body: { error: page.reason === "unreachable" ? "Orca couldn't fetch that public AI chat. Paste its transcript instead." : page.reason === "too-big" ? "That AI chat page is too large to read. Paste its transcript instead." : "That link needs to be a publicly viewable AI chat." }, reason: "unreadable" };
    text = chatTextFromHtml(page.html);
  } else {
    text = type === "AI chat" ? normaliseAIChatTranscript(input.text ?? "") : (input.text ?? "");
  }
  const chat = type === "AI chat";
  let pages: Array<{ n: number; text: string }>;
  if (given) pages = given;
  else {
    // Stored as the model will see it (decision 13): invisible and control characters removed.
    text = sanitize(text).text;
    // Any length of text is taken (owner, 2026-11-24); a chat still needs readable turns, or its transcript wasn't found.
    if (chat ? spokenChars(text) < 80 : text.trim().length === 0) return { status: 422, body: { error: chat ? "Orca couldn't find enough readable chat text. Paste the conversation transcript instead." : "Paste some text for Orca to read." }, reason: "unreadable" };
    if (input.whole && text.length > LIMITS.pagesPerFile * LIMITS.pageChars) return { status: 413, body: { error: `This text is too long to store in one go (${text.length.toLocaleString("en-US")} characters; at most ${(LIMITS.pagesPerFile * LIMITS.pageChars).toLocaleString("en-US")}). Send it in parts, each its own material.` }, reason: "too-large" };
    pages = input.whole ? [{ n: 1, text }] : (chat ? chatPages(text) : textPages(text)).map((pageText, i) => ({ n: i + 1, text: pageText }));
  }
  // Jobs read at most this many pages of any material, so longer text is refused, never cut.
  if (pages.length > LIMITS.pagesPerFile) return { status: 413, body: { error: `This text is too long to read in one go (${pages.length} pages; Orca reads at most ${LIMITS.pagesPerFile}). Paste it in parts.` }, reason: "too-large" };
  const hash = createHash("sha256").update(text).digest("hex");
  const { data: same, error: sameError } = await db.from("materials").select("id, filename").eq("owner_id", ownerId).eq("course_id", input.courseId).eq("content_hash", hash).order("created_at").limit(1).maybeSingle();
  if (sameError) return { status: 500, body: { error: "Orca couldn't check that text." }, reason: "error", cause: sameError };
  // A material left with no pages (before add_material_with_pages, a page insert could fail after the
  // material's) isn't a copy of anything: the text is added again rather than answered "duplicate".
  let emptyCopy = false;
  if (same) {
    const { count, error: pagesError } = await db.from("material_pages").select("n", { count: "exact", head: true }).eq("owner_id", ownerId).eq("material_id", same.id);
    if (pagesError) return { status: 500, body: { error: "Orca couldn't check that text." }, reason: "error", cause: pagesError };
    emptyCopy = (count ?? 0) === 0;
  }
  if (same && !emptyCopy) {
    const generation = build ? await startUploadJob(db, ownerId, same.id, admissionId) : null;
    attached = true;
    return { status: 200, body: { duplicate: same, generation } };
  }
  const id = crypto.randomUUID();
  // The material and its pages in one transaction (2026-12-13): a failed page insert used to leave a "ready"
  // material with no pages, whose hash then answered every retry "duplicate".
  const { data, error } = await addMaterialWithPages(db, { id, owner_id: ownerId, course_id: input.courseId, filename, type, assigned: input.assigned, due: input.due, reflect: false, status: "ready", content_hash: hash, mime: "text/plain", held_back: input.heldBack, stored_whole: Boolean(input.whole) && !given }, pages);
  if (error || !data) return { status: 500, body: { error: "Orca couldn't save that text. Try again." }, reason: "save-failed", cause: error ?? new Error("add_material_with_pages returned no row") };
  const generation = build ? await startUploadJob(db, ownerId, id, admissionId) : null;
  attached = true;
  return { status: 201, body: { material: materialFromRow(data), pages, generation } };
  } finally {
    if (admissionId && !attached) await pipelineRpc(db, "ingestion", { ownerId, itemId: admissionId, action: "fail", error: "The material could not be added. Try again." });
  }
}
