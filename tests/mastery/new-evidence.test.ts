/**
 * Progress moves only on new evidence (owner, 2026-12-13): an assessment that changes progress or
 * confirms must cite evidence no earlier accepted assessment of the objective cited.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { citesNewEvidence, evidenceKey } from "../../src/lib/mastery/assessment.ts";
import { EMPTY_ACCUMULATOR, applyAssessment, stateAt } from "../../src/lib/mastery/objective-state.ts";
import type { AssessmentEvent, AssessmentPayload } from "../../src/lib/mastery/types.ts";

const payload = (over: Partial<AssessmentPayload> = {}, quote = "Saving the carry avoids waiting for it."): AssessmentPayload => ({
  idempotencyKey: "k", expectedRevision: 0, targetProgress: 60, confirmed: false, guideVersion: "1",
  rubric: { version: "v1", objective: "Explain carry-save", criteria: [{ id: "why", description: "Explain the delay", required: true }] },
  judgments: [{ criterionId: "why", verdict: "partial", evidenceIds: ["e"], explanation: "Some of it." }],
  evidence: [{ id: "e", prompt: "Why save the carry?", quote, help: "none", basis: "rubric" }],
  gaps: ["Name the delay"], rationale: "Partly explained.", ...over,
});
const event = (a: AssessmentPayload, id: string): AssessmentEvent => ({ kind: "assessment", id, at: `2027-03-0${id.length}T12:00:00.000Z`, courseId: "c", topicId: "t", objectiveId: "o", source: "connector", sessionId: "chat", policyVersion: 2, assessment: a });

test("evidence keys follow the saved event, else the prompt and quote ignoring case and spacing", () => {
  const item = payload().evidence[0];
  assert.equal(evidenceKey({ ...item, quote: "  saving THE carry\navoids waiting for it. " }), evidenceKey(item));
  assert.notEqual(evidenceKey({ ...item, quote: "Something else" }), evidenceKey(item));
  assert.equal(evidenceKey({ ...item, eventId: "e1" }), "event:e1");
});

test("the fold remembers what each accepted assessment cited", () => {
  const acc = applyAssessment(EMPTY_ACCUMULATOR, event(payload(), "a"));
  assert.deepEqual(acc.adaptive?.citedEvidence, [evidenceKey(payload().evidence[0])]);
  const state = stateAt("o", acc, new Date("2027-03-02T00:00:00Z"));
  assert.equal(state.learningProgress, 60);
});

test("a changed progress on already cited evidence is refused; new evidence or no change is accepted", () => {
  const acc = applyAssessment(EMPTY_ACCUMULATOR, event(payload(), "a"));
  const current = { progress: acc.adaptive!.progress, cited: acc.adaptive!.citedEvidence };
  assert.equal(citesNewEvidence(payload({ targetProgress: 80 }), current), false, "same quote, higher progress");
  assert.equal(citesNewEvidence(payload({ targetProgress: 40 }), current), false, "same quote, lower progress");
  assert.equal(citesNewEvidence(payload({ targetProgress: 60 }), current), true, "zero change is accepted");
  assert.equal(citesNewEvidence(payload({ targetProgress: null }), current), true, "inconclusive is accepted");
  assert.equal(citesNewEvidence(payload({ targetProgress: 80 }, "Waiting for carries to ripple is the delay it avoids."), current), true, "a new quote moves it");
  // New evidence listed but cited only by a not-demonstrated judgment doesn't count.
  const padded = payload({ targetProgress: 80 });
  padded.evidence.push({ id: "n", prompt: "Unrelated", quote: "New words", help: "none", basis: "rubric" });
  assert.equal(citesNewEvidence(padded, current), false);
  // A confirmation is a change even at the same progress.
  const confirm = payload({ targetProgress: 60 });
  assert.equal(citesNewEvidence({ ...confirm, confirmed: true }, current), false);
});

test("with nothing cited before, any supported change is new", () => {
  assert.equal(citesNewEvidence(payload({ targetProgress: 90 }), { progress: null, cited: [] }), true);
});

test("lowering progress (or a first 0) may cite new evidence judged not shown; raising or confirming still needs evidence of something shown", () => {
  const notShown = (quote: string, target: number) => payload({ targetProgress: target, judgments: [{ criterionId: "why", verdict: "not-demonstrated", evidenceIds: ["e"], explanation: "Missed the point." }] }, quote);
  const cited = [evidenceKey(payload().evidence[0])];
  assert.equal(citesNewEvidence(notShown("A fresh wrong answer.", 20), { progress: 60, cited }), true, "down from 60 on a new answer");
  assert.equal(citesNewEvidence(notShown("A first wrong answer.", 0), { progress: null, cited: [] }), true, "a first 0");
  assert.equal(citesNewEvidence(notShown(payload().evidence[0].quote, 20), { progress: 60, cited }), false, "the same old evidence can't lower it either");
  assert.equal(citesNewEvidence(notShown("A fresh wrong answer.", 80), { progress: 60, cited }), false, "raising needs something shown");
  const unknown = payload({ targetProgress: 20, judgments: [{ criterionId: "why", verdict: "unknown", evidenceIds: [], explanation: "Can't tell." }] }, "New words.");
  assert.equal(citesNewEvidence(unknown, { progress: 60, cited }), false, "an unknown verdict cites nothing");
});
