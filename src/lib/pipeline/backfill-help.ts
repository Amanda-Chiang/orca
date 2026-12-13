/**
 * Hints and wrong-option notes for questions written before either existed (owner, 2026-12-01):
 * one model call per batch of a course's questions, given each question's own text (prompt,
 * options, key, explanation; not the material). The reply is held to the same checks as a newly
 * written question's hints and notes (`hintsProblem`, `optionNotesProblem`, the text validator), and
 * a part that fails is left empty rather than stored. `scripts/backfill-question-help.ts` runs it.
 * Pure; loads under plain Node.
 */
import { z } from "zod";
import type { QuizQuestion } from "../data.ts";
import { HINT, MAX_HINTS, OPTION_NOTE } from "./schemas.ts";
import { QUIZ_RUBRIC } from "./prompts.ts";
import { hintFields, hintsProblem, keptHints, keptOptionNotes, optionNoteFields, optionNotesProblem } from "./run.ts";
import { UNTRUSTED_POLICY, untrustedBlock } from "../untrusted/encode.ts";
import { validateFields } from "../untrusted/validate.ts";
import { mathProblem } from "../math-text.ts";

/** Questions per call: small enough that one bad reply costs little, large enough to share the instructions. */
export const BACKFILL_BATCH = 10;

export const BackfillOutput = z.object({
  questions: z.array(
    z.object({
      ref: z.number().int().describe("The question's ref, as given"),
      hints: z.array(z.string().describe(`One line, under ${HINT} characters.`)).describe(`1 to ${MAX_HINTS} hints in order`),
      optionNotes: z
        .array(z.string().describe(`Under ${OPTION_NOTE} characters.`))
        .nullable()
        .describe("Choice questions without notes: one per option, same order, \"\" for the right one. Otherwise null"),
    }),
  ),
});
export type BackfillOutput = z.infer<typeof BackfillOutput>;

export type BackfillQuestion = Pick<QuizQuestion, "id" | "kind" | "prompt" | "options" | "answer" | "exact" | "rubric" | "explanation" | "optionNotes" | "hints">;

/** What a question still lacks: hints (any question), notes (a choice question). */
export const needsHelp = (q: BackfillQuestion) => ({ hints: !q.hints?.length, notes: q.kind !== "Short answer" && !q.optionNotes?.length });

/** The rules of QUIZ_RUBRIC this step follows: the hints, notes and math lines. */
const RULES = QUIZ_RUBRIC.split("\n")
  .filter((l) => /^- (hints are|For multiple choice and true\/false, optionNotes|Math is LaTeX|Otherwise plain text)/.test(l))
  .join("\n");

export function backfillPrompt(batch: readonly BackfillQuestion[]): { system: string; prompt: string } {
  const system = `You add study help to quiz questions that already exist, for a college student. For each question, write its hints and, where asked, its notes on wrong options, following these rules:
${RULES}
Every question here gets at least one hint. Hints and notes rest only on the question, its key and its explanation; don't introduce facts they don't support. Never change or restate the question.
${UNTRUSTED_POLICY}`;
  const items = batch.map((q, ref) => {
    const need = needsHelp(q);
    return {
      ref,
      kind: q.kind,
      prompt: q.prompt,
      ...(q.kind === "Short answer" ? { key: q.exact?.length ? q.exact : (q.rubric?.requiredIdeas ?? []) } : { options: q.options, rightOption: q.options[q.answer] }),
      explanation: q.explanation,
      wantOptionNotes: need.notes,
    };
  });
  const prompt = `Questions (each has a ref; answer with the same refs, every question once):
${untrustedBlock("generated_question", items)}
Return { questions: [{ ref, hints, optionNotes }] }. optionNotes is null unless wantOptionNotes is true.`;
  return { system, prompt };
}

export interface BackfillResult {
  id: string;
  hints?: string[];
  optionNotes?: string[];
  /** Why a part was left out: a code and the validator's words, which may quote the text (the script prints only the code). */
  skipped: string[];
}

/** The reply, checked per question: only what passes, and only what the question lacked, is returned. */
export function checkBackfill(batch: readonly BackfillQuestion[], reply: BackfillOutput): BackfillResult[] {
  return batch.map((q, ref) => {
    const need = needsHelp(q);
    const got = reply.questions.find((r) => r.ref === ref);
    const out: BackfillResult = { id: q.id, skipped: [] };
    if (!got) return { ...out, skipped: ["no-reply"] };
    if (need.hints) {
      const g = { hints: got.hints };
      const problem = hintsProblem(g) ?? (got.hints.length ? null : "hints: none");
      const v = problem ? null : validateFields(hintFields(g), { maxChars: HINT, allowedUrls: new Set() });
      if (problem) out.skipped.push(problem);
      else if (v && !v.ok) out.skipped.push(v.reason);
      else if (v) out.hints = keptHints(g, v.values);
    }
    if (need.notes && got.optionNotes?.length) {
      const g = { kind: q.kind, options: q.options, answer: q.answer, optionNotes: got.optionNotes };
      const problem = optionNotesProblem(g);
      const v = problem ? null : validateFields(optionNoteFields(g), { maxChars: OPTION_NOTE, allowedUrls: new Set() });
      const math = v?.ok ? Object.entries(v.values).map(([name, text]) => (mathProblem(text) ? `${name} ${mathProblem(text)}` : null)).find(Boolean) : null;
      if (problem) out.skipped.push(problem);
      else if (v && !v.ok) out.skipped.push(v.reason);
      else if (math) out.skipped.push(math);
      else if (v) out.optionNotes = keptOptionNotes(g, v.values);
    } else if (need.notes) out.skipped.push("option notes: none");
    return out;
  });
}
