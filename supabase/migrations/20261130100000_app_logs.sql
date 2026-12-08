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
