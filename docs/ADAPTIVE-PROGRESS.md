# Adaptive learning progress (2026-12-13)

How Orca decides how far a student has got on an objective and when it's mastered, now that the
fixed bar (3 credit, 2 graded, 2 days, last two right) is gone for new evidence. Rules v8, connector
v0.11, migration `20261214100000_adaptive_assessments.sql`. Open assumptions: `docs/TO-DISCUSS.md`.

## Principles (owner)

- **Progress** is how much of the objective the student has *shown* they understand, 0–100: not a
  probability, time spent or predicted recall. No fixed increments or quotas; one answer can master it.
- **Mastery** needs every required part shown *on the student's own* (no hint, answer not shown) with
  no gap left. 100% without that reads **"100% · Confirmation needed"**.
- **Retention** (FSRS recall, spaced checks) is separate and unchanged.
- Every change is explained in History: the student's quote, each part's verdict, the gaps, the
  judge's reasoning (attributed to the AI) and Orca's reason for the move.
- Judgments are saved, never re-run, so a model change never rewrites the past.
- "Marked by you" (the List's Mark mastered) stays the one manual override, with its 7-day check.

## Who judges

| Where the answer happens | Who judges progress | How it's recorded |
|---|---|---|
| A chat with the student's AI (MCP) | The student's AI, following the guide in the connector's instructions | `record_assessment` |
| A prose answer in the app | Orca's grader, in the same call that grades the answer | `POST /api/grade` keeps it server-side under a `gradeId`; `POST /api/evidence` records it with the answer |
| A choice or exact answer in the app | A fixed rule, no model | In the fold (`applyAdaptiveAttempt`) |

Answers alone (`policyVersion: 2`) update recall and rotation but never confirm mastery, except
through the rule. Only a rubric-graded app answer shows "Assessment pending", for at most
`MASTERY_RULES.assessmentWaitMs` (10 minutes). Progress not judged yet shows "—", never 0%.

### The choice/exact rule

Correct, unaided app answers to **2 different questions**, with no miss between, confirm the objective
(100, mastered); the first sets progress to at least 50. The same question twice counts once; a partial
or miss resets the count; hinted or self-marked answers don't count; dive and warm-up answers do.
Constants: `MASTERY_RULES.ruleConfirmQuestions`, `ruleFirstProgress`.

### Other states

- **Unflagged and confirmed** reads **verified** and is never due; a check-me flag opens one check.
- **Mixed up**: unaided misses on two different questions in a row, as in v1; a confirmation clears it.
- **Struggled flag** (or the chat's `lost`) lowers progress to at most 50
  (`MASTERY_RULES.struggledProgressCap`) and undoes mastery; confirming again needs a right answer to a
  question not answered before the flag.
- **A session** skips its remaining questions on an objective confirmed during it.

## The assessment

`AssessmentPayload` in `src/lib/mastery/assessment.ts`: a versioned `rubric` (criteria with `required`),
one `judgment` per criterion (`demonstrated | partial | not-demonstrated | unknown`, citing evidence),
`evidence` (prompt, **verbatim** quote, `help`, `basis`, `eventId` when it's a saved answer),
`targetProgress` (0–100 or null), `gaps`, `rationale`, `confirmed`, `idempotencyKey`,
`expectedRevision`, `guideVersion`. The answer tools (`check_answer`, `record_answer`, `log_evidence`)
return `eventId` and the objective's new `revision`.

Orca checks structure and consistency, not the judgment itself (`validateAssessment`,
`citesNewEvidence`, `keepsConfirmation`; SQL backstop in `record_assessment`). The rules that matter:

- **No new evidence, no move.** Raising or confirming must cite evidence no earlier assessment cited,
  under a demonstrated/partial verdict; lowering or withdrawing a confirmation must cite new evidence
  under any verdict but unknown (a lower positive value may rest on earlier evidence).
- `confirmed` needs 100, no gaps, every required criterion demonstrated with `help: "none"`, on a
  performance newer than the last miss, flag or due check.
- A rubric, once stored, is reused exactly; a new version is a new scope and doesn't inherit
  confirmation. A confirmation made without a rubric (the rule, a mark) stands under any rubric while
  everything required is shown at 100 with no gaps.
- `expectedRevision` must be current (stale is refused, never rebased); the same `idempotencyKey`
  returns the original result, or is refused with a different payload.

### Refusal codes (MCP `record_assessment`, log `reason`)

| Code | Meaning | What the caller does |
|---|---|---|
| `invalid-input` | Shape or consistency failed (message says which) | Fix the payload |
| `not-found` | Objective or course isn't this student's | Re-read `course_state` |
| `stale-revision` | Newer evidence arrived (`currentRevision` in the reply) | Re-read and reconsider |
| `no-new-evidence` | Progress changed or confirmed without citing new evidence | Cite new evidence, or leave progress as is |
| `idempotency-conflict` | Key reused with a different payload | Use a new key |
| `unavailable` | Storage failed | Retry the exact payload and key |

In the app a judgment that can't be saved is dropped (log `grade.assessment-dropped`, reasons in
`src/lib/server/grade-assessment.ts`); the answer stays. Grade ids are single use.

## Rollout and rollback

The migration is additive and pushed before the app. Old evidence keeps its v1 interpretation (no
backfill). To stop new assessments, revert the code that writes them (`record_assessment`, the
grader's assessment part); keep the migration and readers once assessments exist.

## Evaluating the judgments

`npm run eval:assessments [trials]` runs the grader's assessment over
`scripts/fixtures/assessment-cases.json` with a **real model** (costs money, never in CI) and reports
spread, confirm flips, agreement and unsupported mastery. The cases need an expert's review first.
