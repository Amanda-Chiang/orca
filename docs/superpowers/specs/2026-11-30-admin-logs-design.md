# Admin Logs tab: design

Agreed with the owner on 2026-11-30 in brainstorming. Status: design approved, not built.

## Goal

One place to start any debugging: a **Logs** tab in the admin view that lists every error and
refusal in the app, plus the milestones of what each student did, with when, who, which course or
upload, why, and how long it took. It is not a click tracker: routine reads and clicks stay out.

## What exists today

- `src/lib/server/log.ts` writes one structured JSON line per request (`requestLog`) or one-off event
  (`logLine`) to stdout/stderr, which Vercel and Trigger.dev keep as runtime logs. The convention is
  CLAUDE.md "Errors and logs". Only `POST /api/evidence` uses `requestLog`; the pipeline has one
  `logLine`; six failure paths still use bare `console.error`
  (`thumbnails.ts`, `flag-top-up.ts`, `figures.ts`, `staged/schedule.ts`, `jobs/run.ts` ×2) and 13
  `catch {}` blocks in `src/lib/server` and `src/app/api` need checking.
- None of that is queryable from the app. The admin view (`/admin`, `src/lib/server/admin.ts`,
  `admin-queries.ts`) reads only database tables.
- A refused admin request (the gate's deliberate 404) is recorded nowhere; only successful admin
  reads go to `security_events` (`admin_read`).

## Decisions (owner)

1. **What is stored:** problems and milestones. Every warning and error, plus one row per
   meaningful action. Routine successes (state loads, heartbeats, each saved answer, each successful
   model call) stay in stdout only; `evidence_events` and `model_usage` already record those.
2. **Retention:** rows are kept forever. Nothing prunes `app_logs`.
3. **Browser errors** are logged (crashes and failed saves or loads), not clicks or page views.
4. **Approach:** one `app_logs` table written by the existing logger, not an external log service
   and not database triggers.
5. **No length limits** on error messages, stack traces or metadata, in the table or in stdout.
   They can be critical for debugging. The UI collapses long text instead.
   Consequence: a full error message can quote a database value or a page's data, so this relaxes
   CLAUDE.md's "never log what the student wrote" for error messages and stack traces. The logger
   still never puts the student's words, tokens, keys, cookies or emails into `metadata` on purpose
   (see "Typed metadata").
6. **One index**, on `(user_id, at desc)`.
7. **Refused admin requests are logged** (`admin.denied`), and so are signed-out heartbeats.

## The table: `app_logs`

| Column | Type | Null | Notes |
|---|---|---|---|
| `log_id` | uuid | no | the row's own id (default `gen_random_uuid()`) |
| `at` | timestamptz | no | server time (default `now()`) |
| `level` | text | no | `info` / `warn` / `error` |
| `event` | text | no | `area.action`, from the event registry |
| `source` | text | no | `api` / `job` / `connector` / `browser` / `cron` |
| `user_id` | uuid | yes | the student; null when signed out, for cron, or a failed sign-in |
| `course_id` | uuid | yes | |
| `run_id` | uuid | yes | the pipeline run (upload, top-up, dive) |
| `status` | int | yes | HTTP status; null for jobs |
| `reason` | text | yes | stable reason code for every refusal or failure |
| `request_id` | uuid | yes | also in the stdout line and the `x-request-id` response header |
| `metadata` | jsonb | no | the standard envelope (below) |

- No foreign keys on the id columns: deleting a course or an account never blocks or removes its
  log rows.
- RLS on, no policies, no grants to `anon` or `authenticated`: service role only, like
  `security_events`.
- Index: `(user_id, at desc)`. The newest-first list reads `at` directly; `course_id` and `run_id`
  filters scan, which is fine at this size.

### Metadata: one standard envelope

Every row's `metadata` has the same five top-level keys. A key that doesn't apply is `null`, never
missing; only `data` changes shape by event.

```json
{
  "request": { "route": "/api/materials/[id]", "method": "DELETE", "ms": 412, "steps": { "structure": 80, "record": 300 } },
  "error":   { "name": "PostgrestError", "message": "full message", "stack": "full stack" },
  "ids":     { "materialId": "…", "objectiveId": "…" },
  "data":    { },
  "meta":    { "release": "8e51a25", "suppressed": 0 }
}
```

- `request`: `api`, `connector` and `browser` rows; null for jobs and cron. `route` is the route
  pattern, never the concrete URL (`/api/mcp/<token>` and the calendar feed URL hold secrets);
  `steps` holds the milliseconds of each timed call.
- `error`: on a failure, the whole message and stack (no truncation); null otherwise.
- `ids`: what the row refers to beyond the three id columns (`materialId`, `topicId`,
  `objectiveId`, `questionId`, `examId`, `sessionId`); the tab links them.
- `data`: the event's own fields from the registry below; `{}` when it has none.
- `meta`: `release` (the deploy's commit sha, null when unknown) and `suppressed` (rows the flood
  guard skipped since the last stored one).

`src/lib/logs/events.ts` (pure, loads under plain Node) is the registry: a TypeScript map from each
event to the type of its `ids` and `data`, and the `MILESTONES` set. Logging a key an event doesn't
declare fails to compile. Declared keys are ids, codes, counts and flags, never text the student
wrote; `error.message` and `error.stack` are the only free text. The enum values below (material
kinds, session modes) are checked against the code when the plan is written.

## Which events are stored

**Rule 1: every refusal and failure.** Once a route has its `requestLog` line, a 4xx is stored as
`warn` and a 5xx as `error`, with its `reason`. This includes 429s (rate limits), signed-out
heartbeats (401, no user: they only happen when a session expires while a tab is open, one per tab
every 5 minutes, and a lot of them would mean sessions expire when they shouldn't) and refused admin
requests (`admin.denied`, `warn`, with the user id when signed in). Successful admin reads stay in
`security_events` only, or browsing the Logs tab would fill it.

**Rule 2: successes are stored only when the event is a milestone.** A refusal or failure on a
route without its own event below uses the route's event name (e.g. `evidence.record`) with the ids
the request named and `data: { fields: string[] }` for a validation refusal (the bad fields' names),
else `{}`.

| Event | ids | data |
|---|---|---|
| `auth.sign-up` | | `{}` |
| `auth.sign-in` | | `{}` |
| `auth.sign-in-failed` | | `{}` (reason: `wrong-password` / `unconfirmed` / `rate-limited`; never the email) |
| `auth.password-reset` | | `{ step: "requested" \| "completed" }` |
| `course.create` | | `{ via: "app" \| "canvas" \| "connector" }` |
| `course.delete` | | `{ jobsStopped }` |
| `course.settings` | | `{ changed: string[] }` (key names, not values) |
| `upload.start` | materialId | `{ kind: "pdf" \| "pptx" \| "docx" \| "text" \| "web" \| "google" \| "drive" \| "notion" \| "canvas", materialType, pages, bytes, heldBack, handwritten }` |
| `upload.finish` | materialId | `{ pages, topics, objectives, questions, dropped, costUsd }` |
| `upload.fail` | materialId | `{ step, attempt }` |
| `upload.pause`, `upload.resume`, `upload.stop`, `upload.retry` | materialId | `{ scope: "run" \| "course" }` |
| `material.remove` | materialId | `{ archivedObjectives, archivedTopics }` |
| `material.rename` | materialId | `{}` |
| `job.step-fail` | materialId? | `{ task: "upload" \| "topup" \| "deep" \| "relink", step, attempt }` |
| `topup.finish` | | `{ trigger: "session" \| "flag" \| "connector", objectives, questions }` |
| `topup.fail` | | `{ trigger, step }` |
| `dive.start` | topicId? | `{ scope: "course" \| "topic", questionsAsked }` |
| `dive.finish` | topicId? | `{ questions }` |
| `dive.fail` | topicId? | `{ step }` |
| `relink.finish` | | `{ links }` |
| `relink.fail` | | `{ step }` |
| `run.dead` | materialId? | `{ task, minutesRunning }` |
| `cron.runs` | | `{ killed, resumed }` |
| `model.fail` | | `{ provider, model, step, attempt }` (reason: `timeout` / `rate-limit` / `spend-limit` / `bad-output`) |
| `model.budget-refused` | | `{ scope: "student" \| "service", step }` |
| `session.finish` | sessionId | `{ mode, correct, total, seconds }` |
| `grade.fail` | questionId, objectiveId | `{ provider, model }` |
| `grade.lockout` | | `{ flaggedAnswers }` |
| `cram.enter` | examId | `{ days, hoursTotal, materials }` |
| `cram.stop` | examId | `{ daysIn }` |
| `exam.set` | examId | `{ via: "app" \| "connector", cramming, removed }` |
| `connector.connect`, `connector.disconnect` | | `{}` |
| `connector.tool-fail` | | `{ tool }` |
| `canvas.connect`, `canvas.disconnect` | | `{}` |
| `canvas.import` | | `{ canvasCourseId, filesPulled, filesRemaining, exams, entries }` |
| `notion.connect` | | `{}` |
| `notion.import` | | `{ pages }` |
| `google.connect`, `google.disconnect`, `google.refresh-fail` | | `{ feature: "calendar" \| "drive" }` |
| `calendar-feed.fail` | | `{}` |
| `admin.denied` | | `{ signedIn }` |
| `client.crash` | | `{ digest? }` (`request.route` is the page's route pattern) |
| `client.save-fail` | | `{ operation, status, failedRequestId }` |
| `client.load-fail` | | `{ what, status }` |

The six `console.error` paths and every `catch` that swallows an error become `error` rows.

## Write path

- `requestLog` and `logLine` in `src/lib/server/log.ts` keep writing the stdout line. They also
  store a row when the level is `warn` or `error` or the event is in `MILESTONES`.
- `requestLog` takes the `source` and the route pattern, generates the `request_id`, and the route
  returns it as `x-request-id`.
- In routes the insert runs in Next's `after()`, so the response never waits on it. In Trigger.dev
  jobs it is awaited at the end of each step.
- `errorFields` returns the whole message, the error's class and its stack (no truncation).
- `release` comes from `ORCA_RELEASE`, which the Deploy workflow sets to the commit sha on Vercel
  and Trigger.dev. Unset, it is null and shows as "unknown", never a guess.
- **Flood guard:** in each server instance, at most 20 stored rows a minute per
  `(event, reason, user)`. Further rows still go to stdout; their count rides on the next stored row
  as `metadata.meta.suppressed`. This keeps one retry loop from filling the table.
- **When storing fails:** the logger writes a stdout line `log.persist-failed` (`error`) with the
  insert's error and the event it was storing. It never throws and never retries.

## Browser errors

- `POST /api/client-log`, signed-in students only (rate limits are per user; a crash on the sign-in
  page goes unrecorded), zod-validated, rate limit `clientLog` (a count per hour, no size limit on
  the text), accepting only `client.crash`, `client.save-fail` and `client.load-fail`.
- Body: the event, the route pattern, the error's class, full message and stack, and for a failed
  save the store operation, the HTTP status and the failed request's `x-request-id`.
- Sources: an error boundary (`src/app/error.tsx` and `src/app/global-error.tsx`) and the store's
  save and load failure paths (`src/lib/store.tsx`).

## The Logs tab

Admin tabs: Overview · Users · **Logs** · Questions · Feedback · Spend. Same gate as every admin
page (`requireAdmin`, `forAdmin`: 404 to anyone else).

`/admin/logs`:

- **Tiles:** errors in the last 24 hours, errors in the last 7 days, and the top 5 reason codes over
  7 days with counts; each count links to that filter.
- **Filters**, kept in the URL so a filtered view can be shared:
  - Level: All · Warnings + errors (default) · Errors only.
  - User: a search box over name and email (partial, case-insensitive). The admin users endpoint
    gains `?q=`; matches show name, email and join date; picking one sets `?user=<id>`. Filtering is
    always by id, and emails are never written to `app_logs`. Rows with no user appear only when no
    user is picked.
  - Event area (upload, job, model, auth, connector, client, …), reason code, and time
    (24 h · 7 d · 30 d · all).
- **Table:** newest first, 100 rows a page with Older / Newer. Columns: time, level badge, event,
  user (links to `/admin/users/[id]`), course, status / reason, ms.
- **A row expands** to the full error message, stack trace and metadata (`ids` as links), collapsed to their first
  line until opened, and the `request_id` with a note to search it in the Vercel or Trigger.dev
  runtime logs.

`/admin/users/[id]` gains **Recent logs**: the user's last 20 rows and a link to
`/admin/logs?user=<id>`.

Reads go through `src/lib/server/admin-queries.ts`; the tiles come from a service-role-only SQL
function `admin_log_summary`, like the other `admin_*` functions.

## Testing

- Unit: which events are stored (level and `MILESTONES`), the flood guard, the registry's metadata
  check, and one route test: a refusal stores its `reason`, and `metadata` holds no student words.
- pgTAP: a student can't read or write `app_logs` or call `admin_log_summary`.
- `check:routes`: `/api/client-log` signed out, with a bad body, and over its rate limit.
- e2e: one spec. An admin sees seeded rows and filters by user; a non-admin gets a 404.

## Build order

One implementation plan, committed task by task:

1. `app_logs` migration, the registry, storing from the logger, the flood guard, `ORCA_RELEASE`.
2. The Logs tab, user search, and Recent logs on the user page.
3. Jobs, pipeline, model and cron failures; the six `console.error` paths; the swallowed catches;
   `admin.denied`.
4. Browser errors (`/api/client-log`, the error boundaries, the store's failure paths).
5. The remaining API routes, one area at a time: a `requestLog` line on each, plus its milestones.

## For `docs/TO-DISCUSS.md` when built

- Full error messages and stacks can quote student data (decision 5); rows are kept forever
  (decision 2). A student's erasure request would need a manual delete from `app_logs`.
- Crashes on signed-out pages (sign-in, sign-up) aren't recorded.
