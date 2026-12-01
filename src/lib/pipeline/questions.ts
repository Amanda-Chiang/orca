/** Question helpers shared by the pipeline and the store. */

import type { Material } from "../data.ts";

/**
 * A syllabus names the course's topics and when they're taught but teaches none of them (2026-12-01:
 * a dive written from a lecture list asked which lecture covers capacitors). Questions are written from
 * a lecture or notes that teach the objective when there is one; written from a syllabus, they treat it
 * as the topic and the course's scope only: a standard question on the skill from general knowledge,
 * with no anchor (`unanchored`), never about the syllabus itself (owner, 2026-12-01).
 */
export const topicsOnly = (m: Pick<Material, "type">): boolean => m.type === "Syllabus";

/**
 * The key for spotting a question the course already has: case, Unicode forms and spacing don't
 * matter, symbols do ("a + ac" and "a + a'c" stay different). A duplicate check, never an id.
 */
export function promptKey(prompt: string) {
  return prompt
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s*([^\p{L}\p{N}\s])\s*/gu, "$1")
    .replace(/\s+/g, " ")
    .replace(/[.?!]+$/, "")
    .trim();
}

/**
 * How many questions an upload writes per objective (owner, 2026-10-18; was 6): enough for a first
 * attempt and a retry. More are written as the student practises (`TOP_UP_RULES` in topup.ts), so
 * objectives never studied don't cost a stock of questions, and the upload finishes sooner.
 */
export const QUESTIONS_PER_OBJECTIVE = 2;
