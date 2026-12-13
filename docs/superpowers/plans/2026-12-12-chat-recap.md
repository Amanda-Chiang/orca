# Chat recap for the connector: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status (2026-12-12): planned, not started.** Branch `chat-recap`, worktree `../orca-chat-recap`.

**Goal:** A student can ask their Claude (or ChatGPT) to recap the study session in this chat. The recap covers the weak spots found or added, how each objective's mastery moved, and everything the chat added or changed in Orca, and it covers only this chat.

**Architecture:**
- **Chats.** A new `connector_chats` table holds one row per chat. Orca mints its id and hands it to the model through `course_state`. The model then passes it as `chatId` on every call.
- **Writes without a chat id.** A write call without one is refused once, with instructions to resend. ChatGPT's own conversation id (`params._meta["openai/session"]`) maps to a chat without asking.
- **Tagging rows.** The route gives the tools a Supabase client that sends an `x-orca-chat` header. A `before insert` trigger on every table the connector inserts into copies that header into a new `chat_id` column. An `after update or delete` trigger on the tables it edits writes `connector_changes` rows. No tool needs its own tagging code, and app writes (no header, or a student's session) are never tagged.
- **The recap.** A read-only tool, `chat_recap`, gathers the chat's rows, replays mastery before the chat and now, and labels the changes. An MCP prompt, `study-session-recap`, asks for it.

**Tech Stack:** Supabase Postgres (migrations, triggers, pgTAP), PostgREST's `request.headers` setting, Next.js 16 route handler, the pure MCP protocol module, `node:test`, `scripts/check-connector.ts`.

## Global Constraints

- The decisions are the owner's, made in chat on 2026-12-12:
  - The argument is called `chatId`. `session_id` on evidence keeps its meaning (`connector:<student's day>`), because the mastery rules' `sameSessionAsMiss` reads it. This plan doesn't change `RULES_VERSION`.
  - `connector_chats` columns: `id`, `owner_id`, `connector_token_id`, `client`, `external_id`, `first_call_at`, `last_call_at`. There is no `day` and no `kind`.
  - Children reference a chat with the owner in the key: `(chat_id, owner_id) references public.connector_chats (id, owner_id)`, the repo's convention (see `foreign key (course_id, owner_id) references public.courses (id, owner_id)`).
  - Null `chat_id` is allowed: it means the row was written in the app, or by the connector with `chatId: "none"`. Indexes on `chat_id` are partial (`where chat_id is not null`). The foreign keys use the default `MATCH SIMPLE`, never `MATCH FULL`.
  - Each `chatId: "none"` writes a `connector.chat-none` log line, so we can count how often it happens.
  - Timestamps are UTC `timestamptz`. The student's timezone is used only where a day is shown.
  - Orca's id is always its own UUID. ChatGPT's id lives in `external_id` and never becomes `id`.
- The AI never reaches the database: every call goes through `POST /api/mcp/<token>` and server code scoped to the token's owner.
- Migrations are numbered after `20261213090000`: this plan uses `20261214090000` and `20261214090100`. Run `npm run locked -- npm run test:db` after each, then `npm run locked -- npm run db:types`.
- No new dependency.
- Logs carry ids and codes only, never the student's words, tokens or the external id (CLAUDE.md "Errors and logs").
- No silent placeholders. A recap for a call with no chat says so; it never returns an empty recap as if the chat did nothing.
- Pure modules (`src/lib/connector/`) use relative `.ts` imports and `import type`.
- Commit as the machine's git user. Fix-mode checks per commit: `npx tsc --noEmit` (run `npx next typegen` first in a fresh worktree), `npx eslint <changed files>`, and the task's test file. Run the merge gate once, at the end (Task 8).
- Node: `export PATH=$HOME/.nvm/versions/node/v24.20.0/bin:$PATH`.

## Assumptions to confirm with the owner (written to `docs/TO-DISCUSS.md` in Task 8)

1. **"Before" in the recap** is the state replayed from evidence before the chat's first call, and "after" is now. App answers given during the chat count toward "after". The recap labels the comparison "since this chat started", not "because of this chat".
2. **Questions written by a top-up** that a chat's flag started aren't the chat's rows: they run in a job, without the header. The recap lists them only as "questions being written" (`writing`), as `course_state` does.
3. **`connector_changes` keeps old and new values only for short fields** (`name`, `title`, `date`, `review`, `merged_into`, `cramming`, `topic_id`). For notes, scopes and settings it records which columns changed, not their text.
4. **Chats are kept forever**, like every student row (no soft delete needed: nothing deletes them but account deletion).
5. **The `study-session-recap` prompt** may not show in every client. The tool works without it. Claude.ai's support for prompts from remote connectors wasn't verified.

## File structure

- Create `supabase/migrations/20261214090000_connector_chats.sql`: the table, `private.request_chat()`, `private.stamp_chat()`, `chat_id` on ten tables with foreign keys, indexes and triggers, and `unique (id, owner_id)` on `connector_tokens`.
- Create `supabase/migrations/20261214090100_connector_changes.sql`: the `connector_changes` table and `private.log_chat_change()` on `courses`, `topics`, `objectives`, `exams` and `profiles`.
- Create `supabase/tests/33_connector_chats.test.sql` and `supabase/tests/34_connector_changes.test.sql`.
- Modify `src/lib/supabase/server.ts`: `adminClient({ chatId })` sends the header.
- Create `src/lib/server/connector/chats.ts`: `chatStore(db, ownerId, tokenId)`, the `ChatStore` backed by Supabase.
- Create `src/lib/connector/chat.ts` (pure): `ChatStore`, `resolveChat`, `WRITE_TOOLS`, the refusal texts.
- Modify `src/lib/connector/mcp.ts`:
  - a `chatId` property on every tool;
  - `handleRpc` takes a tools factory and a `ChatStore`;
  - `course_state` returns `chatId`;
  - a `chat` observation;
  - the `chat_recap` tool;
  - the `prompts` capability;
  - `INSTRUCTIONS`;
  - version `0.9`.
- Modify `src/app/api/mcp/[token]/route.ts`: wire the chats, the header client and the log fields.
- Modify `src/lib/server/connector/links.ts` only if `studentForToken` doesn't already return the link id (it does: `student.linkId`).
- Create `src/lib/connector/recap.ts` (pure): the `ChatRecap` type, `changeLabel`, `masteryMove`, `buildRecap`.
- Create `src/lib/server/connector/recap.ts`: `chatRecap(db, ownerId, chatId, courseId?)`.
- Modify `src/lib/server/connector.ts`: `connectorTools` gains `chatRecap`.
- Modify `src/lib/logs/events.ts`: add `chat_recap` to `CONNECTOR_TOOLS`.
- Tests:
  - `tests/connector/chat.test.ts` (new);
  - `tests/connector/recap.test.ts` (new);
  - `tests/connector/mcp.test.ts` (chat cases, prompts);
  - `tests/server/mcp-route.test.ts` (new, or extend the existing route test if one exists: `ls tests/server | grep -i mcp`);
  - `scripts/check-connector.ts` (a `chats` flow, and `chatId` passed in the existing flows).
- Docs: `CLAUDE.md` (a "Since 2026-12-12" bullet and the connector map line), `docs/TO-DISCUSS.md`, `docs/BACKEND-ROADMAP.md` (why `connector_chats` and `connector_changes` exist), and `docs/SETUP-HOSTED.md` §8 if it lists the tools.

---

### Task 1: Chats table and `chat_id` stamping

**Files:**
- Create: `supabase/migrations/20261214090000_connector_chats.sql`
- Create: `supabase/tests/33_connector_chats.test.sql`
- Modify: `src/lib/supabase/database.types.ts` (regenerated)

**Interfaces:**
- Produces:
  - table `public.connector_chats`;
  - a `chat_id uuid` column on `evidence_events`, `questions`, `materials`, `topics`, `objectives`, `exams`, `study_sessions`, `problem_attempts`, `study_timers`, `courses`;
  - SQL `private.request_chat() returns uuid`: the `x-orca-chat` header when the request's role is `service_role` and the value is a UUID, else null.

- [ ] **Step 1: Write the failing pgTAP test** `supabase/tests/33_connector_chats.test.sql`:

```sql
-- Chats from the connector (2026-12-12): rows the server inserts during a chat carry its id; nothing else does.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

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
insert into public.connector_chats (id, owner_id, client) values (:'chatA', :'A', 'claude'), (:'chatB', :'B', null);

-- The server (service role) with the header: the row carries the chat.
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chatA')::text, true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x1', :'A', :'course', 'Midterm', '2026-12-20');
select is((select chat_id from public.exams where id = :'x1'), :'chatA'::uuid, 'a server insert during a chat carries its id');

-- A chat_id sent in the row is ignored: only the header decides.
insert into public.exams (id, owner_id, course_id, title, date, chat_id) values (:'x2', :'A', :'course', 'Quiz', '2026-12-21', null);
select is((select chat_id from public.exams where id = :'x2'), :'chatA'::uuid, 'the row''s own chat_id is replaced by the header''s');

-- Another student's chat in the header: the owner-scoped key refuses it.
select set_config('request.headers', json_build_object('x-orca-chat', :'chatB')::text, true);
select throws_ok(format($$insert into public.exams (id, owner_id, course_id, title, date) values (%L, %L, %L, 'X', '2026-12-22')$$, :'x3', :'A', :'course'),
  '23503', null, 'a row can''t carry another student''s chat');

-- No header, or not a UUID: null.
select set_config('request.headers', '{}', true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x3', :'A', :'course', 'Final', '2026-12-23');
select is((select chat_id from public.exams where id = :'x3'), null, 'no header, no chat');
select set_config('request.headers', '{"x-orca-chat":"not-a-uuid"}', true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x4', :'A', :'course', 'Lab', '2026-12-24');
select is((select chat_id from public.exams where id = :'x4'), null, 'a header that isn''t a UUID is ignored');
reset role;

-- A student's own session sending the header: ignored (only the server tags chats).
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chatA')::text, true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x5', :'A', :'course', 'Mine', '2026-12-25');
select is((select chat_id from public.exams where id = :'x5'), null, 'a student session''s header is ignored');

-- Students can't read or write chats.
select is((select count(*)::int from public.connector_chats), 0, 'a student reads no chats');
select throws_ok(format($$insert into public.connector_chats (owner_id) values (%L)$$, :'A'), '42501', null, 'a student can''t make a chat');
reset role;

-- ChatGPT's id is unique per student and client; rows without one never clash.
select throws_ok(format($$insert into public.connector_chats (owner_id, client, external_id) values (%L, 'chatgpt', 'conv-1'), (%L, 'chatgpt', 'conv-1')$$, :'A', :'A'),
  '23505', null, 'one chat per ChatGPT conversation');
select lives_ok(format($$insert into public.connector_chats (owner_id, client, external_id) values (%L, 'chatgpt', 'conv-1'), (%L, 'chatgpt', 'conv-1')$$, :'A', :'B'),
  'two students can have the same external id');
select lives_ok(format($$insert into public.connector_chats (owner_id, client) values (%L, 'claude'), (%L, 'claude')$$, :'A', :'A'),
  'chats without an external id don''t clash');

select * from finish();
rollback;
```

- [ ] **Step 2: Run it and see it fail**

Run: `npm run locked -- npm run test:db`
Expected: FAIL in `33_connector_chats` (relation `public.connector_chats` does not exist).

- [ ] **Step 3: Write the migration** `supabase/migrations/20261214090000_connector_chats.sql`:

```sql
-- Chats from the connector (owner, 2026-12-12): one row per chat. Orca mints the id and hands it to the
-- model (course_state), which passes it as chatId on every call; ChatGPT's own conversation id maps to
-- one in external_id. The route sends it as the x-orca-chat header on the service-role client, and a
-- trigger copies it into chat_id on every row the server inserts during that call, so the chat's recap
-- can find them. App writes carry no header (and a student's session is ignored), so their chat_id is null.

alter table public.connector_tokens add constraint connector_tokens_id_owner unique (id, owner_id);

create table public.connector_chats (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users on delete cascade,
  connector_token_id uuid,
  client text check (client in ('claude', 'chatgpt')),
  external_id text check (char_length(external_id) between 1 and 200),
  first_call_at timestamptz not null default now(),
  last_call_at timestamptz not null default now(),
  unique (id, owner_id),
  -- Nulls are distinct: chats without an external id never clash.
  unique (owner_id, client, external_id),
  foreign key (connector_token_id, owner_id) references public.connector_tokens (id, owner_id)
);
create index on public.connector_chats (owner_id, last_call_at desc);
-- Service role only, as connector_tokens: RLS on, no policies (a student reads none and can't insert).
alter table public.connector_chats enable row level security;

-- The chat of the current request: the x-orca-chat header, only on the server's own (service-role)
-- requests and only when it is a UUID. Null otherwise.
create function private.request_chat() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare h text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then return null; end if;
  h := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-orca-chat';
  if h is null or h !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null; end if;
  return h::uuid;
end $$;
revoke all on function private.request_chat() from public, anon, authenticated;

-- Only the header decides: a chat_id sent in the row is replaced.
create function private.stamp_chat() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.chat_id := private.request_chat();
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
    execute format('alter table public.%I add constraint %I foreign key (chat_id, owner_id) references public.connector_chats (id, owner_id) on delete set null (chat_id)', t, t || '_chat_fkey');
    execute format('create index %I on public.%I (owner_id, chat_id) where chat_id is not null', t || '_chat_idx', t);
    execute format('create trigger stamp_chat before insert on public.%I for each row execute function private.stamp_chat()', t);
  end loop;
end $$;
```

Before running, check that each of the ten tables has an `owner_id` column (`grep -n "owner_id" supabase/migrations/*<table>*.sql`, or the table's `create table`). If one doesn't, stop and report; don't invent a key.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm run locked -- npm run test:db`
Expected: PASS, every file, `33_connector_chats` included. If `auth.role()` is null under `set local role service_role` in pgTAP, the `request.jwt.claims` line sets it. `20261124090000_staged_upload_pipeline.sql:283` already trusts `auth.role() = 'service_role'` the same way.

- [ ] **Step 5: Regenerate the types and typecheck**

Run: `npm run locked -- npm run db:types && npx next typegen && npx tsc --noEmit`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261214090000_connector_chats.sql supabase/tests/33_connector_chats.test.sql src/lib/supabase/database.types.ts
git commit -m "Connector chats: a chats table, and chat_id stamped from the server's x-orca-chat header on rows inserted during a chat"
```

---

### Task 2: What a chat changed (`connector_changes`)

**Files:**
- Create: `supabase/migrations/20261214090100_connector_changes.sql`
- Create: `supabase/tests/34_connector_changes.test.sql`
- Modify: `src/lib/supabase/database.types.ts` (regenerated)

**Interfaces:**
- Consumes: `private.request_chat()` (Task 1).
- Produces: table `public.connector_changes (id bigint, owner_id uuid, chat_id uuid, at timestamptz, table_name text, row_id uuid, op 'update'|'delete', columns text[], before jsonb, after jsonb)`.

- [ ] **Step 1: Write the failing pgTAP test** `supabase/tests/34_connector_changes.test.sql`:

```sql
-- What a chat changed (2026-12-12): updates and deletes the server makes during a chat, and nothing else.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

\set A aaaaaaaa-0000-4000-8000-000000000341
\set course c0000000-0000-4000-8000-000000000341
\set chat e0000000-0000-4000-8000-000000000341
\set exam f0000000-0000-4000-8000-000000000341

insert into auth.users (id, email) values (:'A', 'a34@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'arch', 'Computer Architecture', 'ARCH', 'ald', 0, 0, null);
insert into public.exams (id, owner_id, course_id, title, date) values (:'exam', :'A', :'course', 'Midterm', '2026-12-20');
insert into public.connector_chats (id, owner_id) values (:'chat', :'A');

-- An app edit (no header) records nothing.
update public.exams set title = 'Midterm 1' where id = :'exam';
select is((select count(*)::int from public.connector_changes), 0, 'an edit outside a chat records nothing');

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chat')::text, true);

update public.exams set title = 'Midterm 2', date = '2026-12-21' where id = :'exam';
select is((select columns from public.connector_changes where row_id = :'exam' and op = 'update'), array['date', 'title'], 'the changed columns, sorted');
select is((select before ->> 'title' from public.connector_changes where row_id = :'exam' and op = 'update'), 'Midterm 1', 'the old title');
select is((select after ->> 'title' from public.connector_changes where row_id = :'exam' and op = 'update'), 'Midterm 2', 'the new title');

-- Writing the same values changes nothing and records nothing.
update public.exams set title = 'Midterm 2' where id = :'exam';
select is((select count(*)::int from public.connector_changes where op = 'update'), 1, 'an update that changes nothing records nothing');

-- Notes: which column changed, never the text.
update public.courses set orca_notes = 'my private note' where id = :'course';
select is((select before::text || after::text from public.connector_changes where table_name = 'courses'), '{}{}', 'notes are recorded as changed, without their text');

delete from public.exams where id = :'exam';
select is((select before ->> 'title' from public.connector_changes where op = 'delete'), 'Midterm 2', 'a removal keeps what was removed');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select is((select count(*)::int from public.connector_changes), 0, 'a student reads no changes');
reset role;

select * from finish();
rollback;
```

- [ ] **Step 2: Run it and see it fail**

Run: `npm run locked -- npm run test:db`
Expected: FAIL in `34_connector_changes` (relation does not exist).

- [ ] **Step 3: Write the migration** `supabase/migrations/20261214090100_connector_changes.sql`:

```sql
-- What a chat changed (owner, 2026-12-12): every update or delete the server makes during a chat on the
-- tables the connector edits (courses, topics, objectives, exams, profiles), for the chat's recap. Only
-- short fields keep their old and new values; for the rest (notes, scopes, settings) the column name is
-- enough, and the student's text isn't copied. The general audit log (plan 2026-10-27) can absorb this later.

create table public.connector_changes (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users on delete cascade,
  chat_id uuid not null,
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

create function private.log_chat_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  chat uuid := private.request_chat();
  o jsonb := to_jsonb(old);
  n jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  -- Values worth showing in a recap; everything else is named, not copied.
  kept text[] := array['name', 'title', 'date', 'review', 'merged_into', 'cramming', 'topic_id'];
  -- Bookkeeping the server moves on its own.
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
  insert into public.connector_changes (owner_id, chat_id, table_name, row_id, op, columns, before, after)
  values (
    (o ->> 'owner_id')::uuid, chat, tg_table_name, coalesce(o ->> 'id', o ->> 'owner_id')::uuid, lower(tg_op), changed,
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

Check `profiles`' key before running: if its primary key is `owner_id` (no `id` column), `coalesce(o ->> 'id', o ->> 'owner_id')` covers it. If it has an `id` that isn't a UUID, stop and report.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm run locked -- npm run test:db`
Expected: PASS, every file.

- [ ] **Step 5: Regenerate the types and typecheck**

Run: `npm run locked -- npm run db:types && npx tsc --noEmit`

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261214090100_connector_changes.sql supabase/tests/34_connector_changes.test.sql src/lib/supabase/database.types.ts
git commit -m "connector_changes: updates and deletes the server makes during a chat, short values kept, notes named only"
```

---

### Task 3: The chat store and the header client (server)

**Files:**
- Modify: `src/lib/supabase/server.ts` (`adminClient`)
- Create: `src/lib/server/connector/chats.ts`
- Create: `src/lib/connector/chat.ts` (only the `ChatStore` interface in this task; Task 4 adds the rest)
- Test: `tests/server/connector-chats.test.ts`

**Interfaces:**
- Produces:
  - `adminClient(options?: { chatId?: string }): OrcaSupabase`. With `chatId`, every request sends `x-orca-chat: <chatId>`.
  - `export interface ChatStore` in `src/lib/connector/chat.ts`:
    ```ts
    export type ChatClient = "claude" | "chatgpt";
    export interface ChatStore {
      /** A new chat for this student and link. Returns its id. */
      start(client: ChatClient | null): Promise<string>;
      /** The id when it's one of this student's chats, else null; moves last_call_at on (at most once a minute). */
      find(chatId: string): Promise<string | null>;
      /** The chat for a client's own conversation id, made the first time it's seen. */
      forExternal(client: ChatClient, externalId: string): Promise<string>;
    }
    ```
  - `chatStore(db: OrcaSupabase, ownerId: string, tokenId: string): ChatStore` in `src/lib/server/connector/chats.ts`.

- [ ] **Step 1: Write the failing test** `tests/server/connector-chats.test.ts`. It uses a fake Supabase client that records calls; copy the fake-builder pattern from the nearest existing server test (`grep -ln "from(\"" tests/server/*.test.ts | head -3`). If none fits, test against the local stack in Task 7's check instead and keep this file to `adminClient`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { adminClient } from "@/lib/supabase/server";

test("adminClient sends the chat header only when given a chat", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:1";
  process.env.SUPABASE_SECRET_KEY ??= "sb_secret_test";
  const seen: Array<string | null> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get("x-orca-chat"));
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await adminClient({ chatId: "e0000000-0000-4000-8000-000000000001" }).from("exams").select("id");
    await adminClient().from("exams").select("id");
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(seen, ["e0000000-0000-4000-8000-000000000001", null]);
});
```

Check `serverSupabaseEnv()` for the exact env var names it reads (`src/lib/supabase/env.ts`) and set those.

- [ ] **Step 2: Run it and see it fail**

Run: `node --test tests/server/connector-chats.test.ts` (or `npm test -- tests/server/connector-chats.test.ts` if that's how the repo filters; see `package.json`).
Expected: FAIL. The first request has no header.

- [ ] **Step 3: Implement**

In `src/lib/supabase/server.ts`:

```ts
/** The service-role client. With `chatId`, every request names the connector chat it's made for
 * (`x-orca-chat`), which the database stamps on inserted rows and records changes under (migration 20261214090000). */
export function adminClient(options: { chatId?: string } = {}): OrcaSupabase {
  const { url, secretKey } = serverSupabaseEnv();
  return createClient<Database>(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(options.chatId ? { global: { headers: { "x-orca-chat": options.chatId } } } : {}),
  });
}
```

Create `src/lib/connector/chat.ts` with the `ChatClient` and `ChatStore` declarations above.

Create `src/lib/server/connector/chats.ts`:

```ts
import type { ChatClient, ChatStore } from "@/lib/connector/chat";
import type { OrcaSupabase } from "@/lib/supabase/server";

const TOUCH_MS = 60_000;

/** The student's connector chats (service role, plain client: these writes are never a chat's own rows). */
export function chatStore(db: OrcaSupabase, ownerId: string, tokenId: string): ChatStore {
  return {
    async start(client) {
      const { data, error } = await db.from("connector_chats").insert({ owner_id: ownerId, connector_token_id: tokenId, client }).select("id").single();
      if (error) throw new Error(`Couldn't start a chat: ${error.message}`);
      return data.id;
    },
    async find(chatId) {
      const { data, error } = await db.from("connector_chats").select("id, last_call_at").eq("owner_id", ownerId).eq("id", chatId).maybeSingle();
      if (error) throw new Error(`Couldn't read the chat: ${error.message}`);
      if (!data) return null;
      if (Date.now() - Date.parse(data.last_call_at) > TOUCH_MS) {
        const { error: touchError } = await db.from("connector_chats").update({ last_call_at: new Date().toISOString() }).eq("owner_id", ownerId).eq("id", chatId);
        if (touchError) throw new Error(`Couldn't mark the chat's last call: ${touchError.message}`);
      }
      return data.id;
    },
    async forExternal(client: ChatClient, externalId: string) {
      const read = async () => {
        const { data, error } = await db.from("connector_chats").select("id").eq("owner_id", ownerId).eq("client", client).eq("external_id", externalId).maybeSingle();
        if (error) throw new Error(`Couldn't read the chat: ${error.message}`);
        return data?.id ?? null;
      };
      const found = await read();
      if (found) return (await this.find(found)) ?? found;
      const { data, error } = await db.from("connector_chats").insert({ owner_id: ownerId, connector_token_id: tokenId, client, external_id: externalId }).select("id").single();
      if (!error) return data.id;
      // Two calls of one conversation at once: the other made it.
      if (error.code === "23505") {
        const again = await read();
        if (again) return again;
      }
      throw new Error(`Couldn't start a chat: ${error.message}`);
    },
  };
}
```

- [ ] **Step 4: Run the test and see it pass**, then `npx tsc --noEmit` and `npx eslint src/lib/supabase/server.ts src/lib/server/connector/chats.ts src/lib/connector/chat.ts tests/server/connector-chats.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/supabase/server.ts src/lib/server/connector/chats.ts src/lib/connector/chat.ts tests/server/connector-chats.test.ts
git commit -m "Chat store for the connector, and a service-role client that names the chat in x-orca-chat"
```

---

### Task 4: `chatId` in the protocol (resolve, refuse once, hand out)

**Files:**
- Modify: `src/lib/connector/chat.ts`
- Modify: `src/lib/connector/mcp.ts`
- Test: `tests/connector/chat.test.ts` (new) and `tests/connector/mcp.test.ts`

**Interfaces:**
- Consumes: `ChatStore`, `ChatClient` (Task 3).
- Produces (in `src/lib/connector/chat.ts`):
  ```ts
  export const WRITE_TOOLS: ReadonlySet<string>;
  export const CHAT_ID_PROPERTY: { type: "string"; description: string };
  export type ChatResolution =
    | { chatId: string; how: "given" | "external" | "started" }
    | { chatId: null; how: "none" | "absent" }
    | { refuse: "chat-id-missing" | "chat-id-unknown"; message: string };
  export function isWrite(tool: string, args: Record<string, unknown>): boolean;
  export async function resolveChat(tool: string, args: Record<string, unknown>, meta: unknown, chats: ChatStore, client: ChatClient | null): Promise<ChatResolution>;
  ```
- Produces (in `mcp.ts`):
  - `handleRpc(raw, tools: ConnectorTools | ((chatId: string | null) => ConnectorTools), session, observe?, chats?: ChatStore, client?: ChatClient | null)`. With no `chats`, behaviour is unchanged (the existing tests keep passing).
  - `RpcObservation` gains `{ kind: "chat"; tool: unknown; how: ChatResolution extends infer R ? ... }`. Write it out as `{ kind: "chat"; tool: unknown; how: "given" | "external" | "started" | "none" | "absent" | "chat-id-missing" | "chat-id-unknown"; chatId: string | null }`.
  - `course_state`'s result gains `chatId: string` whenever the call has a chat.

- [ ] **Step 1: Write the failing tests** `tests/connector/chat.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { isWrite, resolveChat } from "../../src/lib/connector/chat.ts";
import type { ChatStore } from "../../src/lib/connector/chat.ts";

const MINE = "e0000000-0000-4000-8000-000000000001";
const OTHER = "e0000000-0000-4000-8000-000000000002";

function fakeChats() {
  const calls: string[] = [];
  const external = new Map<string, string>();
  const store: ChatStore = {
    async start(client) { calls.push(`start:${client}`); return "e0000000-0000-4000-8000-0000000000aa"; },
    async find(id) { calls.push(`find:${id}`); return id === MINE ? MINE : null; },
    async forExternal(client, id) {
      calls.push(`external:${client}:${id}`);
      if (!external.has(id)) external.set(id, "e0000000-0000-4000-8000-0000000000bb");
      return external.get(id)!;
    },
  };
  return { store, calls };
}

test("a valid chatId is used", async () => {
  const { store } = fakeChats();
  assert.deepEqual(await resolveChat("log_evidence", { chatId: MINE }, undefined, store, null), { chatId: MINE, how: "given" });
});

test("course_state with no chatId starts a chat; a write with none is refused once; 'none' goes through", async () => {
  const { store, calls } = fakeChats();
  assert.deepEqual(await resolveChat("course_state", {}, undefined, store, "claude"), { chatId: "e0000000-0000-4000-8000-0000000000aa", how: "started" });
  assert.deepEqual(calls, ["start:claude"]);
  const refused = await resolveChat("log_evidence", {}, undefined, store, null);
  assert.ok("refuse" in refused && refused.refuse === "chat-id-missing");
  assert.match(refused.message, /course_state/);
  assert.deepEqual(await resolveChat("log_evidence", { chatId: "none" }, undefined, store, null), { chatId: null, how: "none" });
});

test("another student's or a made-up chatId is refused on a write and ignored on a read", async () => {
  const { store } = fakeChats();
  const refused = await resolveChat("set_exam", { chatId: OTHER }, undefined, store, null);
  assert.ok("refuse" in refused && refused.refuse === "chat-id-unknown");
  const junk = await resolveChat("set_exam", { chatId: "abc" }, undefined, store, null);
  assert.ok("refuse" in junk && junk.refuse === "chat-id-unknown");
  assert.deepEqual(await resolveChat("calendar", { chatId: OTHER }, undefined, store, null), { chatId: null, how: "absent" });
});

test("ChatGPT's conversation id maps to a chat; an explicit valid chatId wins", async () => {
  const { store } = fakeChats();
  const meta = { "openai/session": "conv-123" };
  assert.deepEqual(await resolveChat("log_evidence", {}, meta, store, "chatgpt"), { chatId: "e0000000-0000-4000-8000-0000000000bb", how: "external" });
  assert.deepEqual(await resolveChat("log_evidence", { chatId: MINE }, meta, store, "chatgpt"), { chatId: MINE, how: "given" });
  // An over-long or empty external id is ignored, not stored.
  const refused = await resolveChat("log_evidence", {}, { "openai/session": "x".repeat(201) }, store, "chatgpt");
  assert.ok("refuse" in refused);
});

test("which calls count as writes", () => {
  assert.equal(isWrite("log_evidence", {}), true);
  assert.equal(isWrite("course_state", {}), false);
  assert.equal(isWrite("study_timer", { action: "status" }), false);
  assert.equal(isWrite("study_timer", { action: "start" }), true);
  assert.equal(isWrite("chat_recap", {}), false);
});
```

In `tests/connector/mcp.test.ts`, add a test with a `chats` store passed to `handleRpc`:
- `course_state` with no `chatId` answers with `chatId`;
- `log_evidence` without one is `isError` with the refusal text, and the fake tools' `logEvidence` was never called;
- the same call with `chatId: "none"` reaches `logEvidence`;
- the tools factory receives the resolved chat id;
- `tools/list` shows `chatId` in every tool's `inputSchema.properties`;
- `observe` receives `{ kind: "chat", how: "none" }` for the `"none"` call.

Use the file's existing `rpc(...)` helper and fake tools.

- [ ] **Step 2: Run them and see them fail**

Run: `node --test tests/connector/chat.test.ts tests/connector/mcp.test.ts`
Expected: FAIL. `resolveChat` isn't exported yet.

- [ ] **Step 3: Implement `src/lib/connector/chat.ts`**, completing the file from Task 3:

```ts
/**
 * Which chat a connector call belongs to (owner, 2026-12-12). MCP sessions aren't chats (Claude.ai shares
 * one across a user's chats; the 2026-07-28 spec drops them), so Orca mints a chat id, hands it out in
 * course_state, and asks for it as chatId on every call. ChatGPT's own conversation id
 * (params._meta["openai/session"]) maps to a chat without asking. A write without one is refused once;
 * chatId "none" then goes through untagged. Pure.
 */

export type ChatClient = "claude" | "chatgpt";
export interface ChatStore {
  start(client: ChatClient | null): Promise<string>;
  find(chatId: string): Promise<string | null>;
  forExternal(client: ChatClient, externalId: string): Promise<string>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXTERNAL_MAX = 200;

/** Calls that save something; every other tool only reads. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "set_exam", "set_course", "set_preferences", "check_answer", "record_answer", "flag_check", "add_weak_spots",
  "edit_topics", "edit_objectives", "study_timer", "add_questions", "add_material", "log_problem", "log_session", "log_evidence",
]);

export function isWrite(tool: string, args: Record<string, unknown>): boolean {
  if (tool === "study_timer") return args.action !== "status";
  return WRITE_TOOLS.has(tool);
}

export const CHAT_ID_PROPERTY = {
  type: "string",
  description: "This chat's id, as course_state returned it. Pass it on every Orca call in this chat. \"none\" only after Orca refused a call for a missing chatId and course_state can't give you one.",
} as const;

export const MISSING_CHAT =
  "Every Orca call that saves something needs this chat's chatId. Resend this call with the chatId course_state gave you in this chat. " +
  "If this chat has none yet, call course_state first and use the chatId it returns. Send chatId \"none\" only if neither works.";
export const UNKNOWN_CHAT =
  "That chatId isn't one Orca gave in this account. Resend with the chatId course_state gave you in this chat, or call course_state for a new one. " +
  "Send chatId \"none\" only if neither works.";

export type ChatResolution =
  | { chatId: string; how: "given" | "external" | "started" }
  | { chatId: null; how: "none" | "absent" }
  | { refuse: "chat-id-missing" | "chat-id-unknown"; message: string };

function externalId(meta: unknown): string | null {
  if (!meta || typeof meta !== "object") return null;
  const v = (meta as Record<string, unknown>)["openai/session"];
  return typeof v === "string" && v.length >= 1 && v.length <= EXTERNAL_MAX ? v : null;
}

export async function resolveChat(tool: string, args: Record<string, unknown>, meta: unknown, chats: ChatStore, client: ChatClient | null): Promise<ChatResolution> {
  const asked = args.chatId;
  let unknown = false;
  if (typeof asked === "string" && UUID.test(asked)) {
    const found = await chats.find(asked);
    if (found) return { chatId: found, how: "given" };
    unknown = true;
  } else if (asked !== undefined && asked !== "none") {
    unknown = true;
  }
  const external = externalId(meta);
  if (external) return { chatId: await chats.forExternal("chatgpt", external), how: "external" };
  if (asked === "none") return { chatId: null, how: "none" };
  if (tool === "course_state") return { chatId: await chats.start(client), how: "started" };
  if (!isWrite(tool, args)) return { chatId: null, how: "absent" };
  return unknown ? { refuse: "chat-id-unknown", message: UNKNOWN_CHAT } : { refuse: "chat-id-missing", message: MISSING_CHAT };
}
```

- [ ] **Step 4: Wire it into `src/lib/connector/mcp.ts`**
  - Import `CHAT_ID_PROPERTY`, `resolveChat` and the types from `./chat.ts`.
  - Every tool's `inputSchema.properties` gains `chatId: CHAT_ID_PROPERTY`. Do this once, where the exported tool list is built, and don't edit each tool. Wrap `TOOLS` as `TOOLS.map((t) => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, chatId: CHAT_ID_PROPERTY } } }))`, and use that list in `toolsFor`. A tool whose schema has `additionalProperties: false` still accepts `chatId`, since it's now listed.
  - Change the `handleRpc` signature as in Interfaces. Inside it, call `const toolsAt = typeof tools === "function" ? tools : () => tools;`. `initialize` and `tools/list` use `toolsAt(null)`.
  - For `tools/call` when `chats` is given:

    ```ts
    const name = typeof params.name === "string" ? params.name : "";
    const args = isObject(params.arguments) ? { ...params.arguments } : {};
    const chat = await resolveChat(name, args, params._meta, chats, client ?? null);
    if ("refuse" in chat) {
      observe({ kind: "chat", tool: params.name, how: chat.refuse, chatId: null });
      observe({ kind: "tool-fail", tool: params.name, outcome: "refused", code: chat.refuse });
      return result(req.id, { content: [{ type: "text", text: JSON.stringify({ error: chat.message }) }], isError: true });
    }
    observe({ kind: "chat", tool: params.name, how: chat.how, chatId: chat.chatId });
    delete args.chatId;
    const out = await callTool({ ...params, arguments: args }, toolsAt(chat.chatId), session, observe, chat.chatId);
    ```

    Without `chats`, strip `chatId` the same way and call `callTool(params, toolsAt(null), session, observe, null)`. Keep the existing `tool-fail` observation after `callTool`.
  - `callTool` gains a `chatId: string | null` parameter. In `course_state`, both branches (list and one course) add `chatId` to the result when it isn't null: `toolText({ ...(chatId ? { chatId } : {}), courses, preferences })` and `toolText({ ...(chatId ? { chatId } : {}), ...state })`.
  - Add the `chat` member to `RpcObservation` as in Interfaces.
  - Use the file's existing `result`/`toolText` helpers, whatever their exact names, not new ones.

- [ ] **Step 5: Run the tests and see them pass**

Run: `node --test tests/connector/chat.test.ts tests/connector/mcp.test.ts tests/connector/observe.test.ts`
Expected: PASS, old cases included.

- [ ] **Step 6: Typecheck, lint, commit**

```bash
npx tsc --noEmit && npx eslint src/lib/connector/chat.ts src/lib/connector/mcp.ts tests/connector/chat.test.ts tests/connector/mcp.test.ts
git add src/lib/connector/chat.ts src/lib/connector/mcp.ts tests/connector/chat.test.ts tests/connector/mcp.test.ts
git commit -m "Connector: chatId on every tool; course_state hands one out, a write without one is refused once, \"none\" goes through untagged"
```

---

### Task 5: The route: chats, the header client, log fields

**Files:**
- Modify: `src/app/api/mcp/[token]/route.ts`
- Test: the connector route's test. Find it with `ls tests/server | grep -i -E "mcp|connector"`; create `tests/server/mcp-route.test.ts` modelled on `tests/server/evidence-route.test.ts` if none exists.

**Interfaces:**
- Consumes: `chatStore` (Task 3), `handleRpc`'s new parameters and the `chat` observation (Task 4), `adminClient({ chatId })`, and `connectorClient` from `src/lib/logs/events.ts`.

- [ ] **Step 1: Write the failing route test.** Call `POST` with a valid test token and a `log_evidence` call carrying `chatId: "none"` (set up the token the way the existing route test does). Assert that:
  - the captured log lines include a `connector.chat-none` line at level `warn`, with `reason: "chat-none"`, `data.tool: "log_evidence"` and the student's id;
  - no captured line contains the call's `note` or `response` text.

  A second case sends `log_evidence` with no `chatId`. Assert the reply is `isError` and the `connector.tool-fail` line has `reason: "chat-id-missing"`. Use the log-capture helper the evidence route test uses (`grep -n "capture\|logLines" tests/server/evidence-route.test.ts`).

- [ ] **Step 2: Run it and see it fail.**

- [ ] **Step 3: Implement in the route**, replacing the `handleRpc` call:

```ts
const client = (() => {
  const c = connectorClient(request.headers.get("user-agent"));
  return c === "other" ? null : c;
})();
const chats = chatStore(db, studentId, linkId);
const reply = await log.step("rpc", () => handleRpc(raw, (chatId) => connectorTools(chatId ? adminClient({ chatId }) : db, studentId), session, (o) => {
  if (o.kind === "chat") {
    log.set({ chatHow: o.how, ...(o.chatId ? { chatId: o.chatId } : {}) });
    if (o.how === "none") {
      logEvent("warn", "connector.chat-none", { source: "connector", userId: studentId, provider: "connector", route: "/api/mcp/[token]", ids: { linkId }, reason: "chat-none", data: { tool: typeof o.tool === "string" ? o.tool.slice(0, 64) : "unknown" } });
    }
    return;
  }
  // ...the existing branches, unchanged
}, chats, client));
```

  - Check `connectorClient`'s return type (`"claude" | "chatgpt" | "other"`) and `log.set`'s accepted keys. If `requestLog` only takes known fields, add `chatId` and `chatHow` the way other fields are declared in `src/lib/server/log.ts`.
  - Update the route's header comment: the route still never uses MCP sessions, and a chat is Orca's own id (`src/lib/connector/chat.ts`).

- [ ] **Step 4: Run the test and see it pass**, then `npx tsc --noEmit` and `npx eslint` on the changed files.

- [ ] **Step 5: Commit**

```bash
git add "src/app/api/mcp/[token]/route.ts" tests/server/mcp-route.test.ts
git commit -m "MCP route: resolve the call's chat, give the tools a client that names it, log chat-none and refusals"
```

---

### Task 6: `chat_recap`

**Files:**
- Create: `src/lib/connector/recap.ts` (pure)
- Create: `src/lib/server/connector/recap.ts`
- Modify: `src/lib/connector/mcp.ts` (the tool, the `ConnectorTools.chatRecap` method, dispatch)
- Modify: `src/lib/server/connector.ts` (`chatRecap` in `connectorTools`)
- Modify: `src/lib/logs/events.ts` (`CONNECTOR_TOOLS` gains `"chat_recap"`)
- Test: `tests/connector/recap.test.ts`, plus a dispatch case in `tests/connector/mcp.test.ts`

**Interfaces:**
- Consumes:
  - `replayObjective(objectiveId, events, options)` and `stateAt(objectiveId, acc, now)` from `src/lib/mastery/objective-state.ts`;
  - `ObjectiveStateOptions` (`hasMechanismQuestions`, `dayKey`);
  - `eventFromRow` from `src/lib/supabase/rows.ts`.
- Produces (pure, `src/lib/connector/recap.ts`):

  ```ts
  import type { EvidenceEvent, ObjectiveStatus } from "../mastery/types.ts";
  import type { ObjectiveStateOptions } from "../mastery/objective-state.ts";

  export interface ChangeRow { table: string; rowId: string; op: "update" | "delete"; columns: string[]; before: Record<string, unknown>; after: Record<string, unknown>; at: string }
  export interface Point { status: ObjectiveStatus; recall: number | null }
  export interface MasteryMove { objectiveId: string; name: string; before: Point; after: Point; answers: { right: number; partial: number; missed: number } }
  export interface ChatRecap {
    chat: { id: string; startedAt: string; lastCallAt: string; client: "claude" | "chatgpt" | null; link: string | null };
    courses: Array<{
      courseId: string;
      name: string;
      weakSpots: { added: Array<{ objectiveId: string; name: string; topic: string }>; flagged: Array<{ objectiveId: string; name: string; strength: "check" | "struggled" }> };
      mastery: MasteryMove[];
      added: { questions: number; materials: Array<{ id: string; name: string }>; topics: Array<{ id: string; name: string }>; exams: Array<{ id: string; title: string; date: string }>; sittings: number; problems: number; work: number; signals: number };
      changes: string[];
    }>;
    account: { changes: string[] };
    timerMinutes: number;
    more: number;
  }
  export function changeLabel(c: ChangeRow, names: ReadonlyMap<string, string>): string;
  export function masteryMove(objectiveId: string, name: string, events: readonly EvidenceEvent[], chatStart: string, chatEventIds: ReadonlySet<string>, now: Date, options: ObjectiveStateOptions): MasteryMove;
  ```

- Produces (`ConnectorTools`): `chatRecap(chatId: string, courseId?: string): Promise<ChatRecap | { error: string }>`.

- [ ] **Step 1: Write the failing pure tests** `tests/connector/recap.test.ts`:
  - `changeLabel`:
    - an exams update of `title` gives `Exam renamed "Midterm 1" → "Midterm 2"`;
    - of `date` gives `Exam "Midterm 2" moved to 2026-12-21`;
    - of `cramming` true gives `Started cramming for "Midterm 2"`;
    - of `scope` gives `Changed what "Midterm 2" covers`;
    - an exams delete gives `Removed exam "Midterm 2"`;
    - a topics update of `review` to `confirmed` gives `Confirmed topic "Caches"`; to `archived` gives `Rejected topic "Caches"`;
    - `merged_into` set gives `Merged topic "Caches" into "Memory"`, with the names looked up in `names`;
    - the same three for objectives;
    - a courses update of `name` gives `Renamed course "A" → "B"`;
    - `schedule` gives `Changed "B"'s class times or review days`;
    - `orca_notes` gives `Changed "B"'s Notes for Orca`;
    - `review_config` gives `Changed "B"'s review settings`;
    - profiles `orca_notes`, `marker_notes` and `default_review_config` give `Changed your Notes for Orca`, `Changed how you mark confusion in your notes` and `Changed your default review settings`;
    - an unknown column gives `Changed <table> (<column>)`.

    Use the row's name from `before.name`/`before.title`, or `names.get(rowId)` when the column wasn't kept.
  - `masteryMove`:
    - with one `flag` (struggled) event before the chat and a wrong then a right answer in the chat (both ids in `chatEventIds`), `before.status` is the replay of the events before `chatStart`, `after` is the replay of all events, and `answers` is `{ right: 1, partial: 0, missed: 1 }`;
    - an objective with no events before the chat starts at `unseen`.

    Build events with the factories the mastery tests use (`grep -ln "kind: \"answer\"" tests/mastery/*.ts | head -2`).

- [ ] **Step 2: Run them and see them fail.**

- [ ] **Step 3: Implement `src/lib/connector/recap.ts`.**
  - `masteryMove`:
    - `before = stateAt(id, replayObjective(id, events.filter(e => Date.parse(e.at) < Date.parse(chatStart)), options), new Date(chatStart))`;
    - `after = stateAt(id, replayObjective(id, events, options), now)`;
    - `answers` counts the chat's own answer events by `e.score` (1 right, 0 missed, anything else partial). Check `AnswerEvent`'s field name in `src/lib/mastery/types.ts` and use it.
    - `recall` comes from the state's own field (`ObjectiveState.recall`, as `src/lib/server/connector.ts:211` reads it), else `null`.
  - `changeLabel` is a `switch` on `table` with the labels above.

- [ ] **Step 4: Implement `src/lib/server/connector/recap.ts`**: `chatRecap(db, ownerId, chatId, courseId?)`. Every query is `.eq("owner_id", ownerId)`. Reads:
  1. `connector_chats` row (`id, first_call_at, last_call_at, client, connector_token_id`). Missing gives `{ error: "No such chat." }`. Look up `connector_tokens.name` for `link`.
  2. In parallel, each `.eq("chat_id", chatId)`, with `.eq("course_id", courseId)` when given:
     - `evidence_events` (all columns `eventFromRow` needs);
     - `objectives` (`id, name, topic_id, course_id, added_by`);
     - `topics` (`id, name, course_id`);
     - `questions` (count per course: `select course_id`);
     - `materials` (`id, filename, course_id`);
     - `exams` (`id, title, date, course_id`);
     - `study_sessions` and `problem_attempts` (count per course);
     - `study_timers` (`started_at, ended_at`, minutes summed with the timer's 4-hour cap from `src/lib/study-timer.ts`);
     - `connector_changes` (ordered by `at`).

     Page with `.range` in 1,000-row steps up to 5,000 evidence rows. Past that, set `more` and stop.
  3. Weak spots:
     - `added` = chat objectives with `added_by` set by the chat. Check the column's values in `20261211090000_weak_spots_from_chat.sql`.
     - `flagged` = the chat's `confusion` events (`flag_source` `connector` gives `check`, `connector-struggled` gives `struggled`, as `src/lib/mastery/flags.ts` names them).
  4. Mastery: for the distinct objective ids in the chat's `answer`, `work` and `signal` events, at most 100:
     - read all their evidence (`.in("objective_id", ids)`, paged);
     - read whether each has a mechanism-tier question (`questions` `.in("objective_id", ids).eq("tier", "mechanism")`);
     - read the student's timezone (`profiles.timezone`, for `dayKey: dayKeyIn(tz)`);
     - call `masteryMove` per objective.
  5. Names: the courses, topics and objectives that the changes and moves refer to, in one query each.
  6. Changes on `profiles` go to `account.changes`; the rest go to their course by reading the row's `course_id`. For a `courses` row, the course is its own id. For topics, objectives and exams, read `course_id` with the names query.
  7. Lists past 50 entries are cut, and the cut count is added to `more`.

  A thrown Supabase error becomes `throw new Error(\`Couldn't read the chat's <what>: ${error.message}\`)`. The route already logs a thrown tool error as `connector.tool-fail` `threw`.

- [ ] **Step 5: Add the tool in `mcp.ts`.**
  - Add the tool:

    ```ts
    {
      name: "chat_recap",
      description: "Recap of this chat's study session from Orca: weak spots found or added, how each objective's mastery moved since the chat started (and the answers behind it), and what the chat added or changed in Orca. Pass this chat's chatId. Read only.",
      inputSchema: { type: "object", properties: { courseId: { ...UUID, description: "Only this course (optional)." } }, additionalProperties: false },
    }
    ```

  - Dispatch: validate `courseId` (`isUuid` when given). If `chatId` is null, return `toolText({ error: "Orca can only recap a chat it gave a chatId to; this call had none. Call course_state for this chat's chatId." }, true)`. Otherwise call `tools.chatRecap(chatId, courseId)`.
  - Add `chatRecap` to `ConnectorTools`, and to every fake `ConnectorTools` in the tests (`grep -rln "ConnectorTools" tests scripts`).
  - Wire it in `src/lib/server/connector.ts` with `chatRecap: (chatId, courseId) => chatRecap(db, ownerId, chatId, courseId)`.
  - Add `"chat_recap"` to `CONNECTOR_TOOLS`.

- [ ] **Step 6: Run the tests and see them pass**: `node --test tests/connector/recap.test.ts tests/connector/mcp.test.ts`, then `npx tsc --noEmit` and `npx eslint` on the changed files.

- [ ] **Step 7: Commit**

```bash
git add src/lib/connector/recap.ts src/lib/server/connector/recap.ts src/lib/connector/mcp.ts src/lib/server/connector.ts src/lib/logs/events.ts tests/connector/recap.test.ts tests/connector/mcp.test.ts
git commit -m "chat_recap: a chat's weak spots, mastery moves since it started, and what it added or changed"
```

---

### Task 7: Instructions, the recap prompt, version 0.9, and the connector check

**Files:**
- Modify: `src/lib/connector/mcp.ts` (`INSTRUCTIONS`, `SERVER_INFO.version`, the `prompts` capability, `prompts/list`, `prompts/get`)
- Modify: `tests/connector/mcp.test.ts`
- Modify: `scripts/check-connector.ts`

- [ ] **Step 1: Write the failing tests** in `tests/connector/mcp.test.ts`:
  - `initialize`'s capabilities include `prompts: { listChanged: false }`, and `serverInfo.version` is `"0.9"`;
  - `prompts/list` returns one prompt named `study-session-recap`;
  - `prompts/get` with that name returns one user message whose text names `chat_recap`;
  - `prompts/get` with another name is a JSON-RPC error `-32602`;
  - `INSTRUCTIONS` mentions `chatId` and `chat_recap`.

- [ ] **Step 2: Run them and see them fail.**

- [ ] **Step 3: Implement.**
  - `SERVER_INFO.version` becomes `"0.9"`.
  - The `initialize` capabilities are `{ tools: { listChanged: false }, prompts: { listChanged: false } }`.
  - In `handleRpc`:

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
    const RECAP_TEXT = "Recap this study session: call Orca's chat_recap with this chat's chatId, then tell me in a few short lines the weak spots found or added, how each objective's mastery moved (and from which answers), and what was added or changed in Orca. Say plainly when nothing moved.";
    ```

  - `INSTRUCTIONS`: after the sentence that says to call `course_state` once per chat, add: "course_state returns chatId: pass it as chatId on every later Orca call in this chat, course_state included. If Orca refuses a call for a missing chatId, follow what the refusal says. When the student asks for a recap of the session, or as they wrap up, call chat_recap and say it in a few lines." Keep the rest unchanged.

- [ ] **Step 4: Add a `chats` flow to `scripts/check-connector.ts`**, and pass `chatId` in the existing flows. The `tool()` helper sends `arguments` as given, so get a chat id once per flow from `course_state` and spread it into each write call's arguments. The new flow, `chatsAndRecap(A, B, link, courseId, objectiveIds)`, runs:
  1. `course_state` with no `chatId` gives a `chatId` (UUID). A second `course_state` with no `chatId` gives a different one (a second chat on the same link).
  2. `log_evidence` with no `chatId` is refused, and the text names `course_state`. Nothing new is in `evidence_events` for the objective (read with the secret key).
  3. `log_evidence` with chat 1, a work event, is recorded. The row's `chat_id` is chat 1 (secret-key read).
  4. `set_exam` (create) with chat 2 stores the exam with `chat_id` chat 2. `set_exam` (rename) with chat 1 writes a `connector_changes` row under chat 1 with `columns` `{title}`.
  5. `log_evidence` with `chatId: "none"` is recorded with `chat_id` null.
  6. B's link with A's chat id is refused (`chat-id-unknown`) on a write.
  7. `chat_recap` with chat 1:
     - `mastery` lists the objective with `answers` or work counted;
     - `changes` includes the exam rename label;
     - `added.exams` doesn't include chat 2's exam.
  8. `chat_recap` with chat 2 lists the exam under `added.exams` and no mastery moves.
  9. `chat_recap` with `chatId: "none"` is an error that names `course_state`.
  10. A ChatGPT-style call (the existing `chatgptStyleClient` flow's client) with `_meta: { "openai/session": "conv-1" }` and no `chatId` is recorded. Two calls with the same `conv-1` share one chat (`connector_chats` count for C with `external_id = 'conv-1'` is 1).

  Call it from `main()` after `reviewAndTimer`.

- [ ] **Step 5: Run.**
  - `node --test tests/connector/mcp.test.ts`: PASS.
  - `npm run locked -- npm run check:connector`: PASS, every flow.
  - `npm run locked -- npm run check:routes`: PASS (the route didn't change shape for other routes).

- [ ] **Step 6: Commit**

```bash
git add src/lib/connector/mcp.ts tests/connector/mcp.test.ts scripts/check-connector.ts
git commit -m "Connector 0.9: chatId in the instructions, a study-session-recap prompt, and a chats-and-recap flow in check:connector"
```

---

### Task 8: Docs and the merge gate

**Files:**
- Modify: `CLAUDE.md`, `docs/TO-DISCUSS.md`, `docs/BACKEND-ROADMAP.md`, `docs/SETUP-HOSTED.md` (§8, only if it lists tools or the version)

- [ ] **Step 1: `CLAUDE.md`.**
  - Add a bullet under "Where things stand": **Chats and the recap (2026-12-12, owner; connector v0.9).** It names:
    - `connector_chats` (migration `20261214090000`);
    - the `x-orca-chat` header and `private.stamp_chat` (`chat_id` on ten tables);
    - `connector_changes` (`20261214090100`);
    - the `chatId` argument, its one refusal, `"none"` and `connector.chat-none`;
    - ChatGPT's `openai/session`;
    - `chat_recap` and the `study-session-recap` prompt;
    - that `session_id` keeps `connector:<day>` (the mastery rules read it).
  - In "What exists", the connector line gains `chat_recap` and the file names `src/lib/connector/chat.ts`, `src/lib/connector/recap.ts`, `src/lib/server/connector/chats.ts`, `src/lib/server/connector/recap.ts`.

- [ ] **Step 2: `docs/TO-DISCUSS.md`.** Add the five assumptions from this plan under a 2026-12-12 heading.

- [ ] **Step 3: `docs/BACKEND-ROADMAP.md`.** Record why the two new tables exist (the CLAUDE.md invariant for new persistence): a chat is the unit of a recap, and MCP sessions don't identify one. Add that `connector_changes` is a connector-only subset of the planned audit log.

- [ ] **Step 4: Run the merge gate**, once, each through the stack lock where CLAUDE.md says so:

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

- [ ] **Step 5: Commit, push and open the PR** (after the subagent review agrees, per the owner's standing rule):

```bash
git add CLAUDE.md docs/TO-DISCUSS.md docs/BACKEND-ROADMAP.md docs/SETUP-HOSTED.md
git commit -m "Docs: connector chats and the recap"
git push -u origin chat-recap
gh pr create --base main --title "Connector 0.9: chats and chat_recap" --body "<summary, the decisions, the assumptions, the checks run>

🤖 Generated with [Claude Code](https://claude.com/claude-code)"
```

---

## Self-review notes

- **Coverage of what the owner asked for:**
  - the chat id handed out by Orca and remembered by the model (Task 4);
  - one refusal, then `"none"` stored as null (Task 4), counted with `connector.chat-none` (Task 5);
  - ChatGPT's id without collisions: separate `external_id`, unique per owner and client (Tasks 1 and 3);
  - first and last call times (Task 1, touched in Task 3);
  - owner-scoped keys and partial indexes, with nulls tolerated (Task 1);
  - `connector_token_id` (Task 1);
  - the recap of weak spots, mastery changes and changes made in the chat (Tasks 2 and 6);
  - everything through the backend (the route and the service-role client; the AI never gets keys).
- **Names used across tasks:** `ChatStore`, `ChatClient`, `resolveChat`, `isWrite`, `CHAT_ID_PROPERTY`, `chatStore`, `adminClient({ chatId })`, `chatRecap`, `ChatRecap`, `changeLabel`, `masteryMove`, `connector_chats`, `connector_changes`, `private.request_chat`, `private.stamp_chat`, `private.log_chat_change`.
- **Risk to verify in Task 1:** `auth.role()` must read `service_role` on the server's requests with the secret key. `20261124090000_staged_upload_pipeline.sql` already relies on this, so `check:connector` (Task 7, step 4.3) confirms the header reaches the trigger end to end.
