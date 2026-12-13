begin;
create extension if not exists pgtap with schema extensions;
select plan(15);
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
insert into public.materials(id,owner_id,course_id,filename,type,status) values (:'mat',:'A',:'course','slides.pdf','Lecture','ready');
insert into public.material_pages(owner_id,material_id,n,text) values (:'A',:'mat',1,'Adders');
create temporary table batch_context as select public.slide_flags_context(:'A',:'course',:'mat','{}') as ctx;
create temporary table batch_writes as select jsonb_agg(jsonb_build_object(
 'event',jsonb_build_object('id',case when o.id=:'obj1' then 'b0000000-0000-4000-8000-000000000251' else 'b1000000-0000-4000-8000-000000000251' end,
 'kind','confusion','at',now(),'course_id',:'course','topic_id',:'topic','objective_id',o.id,'material_id',:'mat','flag_source','slide','page',1),
 'objective',o.id,'accumulator',jsonb_build_object('lastAt',now(),'inRotation',true),'expected_version',0,'rules_version',5) order by o.id) as writes
 from public.objectives o where course_id=:'course';
select ok((select ctx->'structure' is not null from batch_context),'context includes course structure');
select is(public.slide_flags_context('aaaaaaaa-0000-4000-8000-000000000252',:'course',:'mat','{}'),null::jsonb,'context refuses another owner');
select ok(not has_function_privilege('authenticated','public.commit_slide_flags(uuid,uuid,uuid,bigint,jsonb,jsonb)','execute'),'browser cannot commit flags directly');
select ok(not has_function_privilege('authenticated','public.slide_flags_context(uuid,uuid,uuid,uuid[])','execute'),'browser cannot read server context directly');

-- Fail on the SECOND item, after the first item has already written: nothing may survive.
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),
 (select jsonb_set(writes,'{1,expected_version}','99') from batch_writes)), '40001',null,'second version conflict aborts the whole batch');
select is((select count(*) from public.evidence_events where course_id=:'course'),0::bigint,'no partial evidence after conflict');
select is((select count(*) from public.objective_state where course_id=:'course'),0::bigint,'no partial snapshots after conflict');
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),
 (select jsonb_set(writes,'{1,event,page}','99') from batch_writes)), '22023',null,'invalid second page rolls back the first flag too');
select is((select count(*) from public.evidence_events where course_id=:'course'),0::bigint,'no partial evidence after invalid page');
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,-1,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->'structure' from batch_context),(select writes from batch_writes)), '40001',null,'stale structure revision refused');
select lives_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,:'A',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),(select writes from batch_writes)),'valid batch commits');
select is((select count(*) from public.evidence_events where course_id=:'course'),2::bigint,'both evidence events saved');
select is((select count(*) from public.objective_state where course_id=:'course' and version=1 and accumulator->>'inRotation'='true'),2::bigint,'both snapshots saved');
select is(jsonb_array_length(public.slide_flags_context(:'A',:'course',:'mat',array['b0000000-0000-4000-8000-000000000251','b1000000-0000-4000-8000-000000000251']::uuid[])->'existing'),2,'retries can find the committed event IDs');
select throws_ok(format($q$select public.commit_slide_flags(%L,%L,%L,%s,%L,%L)$q$,'aaaaaaaa-0000-4000-8000-000000000252',:'course',:'mat',(select ctx->>'revision' from batch_context),(select ctx->'structure' from batch_context),(select writes from batch_writes)), '42501',null,'another owner cannot commit');
select * from finish();
rollback;
