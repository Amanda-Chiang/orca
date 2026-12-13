-- Adaptive assessments are append-only judgments, separate from performance evidence.
-- Receipts are operational: they preserve the original accepted reply on retry, not a second learner model.
alter table public.evidence_events
  add column policy_version smallint check (policy_version in (1, 2)),
  add column assessment jsonb;
alter table public.evidence_events drop constraint evidence_events_kind_check;
alter table public.evidence_events add constraint evidence_events_kind_check check (kind in ('answer', 'confusion', 'work', 'signal', 'mark', 'unflag', 'assessment'));

-- Also the evidence_events check: a later guide version must keep accepting '1' here, or updating an old row fails.
create function private.valid_assessment(a jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare c jsonb; j jsonb; e jsonb; required_count integer := 0; ids text[] := '{}'; evid text[] := '{}'; judged text[] := '{}'; ref text;
begin
  if jsonb_typeof(a) <> 'object' or not a ?& array['idempotencyKey','expectedRevision','targetProgress','rubric','judgments','evidence','gaps','rationale','confirmed','guideVersion']
    or a - array['idempotencyKey','expectedRevision','targetProgress','rubric','judgments','evidence','gaps','rationale','confirmed','guideVersion','provenance'] <> '{}'::jsonb
    or jsonb_typeof(a->'idempotencyKey') <> 'string' or length(btrim(a->>'idempotencyKey')) not between 1 and 120
    or jsonb_typeof(a->'expectedRevision') <> 'number' or (a->>'expectedRevision')::numeric < 0 or (a->>'expectedRevision')::numeric <> trunc((a->>'expectedRevision')::numeric)
    or jsonb_typeof(a->'guideVersion') <> 'string' or a->>'guideVersion' <> '1' or jsonb_typeof(a->'confirmed') <> 'boolean'
    or jsonb_typeof(a->'rationale') <> 'string' or length(btrim(a->>'rationale')) not between 1 and 2000
    or jsonb_typeof(a->'rubric') <> 'object' or not (a->'rubric') ?& array['version','objective','criteria']
    or (a->'rubric') - array['version','objective','criteria'] <> '{}'::jsonb
    or jsonb_typeof(a->'rubric'->'version') <> 'string' or length(btrim(a->'rubric'->>'version')) not between 1 and 120
    or jsonb_typeof(a->'rubric'->'objective') <> 'string' or length(btrim(a->'rubric'->>'objective')) not between 1 and 1000
    or jsonb_typeof(a->'rubric'->'criteria') <> 'array' or jsonb_array_length(a->'rubric'->'criteria') not between 1 and 20
    or jsonb_typeof(a->'judgments') <> 'array' or jsonb_array_length(a->'judgments') not between 1 and 20
    or jsonb_typeof(a->'evidence') <> 'array' or jsonb_array_length(a->'evidence') > 30
    or jsonb_typeof(a->'gaps') <> 'array' or jsonb_array_length(a->'gaps') > 20 then return false; end if;
  if jsonb_typeof(a->'targetProgress') <> 'null' and (jsonb_typeof(a->'targetProgress') <> 'number' or (a->>'targetProgress')::numeric not between 0 and 100 or (a->>'targetProgress')::numeric <> trunc((a->>'targetProgress')::numeric) or jsonb_array_length(a->'evidence') = 0) then return false; end if;
  if a ? 'provenance' then
    if jsonb_typeof(a->'provenance') <> 'object' or (a->'provenance') - array['client','model'] <> '{}'::jsonb then return false; end if;
    for ref in select jsonb_object_keys(a->'provenance') loop
      if jsonb_typeof(a->'provenance'->ref) <> 'string' or length(btrim(a->'provenance'->>ref)) not between 1 and 200 then return false; end if;
    end loop;
  end if;
  for c in select value from jsonb_array_elements(a->'rubric'->'criteria') loop
    if jsonb_typeof(c) <> 'object' or not c ?& array['id','description','required'] or c - array['id','description','required'] <> '{}'::jsonb
      or jsonb_typeof(c->'id') <> 'string' or length(btrim(c->>'id')) not between 1 and 120 or c->>'id' = any(ids)
      or jsonb_typeof(c->'description') <> 'string' or length(btrim(c->>'description')) not between 1 and 1000 or jsonb_typeof(c->'required') <> 'boolean' then return false; end if;
    ids := array_append(ids,c->>'id');
    if (c->>'required')::boolean then required_count := required_count + 1; end if;
  end loop;
  if required_count = 0 then return false; end if;
  for e in select value from jsonb_array_elements(a->'evidence') loop
    if jsonb_typeof(e) <> 'object' or not e ?& array['id','prompt','quote','help','basis'] or e - array['id','prompt','quote','help','basis','eventId','reassessmentReason'] <> '{}'::jsonb
      or jsonb_typeof(e->'id') <> 'string' or length(btrim(e->>'id')) not between 1 and 120 or e->>'id' = any(evid)
      or jsonb_typeof(e->'prompt') <> 'string' or length(btrim(e->>'prompt')) not between 1 and 4000
      or jsonb_typeof(e->'quote') <> 'string' or length(btrim(e->>'quote')) not between 1 and 4000
      or jsonb_typeof(e->'help') <> 'string' or jsonb_typeof(e->'basis') <> 'string' or e->>'help' not in ('none','hint','shown') or e->>'basis' not in ('official-solution','known-answer','rubric')
      or (e ? 'eventId' and (jsonb_typeof(e->'eventId') <> 'string' or length(btrim(e->>'eventId')) not between 1 and 120))
      or (e ? 'reassessmentReason' and (jsonb_typeof(e->'reassessmentReason') <> 'string' or length(btrim(e->>'reassessmentReason')) not between 1 and 1000)) then return false; end if;
    evid := array_append(evid,e->>'id');
  end loop;
  for j in select value from jsonb_array_elements(a->'judgments') loop
    if jsonb_typeof(j) <> 'object' or not j ?& array['criterionId','verdict','evidenceIds','explanation'] or j - array['criterionId','verdict','evidenceIds','explanation'] <> '{}'::jsonb
      or jsonb_typeof(j->'criterionId') <> 'string' or not j->>'criterionId' = any(ids) or j->>'criterionId' = any(judged)
      or jsonb_typeof(j->'verdict') <> 'string' or j->>'verdict' not in ('demonstrated','partial','not-demonstrated','unknown')
      or jsonb_typeof(j->'explanation') <> 'string' or length(btrim(j->>'explanation')) not between 1 and 1000
      or jsonb_typeof(j->'evidenceIds') <> 'array' or jsonb_array_length(j->'evidenceIds') > 30 then return false; end if;
    if j->>'verdict' in ('demonstrated','partial') and jsonb_array_length(j->'evidenceIds') = 0 then return false; end if;
    if (select count(*) <> count(distinct value) from jsonb_array_elements(j->'evidenceIds')) then return false; end if;
    for e in select value from jsonb_array_elements(j->'evidenceIds') loop
      if jsonb_typeof(e) <> 'string' or not (e #>> '{}') = any(evid) then return false; end if;
    end loop;
    judged := array_append(judged,j->>'criterionId');
  end loop;
  if cardinality(ids) <> cardinality(judged) then return false; end if;
  for e in select value from jsonb_array_elements(a->'gaps') loop
    if jsonb_typeof(e) <> 'string' or length(btrim(e #>> '{}')) not between 1 and 1000 then return false; end if;
  end loop;
  if (a->>'confirmed')::boolean and (a->>'targetProgress' is null or (a->>'targetProgress')::numeric <> 100) then return false; end if;
  if (a->>'targetProgress')::numeric = 100 then
    if jsonb_array_length(a->'gaps') > 0 then return false; end if;
    for c in select value from jsonb_array_elements(a->'rubric'->'criteria') where (value->>'required')::boolean loop
      select value into j from jsonb_array_elements(a->'judgments') where value->>'criterionId' = c->>'id';
      if j->>'verdict' <> 'demonstrated' then return false; end if;
      if (a->>'confirmed')::boolean and not exists (select 1 from jsonb_array_elements(a->'evidence') as entry where entry->>'help' = 'none' and j->'evidenceIds' ? (entry->>'id')) then return false; end if;
    end loop;
  end if;
  return true;
exception when others then return false;
end;
$$;

alter table public.evidence_events add constraint evidence_events_assessment_check check (
  coalesce((kind = 'assessment' and policy_version = 2 and source in ('quiz','quick-review','deep-review','requiz','connector') and session_id is not null
    and question_id is null and outcome is null and grader is null and problem is null and signal is null and coalesce(private.valid_assessment(assessment),false)),false)
  or (kind <> 'assessment' and assessment is null)
);

create table public.assessment_receipts (
  owner_id uuid not null references auth.users on delete cascade,
  course_id uuid not null,
  objective_id uuid not null,
  idempotency_key text not null check (length(btrim(idempotency_key)) between 1 and 120),
  request_hash text not null check (length(request_hash) = 64),
  event_id uuid not null unique references public.evidence_events(id) on delete cascade,
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  primary key (owner_id,course_id,objective_id,idempotency_key),
  foreign key (course_id,owner_id) references public.courses(id,owner_id) on delete cascade,
  foreign key (objective_id,course_id) references public.objectives(id,course_id) on delete cascade
);
alter table public.assessment_receipts enable row level security;
create policy "own assessment receipts: read" on public.assessment_receipts for select to authenticated using (owner_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.assessment_receipts from anon, authenticated;

-- The evidence an assessment cites, keyed as src/lib/mastery/assessment.ts evidenceKey compares it:
-- the saved event, else the prompt and quote with case and spacing ignored. `supporting` keeps only
-- evidence behind demonstrated or partial judgments.
create function private.assessment_evidence_keys(a jsonb, supporting boolean) returns setof text
language sql immutable set search_path = '' as $$
  select coalesce('event:' || (e->>'eventId'), 'quote:' || btrim(regexp_replace(lower(e->>'prompt'), '\s+', ' ', 'g')) || E'\n' || btrim(regexp_replace(lower(e->>'quote'), '\s+', ' ', 'g')))
  from jsonb_array_elements(a->'evidence') as e
  where not supporting or exists (
    select 1 from jsonb_array_elements(a->'judgments') as j
    where j->>'verdict' in ('demonstrated','partial') and j->'evidenceIds' ? (e->>'id'))
$$;
revoke execute on function private.assessment_evidence_keys(jsonb, boolean) from public, anon, authenticated;

create function public.record_assessment(owner uuid, event jsonb, accumulator jsonb, rules_version integer, expected_version integer, request_hash text, result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare receipt public.assessment_receipts; written boolean; course uuid := (event->>'course_id')::uuid; objective uuid := (event->>'objective_id')::uuid; key text := event->'assessment'->>'idempotencyKey';
  a jsonb := event->'assessment'; prev jsonb; target numeric; unconfirms boolean; lowers boolean;
begin
  if owner is null or not exists(select 1 from public.courses c where c.id=course and c.owner_id=owner and c.deleted_at is null) then raise exception 'No such course' using errcode='42501'; end if;
  if event->>'kind' <> 'assessment' or not coalesce(private.valid_assessment(event->'assessment'),false) or expected_version is null or (event->'assessment'->>'expectedRevision')::integer <> expected_version then raise exception 'Invalid assessment' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner::text || ':' || course::text || ':' || objective::text || ':' || key,0));
  select * into receipt from public.assessment_receipts r where r.owner_id=owner and r.course_id=course and r.objective_id=objective and r.idempotency_key=key;
  if found then
    if receipt.request_hash <> request_hash then return jsonb_build_object('error','idempotency-conflict'); end if;
    return jsonb_build_object('result',receipt.result,'duplicate',true);
  end if;
  if not exists(with recursive topics as (select t.id,t.review,t.merged_into,0 as depth from public.objectives o join public.topics t on t.id=o.topic_id where o.id=objective and o.owner_id=owner and o.course_id=course and o.review <> 'archived' and o.merged_into is null union all select t.id,t.review,t.merged_into,p.depth+1 from topics p join public.topics t on t.id=p.merged_into where p.depth<50 and t.owner_id=owner and t.course_id=course) select 1 from topics where merged_into is null and review <> 'archived' and id=(event->>'topic_id')::uuid) then raise exception 'No such live objective' using errcode='42501'; end if;
  if event->>'policy_version' <> '2' then raise exception 'Assessment objective mismatch' using errcode='22023'; end if;
  -- A stale judgment is reported as stale before anything else is checked (record_evidence decides it atomically below).
  if coalesce((select s.version from public.objective_state s where s.owner_id=owner and s.objective_id=objective),0) <> expected_version then return jsonb_build_object('error','stale-revision'); end if;
  -- Progress moves only on new evidence (backstop for recordAssessment's check, which also follows merges).
  prev := (select s.accumulator from public.objective_state s where s.owner_id=owner and s.objective_id=objective);
  target := (a->>'targetProgress')::numeric;
  -- Taking a confirmation away is a move, unless everything required is still shown at 100 with no gaps
  -- (the code also requires the same rubric; this backstop is looser there).
  unconfirms := coalesce((prev->'adaptive'->>'confirmed')::boolean, false) and not (a->>'confirmed')::boolean and target is not null
    and not (target = 100 and jsonb_array_length(a->'gaps') = 0 and not exists (
      select 1 from jsonb_array_elements(a->'rubric'->'criteria') c where (c->>'required')::boolean
        and not exists (select 1 from jsonb_array_elements(a->'judgments') j where j->>'criterionId' = c->>'id' and j->>'verdict' = 'demonstrated')));
  -- Lowering (or un-confirming, or a first 0, or any target over v1 answers, whose old percent the code compares) takes any new evidence.
  lowers := not (a->>'confirmed')::boolean and target is not null
    and (unconfirms or coalesce(target < (prev->'adaptive'->>'progress')::numeric, target = 0 or prev->>'lastAt' is not null));
  if (a->>'confirmed')::boolean or unconfirms or (target is not null and target is distinct from (prev->'adaptive'->>'progress')::numeric) then
    if not exists (
      -- Raising or confirming needs new evidence behind a demonstrated/partial verdict; lowering, any new evidence.
      select 1 from private.assessment_evidence_keys(a, not lowers) as k(key)
      where k.key not in (select private.assessment_evidence_keys(prior.assessment, false) from public.evidence_events prior where prior.owner_id=owner and prior.course_id=course and prior.objective_id=objective and prior.kind='assessment')
    ) then return jsonb_build_object('error','no-new-evidence'); end if;
  end if;
  written := public.record_evidence(owner,event,objective,accumulator,rules_version,expected_version);
  if not written then return jsonb_build_object('error','stale-revision'); end if;
  insert into public.assessment_receipts(owner_id,course_id,objective_id,idempotency_key,request_hash,event_id,result)
    values(owner,course,objective,key,request_hash,(event->>'id')::uuid,result);
  return jsonb_build_object('result',result,'duplicate',false);
end;
$$;
revoke execute on function public.record_assessment(uuid,jsonb,jsonb,integer,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_assessment(uuid,jsonb,jsonb,integer,integer,text,jsonb) to service_role;

revoke execute on function private.valid_assessment(jsonb) from public,anon,authenticated;
grant execute on function private.valid_assessment(jsonb) to service_role;
create function private.guard_assessment_receipt() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op = 'UPDATE' or pg_trigger_depth() = 1 then raise exception 'Assessment receipts are immutable' using errcode='55000'; end if;
  return old;
end;
$$;
revoke execute on function private.guard_assessment_receipt() from public,anon,authenticated;
create trigger assessment_receipts_immutable before update or delete on public.assessment_receipts for each row execute function private.guard_assessment_receipt();

-- What the app's prose grader judged about the objective, kept on the server until the answer it
-- graded is recorded (POST /api/evidence reads and deletes it by grade id). The browser never sees or
-- sends the judgment, only the id, so an assessment can't be client-authored. Service role only.
create table public.grade_assessments (
  id uuid primary key,
  owner_id uuid not null references auth.users on delete cascade,
  course_id uuid not null,
  objective_id uuid not null,
  question_id uuid not null,
  response_hash text not null check (length(response_hash) = 64),
  help text not null check (help in ('none','hint')),
  outcome text not null check (outcome in ('correct','partial','incorrect')),
  revision integer not null check (revision >= 0),
  model text not null,
  judgment jsonb not null check (jsonb_typeof(judgment) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (course_id,owner_id) references public.courses(id,owner_id) on delete cascade
);
create index grade_assessments_owner_created on public.grade_assessments(owner_id, created_at);
alter table public.grade_assessments enable row level security;
revoke all on public.grade_assessments from anon, authenticated;
