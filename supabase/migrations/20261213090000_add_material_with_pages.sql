-- A material and its pages in one transaction (2026-12-13). Pasted text, the connector's add_material,
-- a course website and a Canvas syllabus used to insert the materials row, then its material_pages rows,
-- as two requests: when the second failed, a "ready" material with no pages stayed behind, and its
-- content_hash made every retry of the same text answer "duplicate" and start a job on nothing. Now both
-- rows are written here or neither is.
--
-- Server-only, like the inserts it replaces: students can't set a material's status or content_hash
-- (20261005191000_uploads_paths.sql), so every caller is the server's secret-key client, after it has
-- verified the student and checked they own the course, and it passes owner_id explicitly.
create function public.add_material_with_pages(material jsonb, pages jsonb) returns public.materials
language plpgsql security invoker set search_path = '' as $$
declare
  r public.materials;
  m public.materials;
begin
  -- A key it doesn't take would be dropped silently (a misspelt held_back stored as false): refused instead.
  if jsonb_typeof(material) is distinct from 'object' or exists (
    select 1 from jsonb_object_keys(material) k
    where k not in ('id', 'owner_id', 'course_id', 'filename', 'type', 'assigned', 'due', 'reflect', 'status', 'content_hash', 'mime', 'held_back')
  ) then
    raise exception 'add_material_with_pages: the material takes only id, owner_id, course_id, filename, type, assigned, due, reflect, status, content_hash, mime and held_back' using errcode = '22023';
  end if;
  if jsonb_typeof(pages) is distinct from 'array' or jsonb_array_length(pages) = 0 then
    raise exception 'add_material_with_pages: a material needs at least one page' using errcode = '22023';
  end if;
  r := jsonb_populate_record(null::public.materials, material);
  insert into public.materials (id, owner_id, course_id, filename, type, assigned, due, reflect, status, content_hash, mime, held_back)
  values (r.id, r.owner_id, r.course_id, r.filename, r.type, r.assigned, r.due, coalesce(r.reflect, false), coalesce(r.status, 'ready'), r.content_hash, r.mime, coalesce(r.held_back, false))
  returning * into m;
  insert into public.material_pages (owner_id, material_id, n, text)
  select m.owner_id, m.id, p.n, p.text from jsonb_to_recordset(pages) as p(n integer, text text);
  return m;
end $$;

revoke all on function public.add_material_with_pages(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.add_material_with_pages(jsonb, jsonb) to service_role;
