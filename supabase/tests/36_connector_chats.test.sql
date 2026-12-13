-- Chats from the connector (2026-12-12): rows the server inserts during a chat carry its id, and keep it;
-- nothing else is tagged. A chat has a course or is off, never both.
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

\set A aaaaaaaa-0000-4000-8000-000000000331
\set B bbbbbbbb-0000-4000-8000-000000000331
\set course c0000000-0000-4000-8000-000000000331
\set chatA e0000000-0000-4000-8000-000000000331
\set chatB e0000000-0000-4000-8000-000000000332
\set x1 f0000000-0000-4000-8000-000000000331
\set x2 f0000000-0000-4000-8000-000000000332
\set x3 f0000000-0000-4000-8000-000000000333
\set x4 f0000000-0000-4000-8000-000000000334
\set x5 f0000000-0000-4000-8000-000000000335

insert into auth.users (id, email) values (:'A', 'a33@example.com'), (:'B', 'b33@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'arch', 'Computer Architecture', 'ARCH', 'ald', 0, 0, null);
insert into public.connector_chats (id, owner_id, client, course_id) values (:'chatA', :'A', 'claude', :'course'), (:'chatB', :'B', null, null);

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chatA')::text, true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x1', :'A', :'course', 'Midterm', '2026-12-20');
select is((select chat_id from public.exams where id = :'x1'), :'chatA'::uuid, 'a server insert during a chat carries its id');

insert into public.exams (id, owner_id, course_id, title, date, chat_id) values (:'x2', :'A', :'course', 'Quiz', '2026-12-21', null);
select is((select chat_id from public.exams where id = :'x2'), :'chatA'::uuid, 'the row''s own chat_id is replaced by the header''s');

select set_config('request.headers', json_build_object('x-orca-chat', :'chatB')::text, true);
select throws_ok(format($$insert into public.exams (id, owner_id, course_id, title, date) values (%L, %L, %L, 'X', '2026-12-22')$$, :'x3', :'A', :'course'),
  '23503', null, 'a row can''t carry another student''s chat');

select set_config('request.headers', '{}', true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x3', :'A', :'course', 'Final', '2026-12-23');
select is((select chat_id from public.exams where id = :'x3'), null, 'no header, no chat');
select set_config('request.headers', '{"x-orca-chat":"not-a-uuid"}', true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x4', :'A', :'course', 'Lab', '2026-12-24');
select is((select chat_id from public.exams where id = :'x4'), null, 'a header that isn''t a UUID is ignored');

-- The stamp can't be changed later (save_structure copies any column an item names).
update public.exams set chat_id = :'chatA' where id = :'x3';
select is((select chat_id from public.exams where id = :'x3'), null, 'an update can''t set chat_id');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-orca-chat', :'chatA')::text, true);
insert into public.exams (id, owner_id, course_id, title, date) values (:'x5', :'A', :'course', 'Mine', '2026-12-25');
select is((select chat_id from public.exams where id = :'x5'), null, 'a student session''s header is ignored');
select throws_ok('select count(*) from public.connector_chats', '42501', null, 'a student can''t read chats');
select throws_ok(format($$insert into public.connector_chats (owner_id) values (%L)$$, :'A'), '42501', null, 'a student can''t make a chat');
reset role;

select throws_ok(format($$insert into public.connector_chats (owner_id, client, external_id) values (%L, 'chatgpt', 'conv-1'), (%L, 'chatgpt', 'conv-1')$$, :'A', :'A'),
  '23505', null, 'one chat per ChatGPT conversation');
select lives_ok(format($$insert into public.connector_chats (owner_id, client, external_id) values (%L, 'chatgpt', 'conv-1'), (%L, 'chatgpt', 'conv-1')$$, :'A', :'B'),
  'two students can have the same external id');
select lives_ok(format($$insert into public.connector_chats (owner_id, client) values (%L, 'claude'), (%L, 'claude')$$, :'A', :'A'),
  'chats without an external id don''t clash');
select throws_ok(format($$insert into public.connector_chats (owner_id, course_id) values (%L, %L)$$, :'B', :'course'),
  '23503', null, 'a chat can''t be set to another student''s course');
select throws_ok(format($$insert into public.connector_chats (owner_id, course_id, off_at) values (%L, %L, now())$$, :'A', :'course'),
  '23514', null, 'a chat has a course or is off, not both');

-- Deleting an account takes its chats and its tagged rows with it.
select lives_ok(format($$delete from auth.users where id = %L$$, :'A'), 'an account with chats and tagged rows can be deleted');

select * from finish();
rollback;
