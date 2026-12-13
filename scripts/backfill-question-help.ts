/**
 * Write hints for every question without them, and wrong-option notes for every choice question
 * without them (owner, 2026-12-01): `src/lib/pipeline/backfill-help.ts`, one model call per batch of
 * one course's questions, metered in `model_usage` against the course's student (kind "top-up").
 * Needs migration 20261201090000 (questions.hints). Fills only empty columns, so a second run picks
 * up where one stopped and never rewrites what a question already has.
 *
 *   npm run backfill:question-help                       # local stack, only counts (no model calls)
 *   npm run backfill:question-help -- --apply            # write them
 *   SUPABASE_URL=… SUPABASE_SECRET_KEY=… OPENAI_API_KEY=… npm run backfill:question-help -- --apply   # hosted
 *   … -- --apply --course <uuid> --limit 50              # one course, at most 50 questions
 *
 * The model is the server's (`ORCA_MODEL_PROVIDER`, `ORCA_MODEL`, the key), as for question writing.
 * Prints ids, counts and reason codes only, never question text.
 */
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../src/lib/supabase/database.types.ts";
import { questionFromRow } from "../src/lib/supabase/app-rows.ts";
import { BACKFILL_BATCH, BackfillOutput, type BackfillQuestion, backfillPrompt, checkBackfill, needsHelp } from "../src/lib/pipeline/backfill-help.ts";
import { completeJson } from "../src/lib/llm-server.ts";
import { resolveServerModel } from "../src/lib/model-config.ts";
import { meterUsage } from "../src/lib/server/usage.ts";
import type { OrcaSupabase } from "../src/lib/supabase/server.ts";

function localEnv(): Record<string, string> {
  const out = execFileSync("npx", ["supabase", "status", "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return Object.fromEntries(
    out.split("\n").flatMap((line) => {
      const m = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
      return m ? [[m[1], m[2]]] : [];
    }),
  );
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const env = process.env.SUPABASE_URL ? process.env : { ...localEnv(), ...process.env };
const URL_ = env.SUPABASE_URL ?? env.API_URL;
const SECRET = env.SUPABASE_SECRET_KEY ?? env.SECRET_KEY;
if (!URL_ || !SECRET) throw new Error("Set SUPABASE_URL and SUPABASE_SECRET_KEY, or start the local stack");
const apply = process.argv.includes("--apply");
const onlyCourse = arg("--course");
const limit = arg("--limit") ? Number(arg("--limit")) : Infinity;
if (!(limit > 0)) throw new Error("--limit takes a positive number");

const db = createClient<Database>(URL_, SECRET, { auth: { persistSession: false, autoRefreshToken: false } });

// Live courses only (a deleted course's questions are never shown); every question still lacking a part.
const courses = await db.from("courses").select("id, owner_id").is("deleted_at", null);
if (courses.error) throw new Error(`Couldn't read courses: ${courses.error.message}`);
const owners = new Map(courses.data.map((c) => [c.id, c.owner_id]));
const todo = new Map<string, BackfillQuestion[]>();
let count = 0;
for (let page = 0; count < limit; page++) {
  let q = db.from("questions").select("*").or(`hints.is.null,and(option_notes.is.null,kind.neq."Short answer")`).order("id").range(page * 1000, page * 1000 + 999);
  if (onlyCourse) q = q.eq("course_id", onlyCourse);
  const { data, error } = await q;
  if (error) throw new Error(`Couldn't read questions: ${error.message}`);
  for (const row of data) {
    if (!owners.has(row.course_id) || count >= limit) continue;
    const question = questionFromRow(row);
    const need = needsHelp(question);
    if (!need.hints && !need.notes) continue;
    todo.set(row.course_id, [...(todo.get(row.course_id) ?? []), question]);
    count++;
  }
  if (data.length < 1000) break;
}
const calls = [...todo.values()].reduce((n, qs) => n + Math.ceil(qs.length / BACKFILL_BATCH), 0);
console.log(`${count} question(s) in ${todo.size} course(s) need hints or notes: ${calls} model call(s)`);
if (!apply) {
  console.log("Nothing written (pass --apply to write them).");
  process.exit(0);
}

const model = resolveServerModel(env);
if (!model) throw new Error("No model key set (OPENAI_API_KEY or ANTHROPIC_API_KEY), so nothing can be written");
const config = { provider: model.provider, model: model.model, apiKey: model.apiKey, ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}) };

let wrote = 0;
let failedCalls = 0;
const skips = new Map<string, number>();
for (const [courseId, questions] of todo) {
  const ownerId = owners.get(courseId)!;
  for (let at = 0; at < questions.length; at += BACKFILL_BATCH) {
    const batch = questions.slice(at, at + BACKFILL_BATCH);
    const { system, prompt } = backfillPrompt(batch);
    let reply: BackfillOutput;
    try {
      reply = await completeJson(config, system, prompt, BackfillOutput, (t) => BackfillOutput.parse(JSON.parse(t)), {
        maxTokens: 8000,
        ctx: { ownerId, kind: "top-up", step: "backfill-help" },
        onUsage: meterUsage(db as unknown as OrcaSupabase, { ownerId, kind: "top-up", step: "backfill-help" }, config.model),
      });
    } catch (e) {
      failedCalls++;
      console.error(`course ${courseId}: a call failed (${e instanceof Error ? e.name : "error"}: ${e instanceof Error ? e.message.slice(0, 160) : String(e)})`);
      continue;
    }
    for (const r of checkBackfill(batch, reply)) {
      for (const s of r.skipped) {
        const code = s.split(/[:(]/)[0].trim();
        skips.set(code, (skips.get(code) ?? 0) + 1);
      }
      if (!r.hints && !r.optionNotes) continue;
      // Only empty columns are filled (`is null`), so a run never overwrites a question changed meanwhile.
      if (r.hints) {
        const { error } = await db.from("questions").update({ hints: r.hints }).eq("id", r.id).eq("owner_id", ownerId).is("hints", null);
        if (error) throw new Error(`Couldn't save question ${r.id}'s hints: ${error.message}`);
      }
      if (r.optionNotes) {
        const { error } = await db.from("questions").update({ option_notes: r.optionNotes }).eq("id", r.id).eq("owner_id", ownerId).is("option_notes", null);
        if (error) throw new Error(`Couldn't save question ${r.id}'s option notes: ${error.message}`);
      }
      wrote++;
    }
    console.log(`course ${courseId}: ${Math.min(at + BACKFILL_BATCH, questions.length)}/${questions.length}`);
  }
}
console.log(`${wrote} question(s) updated, ${failedCalls} call(s) failed`);
for (const [code, n] of skips) console.log(`  left out ${n}×: ${code}`);
if (failedCalls) process.exit(1);
