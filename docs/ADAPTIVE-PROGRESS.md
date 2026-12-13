# Adaptive learning progress (2026-12-13)

How Orca decides how far a student has got on an objective and when it's mastered, now that the
fixed bar (3 credit, 2 graded, 2 days, last two right) is gone for new evidence. Plan and review notes:
`docs/superpowers/plans/2026-12-13-adaptive-learning-progress.md`. Rules v8, connector v0.11,
migration `20261214100000_adaptive_assessments.sql`.

## Principles (owner)

- **Progress** is how much of the objective the student has *shown* they understand, 0–100. It is
  not a probability, time spent or predicted recall. No fixed increments, no ceiling, no question or
  day quota: a fast learner can go from 0 to mastered on one answer.
- **Mastery** is a separate decision. It needs every required part of the objective shown *on the
  student's own* (no hint, answer not shown) with no gap left. 100% without that reads
  **"100% · Confirmation needed"**.
- **Retention** (FSRS recall, spaced checks) stays separate and is unchanged. A later miss puts the
  objective back in review; it doesn't rewrite the assessment it came from.
- Every change is explained: History quotes the student, lists each part with its verdict, the gaps,
  the judge's reasoning (attributed to the AI, not Orca) and Orca's reason for the move.
- Judgments are saved, never re-run: replay and History read the saved assessment, so a model change
  never rewrites the past.
- "Marked by you" (the List's Mark mastered) stays the one manual override, with its 7-day check.

## Who judges

| Where the answer happens | Who judges progress | How it's recorded |
|---|---|---|
| A chat with the student's AI (MCP) | The student's AI, following the guide in the connector's instructions | `record_assessment` |
| A prose answer in the app | Orca's grader, **in the same call** that grades the answer (no second call) | `POST /api/grade` keeps it server-side under a `gradeId`; `POST /api/evidence` records it with the answer |
| A choice or exact answer in the app | A fixed rule, no model | Inside the fold (`applyAdaptiveAttempt`) |

Answers alone (any source, `policyVersion: 2`) update recall and rotation but never confirm mastery,
except through the choice/exact rule. Only a rubric-graded app answer shows "Assessment pending" while
its judgment is on its way; self-marked and chat answers show nothing extra.

### States that aren't progress

- **Weak points first.** An objective confirmed while never flagged (a dive, a warm-up, a chat) reads
  **verified** at its progress and is never due; spaced checks start once it's flagged. A check-me flag
  on it opens one check (check-due); any answer closes it.
- **Mixed up.** Unaided misses on two different questions in a row mark it mixed-up, as in v1; a
  confirmation (rule or assessment) clears it.
- **"I'm lost".** A struggled flag (or the chat's `lost`) lowers progress to at most 50
  (`MASTERY_RULES.struggledProgressCap`), not to zero, and undoes mastery. Answers before it still count
  toward the rule; confirming again takes a right answer to a question not answered before the flag.
- **A session** skips its remaining questions on an objective confirmed during it (objectives already
  confirmed when it opened keep theirs, so a dive over them asks everything).

### The choice/exact rule

Correct, unaided app answers to **2 different questions** on the objective, with no miss between,
confirm it (100, mastered). The first such answer sets progress to at least 50 (never lowers a higher
assessed value). The same question twice counts once; a partial or a miss resets the count; a hinted or
self-marked answer doesn't count. Dive (deep-review) and warm-up answers count. History labels it "rule: …".
Constants: `MASTERY_RULES.ruleConfirmQuestions` and `ruleFirstProgress`. After the rule confirms, no
post-session top-up is written for the objective (top-ups are for weak points still being learned).

## The assessment (`AssessmentPayload`, `src/lib/mastery/assessment.ts`)

- `rubric`: the objective's criteria (`id`, `description`, `required`), versioned. Once stored, every
  later assessment reuses it exactly; a scope change is a new version and doesn't inherit confirmation.
- `judgments`: one per criterion, `demonstrated | partial | not-demonstrated | unknown`, citing evidence ids.
- `evidence`: the prompt, the student's **verbatim** quote, `help` (`none | hint | shown`), `basis`, and
  `eventId` when it's a saved answer or work. `reassessmentReason` when a self-marked, partial or wrong
  answer's reasoning is used as proof (the original grade is kept).
- `targetProgress` (0–100 or null when there's not enough to tell), `gaps`, `rationale`, `confirmed`,
  `idempotencyKey`, `expectedRevision`, `guideVersion`, optional `provenance` (only what's actually known).

Orca checks structure and consistency, not the judgment itself:

- every criterion judged once; demonstrated/partial verdicts cite evidence; positive progress needs evidence;
- 100 needs every required criterion demonstrated and no gaps;
- `confirmed` needs 100, no gaps, and every required criterion demonstrated by evidence with `help: "none"`;
- **new evidence**: raising progress or confirming must cite, under a demonstrated/partial verdict,
  evidence no earlier assessment of this objective cited (by `eventId`, else a hash of prompt + quote);
  lowering it (or a first 0) must cite new evidence under any verdict but unknown. A same-progress,
  non-confirming assessment is accepted;
- the rubric keeps the objective name it was made under (a rename doesn't refuse it); its criteria
  can't change within a version;
- a confirmation must rest on a performance newer than the last miss, flag or due check (checked when
  recording; replay applies saved judgments as accepted, so merges never break a course's state);
- `expectedRevision` must be the objective's current revision (stale is refused, never rebased);
- the same `idempotencyKey` with the same payload returns the original result; with a different payload it's refused.

### Refusal codes (MCP `record_assessment`, the recorder, log `reason`)

| Code | Meaning | What the caller does |
|---|---|---|
| `invalid-input` | Shape or consistency failed (message says which) | Fix the payload |
| `not-found` | Objective, course or cited event isn't this student's | Re-read `course_state` |
| `stale-revision` | Newer evidence arrived (`currentRevision` in the reply) | Re-read and reconsider |
| `no-new-evidence` | Progress changed or confirmed without citing new evidence | Cite the new evidence, or leave progress as is |
| `idempotency-conflict` | Key reused with a different payload | Use a new key for a new judgment |
| `unavailable` | Storage failed | Retry the exact payload and key |

App path drops (log `grade.assessment-dropped`, the answer stays saved, the objective shows
"Assessment pending"): `assessment-missing`, `assessment-invalid`, `assessment-rubric-changed`,
`assessment-mismatch`, `assessment-stale`, `assessment-not-found`, `assessment-context` (the objective
couldn't be read at grading), `no-new-evidence`, `assessment-save-failed`, `assessment-unavailable`.
A grade id is used once (read and deleted together), so a judgment whose save fails is dropped, not
retried; the student's next written answer is new evidence for the next one.

## MCP example

```json
{ "name": "record_assessment", "arguments": { "chatId": "…", "courseId": "…", "objectiveId": "…",
  "assessment": { "idempotencyKey": "chat-7f3-cap-1", "expectedRevision": 4, "targetProgress": 100, "confirmed": true,
    "rubric": { "version": "1", "objective": "Explain capacitor voltage continuity",
      "criteria": [{ "id": "why", "description": "Relate i = C dv/dt to a finite current", "required": true }] },
    "judgments": [{ "criterionId": "why", "verdict": "demonstrated", "evidenceIds": ["e1"], "explanation": "States the relation and the finite-current assumption unprompted." }],
    "evidence": [{ "id": "e1", "prompt": "Why can't v jump here?", "quote": "A jump would need infinite current, and the resistor only allows finite current.", "help": "none", "basis": "rubric" }],
    "gaps": [], "rationale": "One unaided explanation covers the whole objective.", "guideVersion": "1" } } }
```

The reply carries only Orca's verdict: `recorded`, `objectiveId`, `revision`, `progress`,
`confirmationPending` (true while the objective isn't confirmed, at any progress; the app shows
"Confirmation needed" only at 100), `assessmentPending` and `status`.

## Rollout and rollback

1. The migration is additive (assessment columns on `evidence_events`, `assessment_receipts`,
   `grade_assessments`, the `record_assessment` function); the Deploy workflow pushes it before the app.
2. Old evidence keeps its v1 interpretation (no backfill, no re-judging). New evidence is v2.
3. Rollback: once assessments exist, keep the migration and readers; to stop new assessments, revert
   the app code that writes them (the `record_assessment` tool and the grader's assessment part).
   Never deploy a reader that doesn't know `kind: "assessment"` over data that has it.

## Evaluating the judgments

`npm run eval:assessments [trials]` runs the grader's assessment over `scripts/fixtures/assessment-cases.json`
(default 5 trials each, a **real model**, costs money, never in CI) and reports progress spread,
confirm flips, agreement with the expected result and any unsupported mastery (exit 1 if any). The cases
were drafted by Claude and **need an expert's review** before they count as a benchmark. Later,
compare confirmed objectives against later unaided performance. The chat AI's assessments are judged
by the student's AI; their guide is reviewed from transcripts.
