-- Chats from the connector (owner, 2026-12-12): one row per chat. Orca mints the id and hands it out in
-- course_state; the model passes it as chatId on every call; ChatGPT's own conversation id maps to one in
-- external_id. The student says which course the chat is for (course_id), or that Orca is off for it
-- (off_at). The route sends the id as the x-orca-chat header on the service-role client, and a trigger
-- copies it into chat_id on every row the server inserts during that call, for the chat's recap. App
-- writes carry no header (and a student's session is ignored), so their chat_id is null.

-- Rollout: everything here changes only the catalog (a nullable column with no default, foreign keys NOT VALID,
-- triggers), so the ten tables' locks are held for milliseconds and none of them is scanned (only connector_tokens, a few
-- rows, gets an index for its new unique key). The foreign
-- keys are validated by 20261214090200, under a lock that doesn't block reads or writes. Still, fail fast rather
-- than queue every read behind a slow query while waiting for a lock.
set lock_timeout = '5s';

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
    -- NOT VALID: enforced on every new row at once; the existing rows (all null) are checked by 20261214090200.
    -- No chat_id index: the recap's reads name the student (and course), which these tables already index.
    execute format('alter table public.%I add constraint %I foreign key (chat_id, owner_id) references public.connector_chats (id, owner_id) not valid', t, t || '_chat_fkey');
    execute format('create trigger stamp_chat before insert or update on public.%I for each row execute function private.stamp_chat()', t);
  end loop;
end $$;
