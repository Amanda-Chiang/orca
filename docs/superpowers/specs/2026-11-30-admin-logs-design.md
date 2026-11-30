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
| `metadata` | jsonb | no | default `{}`; everything else (below) |

- No foreign keys on the id columns: deleting a course or an account never blocks or removes its
  log rows.
- RLS on, no policies, no grants to `anon` or `authenticated`: service role only, like
  `security_events`.
- Index: `(user_id, at desc)`. The newest-first list reads `at` directly; `course_id` and `run_id`
  filters scan, which is fine at this size.

### Typed metadata

`src/lib/logs/events.ts` (pure, loads under plain Node) is the registry: a TypeScript map from each
event name to the type of its metadata, and the `MILESTONES` set.

- Keys any event may carry: `route` (the route pattern, e.g. `/api/materials/[id]`, never the
  concrete URL, because `/api/mcp/<token>` and the calendar feed URL hold secrets), `ms`,
  `ms_<step>`, `error`, `errorName`, `stack`, `release`, `suppressed`.
- Keys per event, e.g. `upload.fail` → `{ materialId, step, pages? }`,
  `evidence.record` → `{ kind, objectiveId, questionId?, outcome? }`.
- Logging a key an event doesn't declare fails to compile. Declared keys are ids, codes, counts and
  flags, never free text the student wrote. `error` and `stack` are the only free text.

## Which events are stored

**Rule 1: every refusal and failure.** Once a route has its `requestLog` line, a 4xx is stored as
`warn` and a 5xx as `error`, with its `reason`. This includes 429s (rate limits), signed-out
heartbeats (401, no user: they only happen when a session expires while a tab is open, one per tab
every 5 minutes, and a lot of them would mean sessions expire when they shouldn't) and refused admin
requests (`admin.denied`, `warn`, with the user id when signed in). Successful admin reads stay in
`security_events` only, or browsing the Logs tab would fill it.

**Rule 2: successes are stored only when the event is a milestone.**

| Area | Events |
|---|---|
| Account | `auth.sign-up`, `auth.sign-in`, `auth.sign-in-failed` (reason only, no email), `auth.password-reset` |
| Courses | `course.create` (`via`: app / canvas / connector), `course.delete`, `course.settings` (names of the keys changed) |
| Uploads | `upload.start` (file kind, pages, held back), `upload.finish` (topics, objectives, questions, ms), `upload.fail` (step, reason), `upload.pause`, `upload.resume`, `upload.stop`, `upload.retry`, `material.remove`, `material.rename` |
| Jobs | `job.step-fail` (pipeline step, reason), `topup.finish`, `topup.fail`, `dive.start`, `dive.finish`, `dive.fail`, `relink.finish`, `relink.fail`, `run.dead` (declared dead by the sweep), `cron.runs` (counts killed and resumed) |
| Model | `model.fail` (provider, model, step, reason: timeout / rate-limit / spend-limit / bad-output), `model.budget-refused` |
| Study | `session.finish` (mode, correct, total), `grade.fail` (fell back to self-marking), `grade.lockout` |
| Cram | `cram.enter`, `cram.stop`, `exam.set` |
| Connector | `connector.connect`, `connector.disconnect`, `connector.tool-fail` (tool, reason) |
| Integrations | `canvas.connect`, `canvas.disconnect`, `canvas.import` (files pulled, remaining), `notion.connect`, `notion.import`, `google.connect`, `google.disconnect`, `google.refresh-fail`, `calendar-feed.fail` |
| Admin | `admin.denied` |
| Browser | `client.crash`, `client.save-fail`, `client.load-fail` |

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
  as `metadata.suppressed`. This keeps one retry loop from filling the table.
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
- **A row expands** to the full error message, stack trace and metadata, collapsed to their first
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
