-- Questions for course material carry a source anchor; questions for inferred objectives carry
-- none (CLAUDE.md invariants), and so does a question marked unanchored (nothing live taught its
-- objective when it was written; migration 20261110170000). The check runs at commit;
-- `set constraints ... immediate` runs it now so each case can be tested inside this transaction.
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

\set A aaaaaaaa-0000-4000-8000-000000000001
\set course c0000000-0000-4000-8000-00000000000a
\set topic f0000000-0000-4000-8000-00000000000a
\set obj 10000000-0000-4000-8000-00000000000a
\set inferred 10000000-0000-4000-8000-00000000000b

insert into auth.users (id, email) values (:'A', 'a@example.com');
insert into public.courses (id, owner_id, slug, name, short, variant, pos_x, pos_y, review_config)
  values (:'course', :'A', 'ald', 'ALD', 'ALD', 'ald', 0, 0, '{}');
insert into public.topics (id, owner_id, course_id, sort_order, name, review, pos_x, pos_y)
  values (:'topic', :'A', :'course', 0, 'Boolean algebra', 'proposed', 0, 0);
insert into public.objectives (id, owner_id, course_id, topic_id, name, description, origin, review) values
  (:'obj', :'A', :'course', :'topic', 'Simplify', 'd', 'material', 'proposed'),
  (:'inferred', :'A', :'course', :'topic', 'De Morgan', 'd', 'inferred', 'proposed');
set constraints question_anchor immediate;

create function pg_temp.add_question(objective uuid, anchor jsonb) returns void language sql as $$
  insert into public.questions (id, owner_id, course_id, topic_id, sort_order, objective_id, kind, topic_name, prompt, options, answer, explanation, anchor)
  values (gen_random_uuid(), 'aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-00000000000a',
          'f0000000-0000-4000-8000-00000000000a', 0, objective, 'True or false', 'Boolean algebra', 'p', '{True,False}', 0, 'e', anchor);
$$;

select lives_ok(format($$select pg_temp.add_question(%L, '{"locator": "slide 3", "excerpt": "x"}')$$, :'obj'), 'a material objective''s question with an anchor is accepted');
select throws_ok(format($$select pg_temp.add_question(%L, null)$$, :'obj'), '23514', null, 'a material objective''s question without an anchor is refused');
select lives_ok(format($$select pg_temp.add_question(%L, null)$$, :'inferred'), 'an inferred objective''s question without an anchor is accepted');
select throws_ok(format($$select pg_temp.add_question(%L, '{"locator": "slide 3", "excerpt": "x"}')$$, :'inferred'), '23514', null, 'an inferred objective''s question with an anchor is refused');
select throws_ok($$select pg_temp.add_question(null, '{"locator": "slide 3", "excerpt": "x"}')$$, '23502', null, 'a question needs an objective');
select throws_ok(format($$update public.questions set anchor = null where objective_id = %L$$, :'obj'), '23514', null, 'removing an anchor later is refused too');

create function pg_temp.add_unanchored(objective uuid, anchor jsonb) returns void language sql as $$
  insert into public.questions (id, owner_id, course_id, topic_id, sort_order, objective_id, kind, topic_name, prompt, options, answer, explanation, anchor, unanchored)
  values (gen_random_uuid(), 'aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-00000000000a',
          'f0000000-0000-4000-8000-00000000000a', 0, objective, 'True or false', 'Boolean algebra', 'p', '{True,False}', 0, 'e', anchor, true);
$$;
select lives_ok(format($$select pg_temp.add_unanchored(%L, null)$$, :'obj'), 'a material objective''s question marked unanchored needs no anchor');
select throws_ok(format($$select pg_temp.add_unanchored(%L, '{"locator": "slide 3", "excerpt": "x"}')$$, :'obj'), '23514', null, 'a question marked unanchored must not carry an anchor');
select throws_ok(format($$update public.questions set unanchored = false where objective_id = %L and anchor is null$$, :'obj'), '23514', null, 'clearing the mark later without an anchor is refused');

-- A choice question's notes on wrong options (migration 20261129090000): null or one per option, never on a short answer.
create function pg_temp.add_noted(kind text, options text[], answer int, notes text[]) returns void language sql as $$
  insert into public.questions (id, owner_id, course_id, topic_id, sort_order, objective_id, kind, topic_name, prompt, options, answer, explanation, anchor, option_notes)
  values (gen_random_uuid(), 'aaaaaaaa-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-00000000000a',
          'f0000000-0000-4000-8000-00000000000a', 0, '10000000-0000-4000-8000-00000000000b', kind, 'Boolean algebra', 'p', options, answer, 'e', null, notes);
$$;
select lives_ok($$select pg_temp.add_noted('Multiple choice', '{a,b,c,d}', 1, null)$$, 'a choice question without notes is accepted');
select lives_ok($$select pg_temp.add_noted('Multiple choice', '{a,b,c,d}', 1, '{"A is the dual.","","C is off by one.","D reads it unsigned."}')$$, 'a note per option is accepted');
select throws_ok($$select pg_temp.add_noted('Multiple choice', '{a,b,c,d}', 1, '{"A is the dual.",""}')$$, '23514', null, 'notes that don''t line up with the options are refused');
select throws_ok($$select pg_temp.add_noted('Short answer', '{}', -1, '{}')$$, '23514', null, 'a short answer carries no notes');
select throws_ok($$update public.questions set options = '{a,b,c}' where option_notes is not null$$, '23514', null, 'changing the options later without the notes is refused');

select * from finish();
rollback;
