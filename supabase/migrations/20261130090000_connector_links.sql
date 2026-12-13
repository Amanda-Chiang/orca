-- Named AI connector links (spec docs/superpowers/specs/2026-11-30-connector-links-design.md):
-- any number per student, each with a name the student types, disconnected one at a time. Disconnect
-- is a soft delete: the row stays with disconnected_at set and its hash never signs in again.
-- Deploy note: the code that writes names must follow this migration; rolling that code back after it
-- is unsafe (the old code reads one row per student and ignores disconnected_at). Roll forward.

alter table public.connector_tokens
  add column id uuid not null default gen_random_uuid(),
  add column name text,
  add column disconnected_at timestamptz;

-- A link made before names existed keeps working and is listed as "Unnamed".
update public.connector_tokens set name = 'Unnamed' where name is null;

alter table public.connector_tokens
  alter column name set not null,
  add constraint connector_tokens_name_check check (char_length(name) between 1 and 40 and name = btrim(name));

alter table public.connector_tokens drop constraint connector_tokens_pkey;
alter table public.connector_tokens add primary key (id);
alter table public.connector_tokens alter column owner_id set not null;
create index connector_tokens_owner_idx on public.connector_tokens (owner_id);

-- A student's active links have distinct names, case ignored; a disconnected link's name is free again.
-- The server maps a violation of this index (by name) to "You already have a link called that."
create unique index connector_tokens_owner_name_active on public.connector_tokens (owner_id, lower(name)) where disconnected_at is null;

comment on column public.connector_tokens.name is 'What the student calls the link (e.g. Claude, ChatGPT): 1-40 characters, trimmed, unique among their active links.';
comment on column public.connector_tokens.disconnected_at is 'Set by Disconnect (soft delete). A disconnected link never authenticates; it is hidden from Settings.';

-- The admin users table counts only links that still work.
create or replace function public.admin_users() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.owner_id,
    'name', p.name,
    'email', u.email,
    'joined', p.created_at,
    'last_active', p.last_active_at,
    'is_admin', p.is_admin,
    'courses', (select count(*) from public.courses c where c.owner_id = p.owner_id and c.deleted_at is null),
    'uploads', (select count(*) from public.materials m where m.owner_id = p.owner_id and m.status <> 'removed'),
    'pages', (select count(*) from public.material_pages g where g.owner_id = p.owner_id),
    'answers', (select count(*) from public.evidence_events e where e.owner_id = p.owner_id and e.kind = 'answer'),
    'thumbs_down', (select count(*) from public.question_feedback f where f.owner_id = p.owner_id and f.rating = 'down'),
    'spend', (select coalesce(sum(x.cost_usd), 0) from public.model_usage x where x.owner_id = p.owner_id),
    'connector', exists (select 1 from public.connector_tokens t where t.owner_id = p.owner_id and t.disconnected_at is null),
    'canvas', exists (select 1 from public.canvas_connections k where k.owner_id = p.owner_id)
  ) order by p.created_at, p.owner_id), '[]'::jsonb)
  from public.profiles p left join auth.users u on u.id = p.owner_id;
$$;
revoke execute on function public.admin_users() from public, anon, authenticated;
