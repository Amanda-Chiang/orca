-- No Realtime on pipeline_runs (2026-12-15): Realtime's change feed (decoding the whole WAL for its
-- slot) took ~97% of the production database's CPU after a day of heavy writes, and PostgREST and Auth
-- couldn't get a connection. The app polls runs instead. Idempotent: the table may already have been
-- dropped from the publication by hand during the incident.
do $$
begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pipeline_runs') then
    alter publication supabase_realtime drop table public.pipeline_runs;
  end if;
end $$;
