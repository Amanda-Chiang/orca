-- Model-call reservations stop timing out (2026-12-08). Uploads failed with "The map step failed:
-- Pipeline reserve_call: canceling statement due to statement timeout".
--
-- Why: pipeline_reserve_call took the student's advisory lock and then ran the full task check
-- (private.pipeline_task), which locks the course row, the run and the task FOR UPDATE. The course
-- row is also locked by every other task RPC of that course (heartbeats, checkpoints with page text),
-- by save_structure and by the structure commit, whose revision trigger updated the course row once
-- per changed topic, objective and relation. So one slow holder of the course row stalled the
-- reservation, which held the student's advisory lock, so every other model call of that student
-- (five files preparing at once, each with its parts) queued behind it until PostgREST's statement
-- timeout cancelled one, and a cancelled reservation failed the upload instead of waiting.
--
-- Now:
-- 1. The reservation checks the task is live without locking anything (private.pipeline_task_live).
--    A stop or delete racing a reservation costs at most one model call: every commit still runs
--    the locking check, so the late result is refused as before.
-- 2. Lock waits inside the reservation are bounded (lock_timeout 2 s) and answered as a deferral
--    ('busy'), which the worker treats as waiting, not failing.
-- 3. The revision trigger bumps a course's structure_revision once per transaction, not once per
--    row: the snapshot check only needs it to differ, and a 300-objective commit no longer writes
--    300 versions of the course row while holding it.
-- Everything else in pipeline_reserve_call is as in 20261124160000 (replaced in place, so its
-- service-role-only privileges stay).

create function private.pipeline_task_live(payload jsonb) returns void language plpgsql stable set search_path='' as $$
declare t public.pipeline_tasks;
begin
 select * into t from public.pipeline_tasks where id=(payload->>'taskId')::uuid;
 if t.id is null or t.owner_id<>(payload->>'ownerId')::uuid or t.token is distinct from (payload->>'token')::uuid or t.state not in ('running','dispatched') or t.lease_until<now() then raise exception 'Stale pipeline attempt' using errcode='40001'; end if;
 if not exists(select 1 from public.courses where id=t.course_id and owner_id=t.owner_id and deleted_at is null) then raise exception 'Course deleted' using errcode='40001'; end if;
 if exists(select 1 from public.pipeline_runs where id=t.run_id and status in ('failed','done'))
  or not exists(select 1 from public.materials where id=t.material_id and status='ready') then raise exception 'Pipeline cancelled or material removed' using errcode='40001'; end if;
end; $$;
revoke all on function private.pipeline_task_live(jsonb) from public,anon,authenticated;

create or replace function public.pipeline_reserve_call(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare o uuid=(payload->>'ownerId')::uuid; day timestamptz=(payload->>'dayStart')::timestamptz; utc timestamptz=(payload->>'utcStart')::timestamptz; spent bigint; held bigint; lost bigint; lost_usd numeric; dollars numeric; reserved numeric; amount bigint=(payload->>'tokens')::bigint; price numeric=(payload->>'usd')::numeric; cap numeric=(payload->>'globalCap')::numeric; rid uuid=(payload->>'id')::uuid; slots integer;
begin
 if amount<0 or price<0 or day is null or utc is null then raise exception 'Invalid reservation'; end if;
 -- A busy lock is a wait, never a failure: give up after 2 s and let the worker try again shortly.
 perform set_config('lock_timeout','2s',true);
 begin
  -- Lock order: the student's tokens, then the global dollar lock. No row locks: the task check reads.
  perform pg_advisory_xact_lock(hashtextextended(o::text,32));
  if payload ? 'taskId' then perform private.pipeline_task_live(payload); end if;
  if payload ? 'runToken' and not exists(select 1 from public.pipeline_runs where id=(payload->>'runId')::uuid and owner_id=o and execution_token=(payload->>'runToken')::uuid and status='running') then raise exception 'Writer replaced before model call' using errcode='40001'; end if;
  perform pg_advisory_xact_lock(91337001);
 exception when lock_not_available then
  return jsonb_build_object('ok',false,'reason','busy','message','Waiting for a free slot to call the AI. It continues by itself shortly.');
 end;
 update public.pipeline_call_reservations set state='unknown' where state='active' and lease_until<now();
 -- An unknown hold whose usage was metered after all (a cut-off reply) is counted in model_usage: release it.
 update public.pipeline_call_reservations r set state='settled' where r.state='unknown' and r.utc_start>=utc-interval '1 day' and exists(select 1 from public.model_usage u where u.attempt_id=r.id);
 -- Every call, grading included, takes a provider slot (ORCA_MODEL_CONCURRENCY) and the budgets.
 -- The last 4 slots are kept for grading. Other calls stop at slots - 4, at least 1.
 slots=coalesce((payload->>'providerSlots')::integer,20);
 if coalesce(payload->>'kind','') <> 'grade' then slots=greatest(1,slots-4); end if;
 if (select count(*) from public.pipeline_call_reservations where state='active')>=slots then
  return jsonb_build_object('ok',false,'reason','capacity','message','Waiting for a free slot to call the AI. It continues by itself shortly.');
 end if;
 select coalesce(sum(input_tokens::bigint+output_tokens+cache_write_tokens+cache_read_tokens),0) into spent from public.model_usage where owner_id=o and at>=day;
 -- A lost reply (unknown) was probably paid for: it counts as spent. Calls still running (active) are only held.
 select coalesce(sum(tokens) filter (where state='unknown'),0), coalesce(sum(tokens) filter (where state='active'),0) into lost, held from public.pipeline_call_reservations where owner_id=o and day_start=day and state in ('active','unknown');
 if spent+lost+amount>2000000 then return jsonb_build_object('ok',false,'reason','daily-tokens','message','Today''s AI allowance is used up. Orca builds this when it resets tomorrow, and it appears here.'); end if;
 if spent+lost+held+amount>2000000 then return jsonb_build_object('ok',false,'reason','held','message','Waiting for your other files'' AI calls to finish, so today''s AI allowance isn''t overspent. It continues by itself shortly.'); end if;
 select coalesce(sum(cost_usd),0) into dollars from public.model_usage where at>=utc;
 select coalesce(sum(usd) filter (where state='unknown'),0), coalesce(sum(usd) filter (where state='active'),0) into lost_usd, reserved from public.pipeline_call_reservations where utc_start=utc and state in ('active','unknown');
 if cap is not null and dollars+lost_usd+price>cap then return jsonb_build_object('ok',false,'reason','global-budget','message','Orca''s AI budget for today is used up. Orca builds this when it resets tomorrow, and it appears here.'); end if;
 if cap is not null and dollars+lost_usd+reserved+price>cap then return jsonb_build_object('ok',false,'reason','held','message','Waiting for other AI calls to finish, so Orca''s AI budget for today isn''t overspent. It continues by itself shortly.'); end if;
 insert into public.pipeline_call_reservations(id,owner_id,run_id,task_id,task_token,day_start,utc_start,tokens,usd,kind,lease_until) values(rid,o,(payload->>'runId')::uuid,(payload->>'taskId')::uuid,(payload->>'token')::uuid,day,utc,amount,price,payload->>'kind',now()+interval '12 minutes') on conflict do nothing;
 return jsonb_build_object('ok',true);
end; $$;

-- The budget sums scan these without an index once the table has a month of rows.
create index if not exists pipeline_call_reservations_open on public.pipeline_call_reservations(utc_start,state) where state in ('active','unknown');

create or replace function private.pipeline_revision() returns trigger language plpgsql security definer set search_path='' as $$
declare course uuid=coalesce(new.course_id,old.course_id); mark text='orca.rev_'||replace(coalesce(new.course_id,old.course_id)::text,'-','');
begin
 if TG_OP='UPDATE' and (to_jsonb(new)-'pos_x'-'pos_y'-'sort_order') = (to_jsonb(old)-'pos_x'-'pos_y'-'sort_order') then return new; end if;
 -- Once per transaction and course is enough: a snapshot only checks the revision moved.
 if current_setting(mark,true) is distinct from txid_current()::text then
  update public.courses set structure_revision=structure_revision+1 where id=course;
  perform set_config(mark,txid_current()::text,true);
 end if;
 return coalesce(new,old);
end; $$;
