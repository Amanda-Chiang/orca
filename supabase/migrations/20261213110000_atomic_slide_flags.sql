-- A popup submission is one transaction. Reuse evidence IDs for idempotency; no new stored state.
-- Both RPCs are service-role-only: the route supplies the verified owner.
create function public.slide_flags_context(owner uuid, course uuid, material uuid, event_ids uuid[])
returns jsonb language sql stable security invoker set search_path = '' as $$
 select jsonb_build_object(
   'revision', c.structure_revision,
   'structure', public.course_structure(c.id, c.owner_id),
   'snapshots', coalesce((select jsonb_agg(to_jsonb(s)) from public.objective_state s where s.course_id=c.id and s.owner_id=owner), '[]'::jsonb),
   'existing', coalesce((select jsonb_agg(to_jsonb(e)) from public.evidence_events e where e.owner_id=owner and e.id=any(event_ids)), '[]'::jsonb),
   'pages', coalesce((select jsonb_agg(p.n) from public.material_pages p where p.material_id=m.id and p.owner_id=owner), '[]'::jsonb)
 ) from public.courses c join public.materials m on m.course_id=c.id and m.owner_id=c.owner_id
 where c.id=course and c.owner_id=owner and c.deleted_at is null and m.id=material and m.status='ready';
$$;

create function public.commit_slide_flags(owner uuid, course uuid, material uuid, revision bigint, structure jsonb, writes jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
 c public.courses;
 w jsonb;
 e jsonb;
 target uuid;
begin
 if jsonb_typeof(writes) is distinct from 'array' or jsonb_array_length(writes) not between 1 and 1000 then
   raise exception 'Send a nonempty batch of at most 1000 flags' using errcode='22023';
 end if;
 -- Course edits/removal take this row too. Snapshot version checks additionally fence answers,
 -- question-triggered invalidation and timezone changes while the TypeScript fold was running.
 select * into c from public.courses where id=course and owner_id=owner and deleted_at is null for update;
 if not found then raise exception 'No such course' using errcode='42501'; end if;
 if c.structure_revision<>revision or public.course_structure(course,owner) is distinct from structure then
   raise exception 'Course changed during flagging' using errcode='40001';
 end if;
 perform 1 from public.materials where id=material and owner_id=owner and course_id=course and status='ready' for share;
 if not found then raise exception 'Upload changed during flagging' using errcode='40001'; end if;
 -- Lock all existing target snapshots in a consistent order, including when a merge maps several
 -- selected objectives to the same survivor. Process their buffered writes in their original order.
 perform 1 from public.objective_state s
   where s.owner_id=owner and s.course_id=course and s.objective_id in (select (x->>'objective')::uuid from jsonb_array_elements(writes) x)
   order by s.objective_id for update;
 for w in select value from jsonb_array_elements(writes) loop
   e := w->'event';
   target := (w->>'objective')::uuid;
   if e->>'kind' is distinct from 'confusion' or e->>'flag_source' is distinct from 'slide'
     or (e->>'course_id')::uuid is distinct from course or (e->>'material_id')::uuid is distinct from material
     or target is null or not exists (select 1 from public.objectives o where o.id=(e->>'objective_id')::uuid and o.owner_id=owner and o.course_id=course and o.topic_id=(e->>'topic_id')::uuid)
     or not exists (select 1 from public.material_pages p where p.material_id=material and p.owner_id=owner and p.n=(e->>'page')::integer) then
     raise exception 'Invalid slide flag' using errcode='22023';
   end if;
   if not public.record_evidence(owner,e,target,w->'accumulator',(w->>'rules_version')::integer,(w->>'expected_version')::integer) then
     -- Raising instead of returning false rolls back every preceding write in this RPC.
     raise exception 'Objective changed during flagging' using errcode='40001';
   end if;
 end loop;
end;
$$;
revoke all on function public.slide_flags_context(uuid,uuid,uuid,uuid[]) from public,anon,authenticated;
revoke all on function public.commit_slide_flags(uuid,uuid,uuid,bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.slide_flags_context(uuid,uuid,uuid,uuid[]) to service_role;
grant execute on function public.commit_slide_flags(uuid,uuid,uuid,bigint,jsonb,jsonb) to service_role;
