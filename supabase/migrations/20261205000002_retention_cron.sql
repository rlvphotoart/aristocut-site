-- Monthly GDPR retention job (free: pg_cron is included on every Supabase plan).
-- Deletes client accounts 12 months after their last visit and clears stale QR codes.
-- If this fails with "extension not available", enable "Cron" under Database → Integrations first.

create extension if not exists pg_cron with schema pg_catalog;

select cron.schedule(
  'aristocut-retention',
  '0 3 1 * *',                                   -- 03:00 UTC on the 1st of every month
  $$ select public.purge_inactive_accounts(); $$
);
