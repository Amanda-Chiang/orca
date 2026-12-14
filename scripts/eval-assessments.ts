/**
 * Offline evaluation of the grader's objective assessment (the in-app judgment of learning progress,
 * 2026-12-13). Each case in scripts/fixtures/assessment-cases.json is a question, its answer rubric, an
 * objective (optionally its stored rubric) and a student's answer, with what an expert expects: whether
 * the answer confirms mastery and the range its progress should fall in. Each case runs TRIALS times
 * (default 5) through the same prompt and schema the app uses, and the report gives, per case, the
 * progress values, their spread, how often the confirm decision flipped, and whether it agreed with
 * the expert. Scores come from what Orca keeps (judgmentToKeep), not the raw output, so a judgment
 * Orca would drop counts as dropped, with its reason. It calls a REAL model and costs money: it refuses to run without a key and never runs
 * in CI or `npm test`. The chat AI's own assessments (MCP record_assessment) are judged by the student's
 * AI, not by Orca, so they aren't covered here; their guide is evaluated by reading transcripts.
 *
 * Run: node --experimental-strip-types --import ./tests/support/register.mjs scripts/eval-assessments.ts [trials]
 * Output: a table on stdout and scripts/fixtures/assessment-eval.<date>.json (gitignored results).
 */
import { readFile, writeFile } from "node:fs/promises";
import { completeJson } from "../src/lib/llm-server.ts";
import { resolveGradeModel } from "../src/lib/model-config.ts";
import { ASSESS_SYSTEM, GRADE_SYSTEM, GradeWithAssessmentSchema, assessPrompt, gradePrompt, parseAssessedGradeLoose } from "../src/lib/grading.ts";
import type { AnswerRubric } from "../src/lib/data.ts";
import type { ObjectiveRubric } from "../src/lib/mastery/types.ts";
import { judgmentToKeep } from "../src/lib/server/grade-assessment.ts";

interface Case {
  id: string;
  /** What the case probes, e.g. "fast learner", "convincing but wrong", "terse correct". */
  probes: string;
  question: string;
  answerRubric: AnswerRubric;
  objective: string;
  rubric: ObjectiveRubric | null;
  progress: number | null;
  help: "none" | "hint";
  response: string;
  /** progress null: the expert expects no estimate (targetProgress null). */
  expected: { confirmed: boolean; progress: [number, number] | null };
}

const trials = Number(process.argv[2] ?? 5);
if (!Number.isInteger(trials) || trials < 1 || trials > 20) throw new Error("Trials must be a whole number from 1 to 20.");
const model = resolveGradeModel(process.env);
if (!model) throw new Error("No model key is set (OPENAI_API_KEY or ANTHROPIC_API_KEY). This script calls a real model on purpose.");
if (model.baseUrl) console.warn(`Note: calls go to ${model.baseUrl}, not the provider.`);
const config = { provider: model.provider, model: model.model, apiKey: model.apiKey, ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}) };

const cases = JSON.parse(await readFile(new URL("./fixtures/assessment-cases.json", import.meta.url), "utf8")) as Case[];
const report = [];
for (const c of cases) {
  const runs: Array<{ progress: number | null; confirmed: boolean; outcome: string } | { error: string }> = [];
  const drops: string[] = [];
  for (let i = 0; i < trials; i++) {
    try {
      const out = await completeJson(
        config,
        GRADE_SYSTEM + ASSESS_SYSTEM,
        gradePrompt(c.question, c.answerRubric, c.response) + assessPrompt({ objective: c.objective, rubric: c.rubric, progress: c.progress, help: c.help }),
        GradeWithAssessmentSchema,
        parseAssessedGradeLoose,
        { maxTokens: 3000 },
      );
      if (!out.assessment) { runs.push({ error: "no assessment part" }); continue; }
      const kept = judgmentToKeep(out.assessment, { objective: c.objective, stored: c.rubric, outcome: out.outcome, help: c.help, prompt: c.question, quote: c.response, model: config.model });
      if (!kept.ok) { drops.push(kept.reason); runs.push({ error: `dropped: ${kept.reason}` }); continue; }
      runs.push({ progress: kept.judgment.targetProgress, confirmed: kept.judgment.confirmed, outcome: out.outcome });
    } catch (e) {
      runs.push({ error: e instanceof Error ? e.message.slice(0, 200) : "failed" });
    }
  }
  const ok = runs.filter((r): r is { progress: number | null; confirmed: boolean; outcome: string } => !("error" in r));
  const values = ok.map((r) => r.progress).filter((p): p is number => p !== null);
  const confirms = ok.filter((r) => r.confirmed).length;
  const range = c.expected.progress;
  const progressAgrees = range === null ? ok.every((r) => r.progress === null) : ok.every((r) => r.progress !== null && r.progress >= range[0] && r.progress <= range[1]);
  report.push({
    id: c.id,
    probes: c.probes,
    progress: ok.map((r) => r.progress),
    spread: values.length ? Math.max(...values) - Math.min(...values) : null,
    confirmed: `${confirms}/${ok.length}`,
    // A flip: the trials didn't all make the same mastery decision.
    flipped: confirms > 0 && confirms < ok.length,
    agreesWithExpert: ok.length > 0 && ok.every((r) => r.confirmed === c.expected.confirmed) && progressAgrees,
    // The costly mistake: mastery the expert wouldn't give.
    unsupportedMastery: !c.expected.confirmed && confirms > 0,
    errors: runs.filter((r) => "error" in r).length,
    drops: [...new Set(drops)],
  });
}

console.table(report.map((r) => ({ ...r, progress: r.progress.join(","), drops: r.drops.join(",") })));
const summary = {
  model: config.model,
  trials,
  cases: report.length,
  agree: report.filter((r) => r.agreesWithExpert).length,
  flipped: report.filter((r) => r.flipped).length,
  unsupportedMastery: report.filter((r) => r.unsupportedMastery).map((r) => r.id),
  errors: report.reduce((n, r) => n + r.errors, 0),
  dropped: report.filter((r) => r.drops.length).map((r) => `${r.id}: ${r.drops.join(", ")}`),
};
console.log(summary);
await writeFile(new URL(`./fixtures/assessment-eval.${new Date().toISOString().slice(0, 10)}.json`, import.meta.url), JSON.stringify({ summary, report }, null, 2));
if (summary.unsupportedMastery.length) process.exitCode = 1;
