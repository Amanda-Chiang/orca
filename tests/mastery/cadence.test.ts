import test from "node:test";
import assert from "node:assert/strict";
import { CADENCE_RULES, cadenceHistory, cadencePlan, linkedCadence, openCredit, type CadenceHistory, type Plan } from "../../src/lib/mastery/cadence.ts";
import type { QuizResult, ReviewConfig } from "../../src/lib/data.ts";
import type { AnswerEvent, ConfusionEvent, EvidenceEvent } from "../../src/lib/mastery/types.ts";

const NOW = new Date(Date.UTC(2027, 1, 1, 12));
const ago = (days: number, hour = 12) => new Date(Date.UTC(2027, 1, 1 - days, hour)).toISOString();
let seq = 0;
const flag = (o: string, at: string): ConfusionEvent => ({ kind: "confusion", id: `f${++seq}`, at, courseId: "c", topicId: "t", objectiveId: o, materialId: null, note: null, flagSource: "manual", page: null });
const answer = (o: string, at: string, sessionId: string, outcome: AnswerEvent["outcome"] = "correct"): AnswerEvent => ({ kind: "answer", id: `a${++seq}`, at, courseId: "c", topicId: "t", objectiveId: o, questionId: `q${seq}`, tier: null, outcome, grader: "choice", source: "quick-review", sessionId });
const session = (sessionId: string, mode: "quick" | "deep", at: string, minutes = 10): QuizResult => ({ courseId: "c", topicId: null, mode, sessionId, correct: 0, total: 0, seconds: minutes * 60, finishedAt: at });
const dayKey = (iso: string) => iso.slice(0, 10);
const opts = (ids: string[]) => new Map(ids.map((id) => [id, { hasMechanismQuestions: false, dayKey }]));

const config: Pick<ReviewConfig, "quick" | "deep"> = { quick: { duration: "10 min", cadence: "Daily" }, deep: { duration: "30 min", cadence: "Weekly" } };
const noHistory: CadenceHistory = { newPerWeek: null, creditPerMinute: { quick: null, deep: null }, sessions: { quick: 0, deep: 0 } };

test("history: new weak spots a week and credit a minute per session kind", () => {
  const events: EvidenceEvent[] = [flag("o0", ago(30))];
  const results: QuizResult[] = [];
  // Four weak spots flagged in the last 28 days, each answered right once in its own quick review.
  for (let i = 1; i <= 4; i++) {
    events.push(flag(`o${i}`, ago(20 - i)));
    events.push(answer(`o${i}`, ago(10 - i), `s${i}`));
    results.push(session(`s${i}`, "quick", ago(10 - i, 13)));
  }
  // An answer on an objective not in rotation adds no credit toward weak spots.
  events.push(answer("other", ago(3), "s1"));
  const h = cadenceHistory({ events, foldOptions: opts(["o0", "o1", "o2", "o3", "o4", "other"]), results, courseId: "c", now: NOW });
  assert.equal(h.sessions.quick, 4);
  assert.equal(h.creditPerMinute.quick, 4 / 40);
  assert.equal(h.creditPerMinute.deep, null, "no dives: no measured rate");
  // Four weak spots entered in the last 28 days (o0 is older): 4 / 4 weeks.
  assert.equal(h.newPerWeek, 1);
});

test("history: too short to measure new weak spots", () => {
  const h = cadenceHistory({ events: [flag("o1", ago(5))], foldOptions: opts(["o1"]), results: [], courseId: "c", now: NOW });
  assert.equal(h.newPerWeek, null);
});

test("history: only objectives in scope count", () => {
  const events = [flag("o0", ago(30)), flag("in", ago(5)), flag("out", ago(5))];
  const h = cadenceHistory({ events, foldOptions: opts(["o0", "in", "out"]), results: [], courseId: "c", now: NOW, inScope: (id) => id !== "out" });
  assert.equal(h.newPerWeek, 1 / 4);
});

test("open credit: the rest of the bar for weak spots, a check for fading ones, nothing for the rest", () => {
  const open = openCredit([
    { status: "learning", credit: 1 },
    { status: "mixed-up", credit: 3 },
    { status: "fading", credit: 3 },
    { status: "mastered", credit: 3 },
    { status: "unseen", credit: 0 },
  ]);
  assert.deepEqual(open, { weakSpots: 3, credit: 2 + 1 + 1 });
});

const exam = (date: string, cramming = false) => ({ title: "Midterm", date, cramming });

test("no exam ahead, or inside its window: no weekly plan", () => {
  assert.equal(cadencePlan({ today: "2027-02-01", exam: null, open: { weakSpots: 0, credit: 0 }, history: noHistory, config }).kind, "no-exam");
  assert.equal(cadencePlan({ today: "2027-02-01", exam: exam("2027-01-20"), open: { weakSpots: 0, credit: 0 }, history: noHistory, config }).kind, "no-exam");
  assert.equal(cadencePlan({ today: "2027-02-01", exam: exam("2027-02-06"), open: { weakSpots: 0, credit: 0 }, history: noHistory, config }).kind, "cram");
  assert.equal(cadencePlan({ today: "2027-02-01", exam: exam("2027-03-01", true), open: { weakSpots: 0, credit: 0 }, history: noHistory, config }).kind, "cram");
});

test("plan: need over the weeks before the window, defaults marked as estimates", () => {
  // Window opens 2027-02-22: three weeks away.
  const plan = cadencePlan({ today: "2027-02-01", exam: exam("2027-03-01"), open: { weakSpots: 10, credit: 24 }, history: noHistory, config });
  assert.equal(plan.kind, "plan");
  if (plan.kind !== "plan") return;
  assert.equal(plan.weeks, 3);
  assert.deepEqual(plan.estimated, { newPerWeek: true, quick: true, deep: true });
  // Careful: (24 + 2 / 0.75 × 3 weeks × 3) / 3.
  assert.ok(Math.abs(plan.perWeek.careful - (24 + (2 / CADENCE_RULES.careful) * 9) / 3) < 1e-9);
  assert.equal(plan.perSession.quick, 5);
  assert.equal(plan.perSession.deep, 9);
  // Careful need 16 a week; a dive gives 9 × 0.75 = 6.75, a quick review 3.75: a weekly dive and 3 quick reviews.
  assert.deepEqual(plan.recommended, { quick: "3 times a week", deep: "Weekly" });
});

test("linked: more of one kind means fewer of the other", () => {
  const plan = cadencePlan({ today: "2027-02-01", exam: exam("2027-03-01"), open: { weakSpots: 4, credit: 6 }, history: { ...noHistory, newPerWeek: 1 }, config }) as Plan;
  const withDaily = linkedCadence(plan, "quick", "Daily");
  const withWeekly = linkedCadence(plan, "quick", "Weekly");
  const order = ["Never", "Weekly", "Twice a week", "3 times a week", "Daily"];
  assert.ok(order.indexOf(withDaily.careful!) <= order.indexOf(withWeekly.careful!));
  assert.equal(withDaily.careful, "Never");
  // Hopeful never asks for more than careful.
  assert.ok(order.indexOf(withWeekly.hopeful!) <= order.indexOf(withWeekly.careful!));
  // Fixing dives works the other way.
  assert.equal(linkedCadence(plan, "deep", "Daily").careful, "Never");
});

test("linked: null when even daily can't cover it", () => {
  const plan = cadencePlan({ today: "2027-02-01", exam: exam("2027-02-16"), open: { weakSpots: 80, credit: 240 }, history: noHistory, config }) as Plan;
  assert.equal(linkedCadence(plan, "quick", "Never").careful, null);
  assert.equal(plan.recommended, null);
});

test("a long weekly dive still comes with a weekly quick review", () => {
  const plan = cadencePlan({ today: "2027-02-01", exam: exam("2027-03-01"), open: { weakSpots: 2, credit: 4 }, history: noHistory, config: { ...config, deep: { duration: "3 hours", cadence: "Weekly" } } }) as Plan;
  assert.deepEqual(plan.recommended, { quick: "Weekly", deep: "Weekly" });
});

test("longer sessions need fewer of them", () => {
  const short = cadencePlan({ today: "2027-02-01", exam: exam("2027-03-01"), open: { weakSpots: 10, credit: 24 }, history: noHistory, config }) as Plan;
  const long = cadencePlan({ today: "2027-02-01", exam: exam("2027-03-01"), open: { weakSpots: 10, credit: 24 }, history: noHistory, config: { ...config, quick: { duration: "30 min", cadence: "Daily" } } }) as Plan;
  assert.deepEqual(long.recommended, { quick: "Weekly", deep: "Weekly" });
  assert.deepEqual(short.recommended, { quick: "3 times a week", deep: "Weekly" });
});
