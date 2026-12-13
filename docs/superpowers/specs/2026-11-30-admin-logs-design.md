# Admin Logs tab: design

Agreed with the owner on 2026-11-30 in brainstorming; revised the same day after a review for edge
cases, null inputs and backwards compatibility. Status: design approved, not built.

## Goal

One place to start any debugging: a **Logs** tab in the admin view that lists every error and
refusal in the app, plus the milestones of what each student did, with when, who, which course or
upload, why, and how long it took. It is not a click tracker: routine reads and clicks stay out.

## What exists today

- `src/lib/server/log.ts` writes one structured JSON line per request (`requestLog`) or one-off event
  (`logLine`) to stdout/stderr, which Vercel and Trigger.dev keep as runtime logs. The convention is
  CLAUDE.md "Errors and logs". Only `POST /api/evidence` uses `requestLog`; the pipeline has one
  `logLine` (`src/lib/pipeline/run.ts:758`, a pure module importing `log.ts`); six failure paths
  still use bare `console.error` (`thumbnails.ts`, `flag-top-up.ts`, `figures.ts`,
  `staged/schedule.ts`, `jobs/run.ts` ×2) and 13 `catch {}` blocks in `src/lib/server` and
  `src/app/api` need checking.
- None of that is queryable from the app. The admin view (`/admin`, `src/lib/server/admin.ts`,
  `admin-queries.ts`) reads only database tables.
- `forStudent` (`src/lib/server/student.ts`) answers 401, 503 and the 429 of a `PipelineDeferred`
  outside the route's handler, and `forAdmin` answers its deliberate 404 outside it; neither is
  logged anywhere. Only successful admin reads go to `security_events` (`admin_read`).
- Several of a student's actions never reach server code: the store writes them straight to
  Supabase under RLS (`src/lib/store.tsx`: course creation, review settings, exams and the
  `cramming` flag, `session_results`).
- Connector tool failures are JSON-RPC answers with `isError` inside an HTTP 200
  (`src/lib/connector/mcp.ts`).

## Decisions (owner)

1. **What is stored:** problems and milestones. Every warning and error, plus one row per
   meaningful action. Routine successes (state loads, heartbeats, each saved answer, each successful
   model call) stay in stdout only; `evidence_events` and `model_usage` already record those.
2. **Retention:** rows are kept forever. Nothing prunes `app_logs`.
3. **Browser errors** are logged (crashes and failed saves or loads), not clicks or page views.
4. **Approach:** one `app_logs` table written by the existing logger, not an external log service
   and not database triggers.
5. **No length limits** on error messages, stack traces or metadata, in the table or in stdout. The
   UI collapses long text instead. Consequence: a full error message can quote a database value or a
   page's data, so this relaxes CLAUDE.md's "never log what the student wrote" for error messages
   and stack traces. The logger still never puts the student's words, tokens, keys, cookies or
   emails into `ids` or `data` (see "Metadata").
6. **One index**, on `(user_id, at desc)`.
7. **Refused admin requests are logged** (`admin.denied`), and so are signed-out heartbeats.

## The table: `app_logs`

| Column | Type | Null | Notes |
|---|---|---|---|
| `log_id` | uuid | no | the row's own id (default `gen_random_uuid()`) |
| `at` | timestamptz | no | when the event happened: the logger sends the same timestamp it writes to stdout (a buffered job row must not get its flush time) |
| `level` | text | no | `info` / `warn` / `error` (check constraint) |
| `event` | text | no | `area.action`, from the event registry |
| `source` | text | no | `api` / `job` / `connector` / `browser` / `cron` / `server` (check constraint; `server` for server components and actions) |
| `user_id` | uuid | yes | the student; null when signed out, for cron, or for a password-reset request |
| `course_id` | uuid | yes | |
| `run_id` | uuid | yes | the pipeline run (upload, top-up, dive) |
| `provider` | text | yes | the outside service the row involves: `canvas` / `notion` / `google` / `connector` / `calendar-feed` for `integration.*`, `openai` / `anthropic` for model and grading rows (check constraint; not indexed) |
| `status` | int | yes | HTTP status; null for jobs and cron |
| `reason` | text | yes | stable reason code for every refusal or failure |
| `request_id` | uuid | yes | from `x-request-id` (below); null for jobs and cron |
| `metadata` | jsonb | no | the standard envelope (below) |

- **Ids are checked before the insert.** A value for `user_id`, `course_id` or `run_id` that isn't a
  UUID (read before validation, or a connector session id such as `connector:2026-…`) goes in as a
  null column and the raw string is kept in `metadata.ids`, so the row is never lost to a type error.
- No foreign keys on the id columns: deleting a course or an account never blocks or removes its log
  rows. The tab looks up names with left joins and includes soft-deleted courses, so a row about a
  deleted account or course still shows (marked deleted).
- RLS on, no policies, no grants to `anon` or `authenticated`: service role only, like
  `security_events`.
- `provider` is a column, not a `data` field, so it isn't repeated per event and the tab can filter
  and show it directly.
- Index: `(user_id, at desc)`, which serves a user's rows. The all-users list and the tiles scan the
  table; that's the accepted cost of a single index at this size.
- Migration numbered after the newest one in `supabase/migrations/` (today `20261130090000_connector_links`);
  `database.types.ts` regenerated.

### Metadata: one standard envelope

Every row's `metadata` has the same five top-level keys. A key that doesn't apply is `null`, never
missing; only `data` changes shape by event.

```json
{
  "request": { "route": "/api/materials/[id]", "method": "DELETE", "ms": 412, "steps": { "structure": 80, "record": 300 } },
  "error":   { "name": "PostgrestError", "message": "full message", "stack": "full stack", "code": "23505", "details": null, "hint": null, "cause": null },
  "ids":     { "materialId": "…", "objectiveId": "…" },
  "data":    { },
  "meta":    { "release": "8e51a25", "suppressed": 0 }
}
```

- `request`: `api`, `connector`, `server` and `browser` rows; null for jobs and cron. `route` is the
  route pattern, never the concrete URL (`/api/mcp/<token>` and the calendar feed URL hold
  secrets). Next doesn't hand a handler its pattern, so each route passes a literal;
  `onRequestError` supplies `context.routePath`; the browser builds it from `usePathname` and
  `useParams`. `steps` holds the milliseconds of each timed call.
- `error`: on a failure; null otherwise. Its exact contract (`errorFields`):
  - an `Error`: `name`, the whole `message`, the whole `stack`;
  - a `PostgrestError`-shaped object (not an `Error` subclass): also `code`, `details`, `hint`;
  - `Error.cause` and `AggregateError.errors`: nested the same way, at most 5 levels deep (a depth
    cap, not a length cap);
  - anything else thrown (a string, `null`, `undefined`, a plain object): `name` is its `typeof`
    (`"null"` for null), `message` from a guarded `JSON.stringify` (circular values and BigInt fall
    back to `String(value)`), `stack` null.
- `ids`: what the row refers to beyond the three id columns (`materialId`, `topicId`,
  `objectiveId`, `questionId`, `examId`, `sessionId`); the tab links the ones that are UUIDs.
- `data`: the event's own fields from the registry below; `{}` when it has none.
- `meta`: `release` (the deploy's commit sha, null when unknown) and `suppressed` (rows the flood
  guard skipped since the last stored one).

`src/lib/logs/events.ts` (pure, loads under plain Node) is the registry: a TypeScript map from each
event to the type of its `ids` and `data`, and the `MILESTONES` set. Logging a key an event doesn't
declare fails to compile. Declared keys are ids, codes, counts and flags, never text the student
wrote; `error.message` and `error.stack` are the only free text.

**A milestone is only a success when its status is below 400** (or, without a status, its level is
`info`). A refused or failed request on a milestone event (a refused `upload.start` has no pages or
bytes) carries only `data: { fields?: string[] }`, the names of the fields that failed validation.

## Which events are stored

**Rule 1: every refusal and failure.** A 4xx is stored as `warn` and a 5xx as `error`, with its
`reason`. The line is opened by the wrappers, not by each handler, so nothing answered outside a
handler is missed:

- `forStudent` opens it before signing the student in: its own 401 (signed-out heartbeats
  included: one per open tab every 5 minutes once a session expires), 503 and the `PipelineDeferred`
  429 (a `warn` with reason `deferred-<reason>`, not a 500) are logged. Its signature becomes
  `forStudent(request, { event, route }, handle)`; `handle` receives the line as a third argument.
  A route converted later passes neither and gets `event: "api.unnamed"` and its pathname with
  UUID segments replaced by `[id]` (safe: the token routes, `mcp` and the calendar feed, don't use
  `forStudent`). The handler can rename the line with `log.event(name)` when the milestone depends
  on the body (`POST /api/runs/pause` ends as `upload.pause` or `upload.resume`). `forAdmin` takes
  the same options.
- `forAdmin` and `requireAdmin` log `admin.denied` (`warn`, `user_id` when signed in).
- The MCP route opens one line per JSON-RPC message; `handleRpc` reports each tool failure through
  an injected hook as `connector.tool-fail`.
- Server actions (`src/app/auth/actions.ts`) log their own events. Errors thrown in server
  components, actions and route handlers that no line caught are logged from
  `instrumentation.ts` `onRequestError` (`source: "server"`). A wrapper that logs a throw before
  rethrowing it marks the error as logged (a `Symbol.for("orca.logged")` property on the error, not
  a module-level set: `instrumentation.ts` is its own bundle and may hold a separate copy of
  `log.ts`; primitives thrown can't be marked and may be stored twice), and `onRequestError` skips marked errors, so one failure is one
  row.
- Successful admin reads stay in `security_events` only, or browsing the Logs tab would fill it.

**Rule 2: successes are stored only when the event is a milestone.** A refusal or failure on a route
without its own event below uses the route's event name (e.g. `evidence.record`) with the ids the
request named.

**Milestones the browser reports.** The actions the store writes straight to Supabase (marked
**(browser)** below) are reported by the store to `POST /api/client-log` after the save succeeds,
with `user_id` taken from the session, never from the body. They are as trustworthy as the store's
own writes: a student can only misreport their own account.

| Event | ids | data |
|---|---|---|
| `auth.sign-up` | | `{}` (only for a new account: Supabase answers an existing address the same way, and then no user id is stored) |
| `auth.sign-in` | | `{}` (the user id is captured before `redirect()`, which throws) |
| `auth.sign-in-failed` | | `{}` (reason: `invalid-credentials` / `unconfirmed`; Supabase doesn't tell a wrong password from an unknown email; never the email) |
| `auth.password-reset` | | `{ step: "requested" \| "completed" }` (`user_id` null when requested) |
| `course.create` | | `{ via: "app" \| "canvas" \| "connector" }` (`app` is **(browser)**) |
| `course.delete` | | `{ jobsStopped }` |
| `course.settings` | | `{ changed: string[] }` (key names, not values; review settings are **(browser)**, the rest through `PUT /api/course-settings`) |
| `upload.start` | materialId | `{ kind: "pdf" \| "pptx" \| "docx" \| "text", via: "file" \| "paste" \| "web" \| "google" \| "drive" \| "notion" \| "canvas" \| "connector", materialType, pages, bytes, heldBack, handwritten }` (`materialType` from `MATERIAL_TYPES`) |
| `upload.finish` | materialId | `{ protocol: "legacy" \| "staged", pages, topics, objectives, questions, dropped, costUsd }` |
| `upload.fail` | materialId | `{ protocol, phase, step, attempt }` |
| `upload.pause`, `upload.resume`, `upload.stop`, `upload.retry` | materialId | `{ scope: "run" \| "course" }` |
| `material.remove` | materialId | `{ archivedObjectives, archivedTopics }` |
| `material.rename` | materialId | `{}` |
| `job.step-fail` | materialId? | `{ job: "upload" \| "top-up" \| "deep-review" \| "staged-upload", phase: "prepare" \| "structure" \| "questions" \| null, step: StepName \| null, attempt }` |
| `topup.finish` | | `{ trigger: "session" \| "flag" \| "connector", objectives, questions }` |
| `topup.fail` | | `{ trigger, step: StepName \| null }` |
| `dive.start` | topicId? | `{ scope: "course" \| "topic", questionsAsked }` |
| `dive.finish` | topicId? | `{ questions }` |
| `dive.fail` | topicId? | `{ step: StepName \| null }` |
| `relink.finish` | | `{ links }` (synchronous in `POST /api/relink`, not a job) |
| `relink.fail` | | `{}` |
| `run.dead` | materialId? | `{ job, minutesRunning }` |
| `cron.runs` | | `{ killed, resumed }` |
| `model.fail` | | `{ model, step: StepName \| "grade", attempt }` (reason: `timeout` / `rate-limit` / `spend-limit` / `bad-output`) |
| `model.budget-refused` | | `{ scope: "student" \| "service", step: StepName \| "grade" }` |
| `session.finish` | sessionId | `{ mode, correct, total, seconds }` **(browser)** (`mode` as stored in `session_results.mode`) |
| `grade.fail` | questionId, objectiveId | `{ model }` |
| `grade.lockout` | | `{ flaggedAnswers }` (once, when the student first crosses `REPEAT_OFFENDER`, not on every grade call) |
| `cram.enter` | examId | `{ via: "app" \| "connector", days, hoursTotal, materials }` (`app` is **(browser)**) |
| `cram.stop` | examId | `{ via: "app" \| "connector", daysIn }` (`app` is **(browser)**) |
| `exam.set` | examId | `{ via: "app" \| "connector", cramming, removed }` (`app` is **(browser)**) |
| `connector.tool-fail` | | `{ tool, outcome: "refused" \| "threw" }` (`tool` is one of the connector's real tool names, else `"unknown"`: the name comes from the caller) |
| `integration.connect` | | `{ feature: "calendar" \| "drive" \| null }` (a calendar feed link created counts) |
| `integration.connect-failed` | | `{ feature }` (reason: `invalid-token` / `unreachable` / `denied`; e.g. a Canvas token refused by `/users/self`, a Notion secret refused) |
| `integration.disconnect` | | `{ feature }` (a calendar feed link revoked counts) |
| `integration.token-replaced` | | `{}` (a calendar feed link minted over the old one; connector links are named and many since 2026-11-30, so each new one is `integration.connect` with `ids.linkId`) |
| `integration.auth-lost` | | `{ feature }` (a stored credential stopped working: Canvas or Notion answering 401 during an import, a Google refresh token revoked) |
| `integration.import` | | `{ items, remaining, canvasCourseId?, exams?, entries? }` (Canvas files or Notion pages) |
| `integration.session` | | `{ client: "claude" \| "chatgpt" \| "other" }` (the connector's MCP `initialize`, once per chat; `clientInfo.name` is caller-supplied, so it is mapped to the enum, never stored as given) |
| `calendar-feed.fail` | | `{}` |
| `admin.denied` | | `{ signedIn }` |
| `client.crash` | | `{ digest? }` |
| `client.save-fail` | | `{ operation, status, failedRequestId: string \| null }` (null for a save made straight to Supabase, which has no `x-request-id`) |
| `client.load-fail` | | `{ what, status }` |

`feature` is only set for Google. Every `integration.*`, `model.*` and `grade.fail` row sets the
`provider` column. `connector.tool-fail` and `calendar-feed.fail` stay separate: they're about using a
connection, not the connection itself (both set `provider`).

The six `console.error` paths and every `catch` that swallows an error become `error` rows. Exact
enum values (`mode`, `operation`, `what`) are taken from the code when the plan is written.

## Write path

- **`log.ts` stays free of dependencies** (the pipeline, a pure module, imports it). It writes the
  stdout line and, for a row worth storing, appends it to an in-memory buffer. A sink is injected:
  server entry points register the Supabase sink (`src/lib/server/log-sink.ts`, service-role
  insert); with no sink registered (unit tests, plain Node), rows are only buffered and can be read
  by the test. `flushLogs()` writes the buffer through the sink. The buffer and the registered sink
  live on `globalThis` under `Symbol.for` keys, so every Next bundle (route handlers,
  `instrumentation.ts`, server actions) shares one copy.
- **When rows are flushed:**
  - routes and wrappers: `after(flushLogs)`; when `after()` isn't available (a unit test calling
    `POST` outside a request), the flush is skipped and the rows stay readable from the buffer;
  - Trigger.dev tasks: `await flushLogs()` in `finally` and in `onFailure` (`src/trigger/jobs.ts`),
    and an `error` row is flushed at once, so a worker killed out of memory later still leaves it;
    `run.dead` from the sweep is the backstop for a job that leaves nothing;
  - inline jobs (already inside `after()`, `src/lib/server/jobs/start.ts`): `await flushLogs()` at
    the end of each job step.
- **`request_id`:** minted in `src/proxy.ts`, which runs on `/api` routes, passed on as a request
  header so every handler, wrapper and server action shares it, and returned as `x-request-id`.
  Jobs carry no `request_id`: `run_id` joins a request to the job it started.
- **`release`:** the commit sha, compiled in rather than read from an env var, so no new
  dependency is needed (Trigger.dev's `syncEnvVars` would need `@trigger.dev/build`). A committed
  `src/lib/release.ts` exports `RELEASE: string | null = null`. The Deploy workflow computes one sha
  (the `origin/main` commit it deploys) in its first step, before the `diff` step's early exit, so a
  manual dispatch that redeploys only Vercel has it too, and writes that file in its working tree
  (never committed) immediately before each deploy command: before the Trigger.dev deploy, then
  `git checkout -- src/lib/release.ts` right after it (the workflow's `git checkout -B
  backend-implementation` and `git merge` follow, and a dirty file would make a merge that touches
  it fail), then again after the merge, before `vercel deploy`. Both builds carry the same sha. Locally and in CI it stays null and shows as "unknown", never a guess.
- **Flood guard:** in each server instance, at most 20 stored rows a minute per key. The key is
  `(event, reason, user_id)`, or `(event, reason, request.route)` when there is no user, so
  signed-out callers and bots don't share one bucket. Old minute windows are evicted. Rows over the
  cap still go to stdout; their count rides on the next stored row for that key as
  `meta.suppressed`. Known limits: the real cap is instances × 20 a minute, and a count is lost if
  that instance never stores another row for the key.
- **When storing fails:** the sink catches everything, including `adminClient()` throwing
  `SupabaseNotConfiguredError` synchronously, and writes a stdout line `log.persist-failed`
  (`error`) with the insert's error and the event it was storing. That line is never itself stored,
  never throws and is never retried, so logging can't break a request or loop on itself.

## Backwards compatibility

- **The stdout line keeps its flat shape** (`at`, `level`, `event`, then the fields at the top
  level), so the existing evidence route test (`tests/server/evidence-route.test.ts`, which reads
  `studentId`, `reason`, `ms_structure`) and anyone reading Vercel logs keep working. The envelope
  is only the stored row's `metadata`.
- `requestLog(event, fields)` and `logLine(level, event, fields)` keep working as today; new options
  (`source`, `route`, `userId`, `courseId`, `runId`, typed `ids` and `data`) are added, not
  required. Existing callers are converted in the build, not broken by it.
- `errorFields` drops its 500-character cut (decision 5) and gains `stack` and the fields above;
  callers that spread it into a line get the extra keys.
- `/api/admin/users` gains an optional `?q=`; without it the answer is unchanged. `q` is matched on
  name or email with `%` and `_` escaped before the ILIKE, and **`routeOf` in `admin.ts` drops `q`**
  before writing `security_events.quote`, so a search never writes partial emails there.
- The new tab is one entry in `SECTIONS` (`src/components/admin/AdminPage.tsx`); `AdminSection`
  follows from it. `admin_log_summary` is added to the `call()` union in `admin-queries.ts`.
- CLAUDE.md's "Errors and logs" section is updated to describe stored rows, the envelope and the
  decision-5 exception.

## Browser errors and milestones

- `POST /api/client-log`, signed-in students only (rate limits are per user; a crash on the sign-in
  page goes unrecorded), zod-validated, accepting only the `client.*` events and the **(browser)**
  milestones. Two rate limits, counts per hour with no size limit on the text: `clientError` for
  `client.*` and `clientMilestone` for the milestones, so a crash loop can't use up the budget and
  drop `session.finish` or `exam.set`. `user_id` comes from the session; missing optional fields
  are stored as `null`, a wrong type is a 400.
- Crash and failure body: the event, the route pattern, the error's class, whole message and stack,
  and for a failed save the store operation, the HTTP status and the failed request's
  `x-request-id` (null for a save made straight to Supabase).
- Sources: new error boundaries `src/app/error.tsx` and `src/app/global-error.tsx` (which renders its
  own `<html>` and `<body>`), and the store's save and load failure paths (`src/lib/store.tsx`).
- Reports are fire and forget: a plain `fetch` with `keepalive`, outside the store's save queue (so
  they never hold `<html data-saving>`, which e2e's `page.goto` waits on); a failed report is
  dropped, never retried, never shown.

## The Logs tab

Admin tabs: Overview · Users · **Logs** · Questions · Feedback · Spend. Same gate as every admin
page (`requireAdmin`, `forAdmin`: 404 to anyone else).

`/admin/logs`:

- **Tiles:** errors in the last 24 hours, errors in the last 7 days, and the top 5 reason codes over
  7 days with counts; each count links to that filter.
- **Filters**, kept in the URL so a filtered view can be shared:
  - Level: All · Warnings + errors (default) · Errors only.
  - User: a search box over name and email (partial, case-insensitive). Matches show name, email and
    join date; picking one sets `?user=<id>`. Filtering is always by id, and emails are never written
    to `app_logs`. Rows with no user appear only when no user is picked. An unknown or malformed
    `?user=` shows an empty list with "No such user", not every row.
  - Event area (upload, job, model, auth, integration, connector, client, …), provider, reason
    code, and time
    (24 h · 7 d · 30 d · all). An unknown filter value is ignored and shown as such.
- **Table:** newest first, 100 rows a page with Older / Newer (keyset on `at`, `log_id`). Columns:
  time, level badge, event, provider, user (links to `/admin/users/[id]`; "deleted" or "—" when there is
  none), course, status / reason, ms (blank when null).
- **A row expands** to the full error message, stack trace and metadata (`ids` as links), collapsed
  to their first line until opened, and the `request_id` with a note to search it in the Vercel or
  Trigger.dev runtime logs.

`/admin/users/[id]` gains **Recent logs**: the user's last 20 rows and a link to
`/admin/logs?user=<id>`.

Reads go through `src/lib/server/admin-queries.ts`; the tiles come from a service-role-only SQL
function `admin_log_summary`, like the other `admin_*` functions.

## Testing

- Unit: which rows are stored (level, `MILESTONES`, a refused milestone), the flood guard (both
  keys, eviction, `suppressed`), `errorFields` (an `Error` with a cause chain, a `PostgrestError`
  shape, a string, `null`, `undefined`, a circular object), the id check (a non-UUID goes to
  `metadata.ids`), the sink failing (one `log.persist-failed` line, nothing thrown, nothing stored),
  and the evidence route test still passing with its stdout assertions plus one asserting the
  stored row's `reason` and that `ids` and `data` hold no student words.
- pgTAP: a student can't read or write `app_logs` or call `admin_log_summary`.
- `check:routes`: `/api/client-log` signed out, with a bad body, with a server-only event, and over
  its rate limit; `forStudent`'s 401 stores a row with `user_id` null.
- e2e: one spec. An admin sees seeded rows and filters by user; a non-admin gets a 404.

## Build order

One implementation plan, committed task by task:

1. `app_logs` migration and types, the registry, `errorFields`, the buffer, sink and flush, the id
   check, the flood guard, `x-request-id` in the proxy, `ORCA_RELEASE` in the Deploy workflow.
2. The wrappers: `forStudent`, `forAdmin` / `requireAdmin` (`admin.denied`), the MCP route and
   `handleRpc`'s hook, `onRequestError`; the evidence route moved onto them.
3. The Logs tab, user search (`?q=`, `routeOf` without `q`), Recent logs on the user page.
4. Jobs, pipeline, model and cron failures (both protocols, `onFailure`), the six `console.error`
   paths, the swallowed catches.
5. Browser errors and milestones (`/api/client-log`, the error boundaries, the store).
6. The remaining routes and server actions, one area at a time: their milestones and reason codes.
7. CLAUDE.md and `docs/TO-DISCUSS.md`.

## For `docs/TO-DISCUSS.md` when built

- Full error messages and stacks can quote student data (decision 5); rows are kept forever
  (decision 2). A student's erasure request would need a manual delete from `app_logs`.
- Crashes on signed-out pages (sign-in, sign-up) aren't recorded.
- **(browser)** milestones are reported by the student's own browser after its save; a tampered
  client can misreport its own account's milestones (not anyone else's) or leave them out.
