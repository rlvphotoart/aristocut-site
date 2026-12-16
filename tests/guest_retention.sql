-- Synthetic fixtures only. A transaction fixes now() for exact boundary checks.
begin;
create temporary table retention_fixtures (id bigint, should_clear boolean);
with fixtures as (
  insert into public.appointments
    (barber_id, service_code, starts_at, ends_at, status, source, guest_name, note)
  select '00000000-0000-0000-0000-0000000000d1', 'basic',
    now() - interval '13 months' - n * interval '1 day' - interval '30 minutes',
    now() - interval '13 months' - n * interval '1 day', status, 'staff', 'Test guest', 'Test note'
  from (values (1, 'done'), (2, 'cancelled'), (3, 'no_show'), (4, 'booked')) f(n, status)
  returning id
) insert into retention_fixtures select id, true from fixtures;
with fixtures as (
  insert into public.appointments
    (barber_id, service_code, starts_at, ends_at, status, source, guest_name, note)
  select '00000000-0000-0000-0000-0000000000b1', 'basic',
    t - interval '30 minutes', t, 'booked', 'staff', 'Test guest', 'Test note'
  from (values (now() - interval '12 months'), (now() - interval '11 months'),
               (now() + interval '10 days')) f(t)
  returning id
) insert into retention_fixtures select id, false from fixtures;

-- Account-linked history is outside guest retention, including its staff notes.
insert into public.appointments
  (client_id, barber_id, service_code, starts_at, ends_at, status, source, note)
values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1',
        'basic', now() - interval '14 months' - interval '30 minutes',
        now() - interval '14 months', 'done', 'online', 'Account note');
create temporary table retention_before as select * from public.appointments;
-- The email outbox freezes the guest name independently of appointments.
insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload, sent_at)
select a.id, a.barber_id, 'barber', 'booked', public.booking_mail_payload(a), now()
from public.appointments a;
create temporary table retention_mail_before as select * from public.booking_mail;

select public.purge_inactive_accounts();
do $$ begin
  if exists (select 1 from retention_fixtures f join public.appointments a using (id)
             where f.should_clear and (a.guest_name is distinct from 'Client' or a.note is not null)) then
    raise exception 'Expired guests must lose their names and notes in every status';
  end if;
  if exists (select 1 from retention_fixtures f join public.appointments a using (id)
             where not f.should_clear and (a.guest_name is distinct from 'Test guest' or a.note is distinct from 'Test note')) then
    raise exception 'Recent, boundary and future guest bookings must be preserved';
  end if;
  if (select count(*) from public.appointments) <> (select count(*) from retention_before) then
    raise exception 'Guest retention must preserve appointment rows';
  end if;
  if exists (select 1 from retention_before b join public.appointments a using (id)
             where (to_jsonb(a) - 'guest_name' - 'note') <> (to_jsonb(b) - 'guest_name' - 'note')
                or (b.client_id is not null and to_jsonb(a) <> to_jsonb(b))) then
    raise exception 'Retention must preserve booking statistics and account-linked data';
  end if;
end $$;

do $$ begin
  if exists (select 1 from public.booking_mail m join retention_fixtures f on f.id = m.appointment_id
             where f.should_clear) then
    raise exception 'Expired guest mail snapshots must be removed too';
  end if;
  if exists (select 1 from retention_mail_before b
             join retention_before a on a.id = b.appointment_id
             left join retention_fixtures f on f.id = a.id
             left join public.booking_mail m on m.id = b.id
             where not coalesce(f.should_clear, false) and to_jsonb(m) is distinct from to_jsonb(b)) then
    raise exception 'Recent guest and account-linked mail must be preserved';
  end if;
end $$;

create temporary table retention_once as select * from public.appointments;
select public.purge_inactive_accounts();
do $$ begin
  if exists (select 1 from retention_once b join public.appointments a using (id)
             where to_jsonb(a) <> to_jsonb(b)) then
    raise exception 'Repeated retention must be idempotent';
  end if;
  if has_function_privilege('anon', 'public.purge_inactive_accounts()', 'execute')
     or has_function_privilege('authenticated', 'public.purge_inactive_accounts()', 'execute') then
    raise exception 'Retention must remain inaccessible to API callers';
  end if;
end $$;
rollback;
\echo '  ok   guest retention: expired, boundary, recent, future, account-linked, idempotency, privileges'
