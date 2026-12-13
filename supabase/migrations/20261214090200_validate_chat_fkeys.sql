-- Second step of the connector chats rollout (20261214090000 added these foreign keys NOT VALID): check the rows
-- that existed before. VALIDATE takes SHARE UPDATE EXCLUSIVE, so reads and writes go on while each table is scanned.
do $$
declare t text;
begin
  foreach t in array array['evidence_events', 'questions', 'materials', 'topics', 'objectives', 'exams',
                           'study_sessions', 'problem_attempts', 'study_timers', 'courses'] loop
    execute format('alter table public.%I validate constraint %I', t, t || '_chat_fkey');
  end loop;
end $$;
