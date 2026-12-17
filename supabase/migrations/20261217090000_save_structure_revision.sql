-- A structure save can name the course's structure revision it planned against (2026-12-17). Two
-- writers that read the course at the same moment (two connector calls, or a connector call beside an
-- upload's commit) both found an objective missing and both made it: exact duplicates in one topic.
-- save_structure already locks the course row for the save (per course, never the table); with a
-- revision it now refuses, as pipeline_commit_structure does, when the topics or objectives changed
-- since that read (40001), and the caller reloads and plans again. Without one it saves as before.
drop function public.save_structure(uuid,jsonb);
create function public.save_structure(course uuid, rows jsonb, revision bigint default null) returns void language plpgsql security definer set search_path='' as $$
declare c public.courses; trusted boolean=coalesce(auth.role(),'')='service_role' or (session_user in ('postgres','supabase_admin') and current_setting('role') not in ('authenticated','anon'));
begin
 select * into c from public.courses where id=course and deleted_at is null for update;
 if c.id is null or (not trusted and c.owner_id is distinct from auth.uid()) then raise exception 'No such course' using errcode='P0002'; end if;
 if revision is not null and c.structure_revision<>revision then raise exception 'Course structure changed' using errcode='40001'; end if;
 if exists(select 1 from jsonb_array_elements(coalesce(rows->'runs','[]')) e join public.pipeline_runs r on r.id=(e->>'id')::uuid where r.protocol_version=2) then raise exception 'Staged workers must use fenced commits' using errcode='42501'; end if;
 -- Browser may not write run records, even through this security-definer wrapper.
 if not trusted and jsonb_array_length(coalesce(rows->'runs','[]'))>0 then raise exception 'Run records are server-owned' using errcode='42501'; end if;
 perform public.save_structure_rows(course,rows);
end; $$;
revoke all on function public.save_structure(uuid,jsonb,bigint) from public,anon;
grant execute on function public.save_structure(uuid,jsonb,bigint) to authenticated,service_role;
