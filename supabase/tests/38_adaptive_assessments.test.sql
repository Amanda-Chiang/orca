begin;
create extension if not exists pgtap with schema extensions;
select plan(31);
\set A aaaaaaaa-0000-4000-8000-000000000351
\set B aaaaaaaa-0000-4000-8000-000000000352
\set course c0000000-0000-4000-8000-000000000351
\set topic e0000000-0000-4000-8000-000000000351
\set obj f0000000-0000-4000-8000-000000000351
insert into auth.users(id,email) values(:'A','a35@example.test'),(:'B','b35@example.test');
insert into public.courses(id,owner_id,slug,name,short,variant,pos_x,pos_y,review_config) values(:'course',:'A','assessment-fixture','ALD','ALD','ald',0,0,'{}');
insert into public.topics(id,owner_id,course_id,name,review,sort_order,pos_x,pos_y) values(:'topic',:'A',:'course','Adders','confirmed',0,0,0);
insert into public.objectives(id,owner_id,course_id,topic_id,name,description,origin,review) values(:'obj',:'A',:'course',:'topic','Explain carry-save','','inferred','confirmed');
create function pg_temp.payload() returns jsonb language sql as $$ select '{"idempotencyKey":"proof1","expectedRevision":0,"targetProgress":100,"rubric":{"version":"1","objective":"Explain carry-save","criteria":[{"id":"why","description":"Explain the carry delay","required":true}]},"judgments":[{"criterionId":"why","verdict":"demonstrated","evidenceIds":["proof"],"explanation":"The cause is explained."}],"evidence":[{"id":"proof","prompt":"Why save the carry?","quote":"To avoid waiting for propagation.","help":"none","basis":"rubric"}],"gaps":[],"rationale":"The objective is demonstrated independently.","confirmed":true,"guideVersion":"1"}'::jsonb $$;
create function pg_temp.ev(a jsonb, id uuid default gen_random_uuid()) returns jsonb language sql as $$ select jsonb_build_object('id',id,'kind','assessment','at','2027-01-01T12:00:00Z','owner_id','aaaaaaaa-0000-4000-8000-000000000351','course_id','c0000000-0000-4000-8000-000000000351','topic_id','e0000000-0000-4000-8000-000000000351','objective_id','f0000000-0000-4000-8000-000000000351','source','connector','session_id','chat','policy_version',2,'assessment',a) $$;
create function pg_temp.write(a jsonb, owner uuid default 'aaaaaaaa-0000-4000-8000-000000000351', expected integer default 0, hash text default repeat('a',64), reply jsonb default '{"recorded":true,"progress":100,"revision":1}') returns jsonb language sql as $$ select public.record_assessment(owner,pg_temp.ev(a),'{"lastAt":"2027-01-01T12:00:00Z"}',7,expected,hash,reply) $$;
select ok(private.valid_assessment(pg_temp.payload()),'valid independent assessment');
select ok(not private.valid_assessment(pg_temp.payload()-'rationale'),'missing required field fails rather than SQL null passes');
select ok(not private.valid_assessment(jsonb_set(pg_temp.payload(),'{confirmed}','null')),'null confirmation refused');
select ok(not private.valid_assessment(jsonb_set(pg_temp.payload(),'{evidence,0,help}','null')),'null help refused');
select ok(not private.valid_assessment(jsonb_set(pg_temp.payload(),'{rubric,criteria,0,required}','false')),'all-optional rubric cannot confirm vacuously');
select ok(not private.valid_assessment(pg_temp.payload()||'{"score":100}'),'unknown root field refused');
select ok(not private.valid_assessment(jsonb_set(pg_temp.payload(),'{guideVersion}','"future"')),'unsupported guide refused');
select ok(not private.valid_assessment(jsonb_set(pg_temp.payload(),'{evidence,0,help}','"hint"')),'hints cannot confirm');
select ok(not private.valid_assessment(jsonb_set(pg_temp.payload(),'{targetProgress}','100.5')),'noninteger progress refused');
select ok(private.valid_assessment(jsonb_set(jsonb_set(pg_temp.payload(),'{confirmed}','false'),'{evidence,0,help}','"hint"')),'100 can remain unconfirmed');
select ok(private.valid_assessment(jsonb_set(pg_temp.payload(),'{evidence,0,reassessmentReason}','"The arithmetic slip does not change the independently explained principle."')),'objective reassessment can explicitly explain a different verdict');
select ok(not private.valid_assessment(jsonb_set(pg_temp.payload(),'{evidence,0,reassessmentReason}','null')),'a supplied reassessment reason cannot be null');
select is(pg_temp.write(pg_temp.payload())->'result','{"recorded":true,"progress":100,"revision":1}'::jsonb,'atomic accepted result');
select is((select count(*)::integer from public.evidence_events where kind='assessment'),1,'one evidence row');
select is((select version from public.objective_state where objective_id=:'obj'),1,'one snapshot revision');
select is(pg_temp.write(pg_temp.payload())->'result','{"recorded":true,"progress":100,"revision":1}'::jsonb,'same-key retry returns original result despite old expected revision');
select is(pg_temp.write(pg_temp.payload(),:'A',0,repeat('b',64))->>'error','idempotency-conflict','same key with changed hash refused');
select is(pg_temp.write(pg_temp.payload()||'{"idempotencyKey":"proof2"}')->>'error','stale-revision','new key does not rebase stale assessment');
select is((select count(*)::integer from public.evidence_events where kind='assessment'),1,'refused writes add no evidence');
select throws_ok(format('select pg_temp.write(pg_temp.payload(),%L)',:'B'),'42501',null,'another owner cannot write');
select throws_ok(format('update public.assessment_receipts set result = %L::jsonb', '{"progress":0}'),'55000',null,'accepted receipts cannot be rewritten');
select throws_ok($$select pg_temp.write(jsonb_set(jsonb_set(pg_temp.payload(),'{expectedRevision}','1'),'{evidence,0,quote}','"A fresh quote."')||'{"idempotencyKey":"invalid-result"}','aaaaaaaa-0000-4000-8000-000000000351',1,repeat('c',64),'null')$$,'23514',null,'receipt constraint failure aborts whole transaction');
select is((select version from public.objective_state where objective_id=:'obj'),1,'failed receipt also rolls back snapshot');
-- Progress moves only on new evidence: the same quote can't move progress again; no change, or a new quote, can.
select is(pg_temp.write(pg_temp.payload() || '{"idempotencyKey":"same-evidence","expectedRevision":1,"targetProgress":60,"confirmed":false,"judgments":[{"criterionId":"why","verdict":"partial","evidenceIds":["proof"],"explanation":"Part of it."}],"gaps":["Name the delay"]}', :'A', 1, repeat('d',64))->>'error','no-new-evidence','reusing cited evidence to move progress is refused');
select is(pg_temp.write(pg_temp.payload() || '{"idempotencyKey":"zero-change","expectedRevision":1,"targetProgress":null,"confirmed":false,"judgments":[{"criterionId":"why","verdict":"demonstrated","evidenceIds":["proof"],"explanation":"Same as before."}]}', :'A', 1, repeat('e',64))->'result','{"recorded":true,"progress":100,"revision":1}'::jsonb,'an assessment that leaves progress unchanged is accepted on old evidence');
select is(pg_temp.write(pg_temp.payload() || '{"idempotencyKey":"new-evidence","expectedRevision":2,"targetProgress":60,"confirmed":false,"judgments":[{"criterionId":"why","verdict":"partial","evidenceIds":["proof"],"explanation":"Part of it."}],"gaps":["Name the delay"],"evidence":[{"id":"proof","prompt":"Why save the carry?","quote":"Carries ripple slowly, so we keep them.","help":"none","basis":"rubric"}]}', :'A', 2, repeat('f',64))->'result','{"recorded":true,"progress":100,"revision":1}'::jsonb,'new evidence moves progress');
select is(pg_temp.write(pg_temp.payload())->'result','{"recorded":true,"progress":100,"revision":1}'::jsonb,'an exact retry still returns the original receipt');
select ok(not has_table_privilege('authenticated','public.grade_assessments','select,insert,update,delete'),'the browser can neither read nor write kept grader assessments');
select ok(not has_function_privilege('authenticated','public.record_assessment(uuid,jsonb,jsonb,integer,integer,text,jsonb)','execute'),'browser cannot call assessment RPC');
select ok(not has_table_privilege('authenticated','public.assessment_receipts','insert,update,delete'),'browser cannot author or alter receipts');
select lives_ok(format('delete from auth.users where id=%L',:'A'),'account cascade deletes immutable receipts safely');
select * from finish();
rollback;
