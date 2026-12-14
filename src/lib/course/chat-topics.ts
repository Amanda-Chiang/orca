/**
 * Topics and objectives the student's Claude builds in the chat (the connector's `add_topics`, owner
 * 2026-12-13), checked for duplicates as Orca's uploads check theirs, with Claude in the model's place:
 * an exact name is reused or refused by `planWeakSpots` (match.ts `exactMatch`); a close one (`similar`)
 * is held back, not made, and sent to Claude with what it's close to. Claude sends it again with
 * `notDuplicateOf` naming those ids when it's new, uses the existing one when it's the same, and drops
 * it when the student rejected that one. Pure.
 */
import type { Objective, Topic } from "../data.ts";
import { exactMatch, type Named, similar } from "./match.ts";

export interface ChatObjective {
  /** A "can do X" statement, cleaned and screened. */
  name: string;
  /**
   * The stored material that teaches it: the pages when it has pages of its own, else a sentence of it
   * quoted word for word (a material stored whole); checked by the caller.
   */
  taught?: { materialId: string; from?: number; to?: number; quote?: string };
  /** Existing objectives Claude compared it with and found different. */
  notDuplicateOf?: string[];
}

export type ChatTopic = ({ topicId: string } | { newTopic: { name: string; summary: string }; notDuplicateOf?: string[] }) & { objectives: ChatObjective[] };

export interface HeldDuplicate {
  kind: "topic" | "objective";
  /** The name Claude sent. */
  name: string;
  /** For an objective: the topic it was sent under (its name). */
  topic?: string;
  /** What it's close to: live ones to reuse, rejected ones the student deleted. */
  matches: Array<{ id: string; name: string; topic?: string; rejected: boolean }>;
}

/** Names only: a description would dilute the share of words a short name has in common. */
const named = <T extends Named>(xs: readonly T[]): Named[] => xs.map((x) => ({ id: x.id, name: x.name, review: x.review, ...(x.mergedInto ? { mergedInto: x.mergedInto } : {}), ...(x.archivedWithMaterial ? { archivedWithMaterial: true as const } : {}) }));

/** Split what Claude sent into what can be made now and what's close to something the course has. */
export function holdLikelyDuplicates(structure: { topics: readonly Topic[]; objectives: Readonly<Record<string, Objective>> }, topics: readonly ChatTopic[]): { clean: Array<ChatTopic & { index: number }>; held: HeldDuplicate[] } {
  const topicItems = named(structure.topics);
  const objectiveItems = named(Object.values(structure.objectives));
  const topicName = new Map(structure.topics.map((t) => [t.id, t.name]));
  const objectiveTopic = (id: string) => topicName.get(structure.objectives[id]?.topicId ?? "");
  const clean: Array<ChatTopic & { index: number }> = [];
  const held: HeldDuplicate[] = [];

  for (const [index, t] of topics.entries()) {
    const label = "topicId" in t ? (topicName.get(t.topicId) ?? "") : t.newTopic.name;
    if ("newTopic" in t && !exactMatch([t.newTopic.name], topicItems)) {
      const skip = new Set(t.notDuplicateOf ?? []);
      const close = similar({ name: t.newTopic.name }, topicItems).filter((x) => !skip.has(x.id));
      if (close.length) {
        held.push({ kind: "topic", name: t.newTopic.name, matches: close.map((x) => ({ id: x.id, name: x.name, rejected: x.review === "archived" })) });
        continue;
      }
    }
    const keep: ChatObjective[] = [];
    for (const o of t.objectives) {
      if (exactMatch([o.name], objectiveItems)) {
        keep.push(o);
        continue;
      }
      const skip = new Set(o.notDuplicateOf ?? []);
      const close = similar({ name: o.name }, objectiveItems).filter((x) => !skip.has(x.id));
      if (close.length) held.push({ kind: "objective", name: o.name, topic: label, matches: close.map((x) => ({ id: x.id, name: x.name, ...(objectiveTopic(x.id) ? { topic: objectiveTopic(x.id) } : {}), rejected: x.review === "archived" })) });
      else keep.push(o);
    }
    if (keep.length) clean.push({ ...t, objectives: keep, index });
  }
  return { clean, held };
}
