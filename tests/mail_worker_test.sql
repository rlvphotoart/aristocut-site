begin;
create function pg_temp.check_mail(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'FAILED: %', label; end if;
  raise notice 'ok: %', label;
end $$;
insert into auth.users(id, email) values ('00000000-0000-0000-0000-000000000001', 'synthetic@example.test');
insert into public.booking_mail(recipient_id, role, kind, payload)
values ('00000000-0000-0000-0000-000000000001', 'client', 'booked', '{}');
update public.booking_mail_settings set enabled = true, from_email = 'sender@example.test', function_url = 'https://worker.example.test/booking-mail';
update public.mail_settings set enabled = true, function_url = 'https://worker.example.test/mail-sync';

select public.booking_mail_kick();
select public.mail_kick();
select pg_temp.check_mail((select count(*) = 0 from net.requests), 'no Vault token: neither worker is called');
insert into vault.decrypted_secrets values ('mail_worker_token', '');
select public.booking_mail_kick();
select public.mail_kick();
select pg_temp.check_mail((select count(*) = 0 from net.requests), 'empty Vault token fails closed');
update vault.decrypted_secrets set decrypted_secret = 'synthetic-worker-token';
select public.booking_mail_kick();
select public.mail_kick();
select pg_temp.check_mail((select count(*) = 2 from net.requests), 'both workers are called with work pending');
select pg_temp.check_mail((select bool_and(headers ->> 'X-Mail-Token' = 'synthetic-worker-token'
  and headers ->> 'Content-Type' = 'application/json') from net.requests), 'both SQL callers send the credential');
select pg_temp.check_mail(not exists (
  select 1 from (values ('anon'), ('authenticated')) roles(name)
  cross join (values ('public.mail_kick()'), ('public.booking_mail_kick()'),
    ('public.booking_mail_jobs()'), ('public.booking_mail_report(bigint,boolean,text)'),
    ('public.mail_sync_jobs()'), ('public.mail_sync_report(bigint,text,text,text,text)')) funcs(signature)
  where has_function_privilege(roles.name, funcs.signature, 'EXECUTE')
), 'neither client role can execute any private mail worker RPC');
select pg_temp.check_mail(not exists (
  select 1 from (values ('public.booking_mail_jobs()'), ('public.booking_mail_report(bigint,boolean,text)'),
    ('public.mail_sync_jobs()'), ('public.mail_sync_report(bigint,text,text,text,text)')) funcs(signature)
  where not has_function_privilege('service_role', funcs.signature, 'EXECUTE')
), 'service role retains all mail job/report RPCs');
select pg_temp.check_mail(not has_table_privilege('anon', 'vault.decrypted_secrets', 'SELECT')
  and not has_table_privilege('authenticated', 'vault.decrypted_secrets', 'SELECT'), 'clients cannot read Vault');

select min(id) as mail_id from public.booking_mail \gset
set local role service_role;
select pg_temp.check_mail(jsonb_array_length(public.booking_mail_jobs()->'jobs') = 1, 'first attempt claims the email');
select public.booking_mail_report(:mail_id, false, 'synthetic failure');
select pg_temp.check_mail(jsonb_array_length(public.booking_mail_jobs()->'jobs') = 0, 'failure cannot be retried immediately');
reset role;
update public.booking_mail set claimed_at = now() - interval '4 minutes';
set local role service_role;
select pg_temp.check_mail(jsonb_array_length(public.booking_mail_jobs()->'jobs') = 0, 'four minutes is still too soon');
reset role;
update public.booking_mail set claimed_at = now() - interval '5 minutes 1 second';
set local role service_role;
select pg_temp.check_mail(jsonb_array_length(public.booking_mail_jobs()->'jobs') = 1, 'retry becomes available after five minutes');
reset role;
select pg_temp.check_mail((select attempts = 2 from public.booking_mail), 'only eligible claims consume attempts');
update public.booking_mail set attempts = 5, claimed_at = now() - interval '10 minutes';
set local role service_role;
select pg_temp.check_mail(jsonb_array_length(public.booking_mail_jobs()->'jobs') = 0, 'five attempts remains the cap');
reset role;
rollback;
