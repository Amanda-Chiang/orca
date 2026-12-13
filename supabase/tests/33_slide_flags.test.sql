begin;
create extension if not exists pgtap with schema extensions;
select plan(22);
\set A aaaaaaaa-0000-4000-8000-000000000251
\set course c0000000-0000-4000-8000-000000000251
\set topic e0000000-0000-4000-8000-000000000251
\set obj1 f0000000-0000-4000-8000-000000000251
\set obj2 f1000000-0000-4000-8000-000000000251
\set mat d0000000-0000-4000-8000-000000000251
insert into auth.users(id,email) values (:'A','slide-batch@example.test');
insert into public.courses(id,owner_id,slug,name,short,variant,pos_x,pos_y,review_config) values (:'course',:'A','slide-batch','Slides','S','ald',0,0,'{}');
insert into public.topics(id,owner_id,course_id,name,review,sort_order,pos_x,pos_y) values (:'topic',:'A',:'course','Adders','confirmed',0,0,0);
insert into public.objectives(id,owner_id,course_id,topic_id,name,description,origin,review) values
 (:'obj1',:'A',:'course',:'topic','One','','inferred','confirmed'),(:'obj2',:'A',:'course',:'topic','Two','','inferred','confirmed');
-- A ten-item batch makes a failure on the final item prove rollback of nine prior writes.
insert into public.objectives(id,owner_id,course_id,topic_id,name,description,origin,review)
 select format('f%s000000-0000-4000-8000-000000000251',n)::uuid, :'A', :'course', :'topic', 'Extra '||n, '', 'inferred', 'confirmed'
 from generate_series(2,9) n;
insert into public.materials(id,owner_id,course_id,filename,type,status) values (:'mat',:'A',:'course','slides.pdf','Lecture','ready');
insert into public.material_pages(owner_id,material_id,n,text) values (:'A',:'mat',1,'Adders');
create temporary table batch_context as select public.slide_flags_context(:'A',:'course',:'mat','{}') as ctx;
create temporary table batch_writes as select jsonb_agg(jsonb_build_object(
 'event',jsonb_build_object('id',case when o.id=:'obj1' then 'b0000000-0000-4000-8000-000000000251' when o.id=:'obj2' then 'b1000000-0000-4000-8000-000000000251' else md5('batch-'||o.id::text) end,
 'kind','confusion','at',now(),'course_id',:'course','topic_id',:'topic','objective_id',o.id,'material_id',:'mat','flag_source','slide','page',1),
 'objective',o.id,'accumulator',jsonb_build_object('lastAt',now(),'inRotation',true),'expected_version',0,'rules_version',5) order by o.id) as writes
 from public.objectives o where course_id=:'course';
select ok((select ctx->'structure' is not null from batch_context),'context includes course structure');
select is(public.slide_flags_context('aaaaaaaa-0000-4000-8000-000000000252',:'course',:'mat','{}'),null::jsonb,'context refuses another owner');
select ok(not has_function_privilege('authenticated','public.commit_slide_flags(uuid,uuid,uuid,bigint,jsonb,jsonb)','execute'),'browser cannot commit flags directly');
select ok(not has_function_privilege('authenticated','public.slide_flags_context(uuid,uuid,uuid,uuid[])','execute'),'browser cannot read server context directly');

-- Fail on the FINAL item, after nine items have already written: nothing may survive.
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),
 (select jsonb_set(writes,'{9,expected_version}','99') from batch_writes)), '40001',null,'final version conflict aborts the whole batch');
select is((select count(*) from public.evidence_events where course_id=:'course'),0::bigint,'no partial evidence after conflict');
select is((select count(*) from public.objective_state where course_id=:'course'),0::bigint,'no partial snapshots after conflict');
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),
 (select jsonb_set(writes,'{9,event,page}','99') from batch_writes)), '22023',null,'invalid final page rolls back the other nine flags');
select is((select count(*) from public.evidence_events where course_id=:'course'),0::bigint,'no partial evidence after invalid page');
select is((select count(*) from public.objective_state where course_id=:'course'),0::bigint,'invalid final page leaves no partial snapshots');
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,-1,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->'structure' from batch_context),(select writes from batch_writes)), '40001',null,'stale structure revision refused');
-- Fail inside record_evidence, after it has updated the final snapshot. Both that snapshot
-- and all preceding events/snapshots must roll back, including PostgreSQL query cancellation.
create function pg_temp.fail_last_slide() returns trigger language plpgsql as $$
begin
 if new.objective_id='f9000000-0000-4000-8000-000000000251'::uuid then
   if current_setting('orca.slide_failure',true)='timeout' then
     raise exception 'simulated statement timeout on final flag' using errcode='57014';
   elsif current_setting('orca.slide_failure',true)='constraint' then
     raise exception 'simulated constraint failure on final flag' using errcode='23514';
   end if;
 end if;
 return new;
end;
$$;
create trigger test_last_slide_failure before insert on public.evidence_events for each row execute function pg_temp.fail_last_slide();
select set_config('orca.slide_failure','timeout',true);
do $$
begin
 perform public.commit_slide_flags('aaaaaaaa-0000-4000-8000-000000000251','c0000000-0000-4000-8000-000000000251','d0000000-0000-4000-8000-000000000251',
   (select (ctx->>'revision')::bigint from batch_context),(select ctx->'structure' from batch_context),(select writes from batch_writes));
 raise exception 'Expected query cancellation';
exception when query_canceled then
 perform set_config('orca.slide_timeout_caught','yes',true);
end;
$$;
select is(current_setting('orca.slide_timeout_caught',true),'yes','cancellation propagates out of the batch');
select is((select count(*) from public.evidence_events where course_id=:'course'),0::bigint,'timeout leaves no evidence from any of ten flags');
select is((select count(*) from public.objective_state where course_id=:'course'),0::bigint,'timeout leaves no partial snapshots');
select set_config('orca.slide_failure','constraint',true);
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),(select writes from batch_writes)), '23514',null,'final insert failure propagates');
select is((select count(*) from public.evidence_events where course_id=:'course'),0::bigint,'final insert failure rolls back all nine preceding flags');
select is((select count(*) from public.objective_state where course_id=:'course'),0::bigint,'final insert failure rolls back all ten snapshot writes');
select set_config('orca.slide_failure','',true);
select lives_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),(select writes from batch_writes)),'valid batch commits');
select is((select count(*) from public.evidence_events where course_id=:'course'),10::bigint,'all ten evidence events saved');
select is((select count(*) from public.objective_state where course_id=:'course' and version=1 and accumulator->>'inRotation'='true'),10::bigint,'all ten snapshots saved');
select is(jsonb_array_length(public.slide_flags_context(:'A',:'course',:'mat',array['b0000000-0000-4000-8000-000000000251','b1000000-0000-4000-8000-000000000251']::uuid[])->'existing'),2,'retries can find the committed event IDs');
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,'aaaaaaaa-0000-4000-8000-000000000252',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),(select writes from batch_writes)), '42501',null,'another owner cannot commit');
select * from finish();
rollback;
