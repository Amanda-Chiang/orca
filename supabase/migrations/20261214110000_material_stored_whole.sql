-- How a material was stored (2026-12-14). Text from the chat (the connector's add_material `text`) is stored
-- whole, as one material_pages row with no pages of its own, and cited by a quote of it; material sent as
-- pages keeps the student's numbers and is cited by page. A one-page deck and a whole text both have one
-- row, so the row count can't tell them apart: this column does. Written only by the server
-- (add_material_with_pages, secret-key client); students have no update grant on it.
alter table public.materials add column stored_whole boolean not null default false;

create or replace function public.add_material_with_pages(material jsonb, pages jsonb) returns public.materials
language plpgsql security invoker set search_path = '' as $$
declare
  r public.materials;
  m public.materials;
begin
  -- A key it doesn't take would be dropped silently (a misspelt held_back stored as false): refused instead.
  if jsonb_typeof(material) is distinct from 'object' or exists (
    select 1 from jsonb_object_keys(material) k
    where k not in ('id', 'owner_id', 'course_id', 'filename', 'type', 'assigned', 'due', 'reflect', 'status', 'content_hash', 'mime', 'held_back', 'stored_whole')
  ) then
    raise exception 'add_material_with_pages: the material takes only id, owner_id, course_id, filename, type, assigned, due, reflect, status, content_hash, mime, held_back and stored_whole' using errcode = '22023';
  end if;
  if jsonb_typeof(pages) is distinct from 'array' or jsonb_array_length(pages) = 0 then
    raise exception 'add_material_with_pages: a material needs at least one page' using errcode = '22023';
  end if;
  r := jsonb_populate_record(null::public.materials, material);
  insert into public.materials (id, owner_id, course_id, filename, type, assigned, due, reflect, status, content_hash, mime, held_back, stored_whole)
  values (r.id, r.owner_id, r.course_id, r.filename, r.type, r.assigned, r.due, coalesce(r.reflect, false), coalesce(r.status, 'ready'), r.content_hash, r.mime, coalesce(r.held_back, false), coalesce(r.stored_whole, false))
  returning * into m;
  insert into public.material_pages (owner_id, material_id, n, text)
  select m.owner_id, m.id, p.n, p.text from jsonb_to_recordset(pages) as p(n integer, text text);
  return m;
end $$;


revoke all on function public.add_material_with_pages(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.add_material_with_pages(jsonb, jsonb) to service_role;
