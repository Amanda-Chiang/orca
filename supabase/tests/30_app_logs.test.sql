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
