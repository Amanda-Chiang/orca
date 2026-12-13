-- The student can un-flag a weak spot from the course's List view or Review (owner, 2026-12-13;
-- mastery rules v6, src/lib/mastery/objective-state.ts applyUnflag): it leaves rotation at once.
-- An un-flag is its own evidence kind with nothing but the objective and the time, as a mark is;
-- only POST /api/evidence writes it.
alter table public.evidence_events drop constraint evidence_events_kind_check;
alter table public.evidence_events add constraint evidence_events_kind_check check (kind in ('answer', 'confusion', 'work', 'signal', 'mark', 'unflag'));
alter table public.evidence_events add constraint evidence_events_unflag_check check (
  kind <> 'unflag' or (
    question_id is null and tier is null and outcome is null and grader is null and source is null and session_id is null
    and material_id is null and note is null and flag_source is null and page is null and help is null and confidence is null
    and error_type is null and problem is null and basis is null and signal is null and grader_note is null
  )
);
comment on column public.evidence_events.kind is 'answer, confusion (a struggle flag), work and signal (from the connector), mark (the student marked the objective mastered), or unflag (the student took it off their weak spots).';
