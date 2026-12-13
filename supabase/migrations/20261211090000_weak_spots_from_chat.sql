-- Weak spots from the chat (plan docs/superpowers/plans/2026-12-11-connector-weak-spots-and-settings.md):
-- the AI connector's add_weak_spots creates objectives (and, with its first objective, a topic) the
-- student reviews in Orca. added_by marks them so the Review tab can list them as "From your AI chats".
-- Null for everything else (uploads, the student's own edits). save_structure writes only the columns a
-- row carries, and the browser sends a column of an existing row only when it changed, so its saves leave
-- added_by as it is (a new row it makes carries null).
alter table public.topics add column added_by text check (added_by in ('connector'));
alter table public.objectives add column added_by text check (added_by in ('connector'));
comment on column public.topics.added_by is 'connector: made by the AI connector (add_weak_spots) with its first objective; null otherwise.';
comment on column public.objectives.added_by is 'connector: a weak spot the AI connector added (add_weak_spots), proposed until the student keeps or deletes it; null otherwise.';
create index objectives_added_by_idx on public.objectives (course_id, created_at) where added_by is not null;
