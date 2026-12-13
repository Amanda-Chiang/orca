-- Feedback from the chat (2026-12-13): the connector's send_feedback stores a student's feedback on Orca
-- under a new spot, 'chat'. The spot check is an inline column check, named app_feedback_spot_check.
alter table public.app_feedback drop constraint app_feedback_spot_check;
alter table public.app_feedback add constraint app_feedback_spot_check
  check (spot in ('session-end', 'upload-done', 'practice-test', 'settings', 'chat'));
