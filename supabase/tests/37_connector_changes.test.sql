-- What a chat changed (2026-12-12): updates and deletes the server makes during a chat, and nothing else.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

\set A aaaaaaaa-0000-4000-8000-000000000341
\set course c0000000-0000-4000-8000-000000000341
\set chat e0000000-0000-4000-8000-000000000341
\set exam f0000000-0000-4000-8000-000000000341

insert into auth.users (id, email) values (:'A', 'a34@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'arch', 'Computer Architecture', 'ARCH', 'ald', 0, 0, null);
insert into public.exams (id, owner_id, course_id, title, date) values (:'exam', :'A', :'course', 'Midterm', '2026-12-20');
insert into public.connector_chats (id, owner_id, course_id) values (:'chat', :'A', :'course');

update public.exams set title = 'Midterm 1' where id = :'exam';
select is((select count(*)::int from public.connector_changes), 0, 'an edit outside a chat records nothing');

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chat', 'x-orca-tool', 'set_exam', 'x-request-id', 'req-1')::text, true);

update public.exams set title = 'Midterm 2', date = '2026-12-21' where id = :'exam';
select is((select columns from public.connector_changes where row_id = :'exam' and op = 'update'), array['date', 'title'], 'the changed columns, sorted');
select is((select before ->> 'title' from public.connector_changes where row_id = :'exam' and op = 'update'), 'Midterm 1', 'the old title');
select is((select after ->> 'title' from public.connector_changes where row_id = :'exam' and op = 'update'), 'Midterm 2', 'the new title');
select is((select course_id from public.connector_changes where row_id = :'exam' and op = 'update'), :'course'::uuid, 'the change is filed under its course');
select is((select tool from public.connector_changes where row_id = :'exam' and op = 'update'), 'set_exam', 'the tool that made it');
select is((select request_id from public.connector_changes where row_id = :'exam' and op = 'update'), 'req-1', 'the request that made it');

update public.exams set title = 'Midterm 2' where id = :'exam';
select is((select count(*)::int from public.connector_changes where op = 'update'), 1, 'an update that changes nothing records nothing');

update public.courses set orca_notes = 'my private note' where id = :'course';
select is((select before::text || after::text from public.connector_changes where table_name = 'courses'), '{}{}', 'notes are recorded as changed, without their text');

delete from public.exams where id = :'exam';
select is((select before ->> 'title' from public.connector_changes where op = 'delete'), 'Midterm 2', 'a removal keeps what was removed');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select throws_ok('select count(*) from public.connector_changes', '42501', null, 'a student can''t read changes');
reset role;

select * from finish();
rollback;
