-- A choice question's note for each wrong option (owner, 2026-11-29): aligned with `options`, '' for
-- the right one; for a wrong one, the belief that leads a student there and the fact that corrects it.
-- After a miss the quiz shows the note for the option picked, above the explanation. Null on older
-- questions and on short answers (they show only the explanation). Written like every question column,
-- through save_structure_rows, which copies the table's columns.
alter table public.questions
  add column option_notes text[],
  add constraint questions_option_notes_shape check (
    option_notes is null
    or (kind <> 'Short answer' and cardinality(option_notes) = cardinality(options))
  );
