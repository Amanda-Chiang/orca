/**
 * The connector's `add_topics` (owner, 2026-12-13): the student's Claude builds the course's topics and
 * their objectives, so Orca's model isn't called (the chat's tokens, not Orca's). add_material from the chat
 * stores material without building from it; this is how its topics and objectives are made.
 *
 * Duplicates are checked as an upload checks them, Claude standing in for the reconcile call
 * (src/lib/course/chat-topics.ts): an exact name is reused, or refused when the student rejected it; a
 * close one is held back and returned as `possibleDuplicates` for Claude to judge and send again. The rest
 * is planned by `planWeakSpots` (src/lib/course/weak-spots.ts): proposed, `added_by = 'connector'`, from the
 * material (with the pages Claude named, or the place its quote was found in a material stored whole) or
 * inferred. Nothing is flagged and no questions are written. The
 * reply lists everything made, by name, so Claude tells the student, who has it reject what isn't needed.
 */
import { randomUUID } from "node:crypto";
import type { AddTopicsResult } from "@/lib/connector/mcp";
import { type ChatObjective, type ChatTopic, holdLikelyDuplicates } from "@/lib/course/chat-topics";
import { pendingReview } from "@/lib/course/review";
import { findQuote } from "@/lib/material/quote";
import { planWeakSpots, type WeakSpotInput } from "@/lib/course/weak-spots";
import type { MaterialType } from "@/lib/data";
import { withFreshStructure } from "@/lib/jobs/jobs";
import { supabaseJobStore } from "@/lib/server/job-store";
import { logEvent } from "@/lib/server/log";
import { isEmpty, structureRows } from "@/lib/supabase/app-rows";
import type { OrcaSupabase } from "@/lib/supabase/server";

export const ADD_TOPICS_NOTE =
  "Tell the student, as a short list, every topic and objective created (and any refused, with why). They're in Orca's " +
  "Review for the student to keep or delete; if the student wants any gone, reject it with edit_topics or edit_objectives.";

export const DUPLICATES_NOTE =
  "possibleDuplicates were not added: each is close to something the course has. For each, decide: the same as a live match " +
  "(don't add it; use that one, e.g. its topicId), the same as a rejected match (the student deleted it: drop it), or new " +
  "(send it again with notDuplicateOf listing the matches' ids).";

/** Planned against the course as read and saved against that read; another writer in between (another call, an upload's commit) means a fresh read and plan, so an exact name made meanwhile is reused, not made twice. */
export function addTopics(db: OrcaSupabase, ownerId: string, courseId: string, topics: ChatTopic[]): Promise<AddTopicsResult | { error: string; code?: string }> {
  return withFreshStructure(() => addTopicsOnce(db, ownerId, courseId, topics),
  (n) => logEvent("warn", "connector.structure-retry", { source: "connector", provider: "connector", userId: ownerId, courseId, reason: "structure-changed", data: { tool: "add_topics", attempt: n } }));
}

async function addTopicsOnce(db: OrcaSupabase, ownerId: string, courseId: string, topics: ChatTopic[]): Promise<AddTopicsResult | { error: string; code?: string }> {
  const logged = { source: "connector", provider: "connector", userId: ownerId, courseId } as const;
  const refuse = (reason: string, error: string, ids: { materialId?: string } = {}) => {
    logEvent("warn", "connector.add-topics", { ...logged, reason, ...(ids.materialId ? { ids } : {}), data: {} });
    return { error, code: reason };
  };
  const store = supabaseJobStore(db, ownerId);
  const loaded = await store.course(courseId);
  if (!loaded) return refuse("no-course", "No such course.");

  // Pages Claude names must be pages of a live material of this course; a quote must be in the material it cites.
  const cited = [...new Set(topics.flatMap((t) => t.objectives.flatMap((o) => (o.taught ? [o.taught.materialId] : []))))];
  const types = new Map<string, MaterialType>();
  const quoted = new Map<ChatObjective, { from: number; to: number; quote: string }>();
  if (cited.length) {
    const { data: materials, error } = await db.from("materials").select("id, type, held_back, stored_whole").eq("owner_id", ownerId).eq("course_id", courseId).eq("status", "ready").in("id", cited);
    if (error) throw new Error(`Couldn't read the materials: ${error.message}`);
    for (const m of materials ?? []) types.set(m.id, m.type as MaterialType);
    const missing = cited.find((id) => !types.has(id));
    if (missing) return refuse("no-material", `Nothing was added: ${missing} isn't a material of this course (use a materialId from add_material or course_state).`, { materialId: missing });
    // A held-back exam teaches nothing the student is quizzed on: its kinds of problem go on the exam's map.
    const held = (materials ?? []).find((m) => m.held_back);
    if (held) return refuse("held-back", `Nothing was added: ${held.id} is held back for a practice test, so no topics are built from it. Map the kinds of problem it asks with set_exam scope.problemTypes instead.`, { materialId: held.id });
    // How each was stored decides how it's cited: text stored whole by a quote of it, material sent as pages by page.
    const whole = new Set((materials ?? []).filter((m) => m.stored_whole).map((m) => m.id));
    const { data: pages, error: pagesError } = await db.from("material_pages").select("material_id, n").eq("owner_id", ownerId).in("material_id", cited.filter((id) => !whole.has(id)));
    if (pagesError) throw new Error(`Couldn't read the material's pages: ${pagesError.message}`);
    const have = new Set((pages ?? []).map((p) => `${p.material_id}:${p.n}`));
    const texts = new Map<string, string>();
    if (whole.size) {
      const { data, error: textError } = await db.from("material_pages").select("material_id, text").eq("owner_id", ownerId).in("material_id", [...whole]);
      if (textError) throw new Error(`Couldn't read the material: ${textError.message}`);
      for (const p of data ?? []) texts.set(p.material_id, p.text);
    }
    for (const t of topics) for (const o of t.objectives) {
      if (!o.taught) continue;
      const materialId = o.taught.materialId;
      if (!whole.has(materialId)) {
        if (o.taught.quote !== undefined || o.taught.from === undefined) return refuse("pages-needed", `Nothing was added: "${o.name}" cites a material sent as pages; give from (and to), the pages that teach it, instead of a quote.`, { materialId });
        if (!have.has(`${materialId}:${o.taught.from}`) || !have.has(`${materialId}:${o.taught.to ?? o.taught.from}`)) return refuse("no-page", `Nothing was added: "${o.name}" names pages ${o.taught.from}–${o.taught.to ?? o.taught.from}, which that material doesn't have.`, { materialId });
        continue;
      }
      if (o.taught.from !== undefined) return refuse("quote-needed", `Nothing was added: "${o.name}" names pages of a material stored whole, which has none; give quote, a sentence of it word for word where it's taught, instead of from and to.`, { materialId });
      if (!o.taught.quote) return refuse("quote-needed", `Nothing was added: "${o.name}" cites a material stored whole; give quote, a sentence of it word for word where it's taught.`, { materialId });
      const found = findQuote(texts.get(materialId) ?? "", o.taught.quote);
      if (!found) return refuse("no-quote", `Nothing was added: the quote for "${o.name}" isn't in that material word for word; copy a sentence from it exactly.`, { materialId });
      quoted.set(o, { ...found, quote: o.taught.quote });
    }
  }

  const before = loaded.structure;
  const { clean, held } = holdLikelyDuplicates(before, topics);
  // One spot per objective, in order; a new topic's later objectives find it by name, so it's made once.
  const spots: WeakSpotInput[] = clean.flatMap((t) =>
    t.objectives.map((o) => ({
      objective: o.name,
      ...("topicId" in t ? { topicId: t.topicId } : { newTopic: t.newTopic }),
      ...(o.taught ? { taught: { materialId: o.taught.materialId, materialType: types.get(o.taught.materialId)!, ...(o.taught.from !== undefined ? { from: o.taught.from, to: o.taught.to ?? o.taught.from } : {}), ...(quoted.has(o) ? { quoted: quoted.get(o)! } : {}) } } : {}),
    })),
  );
  const { after, outcomes } = planWeakSpots(before, spots, randomUUID);
  const rows = structureRows(before, { ...before, topics: after.topics, objectives: after.objectives });
  if (!isEmpty(rows)) await store.save(courseId, rows, loaded.revision);

  const topicName = new Map(after.topics.map((t) => [t.id, t.name]));
  let i = 0;
  const made: AddTopicsResult["topics"] = clean.map((t) => {
    const outs = t.objectives.map((o) => ({ name: o.name, outcome: outcomes[i++] }));
    // The topic the objectives were filed under (an existing objective matched elsewhere stays in its own topic).
    const placed = outs.find((o) => o.outcome.status === "created")?.outcome;
    const topicId = placed?.status === "created" ? placed.topicId : "topicId" in t ? t.topicId : null;
    return {
      index: t.index,
      topicId,
      name: topicId ? (topicName.get(topicId) ?? null) : "newTopic" in t ? t.newTopic.name : null,
      created: outs.some((o) => o.outcome.status === "created" && o.outcome.newTopic),
      objectives: outs.map(({ name, outcome }) => (outcome.status === "refused" ? { name, status: "refused" as const, reason: outcome.reason } : { name, status: outcome.status, objectiveId: outcome.objectiveId })),
    };
  });
  const counts = {
    topics: made.filter((t) => t.created).length,
    created: outcomes.filter((o) => o.status === "created").length,
    existing: outcomes.filter((o) => o.status === "existing").length,
    refused: outcomes.filter((o) => o.status === "refused").length,
    held: held.length,
    anchored: spots.filter((s) => s.taught).length,
    quoted: quoted.size,
  };
  logEvent("info", "connector.add-topics", { ...logged, data: counts });
  const note = [counts.created || counts.refused ? ADD_TOPICS_NOTE : "", held.length ? DUPLICATES_NOTE : ""].filter(Boolean).join(" ") || "Nothing new: every objective was already in the course.";
  return { topics: made, possibleDuplicates: held, toReview: pendingReview(after.topics, after.objectives).count, note };
}
