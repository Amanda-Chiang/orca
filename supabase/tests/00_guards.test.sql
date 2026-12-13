-- Guards that hold for every table Orca adds: RLS on, an owner column, and nothing in `private`
-- reachable by API roles. They pass trivially until tables exist and keep later migrations honest.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

select has_schema('private', 'the private schema exists');

select is(
  (select array_agg(tablename::text order by tablename) from pg_tables where schemaname = 'public' and not rowsecurity),
  null,
  'every table in public has row-level security enabled'
);

select is(
  (select array_agg(t.tablename::text order by t.tablename)
     from pg_tables t
    where t.schemaname = 'public'
      -- Service-only singleton and task/course-owned children inherit ownership through FKs.
      -- app_logs is service-only and keeps rows after an account goes, so user_id is nullable, no FK.
      and t.tablename not in ('pipeline_control','pipeline_results','pipeline_warmups','pipeline_writer_results','app_logs')
      and not exists (
        select 1 from information_schema.columns c
         where c.table_schema = 'public' and c.table_name = t.tablename
           and c.column_name = 'owner_id' and c.is_nullable = 'NO')),
  null,
  'every directly owned table in public has a non-null owner_id'
);

select ok(
  not has_schema_privilege('authenticated', 'private', 'usage') and not has_schema_privilege('anon', 'private', 'usage'),
  'API roles cannot use the private schema'
);

select is(
  (select array_agg(p.proname::text order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  null,
  'no function in private is executable by API roles'
);

select is(
  (select array_agg(tablename::text order by tablename) from pg_tables
    where schemaname='public' and tablename in ('pipeline_control','pipeline_results','pipeline_warmups','pipeline_writer_results')
      and (has_table_privilege('authenticated',format('public.%I',tablename),'select,insert,update,delete')
        or has_table_privilege('anon',format('public.%I',tablename),'select,insert,update,delete'))),
  null, 'service-only pipeline state is inaccessible to browser roles'
);

select * from finish();
rollback;
