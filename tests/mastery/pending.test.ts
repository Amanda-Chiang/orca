/**
 * The browser's guess while an answer is being saved (`withPending`, through `courseMastery`'s
 * `pending`): it must show what the server's reply will hold. Each step records an event through the
 * server's own path (`recordEvent` against an in-memory store) and checks that the guess made from
 * the snapshot before it equals the snapshot after it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { attribution } from "../../src/lib/mastery/attribution.ts";
import type { QuestionRef } from "../../src/lib/mastery/catalogue.ts";
import { courseMastery, withPending } from "../../src/lib/mastery/course-mastery.ts";
import { EMPTY_ACCUMULATOR, RULES_VERSION, type ObjectiveAccumulator, replayObjective, stateAt } from "../../src/lib/mastery/objective-state.ts";
import { masteryPercent } from "../../src/lib/mastery/percent.ts";
import { type Snapshot, type SnapshotStore, recordEvent } from "../../src/lib/mastery/snapshots.ts";
import type { AnswerEvent, ConfusionEvent, EvidenceEvent, MarkEvent, ObjectiveInfo } from "../../src/lib/mastery/types.ts";

const utcDay = (iso: string) => iso.slice(0, 10);
const day = (n: number, hour = 12, ms = 0) => new Date(Date.UTC(2026, 10, n, hour, 0, 0, ms)).toISOString();

const catalogue: Record<string, ObjectiveInfo> = {
  a: { id: "a", topicId: "t", name: "A", review: "confirmed" },
  b: { id: "b", topicId: "t", name: "B", review: "confirmed" },
  old: { id: "old", topicId: "t", name: "Old", review: "confirmed", mergedInto: "a" },
  gone: { id: "gone", topicId: "t", name: "Gone", review: "archived" },
};
const bank: Record<string, QuestionRef[]> = {
  t: [
    { id: "qa1", objectiveId: "a" },
    { id: "qa2", objectiveId: "a", tier: "mechanism" },
    { id: "qb1", objectiveId: "b" },
  ],
};

class MemoryStore implements SnapshotStore {
  events: EvidenceEvent[] = [];
  rows = new Map<string, Snapshot>();
  async view() {
    return { attribution: attribution({ topicIds: ["t"], bank, catalogue }), dayKey: utcDay };
  }
  async snapshot(id: string) {
    const r = this.rows.get(id);
    return r ? structuredClone(r) : null;
  }
  async snapshots() {
    return [...this.rows.values()].map((r) => structuredClone(r));
  }
  async log() {
    return structuredClone(this.events);
  }
  async record(event: EvidenceEvent, write: { objectiveId: string; accumulator: ObjectiveAccumulator; expectedVersion: number } | null) {
    if (write) this.rows.set(write.objectiveId, { objectiveId: write.objectiveId, accumulator: JSON.parse(JSON.stringify(write.accumulator)), rulesVersion: RULES_VERSION, stale: false, version: write.expectedVersion + 1 });
    this.events.push(event);
    return true;
  }
  async save() {
    return true;
  }
  accumulators() {
    return new Map([...this.rows].map(([id, r]) => [id, r.accumulator as ObjectiveAccumulator]));
  }
}

let n = 0;
const id = () => `e${String(++n).padStart(4, "0")}`;
const answer = (questionId: string, at: string, outcome: AnswerEvent["outcome"], extra: Partial<AnswerEvent> = {}): AnswerEvent => ({
  kind: "answer",
  id: id(),
  at,
  courseId: "c",
  topicId: "t",
  objectiveId: questionId.startsWith("qb") ? "b" : "a",
  questionId,
  tier: questionId === "qa2" ? "mechanism" : null,
  outcome,
  grader: "choice",
  source: "quick-review",
  sessionId: "s",
  ...extra,
});
const flag = (objectiveId: string, at: string): ConfusionEvent => ({ kind: "confusion", id: id(), at, courseId: "c", topicId: "t", objectiveId, materialId: null, note: null, flagSource: "manual", page: null });
const mark = (objectiveId: string, at: string): MarkEvent => ({ kind: "mark", id: id(), at, courseId: "c", topicId: "t", objectiveId });

const base = { courseId: "c", topicIds: ["t"], bank, catalogue, dayKey: utcDay };
const now = new Date(day(28, 23));

/** The browser's view of `objectiveId` with `event` unsaved on top of what the store holds. */
function guess(store: MemoryStore, event: EvidenceEvent, objectiveId: string) {
  return courseMastery({ ...base, evidence: [...store.events, event], snapshots: store.accumulators(), pending: new Set([event.id]), now }).objectives.get(objectiveId)!;
}

test("the guess for each unsaved event equals the snapshot the server saves for it", async () => {
  const store = new MemoryStore();
  const steps: Array<[EvidenceEvent, string]> = [
    [flag("a", day(2)), "a"], // a weak point: into rotation
    [answer("qa1", day(2, 13), "incorrect"), "a"],
    [answer("qa1", day(3), "partial"), "a"],
    [answer("qa2", day(4), "correct"), "a"], // mechanism tier
    [answer("qa1", day(5), "correct", { grader: "self" }), "a"], // self-marked counts half
    [answer("qa1", day(7), "correct"), "a"],
    [answer("qa2", day(12), "correct"), "a"],
    [answer("qb1", day(12, 14), "correct"), "b"], // unflagged: verified, not in rotation
    [mark("b", day(13)), "b"],
    [answer("qb1", day(20), "incorrect"), "b"],
    [{ ...flag("old", day(21)) }, "a"], // a flag on a merged objective counts for the one it merged into
    [answer("qa1", day(22), "correct", { objectiveId: "old" }), "a"], // an answer filed under its question's objective
  ];
  for (const [event, objectiveId] of steps) {
    const guessed = guess(store, event, objectiveId);
    const r = await recordEvent(store, event);
    assert.equal(r.objectiveId, objectiveId, `${event.id} counts for ${objectiveId}`);
    assert.deepEqual(guessed, stateAt(objectiveId, r.accumulator!, now), `${event.kind} ${event.id}: the guess is the server's snapshot`);
  }
});

test("without pending ids an unconfirmed event isn't folded: the snapshot alone is shown (the old behaviour)", async () => {
  const store = new MemoryStore();
  await recordEvent(store, flag("a", day(2)));
  const unsaved = answer("qa1", day(3), "correct");
  const shown = courseMastery({ ...base, evidence: [...store.events, unsaved], snapshots: store.accumulators(), now }).objectives.get("a")!;
  assert.deepEqual(shown, stateAt("a", store.accumulators().get("a")!, now));
});

test("two unsaved answers in a row are both folded, in time order", async () => {
  const store = new MemoryStore();
  await recordEvent(store, flag("a", day(2)));
  const first = answer("qa1", day(3), "incorrect");
  const second = answer("qa1", day(3, 13), "correct");
  // Listed out of order: the fold sorts them.
  const shown = courseMastery({ ...base, evidence: [...store.events, second, first], snapshots: store.accumulators(), pending: new Set([first.id, second.id]), now }).objectives.get("a")!;
  await recordEvent(store, first);
  await recordEvent(store, second);
  assert.deepEqual(shown, stateAt("a", store.accumulators().get("a")!, now));
});

/** What the screen shows of an objective: status, credit and the display percent (the stamp and recall differ by the clock skew). */
const shown = (s: ReturnType<typeof stateAt> | undefined) => s && { status: s.status, credit: s.credit, creditDays: s.creditDays, percent: masteryPercent(s) };

test("a browser clock behind the server's: the guess shows what the server saves (it stamps the event later and extends)", async () => {
  const store = new MemoryStore();
  await recordEvent(store, flag("a", day(2)));
  await recordEvent(store, answer("qa1", day(4), "correct"));
  const behind = answer("qa1", day(3), "incorrect"); // stamped by a browser clock behind the server's
  const guessed = guess(store, behind, "a");
  const r = await recordEvent(store, { ...behind, at: day(4, 13) }); // the server stamps it on arrival
  assert.equal(r.rebuilt, false, "the server extends its snapshot");
  assert.deepEqual(shown(guessed), shown(stateAt("a", r.accumulator!, now)));
});

test("a browser clock behind: events the page never loaded (Claude's, through the connector) stay in the guess", async () => {
  const store = new MemoryStore();
  await recordEvent(store, flag("a", day(2)));
  const loaded = [...store.events]; // what the page loaded
  await recordEvent(store, answer("qa1", day(5, 12), "correct", { source: "connector" })); // after load; a later reply brought its snapshot
  const behind = answer("qa1", day(5, 11), "incorrect");
  const guessed = courseMastery({ ...base, evidence: [...loaded, behind], snapshots: store.accumulators(), pending: new Set([behind.id]), now }).objectives.get("a");
  const r = await recordEvent(store, { ...behind, at: day(5, 13) });
  assert.deepEqual(shown(guessed), shown(stateAt("a", r.accumulator!, now)));
});

test("an unsaved event in the same millisecond as the snapshot's last is folded after it, as the server's later stamp puts it", () => {
  const options = { hasMechanismQuestions: true, dayKey: utcDay };
  const saved = [flag("a", day(2)), answer("qa1", day(3, 12, 5), "correct")];
  const snap = replayObjective("a", saved, options);
  const same = { ...answer("qa1", day(3, 12, 5), "incorrect"), id: "e0000" };
  const out = withPending("a", snap, [...saved, same], new Set([same.id]), options);
  assert.deepEqual(out, replayObjective("a", [...saved, { ...same, at: day(3, 12, 6) }], options));
});

test("with no snapshot yet the objective's events are replayed from nothing", () => {
  const options = { hasMechanismQuestions: true, dayKey: utcDay };
  const unsaved = flag("a", day(2));
  assert.deepEqual(withPending("a", undefined, [unsaved], new Set([unsaved.id]), options), replayObjective("a", [unsaved], options));
  assert.deepEqual(withPending("a", undefined, [], new Set(), options), EMPTY_ACCUMULATOR);
});

test("an unsaved event that counts for nothing, or for another course or objective, moves nothing", async () => {
  const store = new MemoryStore();
  await recordEvent(store, flag("a", day(2)));
  await recordEvent(store, flag("b", day(2)));
  const before = courseMastery({ ...base, evidence: store.events, snapshots: store.accumulators(), now });
  const archived = flag("gone", day(3));
  const elsewhere = { ...answer("qa1", day(3), "correct"), courseId: "other" };
  const onB = answer("qb1", day(3), "correct");
  const after = courseMastery({ ...base, evidence: [...store.events, archived, elsewhere, onB], snapshots: store.accumulators(), pending: new Set([archived.id, elsewhere.id, onB.id]), now });
  assert.deepEqual(after.objectives.get("a"), before.objectives.get("a"), "a is untouched");
  assert.notDeepEqual(after.objectives.get("b"), before.objectives.get("b"), "b takes its own answer");
  assert.equal(after.objectives.has("gone"), false);
});

test("a right answer on a weak point moves the display percent at once (the 0% → 0% flash)", async () => {
  const store = new MemoryStore();
  await recordEvent(store, flag("a", day(2)));
  const right = answer("qa1", day(3), "correct");
  const was = masteryPercent(courseMastery({ ...base, evidence: store.events, snapshots: store.accumulators(), now }).objectives.get("a"));
  const shown = masteryPercent(guess(store, right, "a"));
  assert.equal(was, 0);
  assert.ok(shown! > 0, `the guess moves past 0% (${shown}%)`);
});
