# Staged upload pipeline

Activation is explicit; the code's default is the existing whole-upload queue. **Production was
activated on 2026-11-29** (gate enabled, `ORCA_UPLOAD_PIPELINE=staged` on Vercel Production and
Trigger.dev Prod). The development project runs it too (`.env`).

## Execution and ownership

`/api/materials/admit` reserves an ordered manifest before a browser hashes/uploads files.
Single files, pasted notes, chat text and websites use singleton admissions. Folder ingestion uses
two workers. Canvas freezes the selected files and syllabus in a durable import session before
claiming up to two downloads; continuations reuse the session rather than selecting again. Each
claim and continuation renews the session's waiting files, so a long import doesn't expire its own
queue; an abandoned import's files still expire fifteen minutes after its last claim.
Byte verification binds each item to its canonical material and parent run. Verified duplicates
become aliases and release the ordering barrier.

The phase path is `uploads.ts` / `server/canvas.ts` → `server/materials.ts` →
`server/jobs/start.ts` → `server/staged/schedule.ts` → `server/staged/run.ts`:

1. **Prepare:** five files per owner may read scans/figures concurrently (ten tasks per owner in all). Successful batches and
   schema-checked model responses are checkpointed.
2. **Structure:** one writer per course holds the lane through extraction/reconciliation and an
   atomic save. The earliest unresolved admission is the barrier. A coherent snapshot and course
   revision reject stale writes; a conflict gets at most two retries. Existing semantic topic and
   objective reconciliation remains in the model pipeline. Saving releases the lane immediately.
3. **Questions:** workers use the latest canonical objective, source pages and stock. Uploads,
   top-ups and dives share objective/flavor leases and append-only commits. Fresh stock and source
   checks at commit discard duplicate, surplus or removed-source output. Initial warm-up is
   allocated once per course (up to ten objectives). Quick/deep stock stays distinct; session
   top-ups retain the existing add-two behavior.

Task rows are the durable dispatch outbox. Both inline mode and Trigger use the same database
claims. Trigger completion dispatches successors; the hourly sweep and `/api/runs/check` recover
lost dispatches and expired attempts. A page following a staged run asks `/api/runs/check` at most
once a minute, and the route is rate-limited per student (`runsCheck`). Browser ingestion expires after fifteen minutes and is
recoverable only if the actual stored bytes exist. Expiry cannot reconstruct an abandoned upload.
Pause lets an active phase settle and blocks subsequent phases. Stop fences the attempt; already
saved structure remains. Retry resumes unfinished phases without replaying a committed structure; a questions phase
that had already written its questions claims their stock again and commits them without paying
again. Retry never turns an alias back into an active item.

The database owns ordering, leases, revision checks and committing transactions. Browser roles
can read their own manifest items but cannot mutate pipeline internals. Server RPCs are
service-role-only and verify owner/course/material consistency and live execution tokens.

## Saving identified weak spots

The upload card's slide picker sends one `POST /api/evidence/slides` with a submission ID and
its unique `{ objectiveId, page }` items. `slide_flags_context` reads shared course structure and
snapshots once; missing/stale snapshots share one evidence-history read. The existing mastery
fold computes the updates, then `commit_slide_flags` saves every flag and snapshot in one
transaction. Revision and snapshot-version conflicts roll back the entire selection and retry
from fresh state. Stable event IDs make a lost-response retry safe without another stored table.
The popup confirms only after the save succeeds. One top-up is requested after commit, with its
run ID returned for the existing watcher; model writing remains outside the transaction.
The former single-slide branch of `/api/evidence` is removed; that endpoint still records
answers, marks, homework and manual flags. CI discovers the backend cases through `npm test`
(`tests/server/slide-flags*.test.ts`) and `npm run test:db` (`33_slide_flags.test.sql`), including
final-item rollback, cancellation, lost HTTP replies and safe retries.

## Model costs and limits

Each paid provider attempt reserves a conservative input/output token and dollar bound before
calling the model, including retries and calls outside uploads. Limits are `ORCA_MODEL_CONCURRENCY`
active calls globally (default twenty), plus existing daily page/token and global dollar limits.
There is no per-student cap on calls at once (removed 2026-11-24: four made a student's own uploads
defer each other mid-reading; migration `20261124105000`). Owner days use the student's timezone; global dollars use UTC. Page charges
are idempotent. Usage retains the attempt's admission time across midnight.

A reservation takes no row locks (since 2026-12-08, migration `20261208090000`): it checks the task
is live with a plain read (`private.pipeline_task_live`), so a long holder of the course row (a
structure commit, `save_structure`, a checkpoint) can't stall it. It waits at most 2 s for the
student's or the global advisory lock and then answers `busy`; the worker treats `busy`, a lock
timeout and a statement timeout as a deferral (`call-admission.ts`), never as a failed step. Before
this, a stalled reservation failed uploads with "Pipeline reserve_call: canceling statement due to
statement timeout". The structure-revision trigger bumps a course once per transaction.

Known usage settles the reservation. So does a request the provider answered with an error status
(4xx other than 408, and 5xx/overloaded) or one that never connected (refused, unknown host): none
generated anything. Only a timeout or a connection lost mid-reply retains an unknown-usage hold for
its budget day, and a hold whose cut-off reply was metered after all (`model_usage.attempt_id`) is
released at the next reservation. Reservation estimates can cause earlier waiting than actual
billing would require. Prose grading is interactive: it takes a provider slot and the budgets; when those are full it answers
429 and the student marks the answer. A failed usage write is never retried as a provider failure.
A capacity miss parks the phase instead of holding an execution worker polling the provider.

Parallelism does not itself add model calls. Successful paid calls are cached by prompt, model and
budget. Conflicting structure edits can require extra extraction calls, and source removal or
objective merges during writing can discard already-paid surplus. There is no new semantic
postprocessing/deduplication pass. Actual latency and dollar savings require a separately
approved real-model benchmark; fake tests establish correctness, not production speedups.

Completed response caches are retained seven days, failed-run caches thirty days; completed large
task checkpoints are cleared by the sweep. Settled reservation records are retained thirty days.
Unknown holds remain auditable. Parent runs and canonical course data are retained normally.

## Activation and rollback

Use the same flag on the web server and Trigger workers. Do not switch a running deployment's
flag independently of its workers. The migration is additive with its control row disabled.

1. Finish the repository merge gate and apply
   `supabase/migrations/20261124090000_staged_upload_pipeline.sql` to the intended environment
   through the normal reviewed migration workflow. Deploy compatible web and worker code.
2. Stop new admissions temporarily and drain legacy running or handed-off jobs. Inspect
   `npm run pipeline:uploads -- status`. The database refuses cutover while legacy workers remain.
3. Convert pending legacy uploads/top-ups/dives using
   `npm run pipeline:uploads -- backfill --project-ref <expected-project-ref>`.
4. Enable the database gate using
   `npm run pipeline:uploads -- enable --project-ref <expected-project-ref>`.
5. Set `ORCA_UPLOAD_PIPELINE=staged` for web and workers, then reopen admissions. Production uses
   `ORCA_JOBS=trigger`; local development may use inline mode. Monitor phase failures, unknown
   reservations and budget waiting.

The CLI reads `.env.local` / `.env` and requires the exact project ref for mutations. Variables
already in the shell win over those files, so to act on production while `.env` points at the
development project, export production's `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY` first
(and close the terminal after). A Vercel variable change takes effect only after a redeploy;
Trigger.dev reads its variables when each run starts. Status is
read-only. Enabling replaces the old owner-wide upload running index with a legacy-only index;
the per-course phase constraint provides the staged structure exclusion.

For rollback, stop new admissions, keep compatible workers and the staged flag until all protocol-2
work has settled or been explicitly stopped, then disable the database gate with
`npm run pipeline:uploads -- disable --project-ref <expected-project-ref>` and return both web
and workers to the legacy flag. Do not drop tables, restore the old index while staged jobs run,
or send protocol-2 parents through old whole-upload workers. Disabling admission does not undo
saved structure or migrate protocol-2 work backwards.

## Known gaps (2026-11-29)

- **Mismatched settings stall or fail uploads.** Seen in production: with the gate off and the flag
  only on Trigger.dev, a finishing legacy job's `resumeNext` skipped the legacy runs behind it
  (queued forever until the daily sweep or Pause → Resume); with the gate on and Vercel not yet
  redeployed, uploads were made as legacy runs and refused by the workers.
- **No cap on interrupted attempts.** A task whose worker dies (out of memory) keeps its lease until
  it expires (12 minutes), is requeued by `pipeline_claim` with `attempts` + 1, and runs again with
  no limit, so a file that always kills its worker stays "building" and holds up every later file
  of its course (structure is ordered). Each attempt resumes from its checkpoints, so a file that
  only sometimes dies gets through. Stopping the run releases the course. To do: fail the run after
  a few interrupted attempts.
- **Worker memory.** Trigger.dev tasks run on 0.5 GB. Pages are drawn by PDFium one at a time
  (`src/lib/material/render-page.ts`); question figures still use pdf.js, which needs about 230 MB
  for one pen-stroke page.

## Verification

- `npm test`, `npx tsc --noEmit`, `npm run lint`.
- `npm run test:uploads:db`: schema-only disposable database, all repository pgTAP specs, plus
  two real concurrent connections contending for one course lane. Copies only Storage bucket
  configuration; does not reset the shared local stack or copy student rows.
- `npm run test:uploads:integration`: isolated disposable database/PostgREST and fake provider;
  executes the real phase workers, folder overlap, topic reuse, source union, once-only warm-up,
  question-only retry, and held-back exams. Outbound model requests are restricted to the local fake server.

Run both staged suites through the stack lock (`npm run locked -- npm run test:uploads:db`, then
`test:uploads:integration`); neither is in CI yet. Browser, HTTP isolation and evidence merge-gate
suites still need to run in the normal locked local stack before merge. No real-model benchmark or
hosted activation has been performed.
