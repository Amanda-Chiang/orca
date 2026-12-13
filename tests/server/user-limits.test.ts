import test from "node:test";
import assert from "node:assert/strict";
import { LIMITS, type RateAction } from "../../src/lib/limits.ts";
import { rateLimit } from "../../src/lib/server/rate-limit.ts";
import { addWeakSpots } from "../../src/lib/server/connector/add-weak-spots.ts";
import type { OrcaSupabase } from "../../src/lib/supabase/server.ts";

test("user actions bypass exhausted counters; background polling still honors them", async () => {
  let counters = 0;
  const db = { rpc: async () => {
    counters++;
    return { data: { allowed: false, count: 999, retry_after_seconds: 60 }, error: null };
  } } as unknown as OrcaSupabase;
  const actions = Object.keys(LIMITS.rate) as RateAction[];
  for (const action of actions.filter((a) => LIMITS.rate[a] === null)) {
    assert.equal((await rateLimit(db, "owner", action)).ok, true, action);
  }
  assert.equal(counters, 0, "old rate-limit rows cannot block any user action");
  assert.equal((await rateLimit(db, "owner", "runsCheck")).ok, false);
  assert.equal(counters, 1);
});

test("chat can persist and flag more than 20 new objectives and topics, then add more immediately", async () => {
  type Row = Record<string, unknown>;
  const rows: Record<string, Row[]> = { topics: [], objectives: [], questions: [], relations: [] };
  const db = {
    from(table: string) {
      const q = {
        select(_columns?: string, options?: { head?: boolean }) {
          assert.ok(!options?.head, "no daily-count gate is queried");
          return q;
        },
        eq: () => q, is: () => q, order: () => q, range: () => q,
        maybeSingle: () => q,
        single: () => q,
        then(resolve: (value: unknown) => unknown) {
          const data = table === "courses" ? { id: "course", name: "Logic", short: "LOG", orca_notes: null }
            : table === "profiles" ? { orca_notes: null, marker_notes: null } : rows[table];
          assert.ok(data, `unexpected table ${table}`);
          return Promise.resolve({ data, error: null }).then(resolve);
        },
      };
      return q;
    },
    async rpc(name: string, args: { rows: Record<string, Row[]> }) {
      assert.equal(name, "save_structure");
      for (const table of ["topics", "objectives"]) {
        for (const row of args.rows[table] ?? []) {
          const index = rows[table].findIndex((r) => r.id === row.id);
          if (index < 0) rows[table].push(row);
          else rows[table][index] = { ...rows[table][index], ...row };
        }
      }
      return { data: null, error: null };
    },
  } as unknown as OrcaSupabase;
  const flagged: string[] = [];
  const flag: Parameters<typeof addWeakSpots>[5] = async (_course, ids) => {
    flagged.push(...ids);
    return { flagged: ids.map((objectiveId) => ({ objectiveId, status: "flagged" })), unknown: [], withoutQuestions: [], note: "" };
  };
  for (let round = 0; round < 2; round++) {
    const spots = Array.from({ length: 25 }, (_, i) => ({
      objective: `Solve logic case ${round * 25 + i}`,
      newTopic: { name: `Logic topic ${round * 25 + i}`, summary: "Logic circuits." },
      said: "I was lost on this",
    }));
    const result = await addWeakSpots(db, "owner", "course", spots, "struggled", flag);
    assert.ok(!("error" in result));
    assert.equal(result.spots.filter((s) => s.status === "created").length, 25);
  }
  assert.equal(rows.objectives.length, 50);
  assert.equal(rows.topics.length, 50);
  assert.equal(new Set(flagged).size, 50);
  assert.ok(rows.objectives.every((r) => r.review === "proposed" && r.added_by === "connector"));
});
