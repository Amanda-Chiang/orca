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

export async function addTopics(db: OrcaSupabase, ownerId: string, courseId: string, topics: ChatTopic[]): Promise<AddTopicsResult | { error: string; code?: string }> {
  const logged = { source: "connector", provider: "connector", userId: ownerId, courseId } as const;
  const refuse = (reason: string, error: string) => {
    logEvent("warn", "connector.add-topics", { ...logged, reason, data: {} });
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
    const { data: materials, error } = await db.from("materials").select("id, type").eq("owner_id", ownerId).eq("course_id", courseId).eq("status", "ready").in("id", cited);
    if (error) throw new Error(`Couldn't read the materials: ${error.message}`);
    for (const m of materials ?? []) types.set(m.id, m.type as MaterialType);
    const missing = cited.find((id) => !types.has(id));
    if (missing) return refuse("no-material", `Nothing was added: ${missing} isn't a material of this course (use a materialId from add_material or course_state).`);
    const { data: pages, error: pagesError } = await db.from("material_pages").select("material_id, n").eq("owner_id", ownerId).in("material_id", cited);
    if (pagesError) throw new Error(`Couldn't read the material's pages: ${pagesError.message}`);
    const have = new Set((pages ?? []).map((p) => `${p.material_id}:${p.n}`));
    const pageCount = new Map<string, number>();
    for (const p of pages ?? []) pageCount.set(p.material_id, (pageCount.get(p.material_id) ?? 0) + 1);
    // A material stored whole is cited by a quote of it, found once here (src/lib/material/quote.ts).
    const whole = cited.filter((id) => pageCount.get(id) === 1);
    const texts = new Map<string, string>();
    if (whole.length && topics.some((t) => t.objectives.some((o) => o.taught && o.taught.from === undefined))) {
      const { data, error: textError } = await db.from("material_pages").select("material_id, text").eq("owner_id", ownerId).in("material_id", whole);
      if (textError) throw new Error(`Couldn't read the material: ${textError.message}`);
      for (const p of data ?? []) texts.set(p.material_id, p.text);
    }
    for (const t of topics) for (const o of t.objectives) {
      if (!o.taught) continue;
      if (o.taught.from !== undefined) {
        if (!have.has(`${o.taught.materialId}:${o.taught.from}`) || !have.has(`${o.taught.materialId}:${o.taught.to ?? o.taught.from}`)) return refuse("no-page", `Nothing was added: "${o.name}" names pages ${o.taught.from}–${o.taught.to ?? o.taught.from}, which that material doesn't have (a material stored whole has no pages: cite it with a quote instead).`);
        continue;
      }
      const text = texts.get(o.taught.materialId);
      if (text === undefined) return refuse("pages-needed", `Nothing was added: "${o.name}" cites a material sent as pages without them; give from (and to) instead of a quote.`);
      if (!o.taught.quote) return refuse("quote-needed", `Nothing was added: "${o.name}" cites a material stored whole; give quote, a sentence of it word for word where it's taught.`);
      const found = findQuote(text, o.taught.quote);
      if (!found) return refuse("no-quote", `Nothing was added: the quote for "${o.name}" isn't in that material word for word; copy a sentence from it exactly.`);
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
  if (!isEmpty(rows)) await store.save(courseId, rows);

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
