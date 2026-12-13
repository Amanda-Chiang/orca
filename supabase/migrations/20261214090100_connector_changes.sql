-- What a chat changed (owner, 2026-12-12): every update or delete the server makes during a chat on the
-- tables the connector edits (courses, topics, objectives, exams, profiles), for the chat's recap. Short
-- fields keep their old and new values; for the rest (notes, scopes, settings) the column name is enough,
-- and the student's text isn't copied. A connector-only subset of the planned audit log (plan 2026-10-27).

-- Takes ACCESS EXCLUSIVE locks on the tables it adds triggers to: fail fast instead of queueing every read behind a slow query.
set lock_timeout = '5s';

create table public.connector_changes (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users on delete cascade,
  chat_id uuid not null,
  course_id uuid,
  at timestamptz not null default now(),
  tool text check (char_length(tool) <= 64),
  request_id text check (char_length(request_id) <= 100),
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

-- A header of the current request, on the server's own (service-role) requests only; null otherwise.
create function private.request_header(name text) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' and current_setting('role', true) is distinct from 'service_role' then return null; end if;
  return nullif(current_setting('request.headers', true), '')::jsonb ->> lower(name);
end $$;
revoke all on function private.request_header(text) from public, anon, authenticated;

create function private.log_chat_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  chat uuid := private.request_chat();
  o jsonb;
  n jsonb;
  kept text[] := array['name', 'title', 'date', 'review', 'merged_into', 'cramming', 'topic_id'];
  noise text[] := array['created_at', 'structure_revision', 'upload_sequence', 'last_active_at', 'chat_id'];
  changed text[];
begin
  if chat is null then return null; end if;
  o := to_jsonb(old);
  n := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  if tg_op = 'UPDATE' then
    select coalesce(array_agg(k order by k), '{}') into changed
      from jsonb_object_keys(o) k where not (k = any(noise)) and o -> k is distinct from n -> k;
    if cardinality(changed) = 0 then return null; end if;
  else
    changed := '{}';
  end if;
  insert into public.connector_changes (owner_id, chat_id, course_id, tool, request_id, table_name, row_id, op, columns, before, after)
  values (
    (o ->> 'owner_id')::uuid, chat,
    case tg_table_name when 'courses' then (o ->> 'id')::uuid when 'profiles' then null else (o ->> 'course_id')::uuid end,
    left(private.request_header('x-orca-tool'), 64), left(private.request_header('x-request-id'), 100),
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
