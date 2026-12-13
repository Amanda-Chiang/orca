-- A question's hints (owner, 2026-12-01): up to three lines the student opens one at a time before
-- answering, the formula or rule to start from first, the last close to the answer without giving it.
-- Written in the same call as the question. An answer given after one is recorded with help 'hint'
-- (half credit). Null on older questions (no Hint button). Written through save_structure_rows, which
-- copies the table's columns.
alter table public.questions
  add column hints text[],
  add constraint questions_hints_shape check (
    hints is null
    or (cardinality(hints) between 1 and 3 and array_position(hints, null) is null)
  );
