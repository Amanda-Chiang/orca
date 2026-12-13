import test from "node:test";
import assert from "node:assert/strict";
import { SlideFlagsBody, saveSlideFlags, SlideFlagsError } from "../../src/lib/server/slide-flags.ts";
import { fakeDb } from "../support/fake-db.ts";
import { stableUuid } from "../../src/lib/mastery/ids.ts";
import { EMPTY_ACCUMULATOR, RULES_VERSION, replayObjective, dayKeyIn } from "../../src/lib/mastery/objective-state.ts";
import type { OrcaSupabase } from "../../src/lib/supabase/server.ts";
import type { EvidenceRow } from "../../src/lib/supabase/rows.ts";

const owner = stableUuid("owner"), courseId = stableUuid("course"), materialId = stableUuid("material"), topic = stableUuid("topic");
const one = stableUuid("one"), two = stableUuid("two");
const input = { submissionId: stableUuid("submission"), courseId, materialId, items: [one, two].map((objectiveId) => ({ objectiveId, page: 1 })) };
function context() {
  return { revision: 2, structure: { timezone: "UTC", topics: [{ id: topic, review: "confirmed", sort_order: 0, merged_into: null }], objectives: [one, two].map((id) => ({ id, topic_id: topic, name: id, review: "confirmed", merged_into: null as string | null })), questions: [] }, pages: [1], snapshots: [one, two].map((id) => ({ objective_id: id, accumulator: EMPTY_ACCUMULATOR, rules_version: RULES_VERSION, version: 1, stale: false })), existing: [] as EvidenceRow[] };
}

test("many flags use one shared context and one commit, with the same mastery fold as replay", async () => {
  const ctx = context();
  const db = fakeDb({}, { slide_flags_context: () => ctx });
  const result = await saveSlideFlags(db as unknown as OrcaSupabase, owner, input);
  assert.deepEqual(db.rpcCalls.map((c) => c.name), ["slide_flags_context", "commit_slide_flags"]);
  assert.equal(result.records.length, 2);
  for (const r of result.records) {
    assert.deepEqual(r.accumulator, replayObjective(r.event.objectiveId, [r.event], { hasMechanismQuestions: false, dayKey: dayKeyIn("UTC") }));
  }
});

test("stale/missing snapshots read course history once for the entire batch", async () => {
  const ctx = context();
  ctx.snapshots = [];
  const db = fakeDb({}, { slide_flags_context: () => ctx });
  let reads = 0;
  const from = db.from;
  db.from = (table) => { if (table === "evidence_events") reads++; return from(table); };
  await saveSlideFlags(db as unknown as OrcaSupabase, owner, input);
  assert.equal(reads, 1);
});

test("a merged target's second buffered event rebuilds with the first, and versions advance", async () => {
  const ctx = context();
  ctx.structure.objectives.find((o) => o.id === two)!.merged_into = one;
  ctx.snapshots = [];
  const db = fakeDb({}, { slide_flags_context: () => ctx });
  const result = await saveSlideFlags(db as unknown as OrcaSupabase, owner, input);
  const writes = (db.rpcCalls.find((c) => c.name === "commit_slide_flags")!.args as { writes: Array<{ expected_version: number }> }).writes;
  assert.deepEqual(writes.map((w) => w.expected_version), [0, 1]);
  assert.deepEqual(result.records[1].accumulator, replayObjective(one, result.records.map((r) => ({ ...r.event, objectiveId: one })), { hasMechanismQuestions: false, dayKey: dayKeyIn("UTC") }));
});

test("retrying a committed submission returns its events without writing or resetting progress", async () => {
  const ctx = context();
  const first = await saveSlideFlags(fakeDb({}, { slide_flags_context: () => ctx }) as unknown as OrcaSupabase, owner, input);
  ctx.existing = first.records.map((r) => ({ id: r.event.id, kind: "confusion", at: r.event.at, course_id: courseId, topic_id: topic, objective_id: r.event.objectiveId, material_id: materialId, flag_source: "slide", page: 1, note: null }) as EvidenceRow);
  const db = fakeDb({}, { slide_flags_context: () => ctx });
  const replay = await saveSlideFlags(db as unknown as OrcaSupabase, owner, input);
  assert.equal(replay.replayed, true);
  assert.deepEqual(new Set(replay.records.map((r) => r.event.id)), new Set(first.records.map((r) => r.event.id)));
  assert.equal(db.rpcCalls.length, 1);
  ctx.existing.pop();
  await assert.rejects(saveSlideFlags(db as unknown as OrcaSupabase, owner, input), (e) => e instanceof SlideFlagsError && e.status === 409);
});

test("invalid selections never reach a commit, and duplicate objectives are refused", async () => {
  const ctx = context();
  const db = fakeDb({}, { slide_flags_context: () => ctx });
  await assert.rejects(saveSlideFlags(db as unknown as OrcaSupabase, owner, { ...input, items: [{ objectiveId: one, page: 99 }] }), (e) => e instanceof SlideFlagsError && e.status === 400);
  assert.equal(db.rpcCalls.length, 1);
  assert.equal(SlideFlagsBody.safeParse({ ...input, items: [input.items[0], input.items[0]] }).success, false);
  const archived = context();
  archived.structure.objectives[0].review = "archived";
  await assert.rejects(saveSlideFlags(fakeDb({}, { slide_flags_context: () => archived }) as unknown as OrcaSupabase, owner, input), (e) => e instanceof SlideFlagsError && e.status === 409);
});

test("a concurrent commit retries from a fresh context with stable event IDs", async () => {
  const ctx = context();
  const db = fakeDb({}, { slide_flags_context: () => ctx });
  const rpc = db.rpc;
  let failures = 1;
  db.rpc = async (name, args) => {
    const result = await rpc(name, args);
    if (name === "commit_slide_flags" && failures-- > 0) return { data: null, error: { code: "40001", message: "conflict" } } as never;
    return result;
  };
  await saveSlideFlags(db as unknown as OrcaSupabase, owner, input);
  const commits = db.rpcCalls.filter((c) => c.name === "commit_slide_flags").map((c) => c.args as { writes: Array<{ event: { id: string } }> });
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0].writes.map((w) => w.event.id), commits[1].writes.map((w) => w.event.id));
});
