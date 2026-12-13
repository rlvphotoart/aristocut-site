begin;
create function pg_temp.check_push(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'FAILED: %', label; end if;
  raise notice 'ok: %', label;
end $$;
insert into auth.users(id,email,raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000001','client@example.test','{"full_name":"Synthetic Client"}'),
  ('00000000-0000-0000-0000-000000000002','staff@example.test','{"full_name":"Synthetic Staff"}'),
  ('00000000-0000-0000-0000-000000000003','other@example.test','{}');

update public.profiles set role = 'staff' where email = 'staff@example.test';
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
insert into public.push_preferences default values;
insert into public.push_subscriptions(endpoint,p256dh,auth)
  values ('https://web.push.apple.com/client', repeat('a',87), repeat('b',22));
update public.push_subscriptions set user_agent = 'synthetic browser';
select pg_temp.check_push((select count(*)=1 and min(user_agent)='synthetic browser' from public.push_subscriptions), 'owner can insert, read and update');
delete from public.push_subscriptions;
select pg_temp.check_push((select count(*)=0 from public.push_subscriptions), 'owner can delete');
insert into public.push_subscriptions(endpoint,p256dh,auth)
  values ('https://web.push.apple.com/client', repeat('a',87), repeat('b',22));

set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
insert into public.push_preferences default values;
insert into public.push_subscriptions(endpoint,p256dh,auth)
  values ('https://fcm.googleapis.com/fcm/send/staff', repeat('a',87), repeat('b',22));
update public.push_subscriptions set user_agent = 'own' where endpoint like '%client';
delete from public.push_subscriptions where endpoint like '%client';
select pg_temp.check_push((select count(*) = 1 and min(endpoint) like '%staff' from public.push_subscriptions), 'only own subscription is visible');
do $$
begin
  begin
    insert into public.push_subscriptions(user_id,endpoint,p256dh,auth) values
      ('00000000-0000-0000-0000-000000000001','https://web.push.apple.com/forged',repeat('a',87),repeat('b',22));
    raise exception 'cross-account insert allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.push_queue;
    raise exception 'queue was readable';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select pg_temp.check_push((select count(*) = 2 and max(user_agent) = '' from public.push_subscriptions), 'other user could not update or delete');
select pg_temp.check_push((select not next_haircut and client_confirmation and client_reminder from public.push_preferences
  where user_id = '00000000-0000-0000-0000-000000000001'), 'client defaults');
select pg_temp.check_push(
  public.push_client_time('2026-03-29 05:00 Europe/Bucharest') = '2026-03-29 08:30 Europe/Bucharest'::timestamptz
  and public.push_client_time('2026-03-28 22:00 Europe/Bucharest') = '2026-03-29 08:30 Europe/Bucharest'::timestamptz
  and public.push_client_time('2026-03-29 21:00 Europe/Bucharest') = '2026-03-29 21:00 Europe/Bucharest'::timestamptz,
  'quiet hours including DST and closing boundary');

insert into public.appointments(client_id,barber_id,service_code,starts_at,ends_at,source,created_by)
select '00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',
  'basic', t, t + interval '30 minutes','online','00000000-0000-0000-0000-000000000001'
from (select (((now() at time zone 'Europe/Bucharest')::date + 5) + time '09:30') at time zone 'Europe/Bucharest' as t) d;
select pg_temp.check_push((select string_agg(type, ',' order by type) = 'client_confirmation,client_reminder,staff_new'
  from public.push_queue), 'new booking queues three events');
select pg_temp.check_push((select (send_after at time zone 'Europe/Bucharest')::time = time '08:30'
  from public.push_queue where type = 'client_reminder'), 'early booking reminds at 08:30');
select pg_temp.check_push((select bool_and(payload = jsonb_build_object('type', type, 'url', payload->>'url')
  and payload::text !~* '(synthetic|phone|name)') from public.push_queue), 'wire payload has only type and target');

update public.appointments set starts_at = starts_at + interval '3 hours', ends_at = ends_at + interval '3 hours';
select pg_temp.check_push((select count(*) = 1 from public.push_queue where type = 'staff_moved'), 'move notifies assigned staff');
select pg_temp.check_push((select count(*)=1 and min(send_after) = (select starts_at - interval '2 hours' from public.appointments)
  from public.push_queue where type = 'client_reminder' and status='pending'), 'move replaces pending reminder');
update public.appointments set status = 'cancelled';
select pg_temp.check_push((select count(*) = 1 from public.push_queue where type = 'staff_cancelled'), 'cancellation queues staff notice');
select pg_temp.check_push((select count(*) = 0 from public.push_queue where type = 'client_reminder' and status = 'pending'), 'cancel stops reminder');

-- Preferences are checked when the event is written and again when a worker claims it.
update public.push_preferences set staff_new = false, staff_moved = false;
select count(*) from public.push_claim();
select pg_temp.check_push((select count(*) = 2 from public.push_queue
  where type in ('staff_new','staff_moved') and status = 'failed' and attempts = 0), 'disabled types are not claimed');
insert into public.appointments(client_id,barber_id,service_code,starts_at,ends_at,source)
select client_id,barber_id,service_code,starts_at + interval '1 day',ends_at + interval '1 day',source
from public.appointments;
select pg_temp.check_push((select count(*)=1 from public.push_queue where type='staff_new'), 'disabled preferences suppress new queue entries');

insert into public.visits(client_id,service_code,kind,confirmed_at)
values ('00000000-0000-0000-0000-000000000001','basic','paid',
  (((now() at time zone 'Europe/Bucharest')::date - 26) + time '12:00') at time zone 'Europe/Bucharest');
update public.push_preferences set next_haircut = true where user_id='00000000-0000-0000-0000-000000000001';
select public.push_next_haircuts((((now() at time zone 'Europe/Bucharest')::date) + time '16:30') at time zone 'Europe/Bucharest');
select pg_temp.check_push((select count(*)=0 from public.push_queue where type='next_haircut'), 'future booking suppresses haircut notice');
-- Activation after booking provisions an already-booked reminder for only the new device.
savepoint late_activation;
insert into public.push_subscriptions(user_id, endpoint, p256dh, auth)
values ('00000000-0000-0000-0000-000000000001', 'https://web.push.apple.com/late', repeat('a',87), repeat('b',22));
select pg_temp.check_push((select count(*)=1 from public.push_queue q join public.push_subscriptions s
  on s.id=q.subscription_id where s.endpoint like '%late' and q.type='client_reminder' and q.status='pending'),
  'activation from the confirmation screen queues the existing reminder');
rollback to late_activation;
update public.appointments set status='cancelled' where status='booked';
select public.push_next_haircuts((((now() at time zone 'Europe/Bucharest')::date) + time '16:30') at time zone 'Europe/Bucharest');
select public.push_next_haircuts((((now() at time zone 'Europe/Bucharest')::date) + time '16:30') at time zone 'Europe/Bucharest');
select pg_temp.check_push((select count(*)=1 and min(send_after) =
  (((now() at time zone 'Europe/Bucharest')::date) + time '17:00') at time zone 'Europe/Bucharest'
  from public.push_queue where type='next_haircut'), 'haircut queues two days before next due at 17:00, once per cycle');

savepoint delivery_checks;
-- Simulate a due test push and explicitly exercise quiet hours and delivery state transitions.
insert into public.push_queue(type,recipient_id,subscription_id,payload,send_after,expires_at,dedupe_key)
select 'test', user_id, id, '{"type":"test","url":"cont.html"}', '2030-01-15 01:00 Europe/Bucharest',
  '2030-01-15 22:00 Europe/Bucharest', 'synthetic-send'
from public.push_subscriptions where endpoint like '%staff';
select pg_temp.check_push((select count(*)=0 from public.push_claim('2030-01-15 08:29 Europe/Bucharest')),
  'send-time quiet hours block due client pushes');
create temp table claimed_push as select * from public.push_claim('2030-01-15 08:30 Europe/Bucharest');
select pg_temp.check_push((select count(*)=1 and min(attempt)=1 from claimed_push), 'claim releases at opening');
select pg_temp.check_push((select count(*)=0 from public.push_claim('2030-01-15 08:30 Europe/Bucharest')),
  'leased job cannot be claimed twice');
select public.push_report(id, attempt, 'retry') from claimed_push;
select pg_temp.check_push((select status='pending' and send_after = now() + interval '1 minute'
  from public.push_queue where dedupe_key='synthetic-send'), '5xx report schedules exponential retry');
select public.push_report(id, attempt, 'sent') from public.push_claim('2030-01-15 08:31 Europe/Bucharest');
select pg_temp.check_push((select status='sent' and attempts=2 from public.push_queue where dedupe_key='synthetic-send'),
  'success records sent after retry');

insert into public.push_subscriptions(user_id,endpoint,p256dh,auth)
values ('00000000-0000-0000-0000-000000000002', 'https://fcm.googleapis.com/fcm/send/expired', repeat('a',87), repeat('b',22));
insert into public.push_queue(type,recipient_id,subscription_id,payload,send_after,expires_at,dedupe_key)
select 'test', user_id, id, '{"type":"test","url":"cont.html"}', '2030-01-15 08:30 Europe/Bucharest',
  '2030-01-15 10:00 Europe/Bucharest', 'synthetic-expired'
from public.push_subscriptions where endpoint like '%expired';
select public.push_report(id, attempt, 'gone') from public.push_claim('2030-01-15 08:32 Europe/Bucharest');
select pg_temp.check_push((select count(*)=0 from public.push_subscriptions where endpoint like '%expired'),
  '404/410 report removes device');
rollback to delivery_checks;

insert into public.appointments(client_id,barber_id,service_code,starts_at,ends_at,source)
select client_id,barber_id,service_code,starts_at + interval '10 days',ends_at + interval '10 days',source
from public.appointments order by id limit 1;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
select public.delete_my_account();
reset role;
select pg_temp.check_push((select count(*)=0 from public.push_subscriptions where endpoint like '%client'), 'account deletion removes subscriptions');
select pg_temp.check_push((select count(*)=3 from public.push_queue where type='staff_cancelled'), 'barber cancellation survives account deletion');
rollback;
