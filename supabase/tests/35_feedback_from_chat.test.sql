-- Feedback from the chat (2026-12-13): record_app_feedback takes the spot 'chat'; a junk spot is still refused.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

\set A aaaaaaaa-0000-4000-8000-000000000331
insert into auth.users (id, email) values (:'A', 'a33@example.com');

select lives_ok(format($$select public.record_app_feedback(%L, 'chat', 'up', 'The grader was fair.', '', false)$$, :'A'), 'a chat spot is recorded');
select is((select spot || ':' || coalesce(rating, '') || ':' || note from public.app_feedback where owner_id = :'A'), 'chat:up:The grader was fair.', 'with its rating and note');
select lives_ok(format($$select public.record_app_feedback(%L, 'settings', null, 'Fine.', '', false)$$, :'A'), 'the older spots still work');
select throws_ok(format($$select public.record_app_feedback(%L, 'elsewhere', 'up', 'x', '', false)$$, :'A'), '23514', null, 'a spot that is none of them is refused');

select * from finish();
rollback;
