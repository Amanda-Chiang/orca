# Chat recap for the connector: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status (2026-12-13): planned, not started.** Revised after a review against the schema and code. Branch `chat-recap`, worktree `../orca-chat-recap`.

**Goal:** A student can ask their Claude (or ChatGPT) to recap the study session in this chat. The recap covers the weak spots found or added, how each objective's mastery moved, and what the chat added or changed in Orca, and it covers only this chat. Every chat says which course it's for, or that Orca is off for it, so nothing is guessed.

**Architecture:**
- **Chats.** A new `connector_chats` table holds one row per chat, with its course or an "Orca off" time. Orca mints the id and hands it out in `course_state`, and the model passes it as `chatId` on every call.
- **Picking the course.** Claude proposes the course in one line, and the student confirms it, picks another, or says "not this chat". `set_chat_course` stores the answer.
- **What Orca refuses:**
  - a save without a chat id, once (`chatId: "none"` then goes through, untagged);
  - a save for a course before the chat has one;
  - a save for a course other than the chat's;
  - anything in a chat the student turned off.

  ChatGPT's own conversation id (`params._meta["openai/session"]`) maps to a chat without asking.
- **Tagging rows.** The route gives the tools a service-role Supabase client that sends an `x-orca-chat` header. A trigger on the ten tables the connector inserts into copies the header into `chat_id` on insert and keeps it unchanged on update. A second trigger records updates and deletes on the tables the connector edits in `connector_changes`. No tool needs its own tagging code, and app writes are never tagged.
- **The recap.** `chat_recap` reads the chat's rows, replays mastery before the chat and now the way the stored snapshots do (`rebuild` over the course's log and view), and labels the changes. An MCP prompt, `study-session-recap`, asks for it.

**Tech Stack:** Supabase Postgres 17 (migrations, triggers, pgTAP), PostgREST's `request.headers` setting, Next.js 16 route handler, the pure MCP protocol module, `node:test`, Playwright, `scripts/check-connector.ts`.

## Global Constraints

- The decisions are the owner's, made in chat on 2026-12-12 and 2026-12-13:
  - The argument is `chatId`. `session_id` on evidence keeps `connector:<student's day>`, because the mastery rules' `sameSessionAsMiss` reads it. No `RULES_VERSION` change.
  - `connector_chats` columns: `id`, `owner_id`, `connector_token_id`, `client`, `external_id`, `course_id`, `off_at`, `first_call_at`, `last_call_at`. There is no `day` and no `kind`.
  - Children reference a chat with the owner in the key: `(chat_id, owner_id) references public.connector_chats (id, owner_id)`. Null is allowed (`MATCH SIMPLE`) and the indexes are partial.
  - Each `chatId: "none"` writes a `connector.chat-none` log line.
  - Timestamps are UTC `timestamptz`.
  - Orca's id is always its own UUID. ChatGPT's id lives only in `external_id` and is never logged.
  - **The chat's course:**
    - Claude proposes, then the student confirms.
    - A save for another course is refused until the student agrees to switch.
    - `set_chat_course { courseId }` takes a course id, or `"none"` for "don't use Orca in this chat", which sets `off_at`.
    - Setting a course again turns Orca back on.
- The AI never reaches the database: every call goes through `POST /api/mcp/<token>` and server code scoped to the token's owner.
- Migrations are numbered after `20261213090000`: this plan uses `20261214090000` and `20261214090100`. After each, run `npm run locked -- npm run test:db`, then `npm run locked -- npm run db:types`.
- No new dependency.
- Logs carry ids and codes only, never the student's words, tokens or the external id (CLAUDE.md "Errors and logs"). Every new event name is registered in `EventData` (`src/lib/logs/events.ts`).
- No silent placeholders. A recap for a call with no chat is an error that says why, never an empty recap.
- Pure modules (`src/lib/connector/`, `src/lib/mastery/`) use relative `.ts` imports and `import type`.
- Unit test command (it resolves `@/`): `TZ=UTC node --experimental-strip-types --import ./tests/support/register.mjs --test <files>` (as `package.json` `test` does).
- Commit as the machine's git user. Fix-mode checks per commit: `npx next typegen` once in a fresh worktree, then `npx tsc --noEmit`, `npx eslint <changed files>`, and the task's tests. Run the merge gate once, at the end (Task 8).
- Node: `export PATH=$HOME/.nvm/versions/node/v24.20.0/bin:$PATH`.

## Owner additions (2026-12-13): debugging metadata and logs

- **Debugging metadata on the audit log.** `connector_changes` also records which tool call made the change: `tool text` (at most 64 characters) and `request_id text` (at most 100), read from the `x-orca-tool` and `x-request-id` request headers by `private.request_header(name text)` (service role only, null otherwise; same trust check as `private.request_chat()`). The route sends them on the chat's client: `adminClient({ chatId, tool, requestId })`, where `tool` is a known tool name (from `CONNECTOR_TOOLS`, else omitted) and `requestId` is the request's `x-request-id` or a fresh UUID made by the route, also set on the `connector.call` log line as `requestId` so a change row and its log line can be joined.
- **Log lines for chats** (registered in `EventData`, ids and codes only): `connector.chat` at `info` when a chat is started, mapped from an external id, or has its course set or turned off (`data: { how: "started" | "external" | "course" | "off", client }`, `ids: { chatId, linkId, courseId? }`); `connector.recap` at `info` when `chat_recap` answers (`data: { courses, moves, changes, more, ms }`, `ids: { chatId }`). The `connector.call` line carries `chatId`, `chatHow` and `requestId`.
- **Backend tests for every new tool call:** `set_chat_course` and `chat_recap` each get unit tests in `tests/connector/mcp.test.ts` (validation and refusals with a fake store and fake tools), a route test in `tests/server/mcp-route.test.ts` (the log line, no student text), and steps in `check:connector` against the real database (Task 7).

## Amendments after rebasing onto main (2026-12-13)

Main gained `send_feedback` (#137), weak-spot flags with unflag evidence and rules v6 (#140, #144), and the removal of per-user quotas (#145). Where these amendments differ from the tasks below, the amendments win.

1. **Main's CI** was fixed in its own PR (#146): `atomic_slide_flags` renumbered to `20261213110000`, the stale feedback rate-limit assertion dropped. It is cherry-picked here so the tests run. Rebase again once it merges.
2. **[Task 5, chat.ts]** `send_feedback` stays out of `WRITE_TOOLS`: feedback is account-wide, and `app_feedback` has no `chat_id`. `chatGate` lets `send_feedback` and `chat_recap` through on a chat that's off, so a student can always send feedback and see a recap. Add a test.
3. **[Task 5]** The tools factory keeps main's fourth argument: `connectorTools(chatId ? adminClient({ chatId, tool, requestId }) : db, studentId, undefined, linkId)`.
4. **[Task 5, Task 6]** Add `"chatId"` to `ID_KEYS` in `src/lib/logs/events.ts`, as main did for `feedbackId`. `courseId` goes on the top-level `logEvent` field, not in `ids`.
5. **[Task 5, Task 6]** The route tests go in the existing `tests/server/connector-route.test.ts`, which already tests the MCP route. There is no new `mcp-route.test.ts`. Rate limits for `connector` and `feedback` are null, so tests stub no `hit_rate_limit`.
6. **[Task 6]** The replay needs no rules-v6 code, because `rebuild` and `stateAt` already fold `unflag` and `mark`. Add one `masteryMove` case: a flag made in the chat, then an unflag in the app, gives `after` = unseen. A weak spot flagged in the chat and since unflagged must not show as still flagged. The recap's "added weak spots" are objectives with `added_by = 'connector'`.
7. **[Task 7]** `chatgptStyleClient` no longer has a ping loop, so the `openai/session` steps can go anywhere. `e2e/connector.spec.ts`'s exact tool list gains `set_chat_course` right after `send_feedback`, and `chat_recap` where `TOOL_DEFS` puts it.
8. **[Task 8 step 5]** The dev project also needs `20261213100000_unflag`, `20261213110000_atomic_slide_flags`, `20261213120000` and `20261213130000`.
9. **[Task 8 step 2, Assumption 2]** Also cover `add_weak_spots` and `flag_check` top-ups: questions written later by jobs aren't tagged with the chat.
10. **[PR #147 review, 2026-12-13]** The migration only changes the catalog: no `chat_id` indexes (the recap's reads name the student and course, which every one of the ten tables already indexes) and no `(owner_id, last_call_at)` index (no query used it); the ten foreign keys are added `not valid` and checked by `20261214090200_validate_chat_fkeys`, which doesn't block reads or writes. `connector.recap` is written by the route from a `recap` observation (with the request and link ids, no `ms`) and is a milestone. A chat-gate refusal and `connector.tool-fail` name the chat; a stale or junk `chatId` on a read logs `chatHow: "unknown"`; a failed `last_call_at` update is logged (`connector.chat-touch`) and the call goes on; the recap leaves deleted courses out.

## Assumptions to confirm with the owner (written to `docs/TO-DISCUSS.md` in Task 8)

1. **"Before" in the recap** is the state replayed from the course's log before the chat's first call, and "after" is now. App answers given during the chat count toward "after". The recap says "since this chat started".
2. **Some rows written for a chat aren't the chat's:** questions written by a top-up that a chat's flag started, files sent through `add_material`'s upload link, and topics the upload job extracts. These run in jobs without the header. The recap shows top-ups in flight as `writing`, as `course_state` does.
3. **`connector_changes` keeps old and new values only for short fields** (`name`, `title`, `date`, `review`, `merged_into`, `cramming`, `topic_id`). For notes, scopes and settings it records which columns changed, not their text.
4. **Chats are kept forever**, as every student row; only account deletion removes them.
5. **Clients we couldn't verify:**
   - the `study-session-recap` prompt may not show in every client; Claude.ai's support for prompts from remote connectors wasn't verified;
   - the `openai/session` key wasn't checked against ChatGPT itself;
   - `client` comes from the request's User-Agent, not from `clientInfo`, because the protocol has no session to carry `clientInfo` from `initialize`.
6. **Account-wide saves don't need a chat course:** `set_preferences`, `set_course` creating a course, and `study_timer` stop or discard. A chat can set up a new course, then set it as the chat's course.
7. **`chatId: "none"` skips the course rule.** It goes through untagged, so a model that ignores the instructions can still save without a course check. `connector.chat-none` counts how often.

## File structure

- Create `supabase/migrations/20261214090000_connector_chats.sql`:
  - the table, including `course_id` and `off_at`;
  - `private.request_chat()` and `private.stamp_chat()` (stamps on insert, keeps the stamp on update);
  - `chat_id` on ten tables, with foreign keys, indexes and triggers;
  - `unique (id, owner_id)` on `connector_tokens`.
- Create `supabase/migrations/20261214090100_connector_changes.sql`: the table (with `course_id`) and `private.log_chat_change()` on `courses`, `topics`, `objectives`, `exams` and `profiles`.
- Create `supabase/tests/36_connector_chats.test.sql` and `supabase/tests/37_connector_changes.test.sql`.
- Modify `src/lib/supabase/rows.ts`: `chat_id: null` in `eventToRow`'s `empty`.
- Modify `src/lib/supabase/server.ts`: `adminClient({ chatId })`.
- Create `src/lib/connector/chat.ts` (pure): `ChatRow`, `ChatStore`, `resolveChat`, `chatGate`, `isWrite`, the refusal texts.
- Create `src/lib/server/connector/chats.ts`: `chatStore(db, ownerId, tokenId)`.
- Modify `src/lib/connector/mcp.ts`:
  - `chatId` on every tool;
  - `handleRpc`'s options;
  - `set_chat_course` and `chat_recap`;
  - `course_state`'s `chat` field;
  - the `chat` observation;
  - prompts;
  - `INSTRUCTIONS`;
  - version `0.9`.
- Modify `src/app/api/mcp/[token]/route.ts` and `src/lib/logs/events.ts` (`CONNECTOR_TOOLS`, `connector.chat-none`).
- Create `src/lib/connector/recap.ts` (pure) and `src/lib/server/connector/recap.ts`. Modify `src/lib/server/connector.ts` (`chatRecap`).
- Tests:
  - `tests/connector/chat.test.ts`, `tests/connector/recap.test.ts`, `tests/server/connector-chats.test.ts` and `tests/server/mcp-route.test.ts` (all new);
  - `tests/connector/mcp.test.ts` (chat cases, the tool-name list at about line 228, the version at about line 234);
  - `tests/supabase/rows.test.ts` (if it builds a full row);
  - `e2e/connector.spec.ts` (`call`, line 20) and `e2e/cram-immersive.spec.ts` (`tool`, line 145);
  - `scripts/check-connector.ts` (`tool`, line 47, and a new flow).
- Docs: `CLAUDE.md`, `docs/TO-DISCUSS.md`, `docs/BACKEND-ROADMAP.md`, and `docs/SETUP-HOSTED.md` §8 if it lists the tools or the version.

---

### Task 1: Chats table and `chat_id` stamping

**Files:**
- Create: `supabase/migrations/20261214090000_connector_chats.sql`
- Create: `supabase/tests/36_connector_chats.test.sql`
- Modify: `src/lib/supabase/rows.ts`, `src/lib/supabase/database.types.ts` (regenerated)

**Interfaces:**
- Produces:
  - table `public.connector_chats`;
  - a `chat_id uuid` column on `evidence_events`, `questions`, `materials`, `topics`, `objectives`, `exams`, `study_sessions`, `problem_attempts`, `study_timers`, `courses`. The database sets it; app code never writes a real value.
  - `private.request_chat() returns uuid`.

- [ ] **Step 1: Write the failing pgTAP test** `supabase/tests/36_connector_chats.test.sql`:

```sql
-- Chats from the connector (2026-12-12): rows the server inserts during a chat carry its id, and keep it;
-- nothing else is tagged. A chat has a course or is off, never both.
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

\set A aaaaaaaa-0000-4000-8000-000000000331
\set B bbbbbbbb-0000-4000-8000-000000000331
\set course c0000000-0000-4000-8000-000000000331
\set chatA e0000000-0000-4000-8000-000000000331
\set chatB e0000000-0000-4000-8000-000000000332
\set x1 f0000000-0000-4000-8000-000000000331
\set x2 f0000000-0000-4000-8000-000000000332
\set x3 f0000000-0000-4000-8000-000000000333
\set x4 f0000000-0000-4000-8000-000000000334
\set x5 f0000000-0000-4000-8000-000000000335

insert into auth.users (id, email) values (:'A', 'a33@example.com'), (:'B', 'b33@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'arch', 'Computer Architecture', 'ARCH', 'ald', 0, 0, null);
insert into public.connector_chats (id, owner_id, client, course_id) values (:'chatA', :'A', 'claude', :'course'), (:'chatB', :'B', null, null);

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chatA')::text, true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x1', :'A', :'course', 'Midterm', '2026-12-20');
select is((select chat_id from public.exams where id = :'x1'), :'chatA'::uuid, 'a server insert during a chat carries its id');

insert into public.exams (id, owner_id, course_id, title, date, chat_id) values (:'x2', :'A', :'course', 'Quiz', '2026-12-21', null);
select is((select chat_id from public.exams where id = :'x2'), :'chatA'::uuid, 'the row''s own chat_id is replaced by the header''s');

select set_config('request.headers', json_build_object('x-orca-chat', :'chatB')::text, true);
select throws_ok(format($$insert into public.exams (id, owner_id, course_id, title, date) values (%L, %L, %L, 'X', '2026-12-22')$$, :'x3', :'A', :'course'),
  '23503', null, 'a row can''t carry another student''s chat');

select set_config('request.headers', '{}', true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x3', :'A', :'course', 'Final', '2026-12-23');
select is((select chat_id from public.exams where id = :'x3'), null, 'no header, no chat');
select set_config('request.headers', '{"x-orca-chat":"not-a-uuid"}', true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x4', :'A', :'course', 'Lab', '2026-12-24');
select is((select chat_id from public.exams where id = :'x4'), null, 'a header that isn''t a UUID is ignored');

-- The stamp can't be changed later (save_structure copies any column an item names).
update public.exams set chat_id = :'chatA' where id = :'x3';
select is((select chat_id from public.exams where id = :'x3'), null, 'an update can''t set chat_id');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chatA')::text, true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x5', :'A', :'course', 'Mine', '2026-12-25');
select is((select chat_id from public.exams where id = :'x5'), null, 'a student session''s header is ignored');
select throws_ok('select count(*) from public.connector_chats', '42501', null, 'a student can''t read chats');
select throws_ok(format($$insert into public.connector_chats (owner_id) values (%L)$$, :'A'), '42501', null, 'a student can''t make a chat');
reset role;

select throws_ok(format($$insert into public.connector_chats (owner_id, client, external_id) values (%L, 'chatgpt', 'conv-1'), (%L, 'chatgpt', 'conv-1')$$, :'A', :'A'),
  '23505', null, 'one chat per ChatGPT conversation');
select lives_ok(format($$insert into public.connector_chats (owner_id, client, external_id) values (%L, 'chatgpt', 'conv-1'), (%L, 'chatgpt', 'conv-1')$$, :'A', :'B'),
  'two students can have the same external id');
select lives_ok(format($$insert into public.connector_chats (owner_id, client) values (%L, 'claude'), (%L, 'claude')$$, :'A', :'A'),
  'chats without an external id don''t clash');
select throws_ok(format($$insert into public.connector_chats (owner_id, course_id) values (%L, %L)$$, :'B', :'course'),
  '23503', null, 'a chat can''t be set to another student''s course');
select throws_ok(format($$insert into public.connector_chats (owner_id, course_id, off_at) values (%L, %L, now())$$, :'A', :'course'),
  '23514', null, 'a chat has a course or is off, not both');

-- Deleting an account takes its chats and its tagged rows with it.
select lives_ok(format($$delete from auth.users where id = %L$$, :'A'), 'an account with chats and tagged rows can be deleted');

select * from finish();
rollback;
```

- [ ] **Step 2: Run it and see it fail.** Run `npm run locked -- npm run test:db`. Expected: FAIL in `36_connector_chats`.

- [ ] **Step 3: Write the migration** `supabase/migrations/20261214090000_connector_chats.sql`:

```sql
-- Chats from the connector (owner, 2026-12-12): one row per chat. Orca mints the id and hands it out in
-- course_state; the model passes it as chatId on every call; ChatGPT's own conversation id maps to one in
-- external_id. The student says which course the chat is for (course_id), or that Orca is off for it
-- (off_at). The route sends the id as the x-orca-chat header on the service-role client, and a trigger
-- copies it into chat_id on every row the server inserts during that call, for the chat's recap. App
-- writes carry no header (and a student's session is ignored), so their chat_id is null.

alter table public.connector_tokens add constraint connector_tokens_id_owner unique (id, owner_id);

create table public.connector_chats (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users on delete cascade,
  connector_token_id uuid,
  client text check (client in ('claude', 'chatgpt')),
  external_id text check (char_length(external_id) between 1 and 200),
  course_id uuid,
  off_at timestamptz,
  first_call_at timestamptz not null default now(),
  last_call_at timestamptz not null default now(),
  unique (id, owner_id),
  -- Nulls are distinct: chats without an external id never clash.
  unique (owner_id, client, external_id),
  check (course_id is null or off_at is null),
  foreign key (connector_token_id, owner_id) references public.connector_tokens (id, owner_id),
  foreign key (course_id, owner_id) references public.courses (id, owner_id) on delete set null (course_id)
);
create index on public.connector_chats (owner_id, last_call_at desc);
-- Server only, as app_logs: no policies and no grants to students.
alter table public.connector_chats enable row level security;
revoke all on public.connector_chats from anon, authenticated;

-- The chat of the current request: the x-orca-chat header, on the server's own (service-role) requests
-- only, and only when it is a UUID. Null otherwise.
create function private.request_chat() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare h text;
begin
  if coalesce(auth.role(), '') <> 'service_role' and current_setting('role', true) is distinct from 'service_role' then return null; end if;
  h := lower(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-orca-chat');
  if h is null or h !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null; end if;
  return h::uuid;
end $$;
revoke all on function private.request_chat() from public, anon, authenticated;

-- Only the header decides, once: on insert the row's own chat_id is replaced; on update it can't change.
create function private.stamp_chat() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then new.chat_id := private.request_chat();
  else new.chat_id := old.chat_id;
  end if;
  return new;
end $$;
revoke all on function private.stamp_chat() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['evidence_events', 'questions', 'materials', 'topics', 'objectives', 'exams',
                           'study_sessions', 'problem_attempts', 'study_timers', 'courses'] loop
    execute format('alter table public.%I add column chat_id uuid', t);
    -- MATCH SIMPLE (the default): a null chat_id is never checked; a set one must be this owner's chat.
    -- No ON DELETE action: chats go only with the account, and its rows cascade in the same statement.
    execute format('alter table public.%I add constraint %I foreign key (chat_id, owner_id) references public.connector_chats (id, owner_id)', t, t || '_chat_fkey');
    execute format('create index %I on public.%I (owner_id, chat_id) where chat_id is not null', t || '_chat_idx', t);
    execute format('create trigger stamp_chat before insert or update on public.%I for each row execute function private.stamp_chat()', t);
  end loop;
end $$;
```

- [ ] **Step 4: Run the tests.** Run `npm run locked -- npm run test:db`. Expected: PASS, every file.
  - If the account deletion step fails with 23503, the cascade order hit the chat foreign key before the rows. Make the ten child foreign keys `deferrable initially deferred` (the repo already does this for `topics.merged_into`) and rerun.

- [ ] **Step 5: Regenerate the types and fix `eventToRow`.** Run `npm run locked -- npm run db:types`. In `src/lib/supabase/rows.ts`'s `eventToRow`, add `chat_id: null` to `empty`, with the comment `// Set by the database from the request's chat (stamp_chat); never by app code.`. Run `npx next typegen && npx tsc --noEmit`, fix any other full-`Row` literal the same way, then run the unit tests in `tests/supabase/rows.test.ts`.

- [ ] **Step 6: Commit.**

```bash
git add supabase/migrations/20261214090000_connector_chats.sql supabase/tests/36_connector_chats.test.sql src/lib/supabase/database.types.ts src/lib/supabase/rows.ts
git commit -m "Connector chats: a chats table with a course or off, and chat_id stamped once from the server's x-orca-chat header"
```

---

### Task 2: What a chat changed (`connector_changes`)

**Files:**
- Create: `supabase/migrations/20261214090100_connector_changes.sql`
- Create: `supabase/tests/37_connector_changes.test.sql`
- Modify: `src/lib/supabase/database.types.ts` (regenerated)

**Interfaces:**
- Consumes: `private.request_chat()` (Task 1).
- Produces: `public.connector_changes (id bigint, owner_id uuid, chat_id uuid, course_id uuid null, at timestamptz, table_name text, row_id uuid, op 'update'|'delete', columns text[], before jsonb, after jsonb)`.

- [ ] **Step 1: Write the failing pgTAP test** `supabase/tests/37_connector_changes.test.sql`:

```sql
-- What a chat changed (2026-12-12): updates and deletes the server makes during a chat, and nothing else.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

\set A aaaaaaaa-0000-4000-8000-000000000341
\set course c0000000-0000-4000-8000-000000000341
\set chat e0000000-0000-4000-8000-000000000341
\set exam f0000000-0000-4000-8000-000000000341

insert into auth.users (id, email) values (:'A', 'a34@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'arch', 'Computer Architecture', 'ARCH', 'ald', 0, 0, null);
insert into public.exams (id, owner_id, course_id, title, date) values (:'exam', :'A', :'course', 'Midterm', '2026-12-20');
insert into public.connector_chats (id, owner_id, course_id) values (:'chat', :'A', :'course');

update public.exams set title = 'Midterm 1' where id = :'exam';
select is((select count(*)::int from public.connector_changes), 0, 'an edit outside a chat records nothing');

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chat')::text, true);

update public.exams set title = 'Midterm 2', date = '2026-12-21' where id = :'exam';
select is((select columns from public.connector_changes where row_id = :'exam' and op = 'update'), array['date', 'title'], 'the changed columns, sorted');
select is((select before ->> 'title' from public.connector_changes where row_id = :'exam' and op = 'update'), 'Midterm 1', 'the old title');
select is((select after ->> 'title' from public.connector_changes where row_id = :'exam' and op = 'update'), 'Midterm 2', 'the new title');
select is((select course_id from public.connector_changes where row_id = :'exam' and op = 'update'), :'course'::uuid, 'the change is filed under its course');

update public.exams set title = 'Midterm 2' where id = :'exam';
select is((select count(*)::int from public.connector_changes where op = 'update'), 1, 'an update that changes nothing records nothing');

update public.courses set orca_notes = 'my private note' where id = :'course';
select is((select before::text || after::text from public.connector_changes where table_name = 'courses'), '{}{}', 'notes are recorded as changed, without their text');

delete from public.exams where id = :'exam';
select is((select before ->> 'title' from public.connector_changes where op = 'delete'), 'Midterm 2', 'a removal keeps what was removed');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select throws_ok('select count(*) from public.connector_changes', '42501', null, 'a student can''t read changes');
reset role;

select * from finish();
rollback;
```

- [ ] **Step 2: Run it and see it fail.** Run `npm run locked -- npm run test:db`.

- [ ] **Step 3: Write the migration** `supabase/migrations/20261214090100_connector_changes.sql`:

```sql
-- What a chat changed (owner, 2026-12-12): every update or delete the server makes during a chat on the
-- tables the connector edits (courses, topics, objectives, exams, profiles), for the chat's recap. Short
-- fields keep their old and new values; for the rest (notes, scopes, settings) the column name is enough,
-- and the student's text isn't copied. A connector-only subset of the planned audit log (plan 2026-10-27).

create table public.connector_changes (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users on delete cascade,
  chat_id uuid not null,
  course_id uuid,
  at timestamptz not null default now(),
  table_name text not null,
  row_id uuid not null,
  op text not null check (op in ('update', 'delete')),
  columns text[] not null,
  before jsonb not null default '{}',
  after jsonb not null default '{}',
  foreign key (chat_id, owner_id) references public.connector_chats (id, owner_id) on delete cascade
);
create index on public.connector_changes (owner_id, chat_id, at);
alter table public.connector_changes enable row level security;
revoke all on public.connector_changes from anon, authenticated;

create function private.log_chat_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  chat uuid := private.request_chat();
  o jsonb := to_jsonb(old);
  n jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  kept text[] := array['name', 'title', 'date', 'review', 'merged_into', 'cramming', 'topic_id'];
  noise text[] := array['created_at', 'structure_revision', 'upload_sequence', 'last_active_at', 'chat_id'];
  changed text[];
begin
  if chat is null then return null; end if;
  if tg_op = 'UPDATE' then
    select coalesce(array_agg(k order by k), '{}') into changed
      from jsonb_object_keys(o) k where not (k = any(noise)) and o -> k is distinct from n -> k;
    if cardinality(changed) = 0 then return null; end if;
  else
    changed := '{}';
  end if;
  insert into public.connector_changes (owner_id, chat_id, course_id, table_name, row_id, op, columns, before, after)
  values (
    (o ->> 'owner_id')::uuid, chat,
    case tg_table_name when 'courses' then (o ->> 'id')::uuid when 'profiles' then null else (o ->> 'course_id')::uuid end,
    tg_table_name, coalesce(o ->> 'id', o ->> 'owner_id')::uuid, lower(tg_op), changed,
    (select coalesce(jsonb_object_agg(k, o -> k), '{}') from unnest(kept) k where o ? k and (tg_op = 'DELETE' or k = any(changed))),
    (select coalesce(jsonb_object_agg(k, n -> k), '{}') from unnest(kept) k where n ? k and k = any(changed)));
  return null;
end $$;
revoke all on function private.log_chat_change() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['courses', 'topics', 'objectives', 'exams', 'profiles'] loop
    execute format('create trigger log_chat_change after update or delete on public.%I for each row execute function private.log_chat_change()', t);
  end loop;
end $$;
```

- [ ] **Step 3b: Debugging metadata (owner addition, 2026-12-13).** In the same migration:
  - add `tool text check (char_length(tool) <= 64)` and `request_id text check (char_length(request_id) <= 100)` to `connector_changes`;
  - add `private.request_header(name text) returns text` (stable, security definer, `search_path = ''`, execute revoked from public, anon and authenticated): null unless the request is the service role (the same check as `private.request_chat()`), else `nullif(current_setting('request.headers', true), '')::jsonb ->> lower(name)`;
  - `private.log_chat_change()` fills `tool` with `left(private.request_header('x-orca-tool'), 64)` and `request_id` with `left(private.request_header('x-request-id'), 100)`;
  - extend the pgTAP test: with `request.headers` carrying `x-orca-tool: set_exam` and `x-request-id: req-1` alongside the chat, the exam update's change row has `tool = 'set_exam'` and `request_id = 'req-1'` (raise `plan(9)` to `plan(11)`, one assertion each).

- [ ] **Step 4: Run the tests and regenerate.** Run `npm run locked -- npm run test:db`, expecting PASS. Then `npm run locked -- npm run db:types && npx tsc --noEmit`.

- [ ] **Step 5: Commit.**

```bash
git add supabase/migrations/20261214090100_connector_changes.sql supabase/tests/37_connector_changes.test.sql src/lib/supabase/database.types.ts
git commit -m "connector_changes: updates and deletes the server makes during a chat, by course, short values kept, notes named only"
```

---

### Task 3: The chat store and the header client

**Files:**
- Modify: `src/lib/supabase/server.ts`
- Create: `src/lib/connector/chat.ts` (types only in this task)
- Create: `src/lib/server/connector/chats.ts`
- Test: `tests/server/connector-chats.test.ts`

**Interfaces:**
- Produces in `src/lib/connector/chat.ts`:

  ```ts
  export type ChatClient = "claude" | "chatgpt";
  /** A chat as the protocol needs it: its course, or off (the student said not to use Orca here). */
  export interface ChatRow { id: string; courseId: string | null; off: boolean }
  export interface ChatStore {
    /** A new chat for this student and link. */
    start(client: ChatClient | null): Promise<ChatRow>;
    /** The chat when it's this student's, else null; moves last_call_at on (at most once a minute). */
    find(chatId: string): Promise<ChatRow | null>;
    /** The chat for a client's own conversation id, made the first time it's seen. */
    forExternal(client: ChatClient, externalId: string): Promise<ChatRow>;
    /** Set the chat's course (and turn Orca back on), or turn Orca off for it (null). */
    setCourse(chatId: string, courseId: string | null): Promise<ChatRow | { error: string }>;
  }
  ```

- Produces:
  - `adminClient(options?: { chatId?: string }): OrcaSupabase`;
  - `chatStore(db: OrcaSupabase, ownerId: string, tokenId: string): ChatStore`.

- [ ] **Step 1: Write the failing test** `tests/server/connector-chats.test.ts`. It uses a stubbed `fetch`, like `tests/server/connector-route.test.ts`; anything unexpected fails the test:

```ts
import test from "node:test";
import assert from "node:assert/strict";

const URL_ = "http://supabase.test";
const env = { NEXT_PUBLIC_SUPABASE_URL: URL_, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" };

test("adminClient names the chat in x-orca-chat only when given one", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, env);
  const seen: Array<string | null> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get("x-orca-chat"));
    return Response.json([]);
  }) as typeof fetch;
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    await adminClient({ chatId: "e0000000-0000-4000-8000-000000000001" }).from("exams").select("id");
    await adminClient().from("exams").select("id");
  } finally {
    globalThis.fetch = fetchWas;
    process.env = saved;
  }
  assert.deepEqual(seen, ["e0000000-0000-4000-8000-000000000001", null]);
});

test("setCourse refuses a course that isn't one of the student's live courses", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  Object.assign(process.env, env);
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    if (url.includes("/rest/v1/courses")) return Response.json(null, { status: 200 }); // maybeSingle: no row
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  try {
    const { adminClient } = await import("../../src/lib/supabase/server.ts");
    const { chatStore } = await import("../../src/lib/server/connector/chats.ts");
    const out = await chatStore(adminClient(), "10000000-0000-4000-8000-000000000001", "20000000-0000-4000-8000-000000000001")
      .setCourse("e0000000-0000-4000-8000-000000000001", "c0000000-0000-4000-8000-000000000001");
    assert.deepEqual(out, { error: "No such course." });
    assert.ok(!calls.some((c) => c.includes("connector_chats")), "nothing written when the course isn't the student's");
  } finally {
    globalThis.fetch = fetchWas;
    process.env = saved;
  }
});
```

  Check how supabase-js answers `maybeSingle()` with no row from a stub (an empty array `[]` with status 200 may be what it expects). Adjust the stub, not the assertion.

- [ ] **Step 2: Run it and see it fail.** Run `TZ=UTC node --experimental-strip-types --import ./tests/support/register.mjs --test tests/server/connector-chats.test.ts`.

- [ ] **Step 3: Implement.**

`src/lib/supabase/server.ts`:

```ts
/** The service-role client. With `chatId`, every request names the connector chat it's made for
 * (`x-orca-chat`): the database stamps it on inserted rows and files changes under it (migrations 20261214…). */
export function adminClient(options: { chatId?: string } = {}): OrcaSupabase {
  const { url, secretKey } = serverSupabaseEnv();
  return createClient<Database>(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(options.chatId ? { global: { headers: { "x-orca-chat": options.chatId } } } : {}),
  });
}
```

**Owner addition (2026-12-13):** `adminClient` takes `{ chatId?: string; tool?: string; requestId?: string }` and sends `x-orca-chat`, `x-orca-tool` and `x-request-id` for whichever are given (no headers at all when none are). Extend the first test: `adminClient({ chatId, tool: "set_exam", requestId: "req-1" })` sends all three; `adminClient()` sends none.

`src/lib/connector/chat.ts`: the declarations from Interfaces.

`src/lib/server/connector/chats.ts`:

```ts
import type { ChatClient, ChatRow, ChatStore } from "@/lib/connector/chat";
import type { OrcaSupabase } from "@/lib/supabase/server";

const TOUCH_MS = 60_000;
const COLUMNS = "id, course_id, off_at, last_call_at";
type Row = { id: string; course_id: string | null; off_at: string | null; last_call_at: string };
const toChat = (r: Row): ChatRow => ({ id: r.id, courseId: r.course_id, off: r.off_at !== null });

/** The student's connector chats. A plain service-role client: these writes are never a chat's own rows. */
export function chatStore(db: OrcaSupabase, ownerId: string, tokenId: string): ChatStore {
  const chats = () => db.from("connector_chats");
  async function touch(r: Row): Promise<ChatRow> {
    if (Date.now() - Date.parse(r.last_call_at) > TOUCH_MS) {
      const { error } = await chats().update({ last_call_at: new Date().toISOString() }).eq("owner_id", ownerId).eq("id", r.id);
      if (error) throw new Error(`Couldn't mark the chat's last call: ${error.message}`);
    }
    return toChat(r);
  }
  async function insert(fields: { client: ChatClient | null; external_id?: string }) {
    return chats().insert({ owner_id: ownerId, connector_token_id: tokenId, ...fields }).select(COLUMNS).single();
  }
  async function byExternal(client: ChatClient, externalId: string): Promise<Row | null> {
    const { data, error } = await chats().select(COLUMNS).eq("owner_id", ownerId).eq("client", client).eq("external_id", externalId).maybeSingle();
    if (error) throw new Error(`Couldn't read the chat: ${error.message}`);
    return data;
  }
  return {
    async start(client) {
      const { data, error } = await insert({ client });
      if (error) throw new Error(`Couldn't start a chat: ${error.message}`);
      return toChat(data);
    },
    async find(chatId) {
      const { data, error } = await chats().select(COLUMNS).eq("owner_id", ownerId).eq("id", chatId).maybeSingle();
      if (error) throw new Error(`Couldn't read the chat: ${error.message}`);
      return data ? touch(data) : null;
    },
    async forExternal(client, externalId) {
      const found = await byExternal(client, externalId);
      if (found) return touch(found);
      const { data, error } = await insert({ client, external_id: externalId });
      if (!error) return toChat(data);
      // Two calls of one conversation at once: the other made it.
      if (error.code === "23505") {
        const again = await byExternal(client, externalId);
        if (again) return toChat(again);
      }
      throw new Error(`Couldn't start a chat: ${error.message}`);
    },
    async setCourse(chatId, courseId) {
      if (courseId !== null) {
        const { data, error } = await db.from("courses").select("id").eq("owner_id", ownerId).eq("id", courseId).is("deleted_at", null).maybeSingle();
        if (error) throw new Error(`Couldn't read the course: ${error.message}`);
        if (!data) return { error: "No such course." };
      }
      const change = courseId === null ? { course_id: null, off_at: new Date().toISOString() } : { course_id: courseId, off_at: null };
      const { data, error } = await chats().update(change).eq("owner_id", ownerId).eq("id", chatId).select(COLUMNS).maybeSingle();
      if (error) throw new Error(`Couldn't set the chat's course: ${error.message}`);
      return data ? toChat(data) : { error: "No such chat." };
    },
  };
}
```

- [ ] **Step 4: Run the test and see it pass**, then `npx tsc --noEmit` and `npx eslint src/lib/supabase/server.ts src/lib/connector/chat.ts src/lib/server/connector/chats.ts tests/server/connector-chats.test.ts`.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/supabase/server.ts src/lib/connector/chat.ts src/lib/server/connector/chats.ts tests/server/connector-chats.test.ts
git commit -m "Chat store for the connector (course or off), and a service-role client that names the chat in x-orca-chat"
```

---

### Task 4: `chatId` and the chat's course in the protocol

**Files:**
- Modify: `src/lib/connector/chat.ts`, `src/lib/connector/mcp.ts`
- Test: `tests/connector/chat.test.ts` (new), `tests/connector/mcp.test.ts`

**Interfaces:**
- Consumes: `ChatRow`, `ChatStore`, `ChatClient` (Task 3).
- Produces in `src/lib/connector/chat.ts`:

  ```ts
  export const WRITE_TOOLS: ReadonlySet<string>;
  export const CHAT_ID_PROPERTY: { readonly type: "string"; readonly description: string };
  export type ChatHow = "given" | "external" | "started" | "none" | "absent";
  export type RefusalCode = "chat-id-missing" | "chat-id-unknown" | "chat-off" | "chat-course-unset" | "chat-course-other";
  export type ChatResolution = { chat: ChatRow; how: "given" | "external" | "started" } | { chat: null; how: "none" | "absent" } | { refuse: RefusalCode; message: string };
  export function isWrite(tool: string, args: Record<string, unknown>): boolean;
  export async function resolveChat(tool: string, args: Record<string, unknown>, meta: unknown, chats: ChatStore, client: ChatClient | null): Promise<ChatResolution>;
  /** Null when the call may go ahead in this chat; else the refusal. */
  export function chatGate(tool: string, args: Record<string, unknown>, chat: ChatRow): { refuse: RefusalCode; message: string } | null;
  ```

- Produces in `mcp.ts`:
  - `handleRpc(raw, tools: ConnectorTools | ((chatId: string | null) => ConnectorTools), session: string, observe?: Observe, options?: { chats: ChatStore; client: ChatClient | null })`. Without `options`, `chatId` is stripped and ignored, so existing callers behave as before.
  - `RpcObservation` gains `{ kind: "chat"; tool: unknown; how: ChatHow | RefusalCode; chatId: string | null }`.
  - The `set_chat_course` tool.
  - `course_state` results gain `chat: { id: string; courseId: string | null; off: boolean }` when the call has a chat.

- [ ] **Step 1: Write the failing tests** `tests/connector/chat.test.ts`:

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { chatGate, isWrite, resolveChat, type ChatRow, type ChatStore } from "../../src/lib/connector/chat.ts";

const MINE = "e0000000-0000-4000-8000-000000000001";
const OTHER = "e0000000-0000-4000-8000-000000000002";
const COURSE = "c0000000-0000-4000-8000-000000000001";
const COURSE2 = "c0000000-0000-4000-8000-000000000002";
const row = (over: Partial<ChatRow> = {}): ChatRow => ({ id: MINE, courseId: COURSE, off: false, ...over });

function fakeChats(mine: ChatRow = row()) {
  const calls: string[] = [];
  const external = new Map<string, ChatRow>();
  const store: ChatStore = {
    async start(client) { calls.push(`start:${client}`); return { id: "e0000000-0000-4000-8000-0000000000aa", courseId: null, off: false }; },
    async find(id) { calls.push(`find:${id}`); return id === MINE ? mine : null; },
    async forExternal(client, id) {
      calls.push(`external:${client}:${id}`);
      if (!external.has(id)) external.set(id, { id: "e0000000-0000-4000-8000-0000000000bb", courseId: null, off: false });
      return external.get(id)!;
    },
    async setCourse() { throw new Error("not used"); },
  };
  return { store, calls };
}

test("a valid chatId is used, in any letter case", async () => {
  const { store } = fakeChats();
  assert.deepEqual(await resolveChat("log_evidence", { chatId: MINE.toUpperCase() }, undefined, store, null), { chat: row(), how: "given" });
});

test("course_state with no chatId starts a chat; a write with none is refused; 'none' goes through", async () => {
  const { store, calls } = fakeChats();
  const started = await resolveChat("course_state", {}, undefined, store, "claude");
  assert.ok("how" in started && started.how === "started");
  assert.deepEqual(calls, ["start:claude"]);
  const refused = await resolveChat("log_evidence", {}, undefined, store, null);
  assert.ok("refuse" in refused && refused.refuse === "chat-id-missing");
  assert.match(refused.message, /course_state/);
  assert.deepEqual(await resolveChat("log_evidence", { chatId: "none" }, undefined, store, null), { chat: null, how: "none" });
});

test("another student's or a made-up chatId is refused on a write and ignored on a read", async () => {
  const { store } = fakeChats();
  const refused = await resolveChat("set_exam", { chatId: OTHER }, undefined, store, null);
  assert.ok("refuse" in refused && refused.refuse === "chat-id-unknown");
  const junk = await resolveChat("set_exam", { chatId: "abc" }, undefined, store, null);
  assert.ok("refuse" in junk && junk.refuse === "chat-id-unknown");
  assert.deepEqual(await resolveChat("calendar", { chatId: OTHER }, undefined, store, null), { chat: null, how: "absent" });
});

test("ChatGPT's conversation id maps to a chat; an explicit valid chatId wins; an over-long one is ignored", async () => {
  const { store } = fakeChats();
  const meta = { "openai/session": "conv-123" };
  const ext = await resolveChat("log_evidence", {}, meta, store, "chatgpt");
  assert.ok("how" in ext && ext.how === "external");
  assert.deepEqual(await resolveChat("log_evidence", { chatId: MINE }, meta, store, "chatgpt"), { chat: row(), how: "given" });
  const long = await resolveChat("log_evidence", {}, { "openai/session": "x".repeat(201) }, store, "chatgpt");
  assert.ok("refuse" in long);
});

test("the chat's course decides which saves go ahead", () => {
  assert.equal(chatGate("log_evidence", { courseId: COURSE }, row()), null);
  assert.equal(chatGate("log_evidence", { courseId: COURSE.toUpperCase() }, row()), null);
  assert.equal(chatGate("log_evidence", { courseId: COURSE2 }, row())?.refuse, "chat-course-other");
  assert.equal(chatGate("log_evidence", { courseId: COURSE }, row({ courseId: null }))?.refuse, "chat-course-unset");
  // Account-wide saves and reads don't need the chat's course.
  assert.equal(chatGate("set_preferences", { notes: "x" }, row({ courseId: null })), null);
  assert.equal(chatGate("set_course", { name: "New" }, row({ courseId: null })), null);
  assert.equal(chatGate("course_state", { courseId: COURSE2 }, row()), null);
  // Off: only the course list and set_chat_course.
  assert.equal(chatGate("log_evidence", { courseId: COURSE }, row({ courseId: null, off: true }))?.refuse, "chat-off");
  assert.equal(chatGate("course_state", { courseId: COURSE }, row({ courseId: null, off: true }))?.refuse, "chat-off");
  assert.equal(chatGate("course_state", {}, row({ courseId: null, off: true })), null);
  assert.equal(chatGate("set_chat_course", { courseId: COURSE }, row({ courseId: null, off: true })), null);
});

test("which calls count as writes", () => {
  assert.equal(isWrite("log_evidence", {}), true);
  assert.equal(isWrite("set_chat_course", {}), true);
  assert.equal(isWrite("course_state", {}), false);
  assert.equal(isWrite("study_timer", { action: "status" }), false);
  assert.equal(isWrite("study_timer", { action: "start" }), true);
  assert.equal(isWrite("chat_recap", {}), false);
});
```

  In `tests/connector/mcp.test.ts`, add cases that pass `{ chats, client: null }` (a fake store like the one above) to `handleRpc`:
  - `course_state` with no `chatId` answers with `chat.id`;
  - `log_evidence` without one is `isError` with the refusal, and the fake `logEvidence` was never called;
  - with `chatId: "none"` it reaches `logEvidence`;
  - the tools factory receives the chat's id;
  - `tools/list` shows `chatId` in every tool's `inputSchema.properties`;
  - `set_chat_course` with `"none"` calls `setCourse(chatId, null)` and returns `{ chatId, courseId: null, off: true }`;
  - a `chats.find` that throws gives `isError` with "Orca couldn't read this chat; try again." and a `tool-fail` observation with `outcome: "threw"` and `code: "chat-store"`, not an HTTP 500;
  - `observe` gets `{ kind: "chat", how: "none" }` for the `"none"` call.

  Use the file's `rpc(...)` helper and fake tools.

- [ ] **Step 2: Run them and see them fail.** Run `TZ=UTC node --experimental-strip-types --import ./tests/support/register.mjs --test tests/connector/chat.test.ts tests/connector/mcp.test.ts`.

- [ ] **Step 3: Complete `src/lib/connector/chat.ts`** (keep Task 3's declarations at the top):

```ts
/**
 * Which chat a connector call belongs to, and whether it may go ahead there (owner, 2026-12-12/13).
 * MCP sessions aren't chats (Claude.ai shares one across a user's chats; the 2026-07-28 spec drops them),
 * so Orca mints a chat id, hands it out in course_state and asks for it as chatId on every call. ChatGPT's
 * own conversation id (params._meta["openai/session"]) maps to a chat without asking. A write without one
 * is refused once; chatId "none" then goes through untagged. A chat has a course the student confirmed
 * (set_chat_course), or Orca is off for it. Pure.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXTERNAL_MAX = 200;
const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : v);

/** Calls that save something; every other tool only reads. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "set_exam", "set_course", "set_preferences", "check_answer", "record_answer", "flag_check", "add_weak_spots",
  "edit_topics", "edit_objectives", "study_timer", "add_questions", "add_material", "log_problem", "log_session",
  "log_evidence", "set_chat_course",
]);

export function isWrite(tool: string, args: Record<string, unknown>): boolean {
  if (tool === "study_timer") return args.action !== "status";
  return WRITE_TOOLS.has(tool);
}

export const CHAT_ID_PROPERTY = {
  type: "string",
  description: "This chat's id, as course_state returned it (chat.id). Pass it on every Orca call in this chat. \"none\" only after Orca refused a call for a missing chatId and course_state can't give you one.",
} as const;

const TEXT: Record<RefusalCode, string> = {
  "chat-id-missing":
    "Every Orca call that saves something needs this chat's chatId. Resend this call with the chatId course_state gave you in this chat (chat.id). " +
    "If this chat has none yet, call course_state first and use the one it returns. Send chatId \"none\" only if neither works.",
  "chat-id-unknown":
    "That chatId isn't one Orca gave in this account. Resend with the chatId course_state gave you in this chat, or call course_state for a new one. " +
    "Send chatId \"none\" only if neither works.",
  "chat-off":
    "The student turned Orca off for this chat. Don't call Orca again in this chat unless they ask; if they do, call set_chat_course with the course.",
  "chat-course-unset":
    "This chat has no course yet. Propose the course in one line (\"This looks like <course>. Track it in Orca?\"); on a yes call set_chat_course with it, " +
    "or with \"none\" if they don't want Orca in this chat. Then resend.",
  "chat-course-other":
    "This chat is set to another course. Ask the student whether this chat should switch to this course; on a yes call set_chat_course with it, then resend.",
};

function externalId(meta: unknown): string | null {
  if (!meta || typeof meta !== "object") return null;
  const v = (meta as Record<string, unknown>)["openai/session"];
  return typeof v === "string" && v.length >= 1 && v.length <= EXTERNAL_MAX ? v : null;
}

export async function resolveChat(tool: string, args: Record<string, unknown>, meta: unknown, chats: ChatStore, client: ChatClient | null): Promise<ChatResolution> {
  const asked = lower(args.chatId);
  let unknown = false;
  if (typeof asked === "string" && UUID.test(asked)) {
    const found = await chats.find(asked);
    if (found) return { chat: found, how: "given" };
    unknown = true;
  } else if (asked !== undefined && asked !== "none") {
    unknown = true;
  }
  const external = externalId(meta);
  if (external) return { chat: await chats.forExternal("chatgpt", external), how: "external" };
  if (asked === "none") return { chat: null, how: "none" };
  if (tool === "course_state") return { chat: await chats.start(client), how: "started" };
  if (!isWrite(tool, args)) return { chat: null, how: "absent" };
  const code = unknown ? "chat-id-unknown" : "chat-id-missing";
  return { refuse: code, message: TEXT[code] };
}

export function chatGate(tool: string, args: Record<string, unknown>, chat: ChatRow): { refuse: RefusalCode; message: string } | null {
  const refuse = (code: RefusalCode) => ({ refuse: code, message: TEXT[code] });
  if (tool === "set_chat_course") return null;
  if (chat.off) return tool === "course_state" && args.courseId === undefined ? null : refuse("chat-off");
  if (!isWrite(tool, args) || typeof args.courseId !== "string") return null;
  if (chat.courseId === null) return refuse("chat-course-unset");
  return lower(args.courseId) === chat.courseId ? null : refuse("chat-course-other");
}
```

  With the types from Interfaces (`ChatHow`, `RefusalCode`, `ChatResolution`) declared above them.

- [ ] **Step 4: Wire it into `src/lib/connector/mcp.ts`.**
  - **Tool list:** add `chatId: CHAT_ID_PROPERTY` to every tool's `inputSchema.properties` once, where the exported list is built: `TOOLS.map((t) => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, chatId: CHAT_ID_PROPERTY } } }))`. `toolsFor` uses that list.
  - **New tool `set_chat_course`:**
    - schema `{ courseId: { type: "string", description: "A course id from course_state, or \"none\" when the student doesn't want Orca in this chat." } }`, `required: ["courseId"]`;
    - description: "Which course this chat is for, as the student confirmed it; \"none\" turns Orca off for this chat. Setting a course turns it back on.";
    - dispatch: with no chat, return `{ error: "set_chat_course needs this chat's chatId from course_state." }`. A `courseId` that is neither a UUID nor `"none"` is an error. Otherwise call `chats.setCourse(chat.id, courseId === "none" ? null : courseId.toLowerCase())` and answer `{ chatId, courseId, off }`.
    - It runs in `handleRpc`, which holds `options.chats`; it isn't a `ConnectorTools` method.
  - **`handleRpc` for `tools/call` when `options` is given:**

    ```ts
    const name = typeof params.name === "string" ? params.name : "";
    const args = isObject(params.arguments) ? { ...params.arguments } : {};
    let chat: ChatRow | null;
    try {
      const resolved = await resolveChat(name, args, params._meta, options.chats, options.client);
      if ("refuse" in resolved) return refuseCall(req.id, params.name, resolved, observe);
      const gate = resolved.chat ? chatGate(name, args, resolved.chat) : null;
      if (gate) return refuseCall(req.id, params.name, gate, observe);
      observe({ kind: "chat", tool: params.name, how: resolved.how, chatId: resolved.chat?.id ?? null });
      chat = resolved.chat;
      if (name === "set_chat_course") return result(req.id, await setChatCourse(args, chat, options.chats));
    } catch (error) {
      observe({ kind: "tool-fail", tool: params.name, outcome: "threw", error, code: "chat-store" });
      return result(req.id, { content: [{ type: "text", text: JSON.stringify({ error: "Orca couldn't read this chat; try again." }) }], isError: true });
    }
    delete args.chatId;
    const out = await callTool({ ...params, arguments: args }, toolsAt(chat?.id ?? null), session, observe, chat);
    ```

    `refuseCall` observes `{ kind: "chat", how: <code>, chatId: null }` and `{ kind: "tool-fail", outcome: "refused", code }`, then returns `{ content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true }`. Without `options`, delete `chatId` from the arguments and call `callTool(…, toolsAt(null), …, null)`. Keep the existing `tool-fail` observation after `callTool`. `initialize` and `tools/list` use `toolsAt(null)`. Use the file's own `result`/`toolText`/`isObject` helpers.
  - **`callTool`** gains `chat: ChatRow | null`. Both `course_state` branches add `...(chat ? { chat: { id: chat.id, courseId: chat.courseId, off: chat.off } } : {})` to the result.

- [ ] **Step 5: Run the tests and see them pass.** Run `TZ=UTC node --experimental-strip-types --import ./tests/support/register.mjs --test tests/connector/chat.test.ts tests/connector/mcp.test.ts tests/connector/observe.test.ts`. Old cases must pass too.

- [ ] **Step 6: Typecheck, lint, commit.**

```bash
npx tsc --noEmit && npx eslint src/lib/connector/chat.ts src/lib/connector/mcp.ts tests/connector/chat.test.ts tests/connector/mcp.test.ts
git add src/lib/connector/chat.ts src/lib/connector/mcp.ts tests/connector/chat.test.ts tests/connector/mcp.test.ts
git commit -m "Connector: chatId on every tool, the chat's course (set_chat_course), refusals for a missing id, an unset or other course, or Orca off"
```

---

### Task 5: The route: chats, the header client, log lines

**Files:**
- Modify: `src/app/api/mcp/[token]/route.ts`, `src/lib/logs/events.ts`
- Test: `tests/server/mcp-route.test.ts` (new; there is no MCP route test today, since `tests/server/connector-route.test.ts` covers `/api/connector`)

**Interfaces:**
- Consumes: `chatStore` (Task 3), `handleRpc` options and the `chat` observation (Task 4), `adminClient({ chatId })`, `connectorClient`.
- Produces:
  - `EventData["connector.chat-none"]: { tool: string }`;
  - `CONNECTOR_TOOLS` gains `"set_chat_course"` and `"chat_recap"`.

- [ ] **Step 1: Write the failing route test** `tests/server/mcp-route.test.ts`, modelled on `tests/server/connector-route.test.ts` (dummy Supabase env, a stubbed `fetch`, `console.warn`/`console.error` captured). The stub answers:
  - `GET /rest/v1/connector_tokens` with `[{ id: LINK, owner_id: STUDENT }]` (look up `studentForToken`'s select for the exact columns and `maybeSingle` shape);
  - `PATCH /rest/v1/connector_tokens` (the `last_used_at` stamp) with `[]`;
  - `POST /rest/v1/rpc/hit_rate_limit` with what `rateLimit` reads as allowed (see `src/lib/server/rate-limit.ts`);
  - `GET /rest/v1/profiles` with `{ timezone: "UTC" }`;
  - anything else with a 500, which the tool reports as an error; the assertions don't depend on the tool succeeding.

  Cases:
  1. `tools/call` `log_evidence` with `chatId: "none"` and a `note` holding a known secret string. A `connector.chat-none` line is logged at `warn`, with `reason: "chat-none"`, `data.tool: "log_evidence"`, the student's id and the link id. No captured line contains the secret.
  2. The same call without `chatId` answers `isError` with the refusal. The `connector.tool-fail` line has `reason: "chat-id-missing"`, and no `rest/v1/evidence_events` or `rpc/record_evidence` request was made.
  3. A made-up tool name with `chatId: "none"` logs `data.tool: "unknown"`, never the made-up name.

- [ ] **Step 2: Run it and see it fail.**

- [ ] **Step 3: Implement.**
  - In `src/lib/logs/events.ts`:
    - add `"connector.chat-none": { tool: string };` to `EventData`, next to the other `connector.*` events;
    - add `"set_chat_course"` and `"chat_recap"` to `CONNECTOR_TOOLS`.
  - In the route, replace the `handleRpc` call:

    ```ts
    const knownTool = (t: unknown) => ((CONNECTOR_TOOLS as readonly unknown[]).includes(t) ? String(t) : "unknown");
    const agent = connectorClient(request.headers.get("user-agent"));
    const chats = chatStore(db, studentId, linkId);
    const reply = await log.step("rpc", () => handleRpc(raw, (chatId) => connectorTools(chatId ? adminClient({ chatId }) : db, studentId), session, (o) => {
      if (o.kind === "chat") {
        log.set({ chatHow: o.how, ...(o.chatId ? { chatId: o.chatId } : {}) });
        if (o.how === "none") logEvent("warn", "connector.chat-none", { source: "connector", userId: studentId, provider: "connector", route: "/api/mcp/[token]", ids: { linkId }, reason: "chat-none", data: { tool: knownTool(o.tool) } });
        return;
      }
      // ...the existing branches, with the tool-fail branch using knownTool(o.tool)
    }, { chats, client: agent === "other" ? null : agent }));
    ```

  - **Owner addition (2026-12-13):**
    - The route makes `requestId = request.headers.get("x-request-id")?.slice(0, 100) || crypto.randomUUID()`, sets it on the `connector.call` line, and builds the chat's client as `adminClient({ chatId, tool: knownTool(name) === "unknown" ? undefined : name, requestId })`. The tools factory therefore takes `(chatId, tool)`: change `handleRpc`'s factory type to `(chatId: string | null, tool: string) => ConnectorTools` and pass the call's tool name (Task 4's code calls `toolsAt(chat?.id ?? null, name)`; `initialize` and `tools/list` pass `""`).
    - Register `"connector.chat": { how: "started" | "external" | "course" | "off"; client: string | null }` in `EventData`, and log it at `info` from the `chat` observation when `how` is `started` or `external`, and from a new observation `{ kind: "chat-course"; chatId: string; courseId: string | null }` that `handleRpc` emits after a successful `set_chat_course` (`how: courseId ? "course" : "off"`, `ids: { chatId, linkId, ...(courseId ? { courseId } : {}) }`). Add that observation to `RpcObservation` in `mcp.ts`.
    - Route test cases: a `course_state` call with no `chatId` (stub `POST /rest/v1/connector_chats` to return a chat row) logs `connector.chat` with `how: "started"`; a `set_chat_course` with `"none"` (stub the chat select and update) logs `how: "off"`; the `connector.call` line carries `requestId`, `chatId` and `chatHow`.
  - Check `requestLog`'s `set` against its declared fields in `src/lib/server/log.ts`. If unknown keys are refused, declare `chatId` and `chatHow` there the way `linkId` is.
  - Update the route's header comment: the route never uses MCP sessions; a chat is Orca's own id (`src/lib/connector/chat.ts`).

- [ ] **Step 4: Run the test and see it pass**, then `npx tsc --noEmit` and `npx eslint` on the changed files.

- [ ] **Step 5: Commit.**

```bash
git add "src/app/api/mcp/[token]/route.ts" src/lib/logs/events.ts tests/server/mcp-route.test.ts
git commit -m "MCP route: resolve the call's chat, give the tools a client that names it, log chat-none and the chat refusals"
```

---

### Task 6: `chat_recap`

**Files:**
- Create: `src/lib/connector/recap.ts` (pure), `src/lib/server/connector/recap.ts`
- Modify: `src/lib/connector/mcp.ts` (tool, `ConnectorTools.chatRecap`, dispatch), `src/lib/server/connector.ts`
- Test: `tests/connector/recap.test.ts`, plus a dispatch case in `tests/connector/mcp.test.ts`

**Interfaces:**
- Consumes:
  - `rebuild(objectiveId, events, view)` and `CourseView` from `src/lib/mastery/snapshots.ts`. `rebuild` re-attributes events filed under merged-away objectives, as the stored snapshots do. It throws for an id not in `view.attribution.objectives`, so skip those.
  - `stateAt(objectiveId, acc, now)` from `src/lib/mastery/objective-state.ts`.
  - `view.attribution.countsFor(event)`, the objective an event counts for now.
  - `flagStrength(e)` from `src/lib/mastery/flags.ts`.
  - `timerLine(t, now)` from `src/lib/study-timer.ts`.
  - `supabaseSnapshotStore(db, ownerId, courseId)` (`.view()`, `.log()`) from `src/lib/server/snapshot-store.ts`.
- Produces (pure, `src/lib/connector/recap.ts`):

  ```ts
  import type { EvidenceEvent, ObjectiveStatus } from "../mastery/types.ts";
  import type { CourseView } from "../mastery/snapshots.ts";

  export interface ChangeRow { table: string; rowId: string; courseId: string | null; op: "update" | "delete"; columns: string[]; before: Record<string, unknown>; after: Record<string, unknown>; at: string }
  export interface Point { status: ObjectiveStatus; recall: number | null }
  export interface MasteryMove { objectiveId: string; name: string; before: Point; after: Point; results: { correct: number; partial: number; incorrect: number } }
  export interface ChatRecap {
    chat: { id: string; startedAt: string; lastCallAt: string; client: "claude" | "chatgpt" | null; link: string | null; courseId: string | null; off: boolean };
    coursesCreated: Array<{ id: string; name: string }>;
    courses: Array<{
      courseId: string;
      name: string;
      weakSpots: { added: Array<{ objectiveId: string; name: string; topic: string }>; flagged: Array<{ objectiveId: string; name: string; strength: string }> };
      mastery: MasteryMove[];
      added: { questions: number; materials: Array<{ id: string; name: string }>; topics: Array<{ id: string; name: string }>; exams: Array<{ id: string; title: string; date: string }>; sittings: number; problems: number; work: number; signals: number };
      changes: string[];
    }>;
    account: { changes: string[] };
    timerMinutes: number;
    more: number;
  }
  export function changeLabel(c: ChangeRow, names: ReadonlyMap<string, string>): string;
  export function masteryMove(objectiveId: string, name: string, log: readonly EvidenceEvent[], chatStart: string, chatEvents: readonly EvidenceEvent[], now: Date, view: CourseView): MasteryMove;
  ```

- Produces (`ConnectorTools`): `chatRecap(chatId: string, courseId?: string): Promise<ChatRecap | { error: string }>`.

- [ ] **Step 1: Write the failing pure tests** `tests/connector/recap.test.ts`:
  - **`changeLabel`:**
    - exams:
      - `title` gives `Exam renamed "Midterm 1" → "Midterm 2"`;
      - `date` gives `Exam "Midterm 2" moved to 2026-12-21`;
      - `cramming` true gives `Started cramming for "Midterm 2"`; false gives `Stopped cramming for "Midterm 2"`;
      - `scope` gives `Changed what "Midterm 2" covers`;
      - a delete gives `Removed exam "Midterm 2"`;
    - topics:
      - `review` `confirmed` gives `Confirmed topic "Caches"`, `archived` gives `Rejected topic "Caches"`, `proposed` gives `Restored topic "Caches"`;
      - `name` gives `Renamed topic "Caches" → "Cache memory"`;
      - `merged_into` gives `Merged topic "Caches" into "Memory"` (the target's name from `names`);
    - objectives: the same as topics, plus `topic_id` gives `Moved "…" to topic "…"`;
    - courses:
      - `name` gives `Renamed course "A" → "B"`;
      - `schedule` gives `Changed "B"'s class times or review days`;
      - `orca_notes` gives `Changed "B"'s Notes for Orca`;
      - `review_config` gives `Changed "B"'s review settings`;
    - profiles: `orca_notes`, `marker_notes` and `default_review_config` give `Changed your Notes for Orca`, `Changed how you mark confusion in your notes` and `Changed your default review settings`;
    - an unknown column gives `Changed <table> (<column>)`.

    A row's name comes from `before.name` or `before.title`, else `names.get(rowId)`, else `"(removed)"`.
  - **`masteryMove`:** build a `CourseView` the way `tests/mastery/snapshot*.test.ts` does (`grep -ln "attribution" tests/mastery/*.ts`), and events with the factories those tests use.
    - A struggled flag before the chat, then an `incorrect` and a `correct` answer in the chat: `before` is the state before the chat, `after` is after both, and `results` is `{ correct: 1, partial: 0, incorrect: 1 }`.
    - An objective with nothing before the chat starts at `unseen`.
    - An event filed under an objective merged into another counts for the target, as in `course_state`.

- [ ] **Step 2: Run them and see them fail.**

- [ ] **Step 3: Implement `src/lib/connector/recap.ts`.**
  - `masteryMove`:
    - `before = stateAt(id, rebuild(id, log.filter((e) => Date.parse(e.at) < Date.parse(chatStart)), view), new Date(chatStart))`;
    - `after = stateAt(id, rebuild(id, log, view), now)`;
    - `results` counts `chatEvents` of kind `answer` and `work` by `outcome`;
    - `recall` is the state's own field (as `src/lib/server/connector.ts:211` reads it), else `null`.
  - `changeLabel` is a `switch` on `table`, then `column`, with the labels above.

- [ ] **Step 4: Implement `src/lib/server/connector/recap.ts`**, `chatRecap(db, ownerId, chatId, courseId?)`. Every query has `.eq("owner_id", ownerId)`. If `courseId` isn't given, use the chat's `course_id` when set (all courses otherwise).
  1. Read the chat row (`id, first_call_at, last_call_at, client, connector_token_id, course_id, off_at`). If it's missing, return `{ error: "No such chat." }`. Read `connector_tokens.name` for `link`.
  2. In parallel, each with `.eq("chat_id", chatId)` and, when a course is chosen, `.eq("course_id", courseId)` (for `courses`, `.eq("id", courseId)`):
     - `evidence_events` (the columns `eventFromRow` reads), paged with `.range` in 1,000-row steps up to 5,000; past that, add the rest to `more`;
     - `objectives` (`id, name, topic_id, course_id, added_by`);
     - `topics` (`id, name, course_id`);
     - `questions` (`course_id` only, counted per course);
     - `materials` (`id, filename, course_id`);
     - `exams` (`id, title, date, course_id`);
     - `study_sessions` and `problem_attempts` (`course_id`, counted);
     - `study_timers` (map rows as `runningTimer` in `src/lib/server/study-timer.ts` does; sum `timerLine(t, now).minutes`);
     - `courses` (`id, name`) for `coursesCreated`;
     - `connector_changes` (ordered by `at`).
  3. Per course touched (a course of any row above or of a change), one `supabaseSnapshotStore(db, ownerId, course)` with `view()` and `log()`:
     - **added weak spots:** the chat's objectives whose `added_by` marks them as added from a chat (check the values in `20261211090000_weak_spots_from_chat.sql`);
     - **flagged weak spots:** the chat's `confusion` events with `flagStrength(e)`, and `signal` events with `signal: "lost"` (struggled);
     - **mastery:** the objectives the chat's `answer`, `work` and `signal` events count for now (`view.attribution.countsFor(e)`, nulls dropped, ids not in `view.attribution.objectives` dropped, at most 100 per course), then `masteryMove(id, name, log, chat.first_call_at, chatEventsFor(id), now, view)`;
     - **names** for labels come from `view` where it has them, else one `topics`, `objectives` and `courses` query each for the ids the changes name.
  4. Changes with `course_id` null go to `account.changes`; the rest go to their course.
  5. Each list is cut at 50 entries, and the cut count is added to `more`.

  A Supabase error throws `new Error(\`Couldn't read the chat's <what>: ${error.message}\`)`. The route logs a thrown tool error as `connector.tool-fail` `threw`.

  **Owner addition (2026-12-13):** `chatRecap` writes one `connector.recap` line at `info` through `logEvent` when it answers (register `"connector.recap": { courses: number; moves: number; changes: number; more: number; ms: number }` in `EventData`; `ids: { chatId }`, `userId: ownerId`, `source: "connector"`). The recap's `changes` labels may carry each change's `tool` when it isn't the call's own (for example `Renamed topic "A" → "B" (edit_topics)`); keep `tool` and `request_id` in `ChangeRow` (`tool: string | null; requestId: string | null`) so a debugging read has them.

  **Backend test for the tool (owner addition):** `tests/server/chat-recap.test.ts` runs `chatRecap` against a stubbed `fetch` (pattern of `tests/server/connector-route.test.ts`) answering the chat, one confusion event, one answer, one exam, and one `connector_changes` row, with `supabaseSnapshotStore`'s reads stubbed as the evidence route test does (`grep -n "course_structure\|snapshot" tests/server/*.test.ts`); it asserts the recap's flagged weak spot, the exam under `added.exams`, the change label, the `connector.recap` line's counts, and that a Supabase error throws with the step named. If stubbing the snapshot store's reads is impractical, say so in the report and rely on `check:connector` steps 10–12 (Task 7) for the database path, keeping the pure tests.

- [ ] **Step 5: Add the tool in `mcp.ts`.**
  - Add the tool:

    ```ts
    {
      name: "chat_recap",
      description: "Recap of this chat's study session from Orca: weak spots found or added, how each objective's mastery moved since the chat started (and the results behind it), and what the chat added or changed in Orca. This chat's course unless courseId says another. Read only.",
      inputSchema: { type: "object", properties: { courseId: { ...UUID, description: "Only this course (optional)." } }, additionalProperties: false },
    }
    ```

  - Dispatch: check `courseId` with `isUuid` when given. With no chat, return `toolText({ error: "Orca can only recap a chat it gave a chatId to; this call had none. Call course_state for this chat's chatId." }, true)`. Otherwise call `tools.chatRecap(chat.id, courseId?.toLowerCase())`.
  - Add `chatRecap` to `ConnectorTools`, and to every fake implementation (`grep -rln "ConnectorTools" tests scripts e2e`).
  - In `src/lib/server/connector.ts`, wire `chatRecap: (chatId, courseId) => chatRecap(db, ownerId, chatId, courseId)`.

- [ ] **Step 6: Run the tests and see them pass**: `TZ=UTC node --experimental-strip-types --import ./tests/support/register.mjs --test tests/connector/recap.test.ts tests/connector/mcp.test.ts`, then `npx tsc --noEmit` and `npx eslint` on the changed files.

- [ ] **Step 7: Commit.**

```bash
git add src/lib/connector/recap.ts src/lib/server/connector/recap.ts src/lib/connector/mcp.ts src/lib/server/connector.ts tests/connector/recap.test.ts tests/connector/mcp.test.ts
git commit -m "chat_recap: a chat's weak spots, mastery moves since it started (replayed as the snapshots are), and what it added or changed"
```

---

### Task 7: Instructions, the recap prompt, version 0.9, and every test client

**Files:**
- Modify: `src/lib/connector/mcp.ts`, `tests/connector/mcp.test.ts`, `e2e/connector.spec.ts`, `e2e/cram-immersive.spec.ts`, `scripts/check-connector.ts`

- [ ] **Step 1: Write the failing tests** in `tests/connector/mcp.test.ts`:
  - The exact tool-name list (about line 228) gains `"set_chat_course"` and `"chat_recap"`.
  - The version (about line 234) is `"0.9"`.
  - `initialize` capabilities include `prompts: { listChanged: false }`.
  - `prompts/list` returns one prompt, `study-session-recap`.
  - `prompts/get` with that name returns one user message naming `chat_recap`; another name is a JSON-RPC error `-32602`.
  - `INSTRUCTIONS` mentions `chatId`, `set_chat_course` and `chat_recap`.

- [ ] **Step 2: Run them and see them fail.**

- [ ] **Step 3: Implement in `mcp.ts`.**
  - `SERVER_INFO.version` becomes `"0.9"`, and the capabilities are `{ tools: { listChanged: false }, prompts: { listChanged: false } }`.
  - Add to `handleRpc`:

    ```ts
    case "prompts/list":
      return result(req.id, { prompts: [RECAP_PROMPT] });
    case "prompts/get":
      if (params.name !== RECAP_PROMPT.name) return failure(req.id, -32602, `Orca has no prompt "${String(params.name).slice(0, 64)}".`);
      return result(req.id, { description: RECAP_PROMPT.description, messages: [{ role: "user", content: { type: "text", text: RECAP_TEXT } }] });
    ```

    with

    ```ts
    const RECAP_PROMPT = { name: "study-session-recap", description: "Recap this chat's study session from Orca: weak spots, mastery changes and what changed." } as const;
    const RECAP_TEXT = "Recap this study session: call Orca's chat_recap with this chat's chatId, then tell me in a few short lines the weak spots found or added, how each objective's mastery moved (and from which results), and what was added or changed in Orca. Say plainly when nothing moved.";
    ```

  - `INSTRUCTIONS`: replace the step-0 sentence that ends "with no matching course, answer without Orca and don't ask" with:

    > "…call course_state (summary) once per chat, before you reply. It returns chat: pass chat.id as chatId on every later Orca call in this chat, course_state included. When chat.courseId is null, propose the course in one line ('This looks like <course>. Track it in Orca?') and call set_chat_course with what the student says: the course, another course, or "none" when they don't want Orca in this chat (then don't call Orca again in this chat unless they ask). With no matching course, answer without Orca and don't ask. When Orca refuses a call about the chat (chatId, the chat's course, Orca off), do what the refusal says."

    After the study-timer sentence, add: "When the student asks for a recap of the session, or as they wrap up, call chat_recap and say it in a few lines."

- [ ] **Step 4: Update every test client that calls write tools.** Without this, `test:e2e` and `check:connector` fail.
  - **`e2e/connector.spec.ts` `call` (line 20)** and **`e2e/cram-immersive.spec.ts` `tool` (line 145):**
    - cache one chat per link URL (`course_state` with `{}` once; read `chat.id`);
    - before a call that has a `courseId`, if the cached chat's course differs, call `set_chat_course` with it;
    - add `chatId` to every call.
    - Give `call` an `{ raw: true }` option that sends the arguments as given, for tests of the refusals themselves.
  - **`scripts/check-connector.ts` `tool` (line 47):** the same caching per path, the same `{ raw: true }` option, and an optional `meta` that sends `params._meta`.
  - **New flow `chatsAndRecap(A, B, link, courseId, otherCourseId, objectiveIds)`.** `otherCourseId` is a second course of A's; make one with `set_course` if the flows don't already have one. Steps, with `raw: true` where the refusal is the point:
    1. `course_state {}` gives `chat.id` with `courseId: null`. A second `course_state {}` gives a different id.
    2. `log_evidence` without `chatId` is refused (`course_state` named), and nothing new is in `evidence_events` (secret-key read).
    3. `log_evidence` with chat 1, before any course is set, is refused (`set_chat_course` named).
    4. `set_chat_course` chat 1 → `courseId`. `log_evidence` (work) is recorded, and its row's `chat_id` is chat 1.
    5. `log_evidence` with chat 1 for `otherCourseId` is refused ("switch").
    6. `set_chat_course` chat 2 → `courseId`. `set_exam` (create) with chat 2 stores the exam with `chat_id` chat 2. `set_exam` (rename) with chat 1 writes a `connector_changes` row under chat 1 with `columns` `{title}` and `course_id` `courseId`.
    7. `set_chat_course` chat 2 → `"none"`. Any write with chat 2 is refused (`chat-off`); `course_state {}` with chat 2 still answers.
    8. `log_evidence` with `chatId: "none"` is recorded with `chat_id` null.
    9. B's link using A's chat 1 is refused (`chat-id-unknown`).
    10. `chat_recap` with chat 1:
        - `chat.courseId` is `courseId`;
        - `mastery` lists the objective with its results;
        - the course's `changes` include the exam rename;
        - `added.exams` doesn't include chat 2's exam.
    11. `chat_recap` with chat 2 lists that exam under `added.exams`.
    12. `chat_recap` with `"none"` is an error naming `course_state`.

    Call it from `main()` after `reviewAndTimer`.
  - **ChatGPT ids in `chatgptStyleClient`:** **before** its 125-ping loop (the pings leave the student rate-limited for 60 s), send a write with `meta: { "openai/session": "conv-1" }` and no `chatId`. It is refused for the unset course, which shows the chat was made. Then `set_chat_course` with the same meta, which reuses the chat. Then the write is recorded. `connector_chats` for C has exactly one row with `external_id = 'conv-1'`.

- [ ] **Step 5: Run.**

```bash
TZ=UTC node --experimental-strip-types --import ./tests/support/register.mjs --test tests/connector/mcp.test.ts
npm run locked -- npm run check:connector
npm run locked -- npx playwright test e2e/connector.spec.ts e2e/cram-immersive.spec.ts
```

Expected: all PASS.

- [ ] **Step 6: Commit.**

```bash
git add src/lib/connector/mcp.ts tests/connector/mcp.test.ts e2e/connector.spec.ts e2e/cram-immersive.spec.ts scripts/check-connector.ts
git commit -m "Connector 0.9: chat and course in the instructions, a study-session-recap prompt, test clients pass chatId, a chats-and-recap flow"
```

---

### Task 8: Docs, the merge gate, and the live check

**Files:**
- Modify: `CLAUDE.md`, `docs/TO-DISCUSS.md`, `docs/BACKEND-ROADMAP.md`, `docs/SETUP-HOSTED.md` (§8, only if it lists the tools or the version)

- [ ] **Step 1: `CLAUDE.md`.**
  - Add a bullet under "Where things stand": **Chats, their course, and the recap (2026-12-12/13, owner; connector v0.9).** It names:
    - `connector_chats` (migration `20261214090000`: course or `off_at`);
    - the `x-orca-chat` header and `private.stamp_chat` (`chat_id` on ten tables, set once);
    - `connector_changes` (`20261214090100`);
    - `chatId`, its refusals (`chat-id-missing`, `chat-id-unknown`, `chat-course-unset`, `chat-course-other`, `chat-off`), `"none"` and `connector.chat-none`;
    - `set_chat_course`;
    - ChatGPT's `openai/session`;
    - `chat_recap` and the `study-session-recap` prompt;
    - that `session_id` keeps `connector:<day>` because the mastery rules read it.
  - In "What exists", the connector line gains the two tools and the new files.

- [ ] **Step 2: `docs/TO-DISCUSS.md`.** Add the seven assumptions above under a 2026-12-13 heading.

- [ ] **Step 3: `docs/BACKEND-ROADMAP.md`.** Record why the two tables exist: a chat is the unit of a recap, and MCP sessions don't identify one. Add that `connector_changes` is a connector-only subset of the planned audit log.

- [ ] **Step 4: The merge gate**, once:

```bash
npm test
npm run locked -- npm run test:db
npm run locked -- npm run test:e2e
npm run locked -- npm run check:isolation
npm run locked -- npm run check:evidence
npm run locked -- npm run check:routes
npm run locked -- npm run check:connector
```

Expected: all PASS. Read a failing e2e run's trace before changing a test.

- [ ] **Step 5: Live check (CLAUDE.md invariant: the local stack passing doesn't prove hosted behaviour).** The tagging depends on hosted Supabase passing `request.headers` and the service role to the trigger. **Ask the owner first**, since this pushes the two migrations to the development project `mtztzsxgcopohlokragm`, never production:
  1. `npx supabase link --project-ref mtztzsxgcopohlokragm`;
  2. `npx supabase db push` (it also needs `20261211090000` and `20261213090000`, which aren't there yet);
  3. run `check:connector`'s `chatsAndRecap` steps 1–4 against it, with `SUPABASE_URL` and the keys of that project set and a throwaway student, deleted after.

  Production gets the migrations from the Deploy workflow on merge.

- [ ] **Step 6: Commit, review, push, PR.** Push and open the PR only after the subagent review agrees (the owner's standing rule):

```bash
git add CLAUDE.md docs/TO-DISCUSS.md docs/BACKEND-ROADMAP.md docs/SETUP-HOSTED.md
git commit -m "Docs: connector chats, their course, and the recap"
git push -u origin chat-recap
gh pr create --base main --title "Connector 0.9: chats, their course, and chat_recap" --body "<summary, the decisions, the assumptions, the checks run>

🤖 Generated with [Claude Code](https://claude.com/claude-code)"
```

---

## Self-review notes

- **Coverage of what the owner asked for:**
  - a chat id handed out by Orca and remembered by the model (Task 4);
  - one refusal, then `"none"` as null (Task 4), counted (Task 5);
  - ChatGPT's id kept apart (Tasks 1 and 3);
  - first and last call times (Tasks 1 and 3);
  - owner-scoped keys, partial indexes, nulls tolerated (Task 1);
  - `connector_token_id` (Task 1);
  - the chat's course proposed and confirmed, a save for another course refused, Orca off per chat, all through `set_chat_course` (Tasks 1, 3, 4 and 7);
  - the recap (Tasks 2 and 6);
  - everything through the backend.
- **Review findings folded in (2026-12-13):**
  - the e2e and check clients pass `chatId`;
  - mastery replays with `rebuild` over the course's log and view;
  - `outcome` instead of `score`;
  - `course_id` on `connector_changes`;
  - `connector.chat-none` registered in `EventData`, with tool names mapped through `CONNECTOR_TOOLS`;
  - `eventToRow`'s `chat_id: null`;
  - the `_meta` calls placed before the ping loop;
  - the unit test command and a new MCP route test with its stub;
  - chat-store errors returned as tool errors, not HTTP 500;
  - the role fallback in `request_chat`;
  - the grants revoked;
  - `chat_id` immutable after insert;
  - courses created in the chat, `lost` signals, `flagStrength`, `timerLine` and lower-cased ids in the recap;
  - `handleRpc` options as one object;
  - no `this` in the store.
- **Names used across tasks:** `ChatRow`, `ChatStore`, `ChatClient`, `ChatHow`, `RefusalCode`, `resolveChat`, `chatGate`, `isWrite`, `CHAT_ID_PROPERTY`, `chatStore`, `adminClient({ chatId })`, `set_chat_course`, `chat_recap`, `chatRecap`, `ChatRecap`, `changeLabel`, `masteryMove`, `connector_chats`, `connector_changes`, `private.request_chat`, `private.stamp_chat`, `private.log_chat_change`.
