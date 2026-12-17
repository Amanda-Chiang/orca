-- save_structure with the revision its caller planned against (2026-12-17): refused (40001) once the
-- course's topics or objectives changed since, so two writers can't both make the same objective.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

\set A aaaaaaaa-0000-4000-8000-000000000391
\set B bbbbbbbb-0000-4000-8000-000000000391
\set course c0000000-0000-4000-8000-000000000391
\set topic  e0000000-0000-4000-8000-000000000391
\set obj1   f0000000-0000-4000-8000-000000000391
\set obj2   f0000000-0000-4000-8000-000000000392

insert into auth.users (id, email) values (:'A', 'a39@example.com'), (:'B', 'b39@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'arch', 'Architecture', 'ARCH', 'ald', 0, 0, null);
insert into public.topics (id, owner_id, course_id, name, review, sort_order, pos_x, pos_y)
  values (:'topic', :'A', :'course', 'Pipelining', 'proposed', 0, 0, 0);

create temp table seen(revision bigint);
insert into seen select structure_revision from public.courses where id = :'course';

-- Two writers read the same revision; the first saves its objective.
select lives_ok(format($$select public.save_structure(%L, jsonb_build_object('objectives', jsonb_build_array(jsonb_build_object('id', %L, 'topic_id', %L, 'name', 'Explain branch hazards', 'description', '', 'origin', 'inferred', 'review', 'proposed', 'signals', '[]'::jsonb))), %s)$$, :'course', :'obj1', :'topic', (select revision from seen)), 'a save with the revision it read goes through');
select ok((select structure_revision from public.courses where id = :'course') > (select revision from seen), 'the save moved the revision on');

-- The second, planned against the same read, is refused and writes nothing.
select throws_ok(format($$select public.save_structure(%L, jsonb_build_object('objectives', jsonb_build_array(jsonb_build_object('id', %L, 'topic_id', %L, 'name', 'Explain branch hazards', 'description', '', 'origin', 'inferred', 'review', 'proposed', 'signals', '[]'::jsonb))), %s)$$, :'course', :'obj2', :'topic', (select revision from seen)), '40001', null, 'a save planned against an older revision is refused');
select is((select count(*) from public.objectives where course_id = :'course' and name = 'Explain branch hazards'), 1::bigint, 'the refused save made nothing');

-- With the current revision it goes through; without one it saves as before (the browser, older callers).
select lives_ok(format($$select public.save_structure(%L, jsonb_build_object('objectives', jsonb_build_array(jsonb_build_object('id', %L, 'review', 'confirmed'))), %s)$$, :'course', :'obj1', (select structure_revision from public.courses where id = :'course')), 'the current revision saves');
select lives_ok(format($$select public.save_structure(%L, jsonb_build_object('topics', jsonb_build_array(jsonb_build_object('id', %L, 'review', 'confirmed'))))$$, :'course', :'topic'), 'no revision saves as before');

-- Another student can't save into the course, with a revision or without.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated')::text, true);
select throws_ok(format($$select public.save_structure(%L, '{}'::jsonb, 0)$$, :'course'), 'P0002', null, 'another student is refused whatever revision they name');
reset role;

select * from finish();
rollback;
