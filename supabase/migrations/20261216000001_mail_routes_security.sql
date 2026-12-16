-- RLV-105: authenticate database mail workers and pace retries.
-- Forward-only; no secrets or customer data are inserted by this migration.
-- Owner must provision mail_worker_token in Vault and MAIL_WORKER_TOKEN in Edge secrets.
-- Rollback: fix forward; never restore unauthenticated workers (see SETUP.md).
begin;
set local lock_timeout = '5s';


create or replace function public.booking_mail_kick() returns void
language plpgsql security definer set search_path = '' as $$
declare
  token text;
  s public.booking_mail_settings;
begin
  select * into s from public.booking_mail_settings;
  if not s.enabled or s.function_url is null then return; end if;
  if not exists (select 1 from public.booking_mail where sent_at is null and attempts < 5
                   and created_at > now() - interval '2 days'
                   and (claimed_at is null or claimed_at < now() - interval '5 minutes')) then return; end if;
  if to_regclass('vault.decrypted_secrets') is null then return; end if;
  select decrypted_secret into token from vault.decrypted_secrets where name = 'mail_worker_token';
  if token is null or token = '' then return; end if;
  update public.booking_mail_settings set last_kick_at = now();
  perform net.http_post(url := s.function_url, body := '{}'::jsonb,
                        headers := jsonb_build_object('Content-Type', 'application/json', 'X-Mail-Token', token), timeout_milliseconds := 20000);
exception when others then
  raise warning 'booking_mail_kick failed (%)', sqlstate;
end $$;

create or replace function public.mail_kick() returns void
language plpgsql security definer set search_path = '' as $$
declare
  token text;
  s public.mail_settings;
begin
  select * into s from public.mail_settings;
  if not s.enabled or s.function_url is null then return; end if;
  if not exists (
    select 1 from public.mail_routes r
     where not r.wanted or r.status in ('pending', 'verify', 'error')
        or (r.kind = 'fixed' and r.synced_destination is distinct from lower(s.salon_inbox))
  ) then return; end if;
  if to_regclass('vault.decrypted_secrets') is null then return; end if;
  select decrypted_secret into token from vault.decrypted_secrets where name = 'mail_worker_token';
  if token is null or token = '' then return; end if;
  update public.mail_settings set last_kick_at = now();
  perform net.http_post(url := s.function_url, body := '{}'::jsonb,
                        headers := jsonb_build_object('Content-Type', 'application/json', 'X-Mail-Token', token), timeout_milliseconds := 20000);
exception when others then
  raise warning 'mail_kick failed (%)', sqlstate;
end $$;

-- Keep failed claims leased: another booking or worker call must not exhaust the retry budget.

create or replace function public.booking_mail_jobs() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_settings jsonb; v_jobs jsonb;
begin
  select jsonb_build_object('enabled', enabled, 'from_email', from_email, 'from_name', from_name, 'site_url', site_url)
    into v_settings from public.booking_mail_settings;
  if not (v_settings ->> 'enabled')::boolean then
    return jsonb_build_object('settings', v_settings, 'jobs', '[]'::jsonb);
  end if;
  with picked as (
    select id from public.booking_mail
     where sent_at is null and attempts < 5 and created_at > now() - interval '2 days'
       and (claimed_at is null or claimed_at < now() - interval '5 minutes')
     order by id limit 25 for update skip locked
  ), claimed as (
    update public.booking_mail m set attempts = m.attempts + 1, claimed_at = now()
      from picked where m.id = picked.id
    returning m.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'role', c.role, 'kind', c.kind, 'payload', c.payload, 'to', lower(p.email)) order by c.id), '[]')
    into v_jobs
    from claimed c join public.profiles p on p.id = c.recipient_id
   where p.email is not null;
  return jsonb_build_object('settings', v_settings, 'jobs', v_jobs);
end $$;

create or replace function public.booking_mail_report(p_id bigint, p_ok boolean, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  update public.booking_mail
     set sent_at = case when p_ok then now() else sent_at end,
         last_error = case when p_ok then null else left(p_error, 300) end
   where id = p_id;
$$;

-- CREATE OR REPLACE preserves existing grants; restate the intended boundary explicitly.
revoke execute on function public.booking_mail_kick(), public.mail_kick(), public.booking_mail_jobs(),
  public.booking_mail_report(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.booking_mail_jobs(), public.booking_mail_report(bigint, boolean, text) to service_role;
comment on column public.booking_mail.claimed_at is 'Last claim; retry eligible after five minutes, including after failure';
commit;
