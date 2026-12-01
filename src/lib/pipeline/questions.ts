/** Question helpers shared by the pipeline and the store. */

import type { Material } from "../data.ts";

/**
 * Whether questions may be written from this material. A syllabus names topics and when they're taught
 * but teaches none of them, so questions written from it test the course's schedule ("which lecture
 * covers capacitors?") instead of the skill (2026-12-01, a dive question built from a lecture list). It
 * still maps topics and objectives. A held-back material is kept fresh for a practice test.
 */
export const writesQuestions = (m: Pick<Material, "type" | "heldBack">): boolean => m.type !== "Syllabus" && !m.heldBack;

/** Why an objective named only in the syllabus gets no questions, as the run's left-out list says it. */
export const SYLLABUS_ONLY_REASON = "it's only named in the syllabus, which lists topics but doesn't teach them; add the lecture or notes that teach it";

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
