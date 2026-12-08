-- Model-call reservations don't lock the course (2026-12-08): "The map step failed: Pipeline
-- reserve_call: canceling statement due to statement timeout". The two-session wait itself was
-- checked by hand with two psql sessions (see the PR); here, what one session can see.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();
insert into auth.users(id,email) values('aaaaaaaa-0000-4000-8000-000000000311','stage31@example.com');
insert into public.courses(id,owner_id,slug,name,short,variant,pos_x,pos_y) values('c0000000-0000-4000-8000-000000000311','aaaaaaaa-0000-4000-8000-000000000311','stage31','Stage','ST','ald',0,0);

-- The structure revision moves once per transaction, however many rows change.
create temp table rev(n bigint);
insert into rev select structure_revision from public.courses where id='c0000000-0000-4000-8000-000000000311';
insert into public.topics(id,owner_id,course_id,name,review,sort_order,pos_x,pos_y)
 select gen_random_uuid(),'aaaaaaaa-0000-4000-8000-000000000311','c0000000-0000-4000-8000-000000000311','Topic '||i,'confirmed',i,0,0 from generate_series(1,5) i;
select is((select structure_revision from public.courses where id='c0000000-0000-4000-8000-000000000311'),(select n+1 from rev),'five new topics bump the revision once in one transaction');
select is((select count(*) from public.topics where course_id='c0000000-0000-4000-8000-000000000311'),5::bigint,'the topics are saved');

-- A stale task is still refused, without the locking check.
select throws_ok($$select public.pipeline_reserve_call('{"ownerId":"aaaaaaaa-0000-4000-8000-000000000311","taskId":"a0000000-0000-4000-8000-000000000399","token":"a0000000-0000-4000-8000-000000000398","id":"a0000000-0000-4000-8000-000000000397","dayStart":"2026-12-08T00:00:00Z","utcStart":"2026-12-08T00:00:00Z","tokens":10,"usd":0.001}')$$,'40001',null,'a reservation for a task that is gone is refused');
select ok(not has_function_privilege('authenticated','private.pipeline_task_live(jsonb)','EXECUTE'),'browser cannot call the task check');

select * from finish();
rollback;
