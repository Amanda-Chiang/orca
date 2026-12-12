-- Weak spots from the chat (2026-12-11): added_by marks topics and objectives the AI connector made;
-- only 'connector' or null, and a browser save that doesn't carry it leaves it alone.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

\set A aaaaaaaa-0000-4000-8000-000000000311
\set course c0000000-0000-4000-8000-000000000311
\set topic  e0000000-0000-4000-8000-000000000311
\set obj    f0000000-0000-4000-8000-000000000311

insert into auth.users (id, email) values (:'A', 'a31@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'circ', 'Circuits', 'CIRC', 'ald', 0, 0, null);

select lives_ok(format($$insert into public.topics (id, owner_id, course_id, name, review, sort_order, pos_x, pos_y, added_by) values (%L, %L, %L, 'RL Circuits', 'proposed', 0, 0, 0, 'connector')$$, :'topic', :'A', :'course'), 'a topic can be marked as made by the connector');
select lives_ok(format($$insert into public.objectives (id, owner_id, course_id, topic_id, name, description, origin, review, added_by) values (%L, %L, %L, %L, 'Solve an RL transient', '', 'inferred', 'proposed', 'connector')$$, :'obj', :'A', :'course', :'topic'), 'an objective can be marked as added by the connector');
select throws_ok(format($$update public.objectives set added_by = 'student' where id = %L$$, :'obj'), '23514', null, 'added_by is only ever connector');

-- The student's browser confirms it through save_structure, sending only the columns it knows.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select lives_ok(format($$select public.save_structure(%L, jsonb_build_object('objectives', jsonb_build_array(jsonb_build_object('id', %L, 'review', 'confirmed'))))$$, :'course', :'obj'), 'the student confirms it from the browser');
reset role;
select is((select added_by || ':' || review from public.objectives where id = :'obj'), 'connector:confirmed', 'a browser save leaves added_by as it was');

select * from finish();
rollback;
