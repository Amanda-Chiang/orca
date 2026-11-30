# Admin Logs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store every error, refusal and milestone in an `app_logs` table and show them in a Logs tab in the admin view, as the first place to look when debugging.

**Architecture:** The existing logger (`src/lib/server/log.ts`) keeps writing its flat stdout line and, for a line worth keeping, also builds a row (pure code in `src/lib/logs/`) into a buffer kept on `globalThis`. A sink registered on the server inserts the buffer into `app_logs` after the response (`after()`), or at the end of a job step. The request wrappers (`forStudent`, `forAdmin`, the MCP route) own each request's line, so refusals answered outside a handler are logged too. The browser reports crashes, failed saves and the milestones it saves straight to Supabase through `POST /api/client-log`. The admin view reads the table.

**Tech Stack:** Next.js 16 route handlers, server components and `instrumentation.ts`, Supabase Postgres (migration, RLS, pgTAP), `zod`, `node:test`, Playwright, Trigger.dev tasks.

**Spec:** `docs/superpowers/specs/2026-11-30-admin-logs-design.md`. Read it before starting; this plan doesn't repeat its reasoning.

**Where to work:** the worktree `/Users/amandachiang/Downloads/School/Projects/orca-new-admin-logs` on branch `admin-logs`. Never switch the main checkout (`orca-new`).

## Global Constraints

- Rows are kept forever: nothing prunes `app_logs`.
- No length limits on error messages, stacks or metadata (no `.slice`, no truncation), in the table or in stdout.
- One index on `app_logs`: `(user_id, at desc)`. No other index.
- Stored: every `warn` and `error`, plus `info` rows whose event is in `MILESTONES` and whose status is below 400. Nothing else.
- `ids` and `data` hold ids, codes, counts and flags only, never text the student wrote, tokens, keys, cookies or emails. `error.message` and `error.stack` are the only free text.
- `request.route` is a route pattern (`/api/materials/[id]`), never a concrete URL.
- The stdout line keeps its flat shape: `{ at, level, event, ...fields, status, ms, ms_<step> }`.
- `src/lib/logs/*` and `src/lib/server/log.ts` load under plain Node: relative imports ending in `.ts`, `import type`, no `next/*` and no Supabase imports (the pure pipeline imports `log.ts`).
- Logger state (buffer, sink, flood guard) lives on `globalThis` under `Symbol.for` keys; a logged error is marked with a `Symbol.for("orca.logged")` property.
- Logging never throws into the caller and never retries; a failed insert writes one stdout line `log.persist-failed` that is never stored.
- No new dependency.
- Migration numbered after the newest in `supabase/migrations/` (today `20261130090000_connector_links`); this plan uses `20261130100000`.
- Commit as the machine's git user (never `-c user.name/user.email`). Commit messages one or two lines.
- Per task (Fix-mode checks): `npx tsc --noEmit` (run `npx next typegen` first when a route was added), `npx eslint <changed files>`, the task's own test file(s). `npm run locked -- npm run test:db` when a migration or pgTAP file changed. Merge gate once, in the last task.
- Node: `export PATH=$HOME/.nvm/versions/node/v24.20.0/bin:$PATH` before any command.

## File structure

| File | Responsibility |
|---|---|
| `supabase/migrations/20261130100000_app_logs.sql` | create: the table, its index, RLS, `admin_log_summary` |
| `supabase/tests/30_app_logs.test.sql` | create: students can't read, write or summarise |
| `src/lib/release.ts` | create: `RELEASE`, `null` in the repo, rewritten by the Deploy workflow |
| `src/lib/logs/events.ts` | create (pure): event names, each event's `data` type, `MILESTONES`, providers, sources |
| `src/lib/logs/error.ts` | create (pure): `errorDetail` (the envelope's `error`) and `errorFields` (the flat stdout fields) |
| `src/lib/logs/row.ts` | create (pure): `buildRow` (store-or-not, the id check, the envelope) and `FloodGuard` |
| `src/lib/server/log.ts` | modify: keeps `requestLog`/`logLine`, adds typed `logEvent`, the buffer, sink, `flushLogs`, the logged-error mark |
| `src/lib/server/log-sink.ts` | create: the Supabase sink, `ensureLogSink`, `scheduleFlush`, `reportRequestError` |
| `src/instrumentation.ts` | create: registers the sink, `onRequestError` |
| `src/proxy.ts` | modify: mints `x-request-id` |
| `src/lib/server/student.ts` | modify: `forStudent` owns the request's line |
| `src/lib/server/admin.ts` | modify: `admin.denied`, `routeOf` drops `q` |
| `src/lib/connector/mcp.ts`, `src/app/api/mcp/[token]/route.ts` | modify: observation hook, `integration.session`, `connector.tool-fail` |
| `src/lib/server/admin-queries.ts`, `src/app/admin/logs/page.tsx`, `src/components/admin/LogTable.tsx`, `src/components/admin/UserSearch.tsx`, `src/app/admin/users/[id]/page.tsx`, `src/components/admin/AdminPage.tsx`, `src/app/api/admin/users/route.ts` | the Logs tab |
| `src/lib/server/jobs/run.ts`, `src/trigger/jobs.ts`, `src/lib/server/staged/run.ts`, `src/lib/server/model.ts`, `src/app/api/cron/runs/route.ts`, the six `console.error` files | jobs and failures |
| `src/app/api/client-log/route.ts`, `src/lib/client-log.ts`, `src/app/error.tsx`, `src/app/global-error.tsx`, `src/lib/store.tsx`, `src/lib/limits.ts` | browser errors and milestones |
| every other `src/app/api/**/route.ts`, `src/app/auth/actions.ts` | events and reason codes |

---

### Task 1: The table, its summary function and the release constant

**Files:**
- Create: `supabase/migrations/20261130100000_app_logs.sql`
- Create: `supabase/tests/30_app_logs.test.sql`
- Create: `src/lib/release.ts`
- Modify: `src/lib/supabase/database.types.ts` (regenerated)
- Modify: `.github/workflows/deploy.yml`

**Interfaces:**
- Produces: table `public.app_logs` (columns as in the spec), function `public.admin_log_summary(p_now timestamptz default now()) returns jsonb` answering `{ "errors_24h": int, "errors_7d": int, "top_reasons": [{ "reason": text, "count": int }] }`, and `export const RELEASE: string | null`.

- [ ] **Step 1: Check whether rate-limit actions are constrained**

Run: `grep -n "action" supabase/migrations/20261005220000_cost_guard.sql`
Expected: `action text not null` with no `check (action in …)`. If a check list exists, add `clientError` and `clientMilestone` to it in Step 3's migration (Task 9 uses both).

- [ ] **Step 2: Write the failing pgTAP test**

`supabase/tests/30_app_logs.test.sql`:

```sql
-- The app's log (2026-11-30): server-only. A student can't read or write it, nor call the summary;
-- the summary counts errors and the top reasons.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

\set A aaaaaaaa-0000-4000-8000-000000000301

create function pg_temp.act_as(uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  select set_config('role', 'authenticated', true);
$$;

insert into auth.users (id, email) values (:'A', 'a30@example.com');
insert into public.app_logs (at, level, event, source, user_id, status, reason, metadata) values
  (now() - interval '1 hour', 'error', 'evidence.record', 'api', :'A', 500, 'error', '{}'),
  (now() - interval '2 days', 'error', 'upload.fail', 'job', :'A', null, 'model-timeout', '{}'),
  (now() - interval '3 days', 'warn', 'evidence.record', 'api', :'A', 404, 'no-course', '{}'),
  (now() - interval '3 days', 'warn', 'evidence.record', 'api', null, 401, 'signed-out', '{}'),
  (now() - interval '10 days', 'error', 'upload.fail', 'job', :'A', null, 'model-timeout', '{}'),
  (now() - interval '1 hour', 'info', 'course.create', 'browser', :'A', null, null, '{}');

select is((public.admin_log_summary() ->> 'errors_24h')::int, 1, 'one error in the last 24 hours');
select is((public.admin_log_summary() ->> 'errors_7d')::int, 2, 'two in the last 7 days');
select is(public.admin_log_summary() -> 'top_reasons' -> 0 ->> 'reason', 'error', 'reasons are ranked by count, then name');
select is(jsonb_array_length(public.admin_log_summary() -> 'top_reasons'), 4, 'warnings count toward reasons; info rows and older rows don''t');
select throws_ok($$insert into public.app_logs (at, level, event, source) values (now(), 'loud', 'x.y', 'api')$$, '23514', null, 'the level is checked');

select pg_temp.act_as(:'A');
select throws_ok($$select count(*) from public.app_logs$$, '42501', null, 'a student can''t read the log');
select throws_ok($$insert into public.app_logs (at, level, event, source) values (now(), 'info', 'x.y', 'api')$$, '42501', null, 'nor write it');
select throws_ok($$select public.admin_log_summary()$$, '42501', null, 'nor call the summary');
reset role;

select * from finish();
rollback;
```

- [ ] **Step 3: Run it to see it fail**

Run: `npm run locked -- npm run test:db`
Expected: FAIL in `30_app_logs.test.sql`: relation `public.app_logs` does not exist.

- [ ] **Step 4: Write the migration**

`supabase/migrations/20261130100000_app_logs.sql`:

```sql
-- The app's log (2026-11-30, spec docs/superpowers/specs/2026-11-30-admin-logs-design.md): every
-- warning and error, and the milestones of what each student did, written by the server's logger
-- (src/lib/server/log.ts) and read by the admin view's Logs tab. Kept forever (owner). No foreign
-- keys: a deleted course or account never blocks or removes its rows. Server-only.

create table public.app_logs (
  log_id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  level text not null check (level in ('info', 'warn', 'error')),
  event text not null check (event ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  source text not null check (source in ('api', 'job', 'connector', 'browser', 'cron', 'server')),
  user_id uuid,
  course_id uuid,
  run_id uuid,
  provider text check (provider is null or provider in ('canvas', 'notion', 'google', 'connector', 'calendar-feed', 'openai', 'anthropic')),
  status integer,
  reason text,
  request_id uuid,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object')
);
-- The one index (owner): a user's rows, newest first. The all-users list and the summary scan.
create index app_logs_user_at on public.app_logs (user_id, at desc);
alter table public.app_logs enable row level security;
-- No policies: only the service role reads or writes it.
revoke all on public.app_logs from anon, authenticated;

-- The Logs tab's tiles: errors in the last day and week, and the five commonest reasons (warnings
-- and errors) over the week.
create function public.admin_log_summary(p_now timestamptz default now()) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'errors_24h', (select count(*) from public.app_logs where level = 'error' and at > p_now - interval '1 day'),
    'errors_7d', (select count(*) from public.app_logs where level = 'error' and at > p_now - interval '7 days'),
    'top_reasons', coalesce((
      select jsonb_agg(jsonb_build_object('reason', reason, 'count', n) order by n desc, reason)
      from (
        select reason, count(*) as n from public.app_logs
        where level in ('warn', 'error') and reason is not null and at > p_now - interval '7 days'
        group by reason order by count(*) desc, reason limit 5
      ) r
    ), '[]'::jsonb)
  );
$$;
revoke execute on function public.admin_log_summary(timestamptz) from public, anon, authenticated;
```

- [ ] **Step 5: Run the test to see it pass, then regenerate types**

Run: `npm run locked -- npm run test:db`
Expected: PASS, `30_app_logs.test.sql .. ok`.
Run: `npm run locked -- npm run db:types`
Expected: `src/lib/supabase/database.types.ts` now has `app_logs` and `admin_log_summary`.

- [ ] **Step 6: The release constant**

`src/lib/release.ts`:

```ts
/**
 * The commit this build was deployed from, or null (local, CI, tests). The Deploy workflow rewrites
 * this file in its working tree right before each deploy (never committed), so a log row can say
 * which deploy it came from (2026-11-30, docs/superpowers/specs/2026-11-30-admin-logs-design.md).
 */
export const RELEASE: string | null = null;
```

- [ ] **Step 7: The Deploy workflow writes it before each deploy**

In `.github/workflows/deploy.yml`, add a step **before** the step with `id: diff` (so a manual dispatch with nothing new still has it):

```yaml
      - name: The commit being deployed
        id: release
        run: echo "sha=$(git rev-parse --short origin/main)" >> "$GITHUB_OUTPUT"
```

In "Deploy the job code to Trigger.dev (prod)", replace the `run:` block with:

```yaml
        run: |
          npm ci --no-audit --no-fund
          printf 'export const RELEASE: string | null = "%s";\n' "${{ steps.release.outputs.sha }}" > src/lib/release.ts
          npx --yes trigger.dev@4.8.3 deploy --env prod
          git checkout -- src/lib/release.ts
```

In "Deploy backend-implementation to Vercel (production)", insert this line right before `npx --yes vercel@66.6.0 deploy …`:

```yaml
          printf 'export const RELEASE: string | null = "%s";\n' "${{ steps.release.outputs.sha }}" > src/lib/release.ts
```

(The checkout step must fetch `origin/main`; it already does, since the merge step uses it. If `git rev-parse origin/main` fails there, move the new step after the existing `git fetch`.)

- [ ] **Step 8: Check and commit**

Run: `npx tsc --noEmit`
Expected: no errors.

```bash
git add supabase/migrations/20261130100000_app_logs.sql supabase/tests/30_app_logs.test.sql src/lib/release.ts src/lib/supabase/database.types.ts .github/workflows/deploy.yml
git commit -m "Logs: app_logs table and summary (server-only, kept forever); the deploy's commit compiled in"
```

---

### Task 2: The pure log model (events, errors, rows, flood guard)

**Files:**
- Create: `src/lib/logs/events.ts`, `src/lib/logs/error.ts`, `src/lib/logs/row.ts`
- Test: `tests/logs/row.test.ts`, `tests/logs/error.test.ts`

**Interfaces:**
- Produces (used by every later task):

```ts
// events.ts
export type Level = "info" | "warn" | "error";
export type Source = "api" | "job" | "connector" | "browser" | "cron" | "server";
export type Provider = "canvas" | "notion" | "google" | "connector" | "calendar-feed" | "openai" | "anthropic";
export interface EventData { /* one key per event, see Step 3 */ }
export type EventName = keyof EventData;
export const MILESTONES: ReadonlySet<EventName>;
export const ID_KEYS: readonly ["materialId", "topicId", "objectiveId", "questionId", "examId", "sessionId", "linkId"];
export type LogIds = Partial<Record<(typeof ID_KEYS)[number], string>>;
// error.ts
export interface LogError { name: string; message: string; stack: string | null; code: string | null; details: string | null; hint: string | null; cause: LogError | LogError[] | null }
export function errorDetail(e: unknown, depth?: number): LogError;
export function errorFields(e: unknown): { error: string; errorName: string; stack?: string };
// row.ts
export interface AppLogRow { log_id: string; at: string; level: Level; event: string; source: Source; user_id: string | null; course_id: string | null; run_id: string | null; provider: Provider | null; status: number | null; reason: string | null; request_id: string | null; metadata: Envelope }
export interface Envelope { request: { route: string; method: string | null; ms: number | null; steps: Record<string, number> } | null; error: LogError | null; ids: Record<string, string>; data: Record<string, unknown>; meta: { release: string | null; suppressed: number } }
export interface LogInput { at: string; level: Level; event: string; source: Source; status?: number | null; reason?: string | null; provider?: Provider | null; requestId?: string | null; route?: string | null; method?: string | null; ms?: number | null; steps?: Record<string, number>; flat?: Record<string, unknown>; ids?: LogIds; data?: Record<string, unknown>; error?: unknown; release: string | null }
export function shouldStore(input: Pick<LogInput, "level" | "event" | "status">): boolean;
export function buildRow(input: LogInput, newId: () => string): AppLogRow;
export class FloodGuard { constructor(perMinute?: number); admit(row: AppLogRow, nowMs: number): { store: boolean; suppressed: number } }
export const isUuid: (v: unknown) => v is string;
```

- [ ] **Step 1: Write the failing tests**

`tests/logs/error.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { errorDetail, errorFields } from "../../src/lib/logs/error.ts";

test("an Error keeps its whole message and stack, and its cause chain to five levels", () => {
  const long = "x".repeat(5_000);
  let e: Error = new Error("root");
  for (let i = 0; i < 7; i += 1) e = new Error(`level ${i}`, { cause: e });
  const top = new TypeError(long, { cause: e });
  const d = errorDetail(top);
  assert.equal(d.name, "TypeError");
  assert.equal(d.message.length, 5_000, "never cut");
  assert.ok(d.stack?.includes("TypeError"));
  let depth = 0;
  let c = d.cause;
  while (c && !Array.isArray(c)) { depth += 1; c = c.cause; }
  assert.equal(depth, 5, "a depth cap, not a length cap");
});

test("a PostgrestError-shaped object keeps code, details and hint", () => {
  const d = errorDetail({ message: "duplicate key", code: "23505", details: "Key (id)=(1) exists.", hint: null });
  assert.deepEqual([d.name, d.message, d.code, d.details, d.hint, d.stack], ["object", "duplicate key", "23505", "Key (id)=(1) exists.", null, null]);
});

test("strings, null, undefined, circular objects and BigInt never throw", () => {
  assert.deepEqual([errorDetail("boom").name, errorDetail("boom").message], ["string", "boom"]);
  assert.deepEqual([errorDetail(null).name, errorDetail(null).message], ["null", "null"]);
  assert.deepEqual([errorDetail(undefined).name, errorDetail(undefined).message], ["undefined", "undefined"]);
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  assert.equal(errorDetail(circular).message, "[object Object]");
  assert.equal(errorDetail({ n: 10n }).message, "[object Object]");
});

test("an AggregateError lists its errors", () => {
  const d = errorDetail(new AggregateError([new Error("a"), "b"], "both"));
  assert.ok(Array.isArray(d.cause));
  assert.deepEqual((d.cause as { message: string }[]).map((x) => x.message), ["a", "b"]);
});

test("errorFields is the flat stdout form, uncut", () => {
  const f = errorFields(new RangeError("y".repeat(900)));
  assert.equal(f.errorName, "RangeError");
  assert.equal(f.error.length, 900);
  assert.equal(typeof f.stack, "string");
  assert.deepEqual(errorFields("plain"), { error: "plain", errorName: "string" });
});
```

`tests/logs/row.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { FloodGuard, buildRow, shouldStore } from "../../src/lib/logs/row.ts";

const U = "10000000-0000-4000-8000-000000000001";
const C = "c0000000-0000-4000-8000-000000000001";
let n = 0;
const newId = () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}`;
const base = { at: "2026-11-30T12:00:00.000Z", source: "api" as const, release: null };

test("warnings and errors are stored; info only for a milestone under 400", () => {
  assert.equal(shouldStore({ level: "warn", event: "evidence.record", status: 404 }), true);
  assert.equal(shouldStore({ level: "error", event: "evidence.record", status: 500 }), true);
  assert.equal(shouldStore({ level: "info", event: "evidence.record", status: 201 }), false, "a routine success stays in stdout");
  assert.equal(shouldStore({ level: "info", event: "course.delete", status: 200 }), true);
  assert.equal(shouldStore({ level: "info", event: "course.delete" }), true, "a job milestone has no status");
});

test("the envelope always has its five keys, null where they don't apply", () => {
  const row = buildRow({ ...base, level: "info", event: "course.delete", status: 200, flat: { studentId: U, courseId: C }, data: { jobsStopped: 2 } }, newId);
  assert.deepEqual(Object.keys(row.metadata).sort(), ["data", "error", "ids", "meta", "request"]);
  assert.equal(row.metadata.request, null);
  assert.equal(row.metadata.error, null);
  assert.deepEqual(row.metadata.data, { jobsStopped: 2 });
  assert.deepEqual(row.metadata.meta, { release: null, suppressed: 0 });
  assert.equal(row.user_id, U, "studentId in the flat fields fills user_id");
  assert.equal(row.course_id, C);
});

test("a non-UUID id becomes a null column and is kept in ids", () => {
  const row = buildRow({ ...base, level: "warn", event: "evidence.record", status: 400, flat: { studentId: "connector:2026-11-30", courseId: "not-a-uuid", runId: 7 } }, newId);
  assert.equal(row.user_id, null);
  assert.equal(row.course_id, null);
  assert.equal(row.run_id, null);
  assert.deepEqual(row.metadata.ids, { userId: "connector:2026-11-30", courseId: "not-a-uuid", runId: "7" });
});

test("a refused milestone carries only the names of the bad fields", () => {
  const row = buildRow({ ...base, level: "warn", event: "upload.start", status: 400, flat: { fields: ["size", "mime"] }, data: { kind: "pdf" } }, newId);
  assert.deepEqual(row.metadata.data, { fields: ["size", "mime"] });
});

test("request, error and steps go in the envelope; flat non-id fields don't leak into data", () => {
  const row = buildRow({ ...base, level: "error", event: "evidence.record", status: 500, route: "/api/evidence", method: "POST", ms: 12, steps: { ms_structure: 5 }, flat: { kind: "answer", reason: "error" }, error: new Error("db down"), reason: "error", requestId: "r1" }, newId);
  assert.deepEqual(row.metadata.request, { route: "/api/evidence", method: "POST", ms: 12, steps: { structure: 5 } });
  assert.equal(row.metadata.error?.message, "db down");
  assert.equal(row.reason, "error");
  assert.equal(row.request_id, null, "a request id that isn't a UUID is dropped to null");
  assert.deepEqual(row.metadata.data, {});
});

test("the flood guard admits 20 a minute per key, counts the rest, and forgets old minutes", () => {
  const g = new FloodGuard(20);
  const row = (user: string | null, route = "/api/heartbeat") => buildRow({ ...base, level: "warn", event: "heartbeat.beat", status: 401, reason: "signed-out", route, flat: user ? { studentId: user } : {} }, newId);
  const t0 = Date.parse(base.at);
  for (let i = 0; i < 20; i += 1) assert.equal(g.admit(row(U), t0).store, true);
  assert.equal(g.admit(row(U), t0).store, false);
  assert.equal(g.admit(row(U), t0).store, false);
  assert.equal(g.admit(row(null), t0).store, true, "no user: keyed by route, not shared with the user's bucket");
  assert.equal(g.admit(row(null, "/api/state"), t0).store, true);
  const next = g.admit(row(U), t0 + 60_000);
  assert.deepEqual(next, { store: true, suppressed: 2 }, "the next stored row carries the skipped count");
  assert.equal(g.size() <= 3, true, "old minute windows are evicted");
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/logs/`
Expected: FAIL, `Cannot find module '…/src/lib/logs/error.ts'`.

- [ ] **Step 3: Write `src/lib/logs/events.ts`**

```ts
/**
 * The log's event registry (2026-11-30, spec docs/superpowers/specs/2026-11-30-admin-logs-design.md):
 * every event the app stores, the type of its `data`, and which are milestones (stored on success).
 * Pure: loads under plain Node. `data` holds ids, codes, counts and flags only, never text the student
 * wrote. A refused or failed request on any event carries `{ fields?: string[] }` instead.
 */
import type { StepName } from "../pipeline/schemas.ts";

export type Level = "info" | "warn" | "error";
export type Source = "api" | "job" | "connector" | "browser" | "cron" | "server";
export const PROVIDERS = ["canvas", "notion", "google", "connector", "calendar-feed", "openai", "anthropic"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const ID_KEYS = ["materialId", "topicId", "objectiveId", "questionId", "examId", "sessionId", "linkId"] as const;
export type LogIds = Partial<Record<(typeof ID_KEYS)[number], string>>;

type Via = "app" | "canvas" | "connector";
type Feature = "calendar" | "drive" | null;
type Job = "upload" | "top-up" | "deep-review" | "staged-upload";
type Phase = "prepare" | "structure" | "questions" | null;
type ModelStep = StepName | "grade";
export type MaterialVia = "file" | "paste" | "web" | "google" | "drive" | "notion" | "canvas" | "connector";
export type ConnectorClient = "claude" | "chatgpt" | "other";

export interface EventData {
  // Requests whose route has no event of its own, and the routine ones (stored only when refused or failed).
  "api.unnamed": Record<string, never>;
  "evidence.record": Record<string, never>;
  "heartbeat.beat": Record<string, never>;
  "admin.read": Record<string, never>;
  "connector.call": Record<string, never>;
  "connector.list": Record<string, never>;
  "connector.create": Record<string, never>;
  "connector.rename": Record<string, never>;
  "connector.disconnect": Record<string, never>;
  "server.error": { routeType: "render" | "route" | "action" | "proxy" };
  "log.persist-failed": Record<string, never>;
  // Account
  "auth.sign-up": Record<string, never>;
  "auth.sign-in": Record<string, never>;
  "auth.sign-in-failed": Record<string, never>;
  "auth.password-reset": { step: "requested" | "completed" };
  // Courses
  "course.create": { via: Via };
  "course.delete": { jobsStopped: number };
  "course.settings": { changed: string[] };
  // Uploads
  "upload.start": { kind: "pdf" | "pptx" | "docx" | "text"; via: MaterialVia; materialType: string; pages: number | null; bytes: number | null; heldBack: boolean; handwritten: boolean };
  "upload.finish": { protocol: "legacy" | "staged"; pages: number | null; topics: number; objectives: number; questions: number; dropped: number; costUsd: number | null };
  "upload.fail": { protocol: "legacy" | "staged"; phase: Phase; step: ModelStep | null; attempt: number | null };
  "upload.pause": { scope: "run" | "course" };
  "upload.resume": { scope: "run" | "course" };
  "upload.stop": { scope: "run" | "course" };
  "upload.retry": { scope: "run" | "course" };
  "material.remove": { archivedObjectives: number; archivedTopics: number };
  "material.rename": Record<string, never>;
  // Jobs
  "job.step-fail": { job: Job; phase: Phase; step: ModelStep | null; attempt: number | null };
  "topup.finish": { trigger: "session" | "flag" | "connector" | null; objectives: number; questions: number };
  "topup.fail": { trigger: "session" | "flag" | "connector" | null; step: ModelStep | null };
  "dive.start": { scope: "course" | "topic"; questionsAsked: number };
  "dive.finish": { questions: number };
  "dive.fail": { step: ModelStep | null };
  "relink.finish": { links: number };
  "relink.fail": Record<string, never>;
  "run.dead": { job: Job; minutesRunning: number | null };
  "cron.runs": { killed: number; resumed: number };
  // Model
  "model.fail": { model: string; step: ModelStep; attempt: number | null };
  "model.budget-refused": { scope: "student" | "service"; step: ModelStep };
  // Study and cram
  "session.finish": { mode: string; correct: number; total: number; seconds: number };
  "grade.fail": { model: string };
  "grade.lockout": { flaggedAnswers: number };
  "cram.enter": { via: "app" | "connector"; days: number | null; hoursTotal: number | null; materials: number | null };
  "cram.stop": { via: "app" | "connector"; daysIn: number | null };
  "exam.set": { via: "app" | "connector"; cramming: boolean; removed: boolean };
  // Integrations (the provider column says which)
  "integration.connect": { feature: Feature };
  "integration.connect-failed": { feature: Feature };
  "integration.disconnect": { feature: Feature };
  "integration.token-replaced": Record<string, never>;
  "integration.auth-lost": { feature: Feature };
  "integration.import": { items: number; remaining: number; canvasCourseId?: string; exams?: number; entries?: number };
  "integration.session": { client: ConnectorClient };
  "connector.tool-fail": { tool: string; outcome: "refused" | "threw" };
  "calendar-feed.fail": Record<string, never>;
  // Admin
  "admin.denied": { signedIn: boolean };
  // Browser
  "client.crash": { digest?: string };
  "client.save-fail": { operation: string; status: number | null; failedRequestId: string | null };
  "client.load-fail": { what: string; status: number | null };
}
export type EventName = keyof EventData;

/** Events stored on success (status below 400, or no status and level info). */
export const MILESTONES: ReadonlySet<EventName> = new Set<EventName>([
  "auth.sign-up", "auth.sign-in", "auth.password-reset",
  "course.create", "course.delete", "course.settings",
  "upload.start", "upload.finish", "upload.pause", "upload.resume", "upload.stop", "upload.retry", "material.remove", "material.rename",
  "topup.finish", "dive.start", "dive.finish", "relink.finish", "cron.runs",
  "session.finish", "cram.enter", "cram.stop", "exam.set",
  "integration.connect", "integration.disconnect", "integration.token-replaced", "integration.import", "integration.session",
]);

/** The connector's real tool names; anything else a caller names is logged as "unknown". */
export const CONNECTOR_TOOLS = ["add_material", "add_questions", "check_answer", "course_state", "flag_check", "log_evidence", "log_problem", "log_session", "material_for", "next_questions", "questions_for", "record_answer", "set_course", "set_exam", "set_preferences", "vault_material"] as const;

/** The MCP client's self-reported name, mapped to a code (it is caller-supplied, so never stored as given). */
export function connectorClient(name: unknown): ConnectorClient {
  const s = typeof name === "string" ? name.toLowerCase() : "";
  if (s.includes("claude")) return "claude";
  if (s.includes("chatgpt") || s.includes("openai")) return "chatgpt";
  return "other";
}
```

- [ ] **Step 4: Write `src/lib/logs/error.ts`**

```ts
/**
 * What a thrown value becomes in a log (2026-11-30): never cut (owner), never throwing. `errorDetail`
 * is the stored envelope's `error`; `errorFields` the flat fields of the stdout line. Pure.
 */
export interface LogError {
  name: string;
  message: string;
  stack: string | null;
  code: string | null;
  details: string | null;
  hint: string | null;
  cause: LogError | LogError[] | null;
}

const MAX_DEPTH = 5;
const str = (v: unknown): string | null => (typeof v === "string" ? v : v === null || v === undefined ? null : String(v));

export function errorDetail(e: unknown, depth = 0): LogError {
  if (e instanceof Error) {
    const raw = e as Error & { code?: unknown; details?: unknown; hint?: unknown; cause?: unknown };
    let cause: LogError | LogError[] | null = null;
    if (depth < MAX_DEPTH) {
      if (e instanceof AggregateError) cause = e.errors.map((x) => errorDetail(x, depth + 1));
      else if (raw.cause !== undefined) cause = errorDetail(raw.cause, depth + 1);
    }
    return { name: e.name, message: e.message, stack: e.stack ?? null, code: str(raw.code), details: str(raw.details), hint: str(raw.hint), cause };
  }
  // A PostgrestError-shaped object (not an Error subclass) keeps code, details and hint. Anything
  // else reads as String(value), which never throws (a circular value or a BigInt would make
  // JSON.stringify throw).
  if (e !== null && typeof e === "object") {
    const o = e as Record<string, unknown>;
    return { name: "object", message: typeof o.message === "string" ? o.message : String(e), stack: null, code: str(o.code), details: str(o.details), hint: str(o.hint), cause: null };
  }
  return { name: e === null ? "null" : typeof e, message: typeof e === "string" ? e : String(e), stack: null, code: null, details: null, hint: null, cause: null };
}

/** The flat fields a stdout line carries for a thrown value. */
export function errorFields(e: unknown): { error: string; errorName: string; stack?: string } {
  const d = errorDetail(e);
  return { error: d.message, errorName: d.name, ...(d.stack ? { stack: d.stack } : {}) };
}
```

- [ ] **Step 5: Write `src/lib/logs/row.ts`**

```ts
/**
 * One stored log row from one log line (2026-11-30): whether it is stored at all, the id check (a
 * value that isn't a UUID goes to `metadata.ids`, never into a uuid column, so the insert can't fail
 * on it), and the standard envelope. Pure.
 */
import { ID_KEYS, MILESTONES, type EventName, type Level, type LogIds, type Provider, type Source } from "./events.ts";
import { type LogError, errorDetail } from "./error.ts";

export interface Envelope {
  request: { route: string; method: string | null; ms: number | null; steps: Record<string, number> } | null;
  error: LogError | null;
  ids: Record<string, string>;
  data: Record<string, unknown>;
  meta: { release: string | null; suppressed: number };
}

export interface AppLogRow {
  log_id: string;
  at: string;
  level: Level;
  event: string;
  source: Source;
  user_id: string | null;
  course_id: string | null;
  run_id: string | null;
  provider: Provider | null;
  status: number | null;
  reason: string | null;
  request_id: string | null;
  metadata: Envelope;
}

export interface LogInput {
  at: string;
  level: Level;
  event: string;
  source: Source;
  status?: number | null;
  reason?: string | null;
  provider?: Provider | null;
  requestId?: string | null;
  route?: string | null;
  method?: string | null;
  ms?: number | null;
  /** `ms_<name>` → milliseconds, as the stdout line has them. */
  steps?: Record<string, number>;
  /** The stdout line's own fields: ids are read from them (studentId/userId, courseId, runId, ID_KEYS) and `fields` for a refusal. */
  flat?: Record<string, unknown>;
  ids?: LogIds;
  data?: Record<string, unknown>;
  error?: unknown;
  release: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export function shouldStore({ level, event, status }: { level: Level; event: string; status?: number | null }): boolean {
  if (level !== "info") return true;
  if (!MILESTONES.has(event as EventName)) return false;
  return status === undefined || status === null || status < 400;
}

const refused = (level: Level, status: number | null | undefined) => level !== "info" || (typeof status === "number" && status >= 400);

export function buildRow(input: LogInput, newId: () => string): AppLogRow {
  const flat = input.flat ?? {};
  const ids: Record<string, string> = {};
  const column = (key: string, value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    if (isUuid(value)) return value;
    ids[key] = String(value);
    return null;
  };
  const userId = column("userId", flat.userId ?? flat.studentId);
  const courseId = column("courseId", flat.courseId);
  const runId = column("runId", flat.runId);
  for (const key of ID_KEYS) {
    const v = input.ids?.[key] ?? flat[key];
    if (v !== undefined && v !== null) ids[key] = String(v);
  }
  const steps: Record<string, number> = {};
  for (const [k, v] of Object.entries(input.steps ?? {})) steps[k.replace(/^ms_/, "")] = v;
  const isRefusal = refused(input.level, input.status);
  const fields = Array.isArray(flat.fields) ? (flat.fields as unknown[]).map(String) : undefined;
  return {
    log_id: newId(),
    at: input.at,
    level: input.level,
    event: input.event,
    source: input.source,
    user_id: userId,
    course_id: courseId,
    run_id: runId,
    provider: input.provider ?? null,
    status: input.status ?? null,
    reason: input.reason ?? (typeof flat.reason === "string" ? flat.reason : null),
    request_id: isUuid(input.requestId) ? input.requestId : null,
    metadata: {
      request: input.route ? { route: input.route, method: input.method ?? null, ms: input.ms ?? null, steps } : null,
      error: input.error === undefined ? null : errorDetail(input.error),
      ids,
      data: isRefusal ? (fields ? { fields } : {}) : (input.data ?? {}),
      meta: { release: input.release, suppressed: 0 },
    },
  };
}

/**
 * At most `perMinute` stored rows a minute per key, in this instance: (event, reason, user), or
 * (event, reason, route) without a user. Rows over the cap still go to stdout; the next admitted row
 * for the key carries how many were skipped. Windows older than the current minute are evicted.
 */
export class FloodGuard {
  private readonly perMinute: number;
  private windows = new Map<string, { minute: number; count: number; skipped: number }>();
  constructor(perMinute = 20) {
    this.perMinute = perMinute;
  }
  admit(row: AppLogRow, nowMs: number): { store: boolean; suppressed: number } {
    const minute = Math.floor(nowMs / 60_000);
    for (const [k, w] of this.windows) if (w.minute < minute && w.skipped === 0) this.windows.delete(k);
    const key = `${row.event}|${row.reason ?? ""}|${row.user_id ?? row.metadata.ids.userId ?? `route:${row.metadata.request?.route ?? ""}`}`;
    const w = this.windows.get(key);
    if (!w || w.minute < minute) {
      const suppressed = w?.skipped ?? 0;
      this.windows.set(key, { minute, count: 1, skipped: 0 });
      return { store: true, suppressed };
    }
    if (w.count < this.perMinute) {
      w.count += 1;
      const suppressed = w.skipped;
      w.skipped = 0;
      return { store: true, suppressed };
    }
    w.skipped += 1;
    return { store: false, suppressed: 0 };
  }
  size(): number {
    return this.windows.size;
  }
}
```

(A window with skipped rows is kept past its minute so its count can ride on the key's next row; it is replaced, and so forgotten, by that row.)

- [ ] **Step 6: Run the tests to see them pass**

Run: `node --test tests/logs/`
Expected: PASS (all tests in both files).

- [ ] **Step 7: Check and commit**

Run: `npx tsc --noEmit && npx eslint src/lib/logs tests/logs`

```bash
git add src/lib/logs tests/logs
git commit -m "Logs: event registry, uncut error details, row builder with the id check and flood guard (pure)"
```

---

### Task 3: The logger stores rows (buffer, sink, flush) and the server sink

**Files:**
- Modify: `src/lib/server/log.ts`
- Create: `src/lib/server/log-sink.ts`, `src/instrumentation.ts`
- Modify: `src/proxy.ts`
- Test: `tests/server/log.test.ts`

**Interfaces:**
- Consumes: Task 2's `buildRow`, `shouldStore`, `FloodGuard`, `errorFields`, `EventData`, `EventName`, `Provider`, `Source`, `LogIds`; Task 1's `RELEASE`.
- Produces:

```ts
// log.ts (dependency-free)
export type LogFields = Record<string, unknown>;
export function errorFields(e: unknown): { error: string; errorName: string; stack?: string }; // re-exported
export function logLine(level: Level, event: string, fields?: LogFields): void;
export interface RequestOptions { source?: Source; route?: string; method?: string; requestId?: string | null; provider?: Provider }
export interface RequestLog {
  set(fields: LogFields): void;
  step<T>(name: string, run: () => Promise<T>): Promise<T>;
  milestone<E extends EventName>(event: E, data: EventData[E], ids?: LogIds): void;
  event(name: EventName): void;
  provider(p: Provider): void;
  fail(e: unknown): void;
  end(status: number, level?: Level): void;
}
export function requestLog(event: string, fields?: LogFields, options?: RequestOptions): RequestLog;
export interface EventOptions<E extends EventName> { source: Source; userId?: string | null; courseId?: string | null; runId?: string | null; provider?: Provider; status?: number; reason?: string; requestId?: string | null; route?: string; method?: string; ids?: LogIds; data: EventData[E]; error?: unknown }
export function logEvent<E extends EventName>(level: Level, event: E, options: EventOptions<E>): void;
export type LogSink = (rows: AppLogRow[]) => Promise<void>;
export function setLogSink(sink: LogSink | null): void;
export function hasLogSink(): boolean;
export function flushLogs(): Promise<void>;
export function takeBufferedLogs(): AppLogRow[];
export function markLogged(e: unknown): void;
export function wasLogged(e: unknown): boolean;
// log-sink.ts (server)
export function ensureLogSink(): void;
export function scheduleFlush(): void;
export function reportRequestError(err: unknown, request: { method: string; headers: Record<string, string | string[] | undefined> }, context: { routePath: string; routeType: "render" | "route" | "action" | "proxy" }): Promise<void>;
```

- [ ] **Step 1: Write the failing test**

`tests/server/log.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { flushLogs, logEvent, logLine, markLogged, requestLog, setLogSink, takeBufferedLogs, wasLogged } from "../../src/lib/server/log.ts";

const U = "10000000-0000-4000-8000-000000000001";
const quiet = <T>(run: () => T): T => {
  const was = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  try { return run(); } finally { [console.log, console.warn, console.error] = was; }
};

test("a refused request is buffered as a row; a routine success is not", () => {
  takeBufferedLogs();
  quiet(() => {
    const a = requestLog("evidence.record", { studentId: U }, { source: "api", route: "/api/evidence", method: "POST" });
    a.set({ reason: "no-course" });
    a.end(404);
    const b = requestLog("evidence.record", { studentId: U }, { source: "api", route: "/api/evidence" });
    b.end(201);
  });
  const rows = takeBufferedLogs();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].event, rows[0].level, rows[0].status, rows[0].reason, rows[0].user_id], ["evidence.record", "warn", 404, "no-course", U]);
});

test("the stdout line keeps its flat shape", () => {
  const lines: string[] = [];
  const was = console.warn;
  console.warn = (l: string) => void lines.push(l);
  try {
    const log = requestLog("evidence.record", { studentId: U });
    log.set({ reason: "no-course" });
    log.end(404);
  } finally {
    console.warn = was;
  }
  const line = JSON.parse(lines[0]) as Record<string, unknown>;
  assert.equal(line.studentId, U);
  assert.equal(line.reason, "no-course");
  assert.equal(line.status, 404);
  assert.equal(typeof line.ms, "number");
  takeBufferedLogs();
});

test("a milestone is stored with its typed data; logLine stores warnings", () => {
  takeBufferedLogs();
  quiet(() => {
    const log = requestLog("api.unnamed", { studentId: U });
    log.milestone("course.delete", { jobsStopped: 1 });
    log.end(200);
    logLine("warn", "pipeline.option-notes-dropped", { materialId: "m1", reason: "length" });
    logEvent("info", "integration.connect", { source: "api", userId: U, provider: "canvas", data: { feature: null } });
  });
  const rows = takeBufferedLogs();
  assert.deepEqual(rows.map((r) => r.event), ["course.delete", "pipeline.option-notes-dropped", "integration.connect"]);
  assert.deepEqual(rows[0].metadata.data, { jobsStopped: 1 });
  assert.equal(rows[2].provider, "canvas");
});

test("a failing sink writes one persist-failed line, throws nothing and stores nothing", async () => {
  takeBufferedLogs();
  const errors: string[] = [];
  const was = console.error;
  console.error = (l: string) => void errors.push(l);
  try {
    setLogSink(async () => { throw new Error("db down"); });
    logEvent("error", "relink.fail", { source: "api", userId: U, data: {} });
    await flushLogs();
  } finally {
    console.error = was;
    setLogSink(null);
  }
  assert.equal(errors.filter((l) => l.includes("log.persist-failed")).length, 1);
  assert.deepEqual(takeBufferedLogs(), [], "the failed batch is dropped, never retried");
});

test("a logged error is marked, so onRequestError can skip it", () => {
  const e = new Error("x");
  assert.equal(wasLogged(e), false);
  markLogged(e);
  assert.equal(wasLogged(e), true);
  markLogged("a string");
  assert.equal(wasLogged("a string"), false, "primitives can't be marked");
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/server/log.test.ts`
Expected: FAIL, `takeBufferedLogs` is not exported.

- [ ] **Step 3: Rewrite `src/lib/server/log.ts`**

```ts
/**
 * Server logs (CLAUDE.md "Errors and logs"): one flat JSON line per request or job step on
 * stdout/stderr, which Vercel and Trigger.dev keep. Since 2026-11-30 a line worth keeping (every
 * warning and error, and milestones) is also built into an `app_logs` row and buffered; a sink the
 * server registers (src/lib/server/log-sink.ts) inserts the buffer when `flushLogs` runs. This file
 * stays free of dependencies: the pure pipeline imports it. State lives on `globalThis`, so every
 * Next bundle (routes, instrumentation, actions) shares one buffer and one sink.
 *
 * Never in `ids` or `data`: what the student wrote, tokens, keys, cookies, emails. Error messages and
 * stacks are kept whole (owner, 2026-11-30).
 */
import { RELEASE } from "../release.ts";
import { errorFields } from "../logs/error.ts";
import type { EventData, EventName, Level, LogIds, Provider, Source } from "../logs/events.ts";
import { type AppLogRow, FloodGuard, buildRow, shouldStore } from "../logs/row.ts";

export { errorFields };
export type { Level };
export type LogFields = Record<string, unknown>;
export type LogSink = (rows: AppLogRow[]) => Promise<void>;

interface LogState {
  buffer: AppLogRow[];
  sink: LogSink | null;
  guard: FloodGuard;
}
const STATE = Symbol.for("orca.logs.state");
function state(): LogState {
  const g = globalThis as unknown as Record<symbol, LogState | undefined>;
  return (g[STATE] ??= { buffer: [], sink: null, guard: new FloodGuard() });
}

const LOGGED = Symbol.for("orca.logged");
/** Mark a thrown error as already logged, so `onRequestError` doesn't store it twice. Primitives can't be marked. */
export function markLogged(e: unknown): void {
  if (e !== null && typeof e === "object") {
    try { Object.defineProperty(e, LOGGED, { value: true, enumerable: false }); } catch { /* frozen: may be stored twice */ }
  }
}
export function wasLogged(e: unknown): boolean {
  return e !== null && typeof e === "object" && (e as Record<symbol, unknown>)[LOGGED] === true;
}

export function setLogSink(sink: LogSink | null): void {
  state().sink = sink;
}
export function hasLogSink(): boolean {
  return state().sink !== null;
}
/** The buffered rows, removed (tests read them; with no sink nothing else does). */
export function takeBufferedLogs(): AppLogRow[] {
  const s = state();
  const rows = s.buffer;
  s.buffer = [];
  return rows;
}
/** Insert the buffer through the sink. Never throws; a failed batch is dropped (one stdout line says so). */
export async function flushLogs(): Promise<void> {
  const s = state();
  if (!s.sink || s.buffer.length === 0) return;
  const rows = takeBufferedLogs();
  try {
    await s.sink(rows);
  } catch (e) {
    persistFailed(rows, e);
  }
}
/** The one line written when rows couldn't be stored. Never stored itself. */
export function persistFailed(rows: AppLogRow[], e: unknown): void {
  write("error", "log.persist-failed", { events: rows.map((r) => r.event), rows: rows.length, ...errorFields(e) });
}

function write(level: Level, event: string, fields: LogFields): string {
  const at = new Date().toISOString();
  const line = JSON.stringify({ at, level, event, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
  return at;
}

function keep(input: Parameters<typeof buildRow>[0]): void {
  if (!shouldStore(input)) return;
  const s = state();
  const row = buildRow(input, () => crypto.randomUUID());
  const verdict = s.guard.admit(row, Date.parse(input.at));
  if (!verdict.store) return;
  row.metadata.meta.suppressed = verdict.suppressed;
  s.buffer.push(row);
}

/** Write one line, and keep it when it's a warning or an error. */
export function logLine(level: Level, event: string, fields: LogFields = {}): void {
  const at = write(level, event, fields);
  // Its one caller today is the pipeline, which runs in jobs; a caller elsewhere passes `source`.
  keep({ at, level, event, source: (fields.source as Source | undefined) ?? "job", flat: fields, release: RELEASE });
}

export interface EventOptions<E extends EventName> {
  source: Source;
  userId?: string | null;
  courseId?: string | null;
  runId?: string | null;
  provider?: Provider;
  status?: number;
  reason?: string;
  requestId?: string | null;
  route?: string;
  method?: string;
  ids?: LogIds;
  data: EventData[E];
  error?: unknown;
}

/** One typed event: its stdout line, and its row when stored (`shouldStore`). */
export function logEvent<E extends EventName>(level: Level, event: E, o: EventOptions<E>): void {
  const flat: LogFields = { userId: o.userId ?? undefined, courseId: o.courseId ?? undefined, runId: o.runId ?? undefined, ...o.ids, ...(o.reason ? { reason: o.reason } : {}) };
  const at = write(level, event, { source: o.source, ...flat, ...(o.provider ? { provider: o.provider } : {}), ...(o.status ? { status: o.status } : {}), ...(o.error !== undefined ? errorFields(o.error) : {}), data: o.data });
  keep({ at, level, event, source: o.source, status: o.status ?? null, reason: o.reason ?? null, provider: o.provider ?? null, requestId: o.requestId ?? null, route: o.route ?? null, method: o.method ?? null, flat, ids: o.ids, data: o.data as Record<string, unknown>, error: o.error, release: RELEASE });
}

export interface RequestOptions {
  source?: Source;
  route?: string;
  method?: string;
  requestId?: string | null;
  provider?: Provider;
}

export interface RequestLog {
  /** Add flat fields (ids, the outcome, a `reason`). Later values win. */
  set(fields: LogFields): void;
  /** Time one awaited step; its milliseconds go in the line as `ms_<name>` (a repeated step adds up). */
  step<T>(name: string, run: () => Promise<T>): Promise<T>;
  /** Name the line as this milestone, with its typed data (stored on a status below 400). */
  milestone<E extends EventName>(event: E, data: EventData[E], ids?: LogIds): void;
  /** Rename the line (no data), e.g. once the body says which milestone it is. */
  event(name: EventName): void;
  provider(p: Provider): void;
  /** Record a thrown error: reason "error", its flat fields on stdout and its detail on the row. */
  fail(e: unknown): void;
  /** Write the line once: `status` and total `ms`. 5xx is an error, 4xx a warning unless `level` says otherwise. */
  end(status: number, level?: Level): void;
}

/** Collect one request's canonical line; call `end` exactly once, also on the error path. */
export function requestLog(event: string, fields: LogFields = {}, options: RequestOptions = {}): RequestLog {
  const started = performance.now();
  const all: LogFields = { ...fields };
  const steps: Record<string, number> = {};
  let name = event;
  let data: Record<string, unknown> | undefined;
  let ids: LogIds | undefined;
  let provider = options.provider;
  let error: unknown;
  let ended = false;
  return {
    set(more) {
      Object.assign(all, more);
    },
    async step(stepName, run) {
      const t = performance.now();
      try {
        return await run();
      } finally {
        steps[`ms_${stepName}`] = Math.round((steps[`ms_${stepName}`] ?? 0) + performance.now() - t);
      }
    },
    milestone(e, d, i) {
      name = e;
      data = d as Record<string, unknown>;
      ids = i;
    },
    event(e) {
      name = e;
      data = undefined;
    },
    provider(p) {
      provider = p;
    },
    fail(e) {
      error = e;
      Object.assign(all, { reason: all.reason ?? "error", ...errorFields(e) });
    },
    end(status, level) {
      if (ended) return;
      ended = true;
      const lvl = level ?? (status >= 500 ? "error" : status >= 400 ? "warn" : "info");
      const ms = Math.round(performance.now() - started);
      const at = write(lvl, name, { ...all, ...(provider ? { provider } : {}), status, ms, ...steps });
      keep({ at, level: lvl, event: name, source: options.source ?? "api", status, provider: provider ?? null, requestId: options.requestId ?? null, route: options.route ?? null, method: options.method ?? null, ms, steps, flat: all, ids, data, error, release: RELEASE });
    },
  };
}
```

Note: `logLine`'s stored row uses the line's own `reason` (via `flat.reason`), and `fail()` doesn't overwrite a reason set earlier.

- [ ] **Step 4: Run the test to see it pass**

Run: `node --test tests/server/log.test.ts`
Expected: PASS.

- [ ] **Step 5: The server sink**

`src/lib/server/log-sink.ts`:

```ts
/**
 * The Supabase sink for the logger's rows (2026-11-30): a service-role insert into `app_logs`.
 * `ensureLogSink` registers it once per process (instrumentation's `register`, the Trigger.dev tasks);
 * `scheduleFlush` writes the buffer after the response when a request is in scope. Never throws.
 */
import { after } from "next/server";
import { adminClient } from "@/lib/supabase/server";
import { flushLogs, hasLogSink, logEvent, persistFailed, setLogSink, wasLogged } from "./log";

export function ensureLogSink(): void {
  if (hasLogSink()) return;
  setLogSink(async (rows) => {
    try {
      const { error } = await adminClient().from("app_logs").insert(rows as never);
      if (error) persistFailed(rows, error);
    } catch (e) {
      persistFailed(rows, e);
    }
  });
}

/** Flush after the response; outside a request (a unit test) the rows stay buffered. */
export function scheduleFlush(): void {
  try {
    after(() => flushLogs());
  } catch {
    // No request in scope.
  }
}

/** Next's `onRequestError`: a throw no request line logged (server components, actions, routes). */
export async function reportRequestError(err: unknown, request: { method: string; headers: Record<string, string | string[] | undefined> }, context: { routePath: string; routeType: "render" | "route" | "action" | "proxy" }): Promise<void> {
  if (wasLogged(err)) return;
  ensureLogSink();
  const id = request.headers["x-request-id"];
  logEvent("error", "server.error", { source: "server", route: context.routePath, method: request.method, requestId: typeof id === "string" ? id : null, reason: "error", error: err, data: { routeType: context.routeType } });
  await flushLogs();
}
```

`src/instrumentation.ts`:

```ts
/**
 * Next's instrumentation (2026-11-30): registers the log sink once per server process, and stores
 * errors thrown in server components, actions and routes that no request line already logged.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureLogSink } = await import("./lib/server/log-sink");
  ensureLogSink();
}

export async function onRequestError(err: unknown, request: { path: string; method: string; headers: Record<string, string | string[] | undefined> }, context: { routerKind: string; routePath: string; routeType: "render" | "route" | "action" | "proxy" }) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportRequestError } = await import("./lib/server/log-sink");
  await reportRequestError(err, request, context);
}
```

- [ ] **Step 6: The request id in the proxy**

In `src/proxy.ts`, after `forwarded.set("Content-Security-Policy", csp);` add:

```ts
  // One id per request (2026-11-30): handlers, wrappers and server actions read it from the
  // request; the response returns it, so a browser report can name the request that failed.
  const requestId = crypto.randomUUID();
  forwarded.set("x-request-id", requestId);
```

In `next()`, after `res.headers.set("Content-Security-Policy", csp);` add `res.headers.set("x-request-id", requestId);`, and in `redirect()` the same line after its CSP header.

- [ ] **Step 7: Check and commit**

Run: `npx tsc --noEmit && npx eslint src/lib/server/log.ts src/lib/server/log-sink.ts src/instrumentation.ts src/proxy.ts tests/server/log.test.ts && node --test tests/server/log.test.ts tests/server/evidence-route.test.ts`
Expected: all pass (the evidence test's stdout assertions still hold).

```bash
git add src/lib/server/log.ts src/lib/server/log-sink.ts src/instrumentation.ts src/proxy.ts tests/server/log.test.ts
git commit -m "Logs: the logger buffers rows worth keeping; a Supabase sink flushes them after the response; request ids"
```

---

### Task 4: The wrappers own each request's line

**Files:**
- Modify: `src/lib/server/student.ts`, `src/lib/server/admin.ts`, `src/app/api/evidence/route.ts`
- Test: `tests/server/student.test.ts` (create), `tests/server/admin.test.ts`, `tests/server/evidence-route.test.ts`

**Interfaces:**
- Consumes: Task 3's `requestLog`, `RequestLog`, `logEvent`, `markLogged`, `scheduleFlush`, `takeBufferedLogs`.
- Produces:

```ts
export interface RouteLog { event?: EventName; route?: string }
export function forStudent(request: Request, handle: (student: { id: string }, db: OrcaSupabase, log: RequestLog) => Promise<Response>): Promise<Response>;
export function forStudent(request: Request, opts: RouteLog, handle: (student: { id: string }, db: OrcaSupabase, log: RequestLog) => Promise<Response>): Promise<Response>;
export function routePattern(request: Request): string; // pathname with UUID segments → [id]
// forAdmin keeps its signature; it logs admin.denied on every refusal (successful admin reads stay in security_events only).
```

- [ ] **Step 1: Write the failing test**

`tests/server/student.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";

/**
 * forStudent owns the request's log line (2026-11-30): refusals it answers itself (signed out, not
 * configured) are stored, with the route as a pattern; a route that names no event is api.unnamed.
 */
test("a signed-out request is stored with user_id null, reason signed-out and the route pattern", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async () => Response.json({ message: "invalid token" }, { status: 401 })) as typeof fetch;
  const warnWas = console.warn;
  console.warn = () => {};
  try {
    takeBufferedLogs();
    const { forStudent } = await import("../../src/lib/server/student.ts");
    const res = await forStudent(new Request("http://orca.test/api/materials/c0000000-0000-4000-8000-000000000001", { method: "DELETE", headers: { authorization: "Bearer bad" } }), async () => Response.json({}));
    assert.equal(res.status, 401);
    const [row] = takeBufferedLogs();
    assert.deepEqual([row.event, row.status, row.reason, row.user_id, row.metadata.request?.route, row.metadata.request?.method], ["api.unnamed", 401, "signed-out", null, "/api/materials/[id]", "DELETE"]);
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
```

In `tests/server/admin.test.ts`, change the first test's last assertion block to also check the denial row (import `takeBufferedLogs` from `../../src/lib/server/log.ts`; call `takeBufferedLogs()` before the loop):

```ts
    assert.deepEqual(inserted, [], `${who}: no admin_read is logged`);
    const [row] = takeBufferedLogs();
    assert.equal(row.event, "admin.denied", `${who}: the denial is in the app's log`);
    assert.deepEqual(row.metadata.data, {}, "a refused row carries no data");
    assert.equal(row.user_id, null, `${who}: the test's id ("student-1") isn't a UUID, so it stays out of the column`);
    assert.equal(row.metadata.ids.userId, user?.id, `${who}: and is kept in ids when signed in`);
```

(The denial is stored as a 404 refusal, so `data` is `{}` per the refused-row rule; `signedIn` shows in stdout.)

- [ ] **Step 2: Run them to see them fail**

Run: `node --test tests/server/student.test.ts tests/server/admin.test.ts`
Expected: FAIL, no buffered row.

- [ ] **Step 3: Rewrite `forStudent`**

Replace `forStudent` in `src/lib/server/student.ts`:

```ts
import type { EventName } from "@/lib/logs/events";
import { type RequestLog, markLogged, requestLog } from "./log";
import { scheduleFlush } from "./log-sink";

export interface RouteLog {
  /** The request's event; without one, "api.unnamed". */
  event?: EventName;
  /** The route pattern, e.g. "/api/materials/[id]"; without one, the path with ids as [id]. */
  route?: string;
}

const UUID_SEGMENT = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;
/** The request's path with every UUID segment as [id] (never used for the token routes). */
export function routePattern(request: Request): string {
  try {
    return new URL(request.url).pathname.replace(UUID_SEGMENT, "/[id]");
  } catch {
    return "unknown";
  }
}

type Handler = (student: { id: string }, db: OrcaSupabase, log: RequestLog) => Promise<Response>;

export async function forStudent(request: Request, a: RouteLog | Handler, b?: Handler): Promise<Response> {
  const opts: RouteLog = typeof a === "function" ? {} : a;
  const handle: Handler = typeof a === "function" ? a : b!;
  const log = requestLog(opts.event ?? "api.unnamed", {}, { source: "api", route: opts.route ?? routePattern(request), method: request.method, requestId: request.headers.get("x-request-id") });
  try {
    let db: OrcaSupabase;
    let student: { id: string } | null;
    try {
      db = adminClient();
      student = await signedInUser(request);
    } catch (e) {
      if (e instanceof SupabaseNotConfiguredError) {
        log.set({ reason: "not-configured" });
        log.end(503);
        return reply(503, { error: e.message });
      }
      throw e;
    }
    if (!student) {
      log.set({ reason: "signed-out" });
      log.end(401);
      return reply(401, { error: "Sign in to continue." });
    }
    log.set({ studentId: student.id });
    const res = await handle(student, db, log);
    log.end(res.status);
    return res;
  } catch (error) {
    if (error instanceof PipelineDeferred) {
      log.set({ reason: `deferred-${error.reason}` });
      log.end(429);
      return Response.json({ error: error.message, retryAfterSeconds: error.reason === "capacity" || error.reason === "held" ? 5 : 60 }, { status: 429, headers: { ...NO_STORE, "retry-after": error.reason === "capacity" || error.reason === "held" ? "5" : "60" } });
    }
    log.fail(error);
    log.end(500);
    markLogged(error);
    throw error;
  } finally {
    scheduleFlush();
  }
}
```

(Every existing caller passes `(student, db)` handlers; the third argument is new and optional to them, so all 46 callers keep compiling.)

- [ ] **Step 4: `forAdmin` and `requireAdmin` log denials; `routeOf` drops `q`**

In `src/lib/server/admin.ts`:

```ts
import { logEvent } from "./log";
import { scheduleFlush } from "./log-sink";

/** The route's path and query for `security_events.quote`, without `q` (a user search would write partial emails there). */
function routeOf(request: Request): string {
  try {
    const u = new URL(request.url);
    u.searchParams.delete("q");
    return u.pathname + u.search;
  } catch {
    return request.url;
  }
}

function denied(route: string, method: string, userId: string | null, requestId: string | null): void {
  logEvent("warn", "admin.denied", { source: "api", status: 404, reason: userId ? "not-admin" : "signed-out", route, method, requestId, userId, data: { signedIn: userId !== null } });
}
```

In `forAdmin`, replace `if (!user || !(await isAdmin(db, user.id))) return reply(404, NOT_FOUND);` with:

```ts
  if (!user || !(await isAdmin(db, user.id))) {
    denied(new URL(request.url).pathname, request.method, user?.id ?? null, request.headers.get("x-request-id"));
    scheduleFlush();
    return reply(404, NOT_FOUND);
  }
```

In `requireAdmin`, replace `if (!userId || !(await isAdmin(db, userId))) notFound();` with:

```ts
  if (!userId || !(await isAdmin(db, userId))) {
    denied(route.split("?")[0], "GET", userId, null);
    scheduleFlush();
    notFound();
  }
```

Also strip `q` in `requireAdmin`'s `logAdminRead(db, userId, route)`: pass `route.replace(/([?&])q=[^&]*&?/, "$1").replace(/[?&]$/, "")`.

- [ ] **Step 5: The evidence route uses the wrapper's line**

In `src/app/api/evidence/route.ts` replace `POST` with:

```ts
export async function POST(request: Request) {
  // One line per request (src/lib/server/log.ts), opened by forStudent: who, what, the outcome, a
  // reason for every refusal or failure, and where the time went. Never the student's words.
  return forStudent(request, { event: "evidence.record", route: "/api/evidence" }, (student, db, log) => record(request, student.id, db, log));
}
```

and remove the now-unused `errorFields`/`requestLog` imports.

- [ ] **Step 5b: The connector link routes use the wrapper's line too**

Since main's connector-links work (2026-11-30), `src/app/api/connector/route.ts` (GET, POST) and `src/app/api/connector/[id]/route.ts` (PATCH, DELETE) open their own `requestLog` inside `forStudent`. With the wrapper now writing a line, that would be two lines per request (`tests/server/connector-route.test.ts` asserts one). In each handler:
- pass the event and route to the wrapper and take its line: `forStudent(request, { event: "connector.create", route: "/api/connector" }, async (student, db, log) => { … })` (GET: `connector.list`, `/api/connector`; PATCH: `connector.rename`, `/api/connector/[id]`; DELETE: `connector.disconnect`, `/api/connector/[id]`);
- delete the inner `const log = requestLog(…)`, every inner `log.end(…)` (the wrapper ends the line with the response's status) and the inner `catch` that only logged and rethrew (the wrapper does that); keep each `log.set({ reason })`, `log.set({ linkId })` and `log.step(…)`;
- `log.provider("connector")` in all four;
- on success: POST `log.milestone("integration.connect", { feature: null }, { linkId: made.link.id })`; DELETE `log.milestone("integration.disconnect", { feature: null }, { linkId: id })`.

Refusals keep their event names (`connector.create` with `bad-name`, …), so the existing test's assertions on `event`, `status` and `reason` hold; a success line now reads `integration.connect` / `integration.disconnect`.

- [ ] **Step 6: Run the tests**

Run: `node --test tests/server/student.test.ts tests/server/admin.test.ts tests/server/evidence-route.test.ts tests/server/log.test.ts tests/server/connector-route.test.ts`
Expected: PASS.

- [ ] **Step 7: Check and commit**

Run: `npx tsc --noEmit && npx eslint src/lib/server/student.ts src/lib/server/admin.ts src/app/api/evidence/route.ts tests/server/student.test.ts tests/server/admin.test.ts`

```bash
git add src/lib/server/student.ts src/lib/server/admin.ts src/app/api/evidence/route.ts src/app/api/connector tests/server/student.test.ts tests/server/admin.test.ts
git commit -m "Logs: forStudent and forAdmin own the request line (401, 503, deferrals and admin denials stored); search terms stay out of security_events"
```

---

### Task 5: The connector's requests, tool failures and sessions

**Files:**
- Modify: `src/lib/connector/mcp.ts`, `src/app/api/mcp/[token]/route.ts`
- Test: `tests/connector/observe.test.ts` (create)

**Interfaces:**
- Consumes: `logEvent`, `requestLog`, `scheduleFlush`, `CONNECTOR_TOOLS`, `connectorClient`.
- Produces: `export type RpcObservation = { kind: "session"; client: unknown } | { kind: "tool-fail"; tool: unknown; outcome: "refused" | "threw"; error?: unknown }` and `handleRpc(raw, tools, session, observe?: (o: RpcObservation) => void)`.

- [ ] **Step 1: Write the failing test**

`tests/connector/observe.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { type RpcObservation, handleRpc } from "../../src/lib/connector/mcp.ts";

const tools = {} as never; // no tool is reached by these calls except the throwing one below

test("initialize reports the client; an unknown tool is a refused tool failure", async () => {
  const seen: RpcObservation[] = [];
  await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "claude-ai", version: "1" } } }, tools, "s", (o) => seen.push(o));
  await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "drop_tables", arguments: {} } }, tools, "s", (o) => seen.push(o));
  assert.deepEqual(seen[0], { kind: "session", client: "claude-ai" });
  assert.deepEqual(seen[1], { kind: "tool-fail", tool: "drop_tables", outcome: "refused" });
});

test("a tool that throws is reported as threw, with the error", async () => {
  const seen: RpcObservation[] = [];
  const throwing = { courses: async () => { throw new Error("db down"); }, preferences: async () => ({}) } as never;
  await handleRpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "course_state", arguments: {} } }, throwing, "s", (o) => seen.push(o));
  assert.equal(seen[0].kind, "tool-fail");
  assert.equal((seen[0] as { outcome: string }).outcome, "threw");
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/connector/observe.test.ts`
Expected: FAIL, `RpcObservation` isn't exported / nothing observed.

- [ ] **Step 3: Add the hook to `handleRpc` and `callTool`**

In `src/lib/connector/mcp.ts`:

```ts
/** What the route logs about a message (2026-11-30): a client opening a session, a tool failing. */
export type RpcObservation =
  | { kind: "session"; client: unknown }
  | { kind: "tool-fail"; tool: unknown; outcome: "refused" | "threw"; error?: unknown };
type Observe = (o: RpcObservation) => void;
const ignore: Observe = () => {};
```

Change the signature to `export async function handleRpc(raw: unknown, tools: ConnectorTools, session: string, observe: Observe = ignore): Promise<RpcReply>`. In `case "initialize": {` add as its first line:

```ts
      observe({ kind: "session", client: isObject(params.clientInfo) ? params.clientInfo.name : undefined });
```

Change `return result(req.id, await callTool(params, tools, session));` to:

```ts
      {
        const out = await callTool(params, tools, session, observe);
        if (out.isError && !out.threw) observe({ kind: "tool-fail", tool: params.name, outcome: "refused" });
        return result(req.id, { content: out.content, isError: out.isError });
      }
```

Change `callTool`'s signature to `async function callTool(params: Record<string, unknown>, tools: ConnectorTools, session: string, observe: Observe): Promise<{ content: { type: string; text: string }[]; isError: boolean; threw?: boolean }>` and its final `catch` to:

```ts
  } catch (e) {
    // A tool that threw is reported to Claude as the tool's failure, not a protocol error.
    observe({ kind: "tool-fail", tool: name, outcome: "threw", error: e });
    return { ...toolText({ error: e instanceof Error ? e.message : "Orca couldn't do that." }, true), threw: true };
  }
```

- [ ] **Step 4: The route's existing line gains the stored-row options, and the hook**

Main's `src/app/api/mcp/[token]/route.ts` (2026-11-30, connector links) already writes one line per call, `requestLog("connector.call")`, with `refuse(status, reason, …)`, `studentId`, `linkId`, `method`, `tool` and steps; `tests/server/connector-route.test.ts` asserts it. Keep all of that and change only:

```ts
import { CONNECTOR_TOOLS, connectorClient } from "@/lib/logs/events";
import { logEvent, markLogged, requestLog } from "@/lib/server/log";
import { scheduleFlush } from "@/lib/server/log-sink";
```

- open the line with its options (the pattern never carries the token):
  `const log = requestLog("connector.call", {}, { source: "connector", route: "/api/mcp/[token]", method: "POST", requestId: request.headers.get("x-request-id"), provider: "connector" });`
- in the outer `catch (e)`: replace `log.set({ reason: "error", ...errorFields(e) });` with `log.fail(e);`, keep `log.end(500);`, add `markLogged(e);` before `throw e;`;
- add `finally { scheduleFlush(); }` to that outer `try`;
- replace `handleRpc(raw, connectorTools(db, student.id), session)` with the observing call:

```ts
    const studentId = student.id;
    const linkId = student.linkId;
    const reply = await log.step("rpc", () => handleRpc(raw, connectorTools(db, studentId), session, (o) => {
      if (o.kind === "session") {
        logEvent("info", "integration.session", { source: "connector", userId: studentId, provider: "connector", route: "/api/mcp/[token]", ids: { linkId }, data: { client: connectorClient(o.client) } });
      } else {
        const tool = (CONNECTOR_TOOLS as readonly unknown[]).includes(o.tool) ? String(o.tool) : "unknown";
        logEvent(o.outcome === "threw" ? "error" : "warn", "connector.tool-fail", { source: "connector", userId: studentId, provider: "connector", route: "/api/mcp/[token]", ids: { linkId }, reason: o.outcome, error: o.error, data: { tool, outcome: o.outcome } });
      }
    }));
```

(The stdout `tool` field stays as main wrote it: stdout only. The stored row's `data.tool` is the allow-listed one.)

- [ ] **Step 5: Run the tests**

Run: `node --test tests/connector/ tests/server/connector-route.test.ts`
Expected: PASS (the new file and every existing connector test: the fourth parameter is optional).

- [ ] **Step 6: Check and commit**

Run: `npx tsc --noEmit && npx eslint src/lib/connector/mcp.ts "src/app/api/mcp/[token]/route.ts" tests/connector/observe.test.ts`

```bash
git add src/lib/connector/mcp.ts "src/app/api/mcp/[token]/route.ts" tests/connector/observe.test.ts
git commit -m "Logs: connector messages, tool failures (refused or threw) and sessions by client"
```

---

### Task 6: The Logs tab, user search and Recent logs

**Files:**
- Modify: `src/lib/server/admin-queries.ts`, `src/components/admin/AdminPage.tsx`, `src/app/api/admin/users/route.ts`, `src/app/admin/users/[id]/page.tsx`
- Create: `src/app/admin/logs/page.tsx`, `src/components/admin/LogTable.tsx`, `src/components/admin/UserSearch.tsx`, `src/lib/admin/log-filter.ts`
- Test: `tests/admin/log-filter.test.ts` (create), `e2e/admin.spec.ts`

**Interfaces:**
- Consumes: `app_logs`, `admin_log_summary`, `users(db)`.
- Produces:

```ts
// src/lib/admin/log-filter.ts (pure)
export type LevelFilter = "all" | "problems" | "errors";
export type Since = "24h" | "7d" | "30d" | "all";
export interface LogFilter { level: LevelFilter; user: string | null; userInvalid: boolean; area: string | null; provider: string | null; reason: string | null; since: Since; before: { at: string; logId: string } | null; ignored: string[] }
export function parseLogFilter(params: Record<string, string | string[] | undefined>): LogFilter;
export function filterHref(f: LogFilter, change: Partial<LogFilter>): string;
export function matchUsers<T extends { name: string | null; email: string | null }>(rows: T[], q: string): T[];
// admin-queries.ts
export const LOG_PAGE = 100;
export interface LogRow { logId: string; at: string; level: "info" | "warn" | "error"; event: string; source: string; userId: string | null; courseId: string | null; runId: string | null; provider: string | null; status: number | null; reason: string | null; requestId: string | null; metadata: Envelope }
export async function logs(db, f: LogFilter): Promise<{ rows: LogRow[]; older: { at: string; logId: string } | null }>;
export async function userLogs(db, userId: string, limit?: number): Promise<LogRow[]>;
export async function logSummary(db): Promise<{ errors24h: number; errors7d: number; topReasons: { reason: string; count: number }[] }>;
export async function courseNames(db, ids: string[]): Promise<Map<string, { name: string; deleted: boolean }>>;
```

- [ ] **Step 1: Write the failing filter test**

`tests/admin/log-filter.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { filterHref, matchUsers, parseLogFilter } from "../../src/lib/admin/log-filter.ts";

test("defaults: warnings and errors, last 7 days, nothing else", () => {
  const f = parseLogFilter({});
  assert.deepEqual([f.level, f.since, f.user, f.area, f.reason, f.provider, f.before], ["problems", "7d", null, null, null, null, null]);
});

test("a malformed user id is flagged, not ignored (no list of every row)", () => {
  const f = parseLogFilter({ user: "not-a-uuid" });
  assert.equal(f.user, null);
  assert.equal(f.userInvalid, true);
});

test("unknown values are ignored and named", () => {
  const f = parseLogFilter({ level: "loud", since: "1y", area: "upload", provider: "myspace" });
  assert.deepEqual([f.level, f.since, f.area, f.provider], ["problems", "7d", "upload", null]);
  assert.deepEqual(f.ignored.sort(), ["level", "provider", "since"]);
});

test("the cursor needs both parts", () => {
  assert.equal(parseLogFilter({ before: "2026-11-30T00:00:00.000Z" }).before, null);
  const f = parseLogFilter({ before: "2026-11-30T00:00:00.000Z", beforeId: "00000000-0000-4000-8000-000000000001" });
  assert.deepEqual(f.before, { at: "2026-11-30T00:00:00.000Z", logId: "00000000-0000-4000-8000-000000000001" });
});

test("links keep the other filters and drop the cursor when a filter changes", () => {
  const f = parseLogFilter({ level: "errors", area: "upload", before: "2026-11-30T00:00:00.000Z", beforeId: "00000000-0000-4000-8000-000000000001" });
  assert.equal(filterHref(f, { area: "job" }), "/admin/logs?level=errors&area=job");
});

test("user search matches name or email, partly and in any case", () => {
  const rows = [{ name: "Ada Lovelace", email: "ada@x.edu" }, { name: null, email: "BOB@x.edu" }, { name: "Cy", email: null }];
  assert.deepEqual(matchUsers(rows, "ADA").map((r) => r.email), ["ada@x.edu"]);
  assert.deepEqual(matchUsers(rows, "bob").map((r) => r.email), ["BOB@x.edu"]);
  assert.deepEqual(matchUsers(rows, "  "), []);
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/admin/log-filter.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Write `src/lib/admin/log-filter.ts`**

```ts
/**
 * The Logs tab's filters (2026-11-30), from and to the URL, so a filtered view can be shared. Pure.
 * An unknown value is ignored and named (`ignored`); a malformed user id shows "No such user"
 * rather than every row.
 */
export type LevelFilter = "all" | "problems" | "errors";
export type Since = "24h" | "7d" | "30d" | "all";
export interface LogFilter {
  level: LevelFilter;
  user: string | null;
  userInvalid: boolean;
  area: string | null;
  provider: string | null;
  reason: string | null;
  since: Since;
  before: { at: string; logId: string } | null;
  ignored: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEVELS: readonly LevelFilter[] = ["all", "problems", "errors"];
const SINCES: readonly Since[] = ["24h", "7d", "30d", "all"];
const PROVIDERS = ["canvas", "notion", "google", "connector", "calendar-feed", "openai", "anthropic"];
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function parseLogFilter(params: Record<string, string | string[] | undefined>): LogFilter {
  const ignored: string[] = [];
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const v = first(params[key]);
    if (v === undefined || v === "") return fallback;
    if ((allowed as readonly string[]).includes(v)) return v as T;
    ignored.push(key);
    return fallback;
  };
  const userRaw = first(params.user);
  const providerRaw = first(params.provider);
  if (providerRaw && !PROVIDERS.includes(providerRaw)) ignored.push("provider");
  const at = first(params.before);
  const id = first(params.beforeId);
  const area = first(params.area);
  const reason = first(params.reason);
  return {
    level: pick("level", LEVELS, "problems"),
    since: pick("since", SINCES, "7d"),
    user: userRaw && UUID.test(userRaw) ? userRaw : null,
    userInvalid: Boolean(userRaw) && !UUID.test(userRaw ?? ""),
    area: area && /^[a-z0-9-]+$/.test(area) ? area : null,
    provider: providerRaw && PROVIDERS.includes(providerRaw) ? providerRaw : null,
    reason: reason && reason.length > 0 ? reason : null,
    before: at && id && !Number.isNaN(Date.parse(at)) && UUID.test(id) ? { at, logId: id } : null,
    ignored,
  };
}

/** The tab's URL with `change` applied; changing any filter starts again at the newest page. */
export function filterHref(f: LogFilter, change: Partial<LogFilter>): string {
  const next = { ...f, ...change };
  const q = new URLSearchParams();
  if (next.level !== "problems") q.set("level", next.level);
  if (next.user) q.set("user", next.user);
  if (next.area) q.set("area", next.area);
  if (next.provider) q.set("provider", next.provider);
  if (next.reason) q.set("reason", next.reason);
  if (next.since !== "7d") q.set("since", next.since);
  if ("before" in change && next.before) {
    q.set("before", next.before.at);
    q.set("beforeId", next.before.logId);
  }
  const s = q.toString();
  return s ? `/admin/logs?${s}` : "/admin/logs";
}

/** Accounts whose name or email contains `q` (any case). An empty query matches none. */
export function matchUsers<T extends { name: string | null; email: string | null }>(rows: T[], q: string): T[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  return rows.filter((r) => (r.name ?? "").toLowerCase().includes(needle) || (r.email ?? "").toLowerCase().includes(needle));
}
```

- [ ] **Step 4: Run it to see it pass**

Run: `node --test tests/admin/log-filter.test.ts`
Expected: PASS.

- [ ] **Step 5: The queries**

Append to `src/lib/server/admin-queries.ts` (and add `"admin_log_summary"` to `call()`'s union of names):

```ts
import type { LogFilter } from "@/lib/admin/log-filter";
import type { Envelope } from "@/lib/logs/row";

export const LOG_PAGE = 100;

export interface LogRow {
  logId: string;
  at: string;
  level: "info" | "warn" | "error";
  event: string;
  source: string;
  userId: string | null;
  courseId: string | null;
  runId: string | null;
  provider: string | null;
  status: number | null;
  reason: string | null;
  requestId: string | null;
  metadata: Envelope;
}

const LOG_COLUMNS = "log_id, at, level, event, source, user_id, course_id, run_id, provider, status, reason, request_id, metadata";
const SINCE_MS = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;

function toLogRow(r: Record<string, unknown>): LogRow {
  return {
    logId: String(r.log_id),
    at: String(r.at),
    level: r.level as LogRow["level"],
    event: String(r.event),
    source: String(r.source),
    userId: (r.user_id as string | null) ?? null,
    courseId: (r.course_id as string | null) ?? null,
    runId: (r.run_id as string | null) ?? null,
    provider: (r.provider as string | null) ?? null,
    status: (r.status as number | null) ?? null,
    reason: (r.reason as string | null) ?? null,
    requestId: (r.request_id as string | null) ?? null,
    metadata: r.metadata as Envelope,
  };
}

/** One page of the log, newest first (keyset on at, log_id). */
export async function logs(db: OrcaSupabase, f: LogFilter, now = new Date()): Promise<{ rows: LogRow[]; older: { at: string; logId: string } | null }> {
  if (f.userInvalid) return { rows: [], older: null };
  let q = db.from("app_logs").select(LOG_COLUMNS);
  if (f.level === "problems") q = q.in("level", ["warn", "error"]);
  if (f.level === "errors") q = q.eq("level", "error");
  if (f.user) q = q.eq("user_id", f.user);
  if (f.area) q = q.like("event", `${f.area}.%`);
  if (f.provider) q = q.eq("provider", f.provider);
  if (f.reason) q = q.eq("reason", f.reason);
  if (f.since !== "all") q = q.gte("at", new Date(now.getTime() - SINCE_MS[f.since]).toISOString());
  if (f.before) q = q.or(`at.lt.${f.before.at},and(at.eq.${f.before.at},log_id.lt.${f.before.logId})`);
  const { data, error } = await q.order("at", { ascending: false }).order("log_id", { ascending: false }).limit(LOG_PAGE + 1);
  if (error) throw new Error(`Couldn't read the log: ${error.message}`);
  const rows = (data as Record<string, unknown>[]).map(toLogRow);
  const more = rows.length > LOG_PAGE;
  const page = rows.slice(0, LOG_PAGE);
  const last = page.at(-1);
  return { rows: page, older: more && last ? { at: last.at, logId: last.logId } : null };
}

export async function userLogs(db: OrcaSupabase, userId: string, limit = 20): Promise<LogRow[]> {
  const { data, error } = await db.from("app_logs").select(LOG_COLUMNS).eq("user_id", userId).order("at", { ascending: false }).limit(limit);
  if (error) throw new Error(`Couldn't read the user's log: ${error.message}`);
  return (data as Record<string, unknown>[]).map(toLogRow);
}

export async function logSummary(db: OrcaSupabase): Promise<{ errors24h: number; errors7d: number; topReasons: { reason: string; count: number }[] }> {
  const s = await call<Record<string, unknown>>(db, "admin_log_summary", {}, "the log summary");
  return { errors24h: num(s.errors_24h), errors7d: num(s.errors_7d), topReasons: list<Record<string, unknown>>(s.top_reasons, "the top reasons").map((r) => ({ reason: String(r.reason), count: num(r.count) })) };
}

/** Course names for the rows, deleted courses included (marked). */
export async function courseNames(db: OrcaSupabase, ids: string[]): Promise<Map<string, { name: string; deleted: boolean }>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const { data, error } = await db.from("courses").select("id, name, deleted_at").in("id", unique);
  if (error) throw new Error(`Couldn't read the courses: ${error.message}`);
  return new Map((data ?? []).map((c) => [c.id, { name: c.name, deleted: c.deleted_at !== null }]));
}
```

- [ ] **Step 6: `/api/admin/users?q=`**

In `src/app/api/admin/users/route.ts`:

```ts
import { matchUsers } from "@/lib/admin/log-filter";

/** GET ?sort=joined|spend|active, ?q=… → one row per profile (with q, those whose name or email contains it). Admins only. */
export async function GET(request: Request) {
  return forAdmin(request, async (_admin, db) => {
    const params = new URL(request.url).searchParams;
    const sort = params.get("sort") ?? undefined;
    const all = await users(db, isUserSort(sort) ? sort : "joined");
    const q = params.get("q");
    return reply(200, { users: q === null ? all : matchUsers(all, q).slice(0, 20) });
  });
}
```

(Matching is done in code over `admin_users`, so no SQL `ILIKE` and nothing to escape.)

- [ ] **Step 7: The components**

`src/components/admin/UserSearch.tsx`:

```tsx
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type Match = { id: string; name: string | null; email: string | null; joined: string };

/** The Logs tab's user filter: matches name or email as you type; picking one filters by its id. */
export function UserSearch({ base, current }: { base: string; current: { id: string; label: string } | null }) {
  const router = useRouter();
  const hrefFor = (id: string | null) => (id ? `${base}${base.includes("?") ? "&" : "?"}user=${id}` : base);
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  useEffect(() => {
    if (!q.trim()) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/admin/users?q=${encodeURIComponent(q)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { users: [] }))
        .then((b: { users: Match[] }) => setMatches(b.users))
        .catch(() => undefined);
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);
  return (
    <div data-part="log-user-search" className="relative flex items-center gap-[8px]">
      {current ? (
        <button type="button" data-part="log-user-clear" className="rounded-[10px] border-2 border-alice-deep bg-alice px-[10px] py-[4px] text-[14px]" onClick={() => router.push(hrefFor(null))}>
          {current.label} ×
        </button>
      ) : (
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="User: name or email" aria-label="Search users by name or email" className="w-[260px] rounded-[10px] border-2 border-alice-deep bg-parchment px-[10px] py-[4px] text-[14px]" />
      )}
      {!current && q.trim() && matches.length > 0 && (
        <ul className="absolute left-0 top-[36px] z-10 w-[360px] rounded-[12px] border-2 border-alice-deep bg-parchment">
          {matches.map((m) => (
            <li key={m.id}>
              <button type="button" data-part="log-user-match" className="w-full px-[10px] py-[6px] text-left text-[14px] hover:bg-alice" onClick={() => router.push(hrefFor(m.id))}>
                {m.name ?? "—"} · {m.email ?? "—"} · joined {m.joined.slice(0, 10)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
```

`src/components/admin/LogTable.tsx`:

```tsx
import Link from "next/link";
import type { LogRow } from "@/lib/server/admin-queries";

const firstLine = (s: string | null | undefined) => (s ?? "").split("\n")[0];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Log rows, newest first; each opens (native <details>) to the whole error, stack and metadata. */
export function LogTable({ rows, users, courses }: { rows: LogRow[]; users: Map<string, string>; courses: Map<string, { name: string; deleted: boolean }> }) {
  if (rows.length === 0) return <p data-part="log-empty" className="text-[15px] text-wisteria-deep">No log rows match.</p>;
  return (
    <div data-part="log-table" className="flex flex-col divide-y-2 divide-alice-deep rounded-[14px] border-2 border-alice-deep">
      {rows.map((r) => {
        const course = r.courseId ? courses.get(r.courseId) : undefined;
        return (
          <details key={r.logId} data-part="log-row" data-level={r.level} data-event={r.event} className="px-[12px] py-[8px]">
            <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-[12px] text-[14px]">
              <span className="tabular-nums">{r.at.replace("T", " ").slice(0, 19)}</span>
              <span className={r.level === "error" ? "font-bold text-prussian" : "font-semibold text-wisteria-deep"}>{r.level}</span>
              <span className="font-semibold">{r.event}</span>
              <span>{r.provider ?? ""}</span>
              <span>{r.userId ? <Link href={`/admin/users/${r.userId}`}>{users.get(r.userId) ?? "deleted"}</Link> : "—"}</span>
              <span>{course ? `${course.name}${course.deleted ? " (deleted)" : ""}` : ""}</span>
              <span>{[r.status, r.reason].filter((x) => x !== null).join(" · ")}</span>
              <span className="tabular-nums">{r.metadata.request?.ms ?? ""}</span>
              {r.metadata.error && <span className="basis-full text-wisteria-deep">{firstLine(r.metadata.error.message)}</span>}
            </summary>
            <div className="mt-[8px] flex flex-col gap-[6px] text-[13px]">
              {r.requestId && <p>Request id {r.requestId}: search it in the Vercel or Trigger.dev runtime logs.</p>}
              {Object.entries(r.metadata.ids).map(([k, v]) => (
                <p key={k}>
                  {k}: {UUID.test(v) && k === "userId" ? <Link href={`/admin/users/${v}`}>{v}</Link> : v}
                </p>
              ))}
              <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-[10px] bg-alice p-[8px]">{JSON.stringify(r.metadata, null, 2)}</pre>
            </div>
          </details>
        );
      })}
    </div>
  );
}
```

(Native `<details>`: collapsed to the first line until opened, no client JS; the full error and stack are inside the metadata JSON.)

- [ ] **Step 8: The page**

`src/app/admin/logs/page.tsx`:

```tsx
import Link from "next/link";
import { AdminPage, Section, Tiles } from "@/components/admin/AdminPage";
import { LogTable } from "@/components/admin/LogTable";
import { UserSearch } from "@/components/admin/UserSearch";
import { int } from "@/components/admin/format";
import { filterHref, parseLogFilter } from "@/lib/admin/log-filter";
import { requireAdmin } from "@/lib/server/admin";
import { courseNames, logSummary, logs, users } from "@/lib/server/admin-queries";

/** /admin/logs: the app's log (2026-11-30), filtered by the URL. Admins only; anyone else sees the app's 404. */
export const dynamic = "force-dynamic";

const AREAS = ["upload", "job", "model", "auth", "course", "integration", "connector", "client", "admin", "evidence", "server"];

export default async function AdminLogsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const f = parseLogFilter(params);
  const { db } = await requireAdmin(filterHref(f, {}));
  const [summary, page, people] = await Promise.all([logSummary(db), logs(db, f), users(db, "joined")]);
  const names = new Map(people.map((u) => [u.id, u.name ?? u.email ?? u.id]));
  const courses = await courseNames(db, page.rows.flatMap((r) => (r.courseId ? [r.courseId] : [])));
  const picked = f.user ? { id: f.user, label: names.get(f.user) ?? "Unknown user" } : null;
  const chip = (label: string, href: string, on: boolean) => (
    <Link key={label} href={href} aria-current={on ? "true" : undefined} className={on ? "rounded-[10px] bg-prussian px-[10px] py-[4px] text-[14px] text-parchment" : "rounded-[10px] border-2 border-alice-deep bg-alice px-[10px] py-[4px] text-[14px]"}>
      {label}
    </Link>
  );
  return (
    <AdminPage title="Logs" current="/admin/logs">
      <Tiles tiles={[{ label: "Errors, 24 hours", value: int(summary.errors24h) }, { label: "Errors, 7 days", value: int(summary.errors7d) }]} />
      <Section title="Top reasons, 7 days">
        <div className="flex flex-wrap gap-[8px]">{summary.topReasons.map((r) => chip(`${r.reason} · ${int(r.count)}`, filterHref(f, { reason: r.reason, since: "7d" }), f.reason === r.reason))}</div>
      </Section>
      <Section title="Log" aside={f.ignored.length ? `Ignored: ${f.ignored.join(", ")}` : undefined}>
        <div data-part="log-filters" className="flex flex-wrap items-center gap-[8px]">
          {chip("All", filterHref(f, { level: "all" }), f.level === "all")}
          {chip("Warnings + errors", filterHref(f, { level: "problems" }), f.level === "problems")}
          {chip("Errors", filterHref(f, { level: "errors" }), f.level === "errors")}
          <UserSearch current={picked} base={filterHref(f, { user: null, userInvalid: false })} />
          {(["24h", "7d", "30d", "all"] as const).map((s) => chip(s, filterHref(f, { since: s }), f.since === s))}
        </div>
        <div className="flex flex-wrap gap-[8px]">
          {chip("Any area", filterHref(f, { area: null }), f.area === null)}
          {AREAS.map((a) => chip(a, filterHref(f, { area: a }), f.area === a))}
          {f.provider && chip(`${f.provider} ×`, filterHref(f, { provider: null }), true)}
          {f.reason && chip(`${f.reason} ×`, filterHref(f, { reason: null }), true)}
        </div>
        {f.userInvalid ? <p data-part="log-no-user">No such user.</p> : <LogTable rows={page.rows} users={names} courses={courses} />}
        <div className="flex gap-[12px] text-[14px]">
          {f.before && <Link href={filterHref(f, { before: null })}>Newest</Link>}
          {page.older && <Link data-part="log-older" href={filterHref(f, { before: page.older })}>Older</Link>}
        </div>
      </Section>
    </AdminPage>
  );
}
```

(`UserSearch` takes the URL without a user as a string: a function can't cross from a server component to a client one.)

In `src/components/admin/AdminPage.tsx`, add `{ href: "/admin/logs", label: "Logs" },` after the Users entry in `SECTIONS`.

- [ ] **Step 9: Recent logs on the user page**

In `src/app/admin/users/[id]/page.tsx`, import `userLogs` and `courseNames` and `LogTable`; add `userLogs(db, id.data)` to the `Promise.all`; then, after the tiles, a section:

```tsx
      <Section title="Recent logs" aside={<Link href={`/admin/logs?user=${id.data}&level=all&since=all`}>See all</Link>}>
        <LogTable rows={recentLogs} users={new Map([[id.data, d.profile.name ?? d.profile.email ?? id.data]])} courses={await courseNames(db, recentLogs.flatMap((r) => (r.courseId ? [r.courseId] : [])))} />
      </Section>
```

- [ ] **Step 10: The e2e check**

Read `e2e/admin.spec.ts` first and follow how it makes an admin (it sets `profiles.is_admin` with the secret key). Add:

```ts
test("the Logs tab lists seeded rows and filters by user; a plain student gets a 404", async ({ page, student }) => {
  // Make this student an admin the way the other tests in this file do, then seed two rows.
  await makeAdmin(student);
  const other = crypto.randomUUID();
  await admin(student).from("app_logs").insert([
    { at: new Date().toISOString(), level: "error", event: "upload.fail", source: "job", user_id: student.id, reason: "model-timeout", metadata: { request: null, error: { name: "Error", message: "timed out\nat line 2", stack: null, code: null, details: null, hint: null, cause: null }, ids: {}, data: {}, meta: { release: null, suppressed: 0 } } },
    { at: new Date().toISOString(), level: "warn", event: "evidence.record", source: "api", user_id: other, status: 404, reason: "no-course", metadata: { request: null, error: null, ids: {}, data: {}, meta: { release: null, suppressed: 0 } } },
  ]);
  await page.goto("/admin/logs");
  await expect(page.locator('[data-part="log-row"][data-event="upload.fail"]')).toBeVisible();
  await expect(page.locator('[data-part="log-row"][data-event="evidence.record"]')).toBeVisible();
  await page.goto(`/admin/logs?user=${student.id}`);
  await expect(page.locator('[data-part="log-row"]')).toHaveCount(1);
  await page.goto("/admin/logs?user=nope");
  await expect(page.locator('[data-part="log-no-user"]')).toBeVisible();
});
```

Use the helper names the file already has for "make admin" and "service-role client"; if it has none, write them in the file as the existing admin test does inline. Add a second test that a plain student's `page.goto("/admin/logs")` shows the app's 404 (copy the existing 404 assertion in the file).

- [ ] **Step 11: Run and commit**

Run: `npx next typegen && npx tsc --noEmit && npx eslint src/lib/admin/log-filter.ts src/lib/server/admin-queries.ts src/app/admin/logs src/components/admin src/app/api/admin/users/route.ts "src/app/admin/users/[id]/page.tsx" tests/admin/log-filter.test.ts e2e/admin.spec.ts && node --test tests/admin/log-filter.test.ts`
Run: `npm run locked -- npx playwright test e2e/admin.spec.ts`
Expected: PASS.

```bash
git add src/lib/admin/log-filter.ts src/lib/server/admin-queries.ts src/app/admin/logs src/components/admin "src/app/admin/users/[id]/page.tsx" src/app/api/admin/users/route.ts tests/admin/log-filter.test.ts e2e/admin.spec.ts
git commit -m "Logs: the admin Logs tab (tiles, filters in the URL, user search, rows that open) and Recent logs per user"
```

---

### Task 7: Jobs, the pipeline, model calls and the sweep

**Files:**
- Modify: `src/lib/server/jobs/run.ts`, `src/trigger/jobs.ts`, `src/lib/server/staged/run.ts`, `src/lib/server/staged/schedule.ts`, `src/lib/server/model.ts`, `src/app/api/cron/runs/route.ts`, `src/lib/server/thumbnails.ts`, `src/lib/server/flag-top-up.ts`, `src/lib/server/figures.ts`, `src/app/auth/actions.ts` (the `console.error` in `requestReset` moves in Task 10)
- Test: `tests/server/job-log.test.ts` (create)

**Interfaces:**
- Consumes: `logEvent`, `flushLogs`, `takeBufferedLogs`, `ensureLogSink`.
- Produces: `export function logJobOutcome(job: { kind: "upload" | "top-up" | "deep-review"; ownerId: string; runId: string; courseId?: string; materialId?: string | null; trigger?: "session" | "flag" | "connector" }, outcome: JobOutcome): void` in `src/lib/server/jobs/run.ts`.

- [ ] **Step 1: Write the failing test**

`tests/server/job-log.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";
import { logJobOutcome } from "../../src/lib/server/jobs/run.ts";

const U = "10000000-0000-4000-8000-000000000001";
const R = "20000000-0000-4000-8000-000000000001";
const C = "c0000000-0000-4000-8000-000000000001";
const quiet = (run: () => void) => { const w = [console.log, console.error]; console.log = console.error = () => {}; try { run(); } finally { [console.log, console.error] = w; } };

test("an upload that finished is a milestone; one that failed is an error with its run", () => {
  takeBufferedLogs();
  quiet(() => {
    logJobOutcome({ kind: "upload", ownerId: U, runId: R, courseId: C, materialId: null }, { status: "done", run: { id: R, courseId: C, materialId: null, at: "", model: "m", status: "done", topicsCreated: ["t"], objectivesCreated: ["o1", "o2"], objectivesAttached: [], questionsAdded: 3, dropped: [] } as never });
    logJobOutcome({ kind: "upload", ownerId: U, runId: R, courseId: C }, { status: "failed", error: "Orca's job stopped: db down" });
  });
  const [done, failed] = takeBufferedLogs();
  assert.deepEqual([done.event, done.level, done.run_id, done.user_id], ["upload.finish", "info", R, U]);
  assert.equal((done.metadata.data as { objectives: number }).objectives, 2);
  assert.deepEqual([failed.event, failed.level, failed.reason], ["upload.fail", "error", "job-failed"]);
  assert.equal(failed.metadata.error?.message, "Orca's job stopped: db down");
});

test("a top-up and a dive log their own events", () => {
  takeBufferedLogs();
  quiet(() => {
    logJobOutcome({ kind: "top-up", ownerId: U, runId: R, courseId: C }, { status: "failed", error: "x" });
    logJobOutcome({ kind: "deep-review", ownerId: U, runId: R, courseId: C }, { status: "failed", error: "y" });
  });
  assert.deepEqual(takeBufferedLogs().map((r) => r.event), ["topup.fail", "dive.fail"]);
});
```

(`PipelineRun`, `src/lib/data.ts:415`: `topicsCreated` and `objectivesCreated` are id lists, `questionsAdded` a count, `dropped` a list.)

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/server/job-log.test.ts`
Expected: FAIL, `logJobOutcome` isn't exported.

- [ ] **Step 3: `logJobOutcome` and the job runner**

In `src/lib/server/jobs/run.ts`:

```ts
import { flushLogs, logEvent } from "@/lib/server/log";
import { ensureLogSink } from "@/lib/server/log-sink";

type JobRef = { kind: "upload" | "top-up" | "deep-review"; ownerId: string; runId: string; courseId?: string; materialId?: string | null; trigger?: "session" | "flag" | "connector" };

/** One row per finished job (2026-11-30): its milestone when done, an error when failed. */
export function logJobOutcome(job: JobRef, outcome: JobOutcome): void {
  const base = { source: "job" as const, userId: job.ownerId, runId: job.runId, courseId: job.courseId ?? null, ids: job.materialId ? { materialId: job.materialId } : undefined };
  if (outcome.status === "failed") {
    const error = new Error(outcome.error);
    if (job.kind === "upload") logEvent("error", "upload.fail", { ...base, reason: "job-failed", error, data: { protocol: "legacy", phase: null, step: null, attempt: null } });
    else if (job.kind === "top-up") logEvent("error", "topup.fail", { ...base, reason: "job-failed", error, data: { trigger: job.trigger ?? null, step: null } });
    else logEvent("error", "dive.fail", { ...base, reason: "job-failed", error, data: { step: null } });
    return;
  }
  if (outcome.status !== "done") return;
  const run = outcome.run;
  if (job.kind === "upload") logEvent("info", "upload.finish", { ...base, data: { protocol: "legacy", pages: null, topics: run.topicsCreated.length, objectives: run.objectivesCreated.length, questions: run.questionsAdded, dropped: run.dropped.length, costUsd: null } });
  else if (job.kind === "top-up") logEvent("info", "topup.finish", { ...base, data: { trigger: job.trigger ?? null, objectives: run.objectivesCreated.length, questions: run.questionsAdded } });
  else logEvent("info", "dive.finish", { ...base, data: { questions: run.questionIds?.length ?? run.questionsAdded } });
}
```

Change `guarded` to take the `JobRef` and log and flush:

```ts
async function guarded(job: JobRef, work: (store: ReturnType<typeof supabaseJobStore>, db: ReturnType<typeof adminClient>) => Promise<JobOutcome>): Promise<JobOutcome> {
  ensureLogSink();
  const { ownerId, runId } = job;
  …existing body unchanged, except:
  //  - each console.error(...) becomes:
  //      logEvent("error", "job.step-fail", { source: "job", userId: ownerId, runId, reason: "follow-up-top-up", error: e, data: { job: job.kind, phase: null, step: null, attempt: null } });
  //    and for the second one reason: "resume-next"
  //  - before `return outcome;`:
  logJobOutcome(job, outcome);
  await flushLogs();
  return outcome;
}
```

and the three callers: `guarded({ kind: "upload", ownerId: job.ownerId, runId: job.runId, materialId: job.materialId }, …)`, `guarded({ kind: "top-up", ownerId: job.ownerId, runId: job.runId }, …)`, `guarded({ kind: "deep-review", ownerId: job.ownerId, runId: job.runId }, …)`. The jobs (`src/lib/jobs/start.ts:23-40`) carry no course id or trigger: `logJobOutcome` takes `courseId` from `outcome.run.courseId` when the run is done, and `trigger` stays null (unknown, never guessed). Change `logJobOutcome`'s `base` to `courseId: job.courseId ?? (outcome.status === "done" ? outcome.run.courseId : null)`.

- [ ] **Step 4: Trigger.dev tasks register the sink and log `onFailure`**

In `src/trigger/jobs.ts`:

```ts
import { flushLogs, logEvent } from "@/lib/server/log";
import { ensureLogSink } from "@/lib/server/log-sink";

ensureLogSink();

const failed = async (job: { ownerId: string; runId: string }, error: unknown, kind: "upload" | "top-up" | "deep-review" | "staged-upload") => {
  logEvent("error", "job.step-fail", { source: "job", userId: job.ownerId, runId: job.runId, reason: "task-failed", error, data: { job: kind, phase: null, step: null, attempt: null } });
  await flushLogs();
  await failRunFromTask(adminClient(), job.ownerId, job.runId, error instanceof Error ? error.message : String(error)).catch(() => undefined);
};
```

and pass the kind: `onFailure: ({ payload, error }) => failed(payload, error, "upload")` (resp. `"top-up"`, `"deep-review"`). Add `onFailure: ({ payload, error }) => failed(payload, error, "staged-upload")` to `stagedUploadTask` too, and wrap its `run` body in `try { … } finally { await flushLogs(); }`.

- [ ] **Step 5: The staged pipeline**

In `src/lib/server/staged/run.ts`, in the final `catch (error)` at about line 181 (before `pipelineRpc(db, "fail", …)`), add:

```ts
    logEvent(deferred ? "warn" : "error", deferred ? "job.step-fail" : "upload.fail", deferred
      ? { source: "job", userId: job.ownerId, runId: job.runId, reason: `deferred-${String(deferred)}`, error, data: { job: "staged-upload", phase: (task?.phase as "prepare" | "structure" | "questions" | undefined) ?? null, step: null, attempt: null } }
      : { source: "job", userId: job.ownerId, runId: job.runId, reason: "stage-failed", error, data: { protocol: "staged", phase: (task?.phase as "prepare" | "structure" | "questions" | undefined) ?? null, step: null, attempt: null } });
    await flushLogs();
```

(Read the surrounding code: use the variable that holds the claimed task's phase; if it is named differently than `task.phase`, use that name. `deferred` is the existing variable at that line.)

Where the `questions` phase completes the run (search `"questions"` in the same file; the branch that commits the last phase), add after the commit:

```ts
    logEvent("info", "upload.finish", { source: "job", userId: job.ownerId, runId: job.runId, data: { protocol: "staged", pages: null, topics: 0, objectives: 0, questions: 0, dropped: 0, costUsd: null } });
```

filling `topics`, `objectives`, `questions` from the counts available there (if none are available, leave them 0 and say so in the commit message; never invent them).

In `src/lib/server/staged/schedule.ts:54`, replace the `console.error(...)` with:

```ts
logEvent("error", "job.step-fail", { source: "job", userId: ownerId, reason: "upload-loop-stopped", error, data: { job: "staged-upload", phase: null, step: null, attempt: failures } });
```

- [ ] **Step 6: Model calls**

In `src/lib/server/model.ts`, in `stepCaller`, wrap the `completeJson` call's `try` (line ~143) with a `catch` that logs and rethrows:

```ts
    } catch (e) {
      logEvent("error", "model.fail", { source: ctx.runId ? "job" : "api", userId: ctx.ownerId, runId: ctx.runId ?? null, provider: config.provider === "anthropic" ? "anthropic" : "openai", reason: modelReason(e), error: e, data: { model: config.model, step, attempt: null } });
      throw e;
    }
```

with, in the same file:

```ts
/** A short code for why a model call failed. */
function modelReason(e: unknown): string {
  const msg = e instanceof Error ? e.message.toLowerCase() : String(e).toLowerCase();
  if (msg.includes("timeout") || msg.includes("timed out") || (e instanceof Error && e.name === "AbortError")) return "timeout";
  if (msg.includes("rate limit") || msg.includes("429")) return "rate-limit";
  if (msg.includes("spend") || msg.includes("quota") || msg.includes("billing")) return "spend-limit";
  if (e instanceof Error && e.name === "ZodError") return "bad-output";
  return "error";
}
```

If the `try` already has a `catch`, add the two lines at its top instead. In the budget branch (`if (!verdict.ok) throw new StepError(step, verdict.message, 429);`), log first:

```ts
      if (!verdict.ok) {
        logEvent("warn", "model.budget-refused", { source: ctx.runId ? "job" : "api", userId: ctx.ownerId, runId: ctx.runId ?? null, status: 429, reason: "budget", data: { scope: "student", step } });
        throw new StepError(step, verdict.message, 429);
      }
```

- [ ] **Step 7: The sweep**

In `src/app/api/cron/runs/route.ts`, read the handler: it fails dead runs and resumes waiting ones. Wrap it with `const log = requestLog("cron.runs", {}, { source: "cron", route: "/api/cron/runs", method: "GET" })`; refuse an unauthorised call with `log.set({ reason: "bad-secret" })` before its 401; for each run it marks dead, `logEvent("error", "run.dead", { source: "cron", userId: <owner>, runId: <run>, reason: "dead", data: { job: <kind>, minutesRunning: <minutes since started_at, or null> } })`; at the end `log.milestone("cron.runs", { killed, resumed })`, `log.end(200)`; and `scheduleFlush()` in a `finally`. If the sweep's helper returns only counts, log `cron.runs` with those counts and skip per-run `run.dead` rows (say so in the commit message).

- [ ] **Step 8: The remaining `console.error` paths**

- `src/lib/server/thumbnails.ts:43` →
  `logEvent("error", "job.step-fail", { source: "job", userId: ownerId, ids: { materialId }, reason: "thumbnails", error: e, data: { job: "upload", phase: null, step: null, attempt: null } });` (use the owner variable in scope).
- `src/lib/server/flag-top-up.ts:40` →
  `logEvent("error", "topup.fail", { source: "api", userId: ownerId, courseId, reason: "start-failed", error: e, data: { trigger: "flag", step: null } });`
- `src/lib/server/figures.ts:79` →
  `logEvent("warn", "job.step-fail", { source: "job", ids: { materialId: id }, reason: "pdf-close", error: e, data: { job: "upload", phase: null, step: null, attempt: null } });`

- [ ] **Step 9: Swallowed catches**

Run: `grep -rn "catch {" src/lib/server src/app/api` and `grep -rn "\.catch(() => \(undefined\|{}\))" src/lib/server src/app/api`. For each one, decide: when the failure means work was lost or something nobody sees went wrong, add a `logEvent("error", …)` (pick the event of the area, reason a short code naming the step); when it is an expected fallback (a parse that may fail, a best-effort cleanup that a later sweep repeats, the staged duplicate-delivery `catch { return; }`), leave it and add a one-line comment saying why it is silent. List every site and the decision in the commit message.

- [ ] **Step 10: Run and commit**

Run: `npx tsc --noEmit && npx eslint src/lib/server src/trigger src/app/api/cron tests/server/job-log.test.ts && node --test tests/server/job-log.test.ts tests/server/log.test.ts && npm test`
Expected: PASS.

```bash
git add src/lib/server src/trigger src/app/api/cron tests/server/job-log.test.ts
git commit -m "Logs: job outcomes, Trigger.dev failures, staged stages, model failures and budget refusals, the sweep; console.error paths become rows"
```

---

### Task 8: Browser errors and milestones

**Files:**
- Create: `src/app/api/client-log/route.ts`, `src/lib/client-log.ts`, `src/app/error.tsx`, `src/app/global-error.tsx`
- Modify: `src/lib/limits.ts`, `src/lib/store.tsx`
- Test: `tests/server/client-log-route.test.ts` (create), `scripts/check-routes.ts`

**Interfaces:**
- Consumes: `forStudent`, `rateLimit`, `tooManyRequests`, `logEvent`, `EventData`.
- Produces: `POST /api/client-log` → 204; `reportClient(report: ClientReport): void` in `src/lib/client-log.ts`; `save(run, opts: { onFail?; op?: string; milestone?: () => ClientReport | null })` in the store.

- [ ] **Step 1: Write the failing route test**

`tests/server/client-log-route.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";

/** POST /api/client-log refuses what the browser may not report, before any database read. */
test("a server-only event and a malformed body are refused with 400", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  const student = "10000000-0000-4000-8000-000000000001";
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/auth\/v1\/user$/.test(url)) return Response.json({ id: student, aud: "authenticated", role: "authenticated", email: "s@orca.test", app_metadata: {}, user_metadata: {}, created_at: "2026-11-10T00:00:00Z" });
    throw new Error(`reached the database: ${url}`);
  }) as typeof fetch;
  const warnWas = console.warn;
  console.warn = () => {};
  try {
    const { POST } = await import("../../src/app/api/client-log/route.ts");
    const post = (body: unknown) => POST(new Request("http://orca.test/api/client-log", { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(body) }));
    takeBufferedLogs();
    assert.equal((await post({ event: "upload.fail", route: "/", data: {} })).status, 400, "a server-only event");
    assert.equal((await post({ event: "client.crash", route: 7 })).status, 400, "a wrong type");
    assert.equal((await post({ event: "course.create", route: "/", data: { via: "canvas" } })).status, 400, "a browser milestone only says via app");
    const rows = takeBufferedLogs();
    assert.ok(rows.every((r) => r.event === "client.report" || r.reason === "invalid"));
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
```

Add `"client.report": Record<string, never>;` to `EventData` in `src/lib/logs/events.ts` (the route's own line; stored only when refused).

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/server/client-log-route.test.ts`
Expected: FAIL, the route module doesn't exist.

- [ ] **Step 3: The limits**

In `src/lib/limits.ts`, `LIMITS.rate`, add:

```ts
    /** Browser crash and failure reports (POST /api/client-log, 2026-11-30): a count, not a size; a crash loop is cut off here. */
    clientError: { max: 60, windowSeconds: 3600 },
    /** Milestones the browser saves straight to Supabase and then reports (course created, exam set, session finished): separate, so a crash loop can't drop them. */
    clientMilestone: { max: 300, windowSeconds: 3600 },
```

- [ ] **Step 4: The route**

`src/app/api/client-log/route.ts`:

```ts
import { z } from "zod";
import { logEvent } from "@/lib/server/log";
import { rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { forStudent, reply } from "@/lib/server/student";

/**
 * POST → 204: what the browser reports (2026-11-30, spec docs/superpowers/specs/2026-11-30-admin-logs-design.md):
 * a crash, a failed save or load, or a milestone it saved straight to Supabase. The user is the
 * session's, never the body's. No size limit on the error text (owner); a count per hour instead.
 */
export const runtime = "nodejs";

const uuid = z.uuid();
const route = z.string().min(1);
const error = z.object({ name: z.string(), message: z.string(), stack: z.string().nullable().default(null) });
const nullableInt = z.number().int().nullable();
const Body = z.discriminatedUnion("event", [
  z.object({ event: z.literal("client.crash"), route, error, data: z.object({ digest: z.string().optional() }).default({}) }),
  z.object({ event: z.literal("client.save-fail"), route, error, data: z.object({ operation: z.string().min(1), status: nullableInt.default(null), failedRequestId: uuid.nullable().default(null) }) }),
  z.object({ event: z.literal("client.load-fail"), route, error, data: z.object({ what: z.string().min(1), status: nullableInt.default(null) }) }),
  z.object({ event: z.literal("course.create"), route, courseId: uuid, data: z.object({ via: z.literal("app") }) }),
  z.object({ event: z.literal("course.settings"), route, courseId: uuid, data: z.object({ changed: z.array(z.string().regex(/^[a-zA-Z]+$/)).min(1) }) }),
  z.object({ event: z.literal("exam.set"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), cramming: z.boolean(), removed: z.boolean() }) }),
  z.object({ event: z.literal("cram.enter"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), days: nullableInt, hoursTotal: z.number().nullable(), materials: nullableInt }) }),
  z.object({ event: z.literal("cram.stop"), route, courseId: uuid, examId: uuid, data: z.object({ via: z.literal("app"), daysIn: nullableInt }) }),
  z.object({ event: z.literal("session.finish"), route, courseId: uuid, sessionId: z.string().min(1), data: z.object({ mode: z.string().min(1), correct: z.number().int().min(0), total: z.number().int().min(0), seconds: z.number().min(0) }) }),
]);

export async function POST(request: Request) {
  return forStudent(request, { event: "client.report", route: "/api/client-log" }, async (student, db, log) => {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      log.set({ reason: "not-json" });
      return reply(400, { error: "Send the report as JSON." });
    }
    const parsed = Body.safeParse(raw);
    if (!parsed.success) {
      log.set({ reason: "invalid", fields: Object.keys(z.flattenError(parsed.error).fieldErrors) });
      return reply(400, { error: "That isn't a report Orca takes." });
    }
    const b = parsed.data;
    const verdict = await rateLimit(db, student.id, b.event.startsWith("client.") ? "clientError" : "clientMilestone");
    if (!verdict.ok) {
      log.set({ reason: "rate-limited" });
      return tooManyRequests(verdict);
    }
    const common = { source: "browser" as const, userId: student.id, route: b.route, method: "POST", requestId: request.headers.get("x-request-id") };
    switch (b.event) {
      case "client.crash":
      case "client.save-fail":
      case "client.load-fail": {
        const e = Object.assign(new Error(b.error.message), { name: b.error.name, stack: b.error.stack ?? undefined });
        logEvent("error", b.event, { ...common, reason: b.event.slice("client.".length), error: e, data: b.data as never });
        break;
      }
      case "session.finish":
        logEvent("info", b.event, { ...common, courseId: b.courseId, ids: { sessionId: b.sessionId }, data: b.data });
        break;
      case "exam.set":
      case "cram.enter":
      case "cram.stop":
        logEvent("info", b.event, { ...common, courseId: b.courseId, ids: { examId: b.examId }, data: b.data as never });
        break;
      default:
        logEvent("info", b.event, { ...common, courseId: b.courseId, data: b.data as never });
    }
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
```

- [ ] **Step 5: Run the route test**

Run: `npx next typegen && node --test tests/server/client-log-route.test.ts`
Expected: PASS.

- [ ] **Step 6: The browser reporter**

`src/lib/client-log.ts`:

```ts
/**
 * Reports to POST /api/client-log (2026-11-30): fire and forget, a plain keepalive fetch outside the
 * store's save queue (so it never holds <html data-saving>), never retried, never shown.
 */
export type ClientReport = { event: string; route: string; [k: string]: unknown };

export function errorOf(e: unknown): { name: string; message: string; stack: string | null } {
  if (e instanceof Error) return { name: e.name, message: e.message, stack: e.stack ?? null };
  return { name: e === null ? "null" : typeof e, message: String(e), stack: null };
}

/** The page's route pattern: the path with each dynamic param's value replaced by its [name]. */
export function routeOf(pathname: string, params: Record<string, string | string[] | undefined>): string {
  let out = pathname;
  for (const [name, value] of Object.entries(params)) {
    for (const v of Array.isArray(value) ? value : value ? [value] : []) out = out.replace(`/${v}`, `/[${name}]`);
  }
  return out;
}

export function reportClient(report: ClientReport): void {
  try {
    void fetch("/api/client-log", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify(report) }).catch(() => undefined);
  } catch {
    // Reporting never breaks the page.
  }
}
```

- [ ] **Step 7: Error boundaries**

`src/app/error.tsx`:

```tsx
"use client";

import { useParams, usePathname } from "next/navigation";
import { useEffect } from "react";
import { errorOf, reportClient, routeOf } from "@/lib/client-log";

/** A page that crashed (2026-11-30): reported to the app's log, with a way to try again. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const pathname = usePathname();
  const params = useParams();
  useEffect(() => {
    reportClient({ event: "client.crash", route: routeOf(pathname, params as Record<string, string | string[]>), error: errorOf(error), data: error.digest ? { digest: error.digest } : {} });
  }, [error, pathname, params]);
  return (
    <div data-part="crash" className="flex min-h-screen-below-bar flex-col items-center justify-center gap-[12px] bg-parchment text-prussian">
      <h1 className="text-[28px] font-semibold">Something went wrong on this page.</h1>
      <button type="button" onClick={reset} className="pressable lip-4 lip-wisteria rounded-[14px] bg-wisteria px-[18px] py-[8px] text-[17px] font-bold text-parchment">
        Try again
      </button>
    </div>
  );
}
```

`src/app/global-error.tsx`:

```tsx
"use client";

import { useEffect } from "react";
import { errorOf, reportClient } from "@/lib/client-log";

/** The root layout itself crashed: it renders its own document (2026-11-30). */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClient({ event: "client.crash", route: typeof window === "undefined" ? "/" : window.location.pathname.replace(/\/[0-9a-f-]{36}(?=\/|$)/gi, "/[id]"), error: errorOf(error), data: error.digest ? { digest: error.digest } : {} });
  }, [error]);
  return (
    <html lang="en">
      <body>
        <p>Something went wrong.</p>
        <button type="button" onClick={reset}>Try again</button>
      </body>
    </html>
  );
}
```

- [ ] **Step 8: The store reports failed saves and loads, and milestones after a save**

In `src/lib/store.tsx`:

1. Replace `postJson`'s non-ok throw so a failed request carries its status and id:

```ts
class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly requestId: string | null) {
    super(message);
  }
}
```

(TS parameter properties are fine here: `store.tsx` isn't a pure module.) and `if (!res.ok) throw new HttpError(out?.error ?? \`the server answered ${res.status}\`, res.status, res.headers.get("x-request-id"));`.

2. Give `save` two more options and report:

```ts
    (run: () => Promise<void>, opts: { onFail?: () => void; op?: string; milestone?: () => ClientReport | null } = {}) => {
      …
          try {
            await run();
            const m = opts.milestone?.();
            if (m) reportClient(m);
          } catch (e) {
            reportClient({ event: "client.save-fail", route: window.location.pathname.replace(/\/[0-9a-f-]{36}(?=\/|$)/gi, "/[id]"), error: errorOf(e), data: { operation: opts.op ?? "unnamed", status: e instanceof HttpError ? e.status : null, failedRequestId: e instanceof HttpError ? e.requestId : null } });
            opts.onFail?.();
            …unchanged
```

3. Report load failures: next to each `setLoadError(\`Couldn't load your courses: …\`)` add `reportClient({ event: "client.load-fail", route: window.location.pathname, error: errorOf(e), data: { what: "my_data", status: null } });` (use `"session"` as `what` for the `sessionUser()` failure), and next to `setSaveError(\`Couldn't load the latest changes: …\`)` the same with `what: "refresh"`.

4. Name every `save(…)` call with `op` (the action's name, e.g. `{ op: "addCourse" }`), and add `milestone` to these:
   - `addCourse`: `milestone: () => ({ event: "course.create", route: "/new-course", courseId: course.id, data: { via: "app" } })`
   - `setConfig` and `clearConfigOverride`: `milestone: () => ({ event: "course.settings", route: window.location.pathname, courseId, data: { changed: ["reviewConfig"] } })`
   - `addExam`, `removeExam`, and `updateExam` when the patch doesn't change `cramming`: `exam.set` with `{ via: "app", cramming: <the exam's cramming after the change>, removed: <true for removeExam> }` and `examId`
   - `updateExam` when the patch sets `cramming: true`: `cram.enter` with `days` = whole days from today to the exam date (null if no date), `hoursTotal` = `scope?.budget?.hours ?? null`, `materials` = `scope?.materialIds?.length ?? null`
   - `updateExam` when the patch sets `cramming: false`: `cram.stop` with `daysIn` = whole days since `scope?.budget?.since` (null if absent)
   - `recordQuiz` (the `session_results` insert): `session.finish` with `courseId`, `sessionId: r.sessionId`, and `{ mode: r.mode, correct: r.correct, total: r.total, seconds: r.seconds }` (read `sessionToRow` for the field names)

   Import `errorOf`, `reportClient`, `type ClientReport` from `@/lib/client-log`.

- [ ] **Step 9: `check:routes` covers the route**

In `scripts/check-routes.ts`, add a section following the file's pattern for other routes (read one section first, e.g. the feedback route's): signed out → 401; a body with `event: "upload.fail"` → 400; a valid `client.crash` → 204; 61 `client.crash` posts in a row → the last is 429; then a valid `session.finish` still → 204 (its own limit).

- [ ] **Step 10: Run and commit**

Run: `npx next typegen && npx tsc --noEmit && npx eslint src/app/api/client-log src/lib/client-log.ts src/app/error.tsx src/app/global-error.tsx src/lib/store.tsx src/lib/limits.ts scripts/check-routes.ts tests/server/client-log-route.test.ts && node --test tests/server/client-log-route.test.ts`
Run: `npm run locked -- npm run check:routes`
Run: `npm run locked -- npx playwright test e2e/store.spec.ts` (the save queue changed; if the file has another name, run the spec that covers saving and its failure banner: `grep -ln "saveError\|Couldn't save" e2e/*.ts`).
Expected: PASS.

```bash
git add src/app/api/client-log src/lib/client-log.ts src/app/error.tsx src/app/global-error.tsx src/lib/store.tsx src/lib/limits.ts src/lib/logs/events.ts scripts/check-routes.ts tests/server/client-log-route.test.ts
git commit -m "Logs: browser crashes, failed saves and loads, and the milestones the browser saves itself"
```

---

### Task 9: Uploads and materials

**Files:** `src/app/api/materials/route.ts`, `materials/[id]/process/route.ts`, `materials/[id]/route.ts`, `materials/admit/route.ts`, `materials/text/route.ts`, `materials/web/route.ts`, `materials/google/route.ts`, `materials/google-drive/route.ts`, `runs/pause/route.ts`, `runs/stop/route.ts`, `runs/check/route.ts`, `top-up/route.ts`, `deep-review/route.ts`, `deep-review/cancel/route.ts`, `relink/route.ts`, `reflect/route.ts`, `src/lib/server/connector/*` where `add_material` creates a material.

**The pattern, for every route in this task and the next three:**

```ts
export async function POST(request: Request) {
  return forStudent(request, { event: "<event>", route: "<pattern>" }, async (student, db, log) => {
    // …existing code…
    // at every refusal, before its return:
    log.set({ reason: "<short-kebab-code>" });          // e.g. "no-course", "too-large", "not-pdf"
    // once the ids are known:
    log.set({ courseId, materialId, runId });           // flat ids become columns or ids
    // on success, when the route is a milestone:
    log.milestone("<event>", { /* typed data */ }, { materialId });
    return reply(…);
  });
}
```

Reason codes: lowercase kebab, naming the condition, stable (they are counted across students). Reuse an existing code where one fits: `no-course`, `no-material`, `not-json`, `invalid`, `rate-limited`, `conflict`.

**Events per route:**

| Route | `event` (route default) | Milestone on success |
|---|---|---|
| `POST /api/materials` | `upload.start` | none (the file isn't read yet; `process` logs the start) |
| `POST /api/materials/[id]/process` | `upload.start` | `upload.start` `{ kind, via: "file", materialType, pages, bytes, heldBack, handwritten }`; `upload.retry` `{ scope: "run" }` instead when the material's run was `failed` before this call |
| `PATCH /api/materials/[id]` | `material.rename` | `material.rename` `{}` |
| `DELETE /api/materials/[id]` | `material.remove` | `material.remove` `{ archivedObjectives, archivedTopics }` (counts from `removeMaterial`'s result; 0 if it returns none) |
| `POST /api/materials/admit`, `PATCH /api/materials/admit` | `upload.start` | none (staged admission; the job logs) |
| `POST /api/materials/text` | `upload.start` | `upload.start` `{ kind: "text", via: "paste", … }` |
| `POST /api/materials/web` | `upload.start` | `{ kind: "text", via: "web", … }` (the kind the reader made; `pdf` for a PDF link) |
| `POST /api/materials/google` | `upload.start` | `{ via: "google", provider "google" }` |
| `POST /api/materials/google-drive` | `upload.start` | one `logEvent("info", "upload.start", …)` per file picked, `via: "drive"`, provider `google` |
| `POST /api/runs/pause` | `upload.pause` | `upload.pause` or `upload.resume` (`log.milestone` with the one the body asked for), `{ scope: "run" \| "course" }` |
| `POST /api/runs/stop` | `upload.stop` | `upload.stop` `{ scope: "run" }` when `stopped` is true |
| `POST /api/runs/check` | `api.unnamed` → name it `runs.check` (add `"runs.check": Record<string, never>` to `EventData`) | none |
| `POST /api/top-up` | `topup.start` (add `"topup.start": { trigger: "session" \| "flag" }` to `EventData`, not a milestone) | none |
| `POST /api/deep-review` | `dive.start` | `dive.start` `{ scope: topicId ? "topic" : "course", questionsAsked }` |
| `POST /api/deep-review/cancel` | `dive.cancel` (add `"dive.cancel": Record<string, never>`) | none |
| `POST /api/relink` | `relink.finish` | `relink.finish` `{ links }`; on a thrown failure the wrapper's 500 row is `relink.finish` with reason `error` (rename with `log.event("relink.fail")` in a `catch` that rethrows) |
| `POST /api/reflect` | `reflect.record` (add `"reflect.record": Record<string, never>`) | none |
| connector `add_material` (server code it calls) | | `logEvent("info", "upload.start", { source: "connector", provider: "connector", data: { via: "connector", … } })` after the material is created |

`kind` is the file kind (`pdf`, `pptx`, `docx`, or `text` for pasted and web text); `materialType` the material's type (one of `MATERIAL_TYPES`); `pages`, `bytes` from what the route has (null when not known: never 0 for "unknown").

- [ ] **Step 1:** Convert each route in the table, one at a time, following the pattern. After each, run `npx tsc --noEmit`.
- [ ] **Step 2:** Add one assertion to the existing route test that covers `materials/[id]` (find it with `ls tests/server | grep -i material`; if none, add `tests/server/materials-route.test.ts` with the 503-without-Supabase pattern from `tests/server/evidence-route.test.ts`): a refusal stores its `reason`, read through `takeBufferedLogs()`.
- [ ] **Step 3:** Run `npx eslint` on the changed files, `node --test tests/server/`, `npm run locked -- npm run check:routes`.
- [ ] **Step 4:** Commit: `git commit -am "Logs: uploads, materials, runs, top-ups, dives and relink name their events and reasons"`

---

### Task 10: Courses, settings, exams, auth

**Files:** `src/app/api/courses/[id]/route.ts`, `course-settings/route.ts`, `account-notes/route.ts`, `marker-notes/route.ts`, `src/lib/server/connector/set-course.ts`, the connector's `set_exam` server code, `src/app/auth/actions.ts`, `src/app/auth/callback/route.ts` if it exists.

Same pattern as Task 9 (`forStudent(request, { event, route }, …)`, `log.set({ reason })` at refusals, `log.milestone(…)` on success).

| Route or action | `event` | Milestone on success |
|---|---|---|
| `DELETE /api/courses/[id]` | `course.delete` | `course.delete` `{ jobsStopped }` |
| `PUT /api/course-settings` | `course.settings` | `course.settings` `{ changed: <names of the body's keys that changed> }` |
| `PUT /api/account-notes` | `account.notes` (add `"account.notes": Record<string, never>`) | none; a refused injection hit: reason `injection` |
| `PUT /api/marker-notes` | `account.marker-notes` (add it, `Record<string, never>`) | none; reason `injection` likewise |
| connector `set_course` (create) | | `logEvent("info", "course.create", { source: "connector", provider: "connector", userId, courseId, data: { via: "connector" } })` |
| Canvas import creating a course (`createCourse` called from `src/lib/server/canvas.ts`) | | `course.create` `{ via: "canvas" }`, provider `canvas` |
| connector `set_exam` | | `exam.set` `{ via: "connector", cramming, removed }`; `cram.enter` / `cram.stop` with `via: "connector"` when it changes `cramming` |
| `/api/grade` (POST) | `grade.answer` (add `"grade.answer": Record<string, never>`) | none; when the model grader throws and the answer falls back to self-marking: `logEvent("error", "grade.fail", { provider, data: { model } })`; when the answer just recorded makes the student's strong-flag count equal `REPEAT_OFFENDER.flags`: `logEvent("warn", "grade.lockout", { data: { flaggedAnswers: REPEAT_OFFENDER.flags } })` |

Auth (`src/app/auth/actions.ts`, server actions; use `logEvent` with `source: "server"`, `route: "/sign-in"` etc., then `await flushLogs()` before returning or `redirect()`; import `ensureLogSink` and call it first):

- `signIn`: change `const { error } = await client.auth.signInWithPassword(…)` to `const { data: signed, error } = …`; on success, before `redirect(next)`: `logEvent("info", "auth.sign-in", { source: "server", route: "/sign-in", userId: signed.user?.id ?? null, data: {} })`; on `email_not_confirmed`: `logEvent("warn", "auth.sign-in-failed", { …, reason: "unconfirmed", data: {} })`; otherwise `reason: "invalid-credentials"`. Never the email.
- `signUp`: when there is no error and `data.user` has `identities.length > 0` (a new account; Supabase returns an empty `identities` for an existing address), `auth.sign-up` with its id; otherwise nothing.
- `requestReset`: `auth.password-reset` `{ step: "requested" }` with `userId: null`; replace its `console.error` with `logEvent("error", "auth.password-reset", { …, reason: error.status === 429 ? "rate-limited" : "email-failed", error, data: { step: "requested" } })`.
- `updatePassword`: on success `auth.password-reset` `{ step: "completed" }` with the user id from `client.auth.getUser()`.

- [ ] **Step 1:** Convert each route and action. Run `npx tsc --noEmit` after each.
- [ ] **Step 2:** Run `npx eslint` on the changed files, `node --test tests/server/ tests/connector/`, `npm run locked -- npm run check:routes && npm run locked -- npm run check:connector`.
- [ ] **Step 3:** Commit: `git commit -am "Logs: course, settings, exam, grading and auth events"`

---

### Task 11: Integrations

**Files:** `src/app/api/canvas/route.ts`, `canvas/courses/route.ts`, `canvas/courses/[id]/files/route.ts`, `canvas/import/route.ts`, `notion/route.ts`, `notion/pages/route.ts`, `notion/import/route.ts`, `google/route.ts`, `google/connect/route.ts`, `google/callback/route.ts`, `google/picker-token/route.ts`, `google/calendar/events/route.ts`, `connector/route.ts`, `calendar-feed/route.ts`, `calendar/feed/[token]/route.ts`, `src/lib/server/google.ts` (token refresh).

Same pattern; every row here also calls `log.provider("<provider>")` (or passes `provider` to `logEvent`).

| Route | `event` | provider | On success | On failure |
|---|---|---|---|---|
| `POST /api/canvas` | `integration.connect` | canvas | milestone `{ feature: null }` | Canvas refuses the token: `log.event("integration.connect-failed")`, reason `invalid-token`; site unreachable: `unreachable` |
| `DELETE /api/canvas` | `integration.disconnect` | canvas | milestone `{ feature: null }` | |
| `GET /api/canvas/courses`, `GET /api/canvas/courses/[id]/files` | `integration.list` (add `"integration.list": Record<string, never>`) | canvas | none | Canvas answers 401: `logEvent("warn", "integration.auth-lost", { provider: "canvas", data: { feature: null } })`, reason `auth-lost` |
| `POST /api/canvas/import` | `integration.import` | canvas | milestone `{ items: files pulled, remaining, canvasCourseId, exams, entries }` | 401 from Canvas: `integration.auth-lost` |
| `POST /api/notion` | `integration.connect` | notion | milestone `{ feature: null }` | refused secret: `integration.connect-failed`, `invalid-token` |
| `DELETE /api/notion` | `integration.disconnect` | notion | milestone | |
| `GET /api/notion/pages` | `integration.list` | notion | none | 401: `integration.auth-lost` |
| `POST /api/notion/import` | `integration.import` | notion | milestone `{ items: pages imported, remaining: 0 }` | 401: `integration.auth-lost` |
| `GET /api/google/connect` | `integration.connect-start` (add it, `{ feature: "calendar" \| "drive" \| null }`, not a milestone) | google | none | |
| `GET /api/google/callback` | `integration.connect` | google | milestone `{ feature }` | the user declined: `integration.connect-failed`, reason `denied`; a bad state or code: `invalid-token` |
| `DELETE /api/google` | `integration.disconnect` | google | milestone `{ feature }` (the one disconnected; null for all) | |
| `POST /api/google/picker-token`, `GET /api/google/calendar/events` | `integration.list` | google | none | refresh failed: see below |
| `src/lib/server/google.ts` token refresh | | google | | `logEvent("warn", "integration.auth-lost", { source: "api", provider: "google", userId, reason: "refresh-failed", error, data: { feature } })` |
| `/api/connector`, `/api/connector/[id]` | done in Task 4 (Step 5b): named links, any number, so no `token-replaced` for the connector | | | |
| `POST /api/calendar-feed` | `integration.connect` | calendar-feed | milestone `{ feature: null }`, or `integration.token-replaced` when a link existed | |
| `DELETE /api/calendar-feed` | `integration.disconnect` | calendar-feed | milestone | |
| `GET /api/calendar/feed/[token]` (no `forStudent`: wrap with `requestLog("calendar-feed.fetch", {}, { source: "api", route: "/api/calendar/feed/[token]", method: "GET", provider: "calendar-feed", requestId })` exactly as Task 5 wraps the MCP route; add `"calendar-feed.fetch": Record<string, never>`) | `calendar-feed.fetch` | calendar-feed | none | unknown token: reason `bad-token` (404/401 as today); a thrown error: rename to `calendar-feed.fail` |

- [ ] **Step 1:** Convert each route. Run `npx tsc --noEmit` after each.
- [ ] **Step 2:** Run `npx eslint` on the changed files, `node --test tests/canvas tests/server`, `npm run locked -- npm run check:routes`.
- [ ] **Step 3:** Commit: `git commit -am "Logs: integration events (connect, refused, disconnect, token replaced, credentials lost, imports, sessions) with their provider"`

---

### Task 12: The rest of the routes

Every route still answering as `api.unnamed` gets its event. Find them: `grep -rL "event:" $(grep -rl "forStudent(request" src/app/api)`.

| Route | `event` (add each to `EventData` as `Record<string, never>`, none are milestones) |
|---|---|
| `GET /api/state` | `state.read` |
| `POST /api/heartbeat` | `heartbeat.beat` (already in the registry) |
| `GET POST /api/feedback` | `feedback.read`, `feedback.record` (pick by method: pass the event per exported function) |
| `GET /api/metrics`, `/api/usage`, `/api/study-log`, `/api/study-time` | `metrics.read`, `usage.read`, `study-log.read`, `study-time.read` |
| `POST /api/study-timer` | `study-timer.record` |
| `GET /api/llm/status`, `POST /api/llm/models` | `llm.status`, `llm.models` |

Add reason codes at their refusals as in Task 9.

- [ ] **Step 1:** Convert each. Run `npx tsc --noEmit`.
- [ ] **Step 2:** Confirm none is left: the grep above prints nothing. Run `npx eslint` on the changed files and `npm test`.
- [ ] **Step 3:** Commit: `git commit -am "Logs: every route names its event"`

---

### Task 13: Docs and the merge gate

**Files:** `CLAUDE.md`, `docs/TO-DISCUSS.md`, `docs/BACKEND-ROADMAP.md`.

- [ ] **Step 1: CLAUDE.md.** In "Errors and logs (owner, 2026-11-29)", add after the levels paragraph:

```markdown
  Since 2026-11-30 a line worth keeping is also a row in `app_logs` (spec
  `docs/superpowers/specs/2026-11-30-admin-logs-design.md`): every `warn` and `error`, and the
  milestones in `src/lib/logs/events.ts` (`MILESTONES`). `forStudent(request, { event, route }, …)`
  and `forAdmin` open the line, so a route names its event and pattern there and calls
  `log.milestone(event, data)` on success; jobs and one-off events use `logEvent`. `data` and `ids`
  are typed per event and hold ids, codes and counts only; error messages and stacks are kept whole
  (owner, 2026-11-30: the one exception to "never what the student wrote"). The browser reports
  crashes, failed saves and the milestones it saves itself through `POST /api/client-log`. Rows are
  read in the admin view's Logs tab (`/admin/logs`) and kept forever.
```

and add a "What exists" bullet for the Logs tab (one sentence, the paths).

- [ ] **Step 2: TO-DISCUSS.** Add a dated section "Admin logs (2026-11-30)" with the three items from the spec's "For `docs/TO-DISCUSS.md` when built" section, copied as written.

- [ ] **Step 3: BACKEND-ROADMAP.** Record the new persistence (CLAUDE.md invariant: "Don't add a persistence layer without recording why"): `app_logs`, why (debugging from one place; stdout logs can't be queried from the app), and that it is server-only and kept forever.

- [ ] **Step 4: The merge gate.**

Run each and read the output:

```bash
npm test
npm run locked -- npm run test:db
npm run locked -- npm run test:e2e
npm run locked -- npm run check:isolation
npm run locked -- npm run check:evidence
npm run locked -- npm run check:routes
npm run locked -- npm run check:connector
npx tsc --noEmit && npx eslint .
```

Expected: all pass. A failure: fix it in the task it belongs to, commit, rerun that command.

- [ ] **Step 5: Commit.**

```bash
git add CLAUDE.md docs/TO-DISCUSS.md docs/BACKEND-ROADMAP.md
git commit -m "Docs: the app's log (stored rows, events, the Logs tab), its open questions and why the table exists"
```
