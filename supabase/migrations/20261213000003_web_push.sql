begin;

create table public.push_preferences (
  user_id uuid primary key default auth.uid() references public.profiles(id) on delete cascade,
  client_confirmation boolean not null default true,
  client_reminder boolean not null default true,
  next_haircut boolean not null default false,
  staff_new boolean not null default true,
  staff_cancelled boolean not null default true,
  staff_moved boolean not null default true
);

create table public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references public.push_preferences(user_id) on delete cascade,
  endpoint text not null unique check (length(endpoint) <= 2048),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  user_agent text not null default '' check (length(user_agent) <= 512),
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
create index push_subscriptions_user_idx on public.push_subscriptions(user_id);

create table public.push_haircut_cycles (
  user_id uuid references public.push_preferences(user_id) on delete cascade,
  cycle_at timestamptz,
  primary key(user_id, cycle_at)
);
alter table public.push_haircut_cycles enable row level security;
revoke all on public.push_haircut_cycles from public, anon, authenticated;

create table public.push_queue (
  id bigint generated always as identity primary key,
  type text not null check (type in ('staff_new','staff_cancelled','staff_moved',
    'client_confirmation','client_reminder','next_haircut','test')),
  recipient_id uuid not null references public.push_preferences(user_id) on delete cascade,
  subscription_id bigint not null references public.push_subscriptions(id) on delete cascade,
  -- Keep cancellation delivery independent of deletion of the client's appointment.
  appointment_id bigint,
  cycle_at timestamptz,
  payload jsonb not null,
  send_after timestamptz not null,
  expires_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  attempts integer not null default 0,
  lease_until timestamptz,
  last_error text,
  dedupe_key text not null unique
);
create index push_queue_due_idx on public.push_queue(send_after) where status = 'pending';
create index push_queue_appointment_idx on public.push_queue(appointment_id) where status = 'pending';
create index push_queue_recipient_idx on public.push_queue(recipient_id);
create index push_queue_subscription_idx on public.push_queue(subscription_id);

alter table public.push_preferences enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.push_queue enable row level security;
revoke all on public.push_preferences, public.push_subscriptions, public.push_queue from public, anon, authenticated;
grant select, insert on public.push_preferences to authenticated;
grant update (client_confirmation, client_reminder, next_haircut, staff_new, staff_cancelled, staff_moved)
  on public.push_preferences to authenticated;
grant select, insert, delete on public.push_subscriptions to authenticated;
grant update (user_agent, last_seen) on public.push_subscriptions to authenticated;
create policy push_preferences_own on public.push_preferences to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy push_subscriptions_own on public.push_subscriptions to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create function public.push_allowed(uuid, text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select case when $2 = 'test' then true
    when left($2, 6) = 'staff_' and p.role <> 'staff' then false
    else (to_jsonb(s) ->> $2)::boolean end
    from public.push_preferences s join public.profiles p on p.id = s.user_id where s.user_id = $1), false)
$$;

create function public.push_client_time(timestamptz) returns timestamptz
language sql immutable set search_path = '' as $$
  select (case when local_at::time < time '08:30' then local_at::date + time '08:30'
    when local_at::time > time '21:00' then local_at::date + 1 + time '08:30'
    else local_at end) at time zone 'Europe/Bucharest'
  from (select $1 at time zone 'Europe/Bucharest' as local_at) t
$$;

create function public.push_kick() returns void
language plpgsql security definer set search_path = '' as $$
declare
  endpoint text;
  token text;
begin
  if to_regclass('vault.decrypted_secrets') is null then return; end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name = 'push_send_url';
  select decrypted_secret into token from vault.decrypted_secrets where name = 'push_send_token';
  if endpoint is null or token is null then return; end if;
  perform net.http_post(url := endpoint, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Push-Token', token),
    timeout_milliseconds := 20000);
exception when others then
  raise warning 'Aristocut push wake failed (%)', sqlstate;
end;
$$;

create function public.push_enqueue(p_type text, p_user uuid, p_target text, p_at timestamptz,
  p_expires timestamptz, p_key text, p_appointment bigint default null, p_device bigint default null) returns boolean
language plpgsql set search_path = '' as $$
declare
  scheduled timestamptz := case when left(p_type, 7) = 'client_' then public.push_client_time(p_at) else p_at end;
begin
  if scheduled >= p_expires or not public.push_allowed(p_user, p_type) then return false; end if;
  insert into public.push_queue(type, recipient_id, subscription_id, appointment_id, payload, send_after, expires_at, dedupe_key)
  select p_type, p_user, s.id, p_appointment, jsonb_build_object('type', p_type, 'url', p_target),
    scheduled, p_expires, p_key || ':' || s.id
  from public.push_subscriptions s where s.user_id = p_user and (p_device is null or s.id = p_device)
  on conflict (dedupe_key) do nothing;
  return found;
end;
$$;

create function public.push_client_target(a public.appointments) returns text
language sql stable set search_path = '' as $$
  select 'programare.html?zi=' || to_char(a.starts_at at time zone 'Europe/Bucharest', 'YYYY-MM-DD')
    || '&ora=' || to_char(a.starts_at at time zone 'Europe/Bucharest', 'HH24:MI') || '&id=' || a.id || '#programarile-mele'
$$;

create function public.push_booking_reminder(a public.appointments, p_device bigint default null) returns void
language plpgsql set search_path = '' as $$
declare
  local_at timestamp := a.starts_at at time zone 'Europe/Bucharest';
  reminder_at timestamptz := case when local_at::time < time '10:30'
    then (local_at::date + time '08:30') at time zone 'Europe/Bucharest'
    else a.starts_at - interval '2 hours' end;
begin
  if reminder_at >= now() and not exists (
    select 1 from public.push_queue where appointment_id = a.id and type = 'client_reminder' and status = 'sent'
  ) then
    perform public.push_enqueue('client_reminder', a.client_id, public.push_client_target(a), reminder_at,
      a.starts_at, 'reminder:' || a.id || ':' || extract(epoch from a.updated_at)
        || ':' || extract(epoch from a.starts_at) || ':' || a.barber_id, a.id, p_device);
  end if;
end;
$$;

create function public.push_on_subscription() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  booking public.appointments;
begin
  -- A client can subscribe from the confirmation screen after the appointment was inserted.
  for booking in select * from public.appointments a
    where a.client_id = new.user_id and a.status = 'booked' and a.starts_at > now()
  loop
    perform public.push_booking_reminder(booking, new.id);
  end loop;
  return new;
end;
$$;

create trigger push_subscription_created after insert on public.push_subscriptions
  for each row execute function public.push_on_subscription();

create function public.push_on_appointment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  changed boolean := false;
  stamp text := new.id || ':' || txid_current() || ':' || extract(epoch from clock_timestamp());
  local_at timestamp := new.starts_at at time zone 'Europe/Bucharest';
  staff_target text := 'staff.html?zi=' || to_char(local_at, 'YYYY-MM-DD') || '&ora=' || to_char(local_at, 'HH24:MI') || '&id=' || new.id;

begin
  if tg_op = 'UPDATE' then
    if old.status <> 'booked' or (new.status = old.status
      and new.starts_at = old.starts_at and new.barber_id = old.barber_id) then return new; end if;
    update public.push_queue set status = 'failed', last_error = 'appointment_changed'
      where appointment_id = new.id and type in ('client_confirmation','client_reminder','staff_new','staff_moved') and status = 'pending';
    if new.status = 'cancelled' or (new.status = 'booked' and new.barber_id <> old.barber_id) then
      changed := public.push_enqueue('staff_cancelled', old.barber_id,
        'staff.html?zi=' || to_char(old.starts_at at time zone 'Europe/Bucharest','YYYY-MM-DD')
        || '&ora=' || to_char(old.starts_at at time zone 'Europe/Bucharest','HH24:MI') || '&tag=' || old.id,
        now(), now() + interval '1 hour', 'cancel:' || stamp);
    end if;
  end if;

  if new.status = 'booked' then
    changed := public.push_enqueue(case when tg_op = 'INSERT' then 'staff_new' else 'staff_moved' end,
      new.barber_id, staff_target, now(), now() + interval '1 hour', 'staff:' || stamp, new.id) or changed;
    if tg_op = 'INSERT' then
      changed := public.push_enqueue('client_confirmation', new.client_id, public.push_client_target(new), now(), new.starts_at,
        'confirm:' || stamp, new.id) or changed;
    end if;
    perform public.push_booking_reminder(new);
  end if;
  if changed then perform public.push_kick(); end if;
  return new;
end;
$$;

create trigger push_appointment_change after insert or update of status, starts_at, barber_id on public.appointments
  for each row execute function public.push_on_appointment();

create function public.push_next_haircuts(p_now timestamptz default now()) returns void
language sql set search_path = '' as $$
  with cycles as materialized (
    select p.user_id, cycle.last_visit, due.send_at
    from public.push_preferences p
    cross join lateral (select public.last_visit_at(p.user_id) as last_visit offset 0) cycle
    cross join lateral (
      select (((cycle.last_visit + make_interval(days => coalesce(public.cadence_days(p.user_id),28)))
        at time zone 'Europe/Bucharest')::date - 2 + time '17:00') at time zone 'Europe/Bucharest' as send_at
    ) due
    where p.next_haircut and due.send_at > p_now - interval '1 minute' and due.send_at <= p_now + interval '1 hour'
      and exists (select 1 from public.push_subscriptions s where s.user_id = p.user_id)
      and not exists (select 1 from public.appointments a where a.client_id = p.user_id
        and a.status = 'booked' and a.starts_at > p_now)
  ), recorded as (
    insert into public.push_haircut_cycles(user_id, cycle_at)
    select c.user_id, c.last_visit from cycles c
    on conflict do nothing returning user_id, cycle_at
  )
  insert into public.push_queue(type, recipient_id, subscription_id, cycle_at, payload, send_after, expires_at, dedupe_key)
  select 'next_haircut', c.user_id, s.id, c.last_visit,
    '{"type":"next_haircut","url":"programare.html"}'::jsonb, c.send_at, c.send_at + interval '4 hours',
    'next:' || c.user_id || ':' || extract(epoch from c.last_visit) || ':' || s.id
  from recorded r join cycles c on c.user_id = r.user_id and c.last_visit = r.cycle_at
  join public.push_subscriptions s on s.user_id = c.user_id
$$;

create function public.push_job_eligible(q public.push_queue, p_now timestamptz) returns boolean
language sql stable set search_path = '' as $$
  select public.push_allowed(q.recipient_id, q.type)
    and (q.type not in ('client_confirmation','client_reminder','staff_new','staff_moved') or exists (
      select 1 from public.appointments a where a.id = q.appointment_id and a.status = 'booked'
        and q.recipient_id = case when left(q.type, 6) = 'staff_' then a.barber_id else a.client_id end
    ))
    and (q.type <> 'next_haircut' or (
      q.cycle_at is not distinct from public.last_visit_at(q.recipient_id)
      and not exists (select 1 from public.appointments a where a.client_id = q.recipient_id
        and a.status = 'booked' and a.starts_at > p_now)
    ))
$$;

create function public.push_claim(p_now timestamptz default now()) returns table(
  id bigint, attempt int, endpoint text, p256dh text, auth text, payload jsonb, expires_at timestamptz
)
language plpgsql security definer set search_path = '' as $$
begin
  perform public.push_next_haircuts(p_now);
  update public.push_queue q set status = 'failed', last_error = 'expired_or_ineligible'
    where q.status = 'pending' and coalesce(q.lease_until, '-infinity') <= p_now
      and (q.expires_at <= p_now or q.attempts >= 5
        or (q.send_after <= p_now and not public.push_job_eligible(q, p_now)));
  delete from public.push_queue q where q.status <> 'pending' and q.expires_at < p_now - interval '30 days';
  return query
    with candidates as (
      select q.id from public.push_queue q
      where q.status = 'pending' and q.send_after <= p_now and q.expires_at > p_now
        and q.attempts < 5 and coalesce(q.lease_until, '-infinity') <= p_now
        and public.push_job_eligible(q, p_now)
        and (left(q.type, 6) = 'staff_' or public.push_client_time(p_now) = p_now)
      order by q.send_after, q.id limit 20 for update skip locked
    ), claimed as (
      update public.push_queue q set attempts = q.attempts + 1, lease_until = p_now + interval '1 minute'
      from candidates c where q.id = c.id returning q.*
    )
    select c.id, c.attempts, s.endpoint, s.p256dh, s.auth, c.payload,
      case when left(c.type, 6) = 'staff_' then c.expires_at
        else least(c.expires_at, ((p_now at time zone 'Europe/Bucharest')::date + time '21:00') at time zone 'Europe/Bucharest') end
    from claimed c join public.push_subscriptions s on s.id = c.subscription_id and s.user_id = c.recipient_id;
end;
$$;

create function public.push_report(p_id bigint, p_attempt int, p_result text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  job public.push_queue;
begin
  if p_result = 'gone' then
    -- Lock the parent first so concurrent expired-device reports cannot deadlock on the cascade.
    perform 1 from public.push_subscriptions s
      where s.id = (select subscription_id from public.push_queue where id = p_id) for update;
    if not found then return; end if;
  end if;
  select * into job from public.push_queue where id = p_id and attempts = p_attempt and status = 'pending' for update;
  if not found then return; end if;
  if p_result = 'gone' then
    delete from public.push_subscriptions where id = job.subscription_id;
  else
    update public.push_queue set
      status = case when p_result = 'sent' then 'sent' when p_result = 'retry' and attempts < 5 then 'pending' else 'failed' end,
      send_after = case when p_result = 'retry' then now() + make_interval(secs => 30 * (2 ^ attempts))
        else send_after end,
      lease_until = null,
      last_error = case when p_result in ('retry','rejected') then p_result end
    where id = job.id;
  end if;
end;
$$;

create function public.push_test(p_subscription bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.push_client_time(now()) <> now() then
    raise exception 'push_quiet_hours';
  end if;
  insert into public.push_queue(type, recipient_id, subscription_id, payload, send_after, expires_at, dedupe_key)
  select 'test', s.user_id, s.id, '{"type":"test","url":"cont.html"}', now(), now() + interval '10 minutes',
    'test:' || s.id || ':' || floor(extract(epoch from now()) / 60)
  from public.push_subscriptions s where s.id = p_subscription and s.user_id = auth.uid()
  on conflict (dedupe_key) do nothing;
  if found then perform public.push_kick(); end if;
end;
$$;

revoke execute on function public.push_allowed(uuid,text), public.push_client_time(timestamptz),
  public.push_kick(), public.push_on_appointment(), public.push_next_haircuts(timestamptz),
  public.push_enqueue(text,uuid,text,timestamptz,timestamptz,text,bigint,bigint),
  public.push_client_target(public.appointments), public.push_booking_reminder(public.appointments,bigint),
  public.push_on_subscription(),
  public.push_job_eligible(public.push_queue,timestamptz), public.push_claim(timestamptz), public.push_report(bigint,int,text), public.push_test(bigint) from public, anon, authenticated;
grant execute on function public.push_claim(timestamptz), public.push_report(bigint,int,text) to service_role;
grant execute on function public.push_test(bigint) to authenticated;
commit;
