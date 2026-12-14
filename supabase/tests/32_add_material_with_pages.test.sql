-- A material and its pages are written together or not at all (2026-12-13); only the server calls it.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

\set A aaaaaaaa-0000-4000-8000-000000000321
\set course c0000000-0000-4000-8000-000000000321
\set m1 d0000000-0000-4000-8000-000000000321
\set m2 d0000000-0000-4000-8000-000000000322
\set m3 d0000000-0000-4000-8000-000000000323
\set m4 d0000000-0000-4000-8000-000000000324
\set m5 d0000000-0000-4000-8000-000000000325

insert into auth.users (id, email) values (:'A', 'a32@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'arch', 'Computer Architecture', 'ARCH', 'ald', 0, 0, null);

set local role service_role;
select lives_ok(format($$select public.add_material_with_pages(%L, %L)$$,
  json_build_object('id', :'m1', 'owner_id', :'A', 'course_id', :'course', 'filename', 'Lecture 2', 'type', 'Lecture', 'content_hash', 'h1', 'mime', 'text/plain'),
  '[{"n": 3, "text": "SPEC"}, {"n": 7, "text": "Amdahl"}]'), 'the server adds a material with its pages');
select is((select array_agg(n order by n) from public.material_pages where material_id = :'m1'), array[3, 7], 'its pages are stored under their own numbers');
select is((select status || ':' || reflect || ':' || held_back from public.materials where id = :'m1'), 'ready:false:false', 'left-out columns take their defaults');

-- A page the table refuses (n 0) leaves no material behind: a retry isn't answered "duplicate" by an empty one.
select throws_ok(format($$select public.add_material_with_pages(%L, %L)$$,
  json_build_object('id', :'m2', 'owner_id', :'A', 'course_id', :'course', 'filename', 'Bad', 'type', 'Lecture', 'content_hash', 'h2', 'mime', 'text/plain'),
  '[{"n": 1, "text": "ok"}, {"n": 0, "text": "bad"}]'), '23514', null, 'a bad page refuses the whole call');
select is((select count(*)::int from public.materials where id = :'m2'), 0, 'and no material is left without its pages');
select throws_ok(format($$select public.add_material_with_pages(%L, %L)$$,
  json_build_object('id', :'m3', 'owner_id', :'A', 'course_id', :'course', 'filename', 'Empty', 'type', 'Lecture', 'content_hash', 'h3', 'mime', 'text/plain'),
  '[]'), '22023', null, 'a material with no pages is refused');
select throws_ok(format($$select public.add_material_with_pages(%L, %L)$$,
  json_build_object('id', :'m3', 'owner_id', :'A', 'course_id', :'course', 'filename', 'Typo', 'type', 'Past exam', 'content_hash', 'h5', 'mime', 'text/plain', 'heldBack', true),
  '[{"n": 1, "text": "x"}]'), '22023', null, 'a key it does not take (heldBack for held_back) is refused, not dropped');
-- Text from the chat is stored whole (2026-12-14): the server says so, and nothing else can.
select lives_ok(format($$select public.add_material_with_pages(%L, %L)$$,
  json_build_object('id', :'m5', 'owner_id', :'A', 'course_id', :'course', 'filename', 'Notes', 'type', 'Typed notes', 'content_hash', 'h6', 'mime', 'text/plain', 'stored_whole', true),
  '[{"n": 1, "text": "All of it."}]'), 'the server stores text whole');
select is((select stored_whole::text || ':' || (select stored_whole::text from public.materials where id = :'m1') from public.materials where id = :'m5'), 'true:false', 'stored whole is recorded; material sent as pages is not');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select throws_ok(format($$update public.materials set stored_whole = false where id = %L$$, :'m5'), '42501', null, 'a student cannot change how a material was stored');
reset role;

-- A student's own session can't call it (it sets status and content_hash, which students can't write).
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, true);
select throws_ok(format($$select public.add_material_with_pages(%L, %L)$$,
  json_build_object('id', :'m4', 'owner_id', :'A', 'course_id', :'course', 'filename', 'Mine', 'type', 'Lecture', 'content_hash', 'h4', 'mime', 'text/plain'),
  '[{"n": 1, "text": "x"}]'), '42501', null, 'a student session is refused');
reset role;
select is((select count(*)::int from public.materials where id = :'m4'), 0, 'and nothing is stored');
set local role anon;
select throws_ok($$select public.add_material_with_pages('{}', '[]')$$, '42501', null, 'signed out, it cannot be called');
reset role;

select * from finish();
rollback;
