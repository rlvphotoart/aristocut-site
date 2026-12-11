-- Aristocut: own bookings (programări), first version, run in parallel with Fresha.
--
-- Rules enforced here, never in the browser:
--   * clients book with an account and consent; staff can also book a phone or walk-in client by name
--   * every barber works the salon hours (Tuesday–Saturday, 11:00–20:00, Europe/Bucharest) minus blocked time
--   * slots start every 15 minutes; a service ends before closing; clients book 1 hour to 30 days ahead
--   * one barber never has two overlapping appointments (exclusion constraint, also under concurrent requests)
--   * clients cancel or move their own booking until 2 hours before it starts; at most 2 upcoming bookings each
--     and at most 6 new bookings in 24 hours (cancelled ones count), so throwaway accounts cannot squat the calendar
--   * free slots are public but carry no client data; the agenda (names, phone) is for staff only
-- All numbers live in public.booking_settings (one row) and can be changed in the Table Editor.

create extension if not exists btree_gist with schema extensions;

-- ───────────────────────── Tables ─────────────────────────

create table public.booking_settings (
  id           smallint primary key default 1 check (id = 1),
  open_days    smallint[] not null default '{2,3,4,5,6}',   -- ISO weekday: 1 = Monday … 7 = Sunday
  opens        time not null default '11:00',
  closes       time not null default '20:00',
  step_min     integer not null default 15 check (step_min between 5 and 60),
  lead_min     integer not null default 60 check (lead_min >= 0),          -- earliest online booking, from now
  horizon_days integer not null default 30 check (horizon_days between 1 and 365),
  cancel_min   integer not null default 120 check (cancel_min >= 0),       -- client cancel / move cutoff
  max_active   integer not null default 2 check (max_active between 1 and 10),
  max_per_day  integer not null default 6 check (max_per_day between 1 and 50)   -- new bookings per client per 24 h
);
insert into public.booking_settings default values;
alter table public.booking_settings enable row level security;
revoke all on public.booking_settings from anon, authenticated;
create policy "booking_settings: public read" on public.booking_settings for select to anon, authenticated using (true);
grant select on public.booking_settings to anon, authenticated;

-- A staff account that does not cut hair (e.g. reception only) can be hidden from booking:
--   update public.profiles set takes_bookings = false where email = '…';
alter table public.profiles add column takes_bookings boolean not null default true;

create table public.time_off (
  id         bigint generated always as identity primary key,
  barber_id  uuid not null references public.profiles (id) on delete cascade,
  starts_at  timestamptz not null,
  ends_at    timestamptz not null,
  note       text check (char_length(note) <= 80),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index time_off_barber_idx on public.time_off (barber_id, starts_at);

create table public.appointments (
  id           bigint generated always as identity primary key,
  client_id    uuid references public.profiles (id) on delete cascade,   -- null for a phone / walk-in booking
  guest_name   text check (char_length(guest_name) <= 60),
  barber_id    uuid not null references public.profiles (id) on delete cascade,
  service_code text not null references public.services (code),
  starts_at    timestamptz not null,
  ends_at      timestamptz not null,
  status       text not null default 'booked' check (status in ('booked', 'done', 'no_show', 'cancelled')),
  source       text not null check (source in ('online', 'staff')),
  note         text check (char_length(note) <= 200),                     -- staff only
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (ends_at > starts_at),
  check (client_id is not null or guest_name is not null),
  constraint appointments_no_overlap
    exclude using gist (barber_id with =, tstzrange(starts_at, ends_at) with &&) where (status <> 'cancelled')
);
create index appointments_client_idx on public.appointments (client_id, starts_at);
create index appointments_day_idx on public.appointments (starts_at);

alter table public.time_off     enable row level security;
alter table public.appointments enable row level security;
-- No policies: everything goes through the functions below.
revoke all on public.time_off, public.appointments from anon, authenticated;

-- ───────────────────────── Helpers ─────────────────────────

-- Checks start, service and salon hours; returns the end. Client rules add the 1-hour lead and 30-day horizon.
create function public.booking_window(p_service text, p_start timestamptz, p_client_rules boolean) returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare s public.booking_settings; v_min integer; v_end timestamptz; v_local timestamp; v_day date;
begin
  select * into s from public.booking_settings;
  select minutes into v_min from public.services where code = p_service and active;
  if v_min is null then raise exception 'service_unknown' using errcode = 'P0001'; end if;
  if p_start is null then raise exception 'slot_invalid' using errcode = 'P0001'; end if;
  if p_client_rules then
    if p_start < now() + make_interval(mins => s.lead_min) then raise exception 'too_soon' using errcode = 'P0001'; end if;
    if p_start > now() + make_interval(days => s.horizon_days) then raise exception 'too_far' using errcode = 'P0001'; end if;
  end if;
  v_end := p_start + make_interval(mins => v_min);
  v_local := p_start at time zone 'Europe/Bucharest';
  v_day := v_local::date;
  if not (extract(isodow from v_day)::smallint = any (s.open_days))
     or v_local::time < s.opens
     or (v_end at time zone 'Europe/Bucharest') > v_day + s.closes
     or extract(second from v_local) <> 0
     or (extract(epoch from (v_local::time - s.opens)) / 60)::integer % s.step_min <> 0 then
    raise exception 'slot_invalid' using errcode = 'P0001';
  end if;
  return v_end;
end $$;

-- True when the barber has no appointment and no blocked time in [start, end). p_ignore: the booking being moved.
create function public.barber_free(p_barber uuid, p_start timestamptz, p_end timestamptz, p_ignore bigint) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.appointments a
                      where a.barber_id = p_barber and a.status <> 'cancelled' and a.id is distinct from p_ignore
                        and tstzrange(a.starts_at, a.ends_at) && tstzrange(p_start, p_end))
     and not exists (select 1 from public.time_off o
                      where o.barber_id = p_barber and tstzrange(o.starts_at, o.ends_at) && tstzrange(p_start, p_end));
$$;

-- Raises unless p_barber is a staff member who takes bookings and is free.
create function public.assert_barber_free(p_barber uuid, p_start timestamptz, p_end timestamptz, p_ignore bigint) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where id = p_barber and role = 'staff' and takes_bookings) then
    raise exception 'barber_unknown' using errcode = 'P0001';
  end if;
  if not public.barber_free(p_barber, p_start, p_end, p_ignore) then
    raise exception 'slot_taken' using errcode = 'P0001';
  end if;
end $$;

-- What a client may see about one of their appointments.
create function public.appointment_json(p_id bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', a.id, 'at', a.starts_at, 'ends', a.ends_at, 'status', a.status,
    'service', a.service_code, 'service_name', s.name, 'price', s.price_lei,
    'barber_id', a.barber_id, 'barber', coalesce(public.public_name(a.barber_id), 'Frizer'))
  from public.appointments a join public.services s on s.code = a.service_code
  where a.id = p_id;
$$;

-- ───────────────────────── Public: free slots ─────────────────────────

-- Free start times on one day for one service, with the barbers free at each. No client data.
create function public.available_slots(p_date date, p_service text, p_barber uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.booking_settings; v_min integer; v_open boolean; v_barbers jsonb; v_slots jsonb;
begin
  select * into s from public.booking_settings;
  select minutes into v_min from public.services where code = p_service and active;
  if v_min is null then raise exception 'service_unknown' using errcode = 'P0001'; end if;
  v_open := extract(isodow from p_date)::smallint = any (s.open_days);

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', coalesce(public.public_name(id), 'Frizer'))
                            order by public.public_name(id)), '[]')
    into v_barbers
    from public.profiles where role = 'staff' and takes_bookings and (p_barber is null or id = p_barber);

  with b as (
    select id from public.profiles where role = 'staff' and takes_bookings and (p_barber is null or id = p_barber)
  ), t as (
    select g as starts_at, g + make_interval(mins => v_min) as ends_at
      from generate_series((p_date + s.opens) at time zone 'Europe/Bucharest',
                           (p_date + s.closes) at time zone 'Europe/Bucharest' - make_interval(mins => v_min),
                           make_interval(mins => s.step_min)) g
     where v_open
       and g >= now() + make_interval(mins => s.lead_min)
       and g <= now() + make_interval(days => s.horizon_days)
  ), free as (
    select t.starts_at, b.id from t cross join b
     where public.barber_free(b.id, t.starts_at, t.ends_at, null)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'at', starts_at, 'time', to_char(starts_at at time zone 'Europe/Bucharest', 'HH24:MI'), 'barbers', ids)
           order by starts_at), '[]')
    into v_slots
    from (select starts_at, jsonb_agg(id order by id) as ids from free group by starts_at) x;

  return jsonb_build_object('date', p_date, 'service', p_service, 'minutes', v_min, 'open', v_open,
                            'barbers', v_barbers, 'slots', v_slots);
end $$;

-- ───────────────────────── Client ─────────────────────────

-- Books a slot. p_barber null = "oricine": the free barber with the fewest bookings that day.
create function public.book_appointment(p_service text, p_start timestamptz, p_barber uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); s public.booking_settings; v_end timestamptz; v_barber uuid; v_id bigint;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.profiles where id = v_uid and consent_at is not null) then
    raise exception 'no_consent' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:' || v_uid::text, 0));   -- one booking at a time per client
  select * into s from public.booking_settings;
  if (select count(*) from public.appointments
       where client_id = v_uid and status = 'booked' and starts_at > now()) >= s.max_active then
    raise exception 'too_many' using errcode = 'P0001';
  end if;
  if (select count(*) from public.appointments
       where client_id = v_uid and created_at > now() - interval '24 hours') >= s.max_per_day then
    raise exception 'too_many_recent' using errcode = 'P0001';
  end if;
  if p_barber = v_uid then raise exception 'self_barber' using errcode = 'P0001'; end if;
  v_end := public.booking_window(p_service, p_start, true);

  if p_barber is null then
    select p.id into v_barber
      from public.profiles p
     where p.role = 'staff' and p.takes_bookings and p.id <> v_uid
       and public.barber_free(p.id, p_start, v_end, null)
     order by (select count(*) from public.appointments a
                where a.barber_id = p.id and a.status <> 'cancelled'
                  and (a.starts_at at time zone 'Europe/Bucharest')::date = (p_start at time zone 'Europe/Bucharest')::date),
              public.public_name(p.id)
     limit 1;
    if v_barber is null then raise exception 'slot_taken' using errcode = 'P0001'; end if;
  else
    v_barber := p_barber;
    perform public.assert_barber_free(v_barber, p_start, v_end, null);
  end if;

  begin
    insert into public.appointments (client_id, barber_id, service_code, starts_at, ends_at, source, created_by)
    values (v_uid, v_barber, p_service, p_start, v_end, 'online', v_uid)
    returning id into v_id;
  exception when exclusion_violation then
    raise exception 'slot_taken' using errcode = 'P0001';
  end;
  return public.appointment_json(v_id);
end $$;

create function public.my_appointments() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); s public.booking_settings;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  select * into s from public.booking_settings;
  return jsonb_build_object(
    'upcoming', (select coalesce(jsonb_agg(public.appointment_json(id) || jsonb_build_object(
                   'can_change', starts_at >= now() + make_interval(mins => s.cancel_min)) order by starts_at), '[]')
                   from public.appointments where client_id = v_uid and status = 'booked' and ends_at > now()),
    'past',     (select coalesce(jsonb_agg(public.appointment_json(id) order by starts_at desc), '[]')
                   from (select id, starts_at from public.appointments
                          where client_id = v_uid and not (status = 'booked' and ends_at > now())
                          order by starts_at desc limit 10) x),
    'cancel_min', s.cancel_min,
    'max_active', s.max_active
  );
end $$;

-- Loads one of the client's own bookings that can still change, or raises.
create function public.my_changeable(p_id bigint) returns public.appointments
language plpgsql security definer set search_path = '' as $$
declare v_row public.appointments; s public.booking_settings;
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  select * into s from public.booking_settings;
  select * into v_row from public.appointments where id = p_id and client_id = auth.uid() for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if v_row.status <> 'booked' then raise exception 'not_active' using errcode = 'P0001'; end if;
  if v_row.starts_at < now() + make_interval(mins => s.cancel_min) then raise exception 'too_late' using errcode = 'P0001'; end if;
  return v_row;
end $$;

create function public.cancel_my_appointment(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.my_changeable(p_id);
  update public.appointments set status = 'cancelled', updated_at = now() where id = p_id;
  return public.appointment_json(p_id);
end $$;

-- Moves the client's booking to a new start; p_barber null keeps the same barber.
create function public.move_my_appointment(p_id bigint, p_start timestamptz, p_barber uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.appointments; v_end timestamptz; v_barber uuid;
begin
  v_row := public.my_changeable(p_id);
  v_barber := coalesce(p_barber, v_row.barber_id);
  if v_barber = auth.uid() then raise exception 'self_barber' using errcode = 'P0001'; end if;
  v_end := public.booking_window(v_row.service_code, p_start, true);
  perform public.assert_barber_free(v_barber, p_start, v_end, p_id);
  begin
    update public.appointments
       set starts_at = p_start, ends_at = v_end, barber_id = v_barber, updated_at = now()
     where id = p_id;
  exception when exclusion_violation then
    raise exception 'slot_taken' using errcode = 'P0001';
  end;
  return public.appointment_json(p_id);
end $$;

-- ───────────────────────── Staff ─────────────────────────

-- One day for the Recepție agenda: barbers, every appointment (cancelled too) and blocked time.
create function public.staff_agenda(p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_from timestamptz; v_to timestamptz;
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  v_from := p_date::timestamp at time zone 'Europe/Bucharest';
  v_to := (p_date + 1)::timestamp at time zone 'Europe/Bucharest';
  return jsonb_build_object(
    'date', p_date,
    'settings', (select to_jsonb(s) - 'id' from public.booking_settings s),
    'barbers', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', public.first_name(id), 'me', id = auth.uid())
                  order by public.first_name(id)), '[]')
                  from public.profiles where role = 'staff' and takes_bookings),
    'appointments', (select coalesce(jsonb_agg(jsonb_build_object(
                       'id', a.id, 'barber_id', a.barber_id, 'barber', public.first_name(a.barber_id),
                       'at', a.starts_at, 'ends', a.ends_at,
                       'time', to_char(a.starts_at at time zone 'Europe/Bucharest', 'HH24:MI'),
                       'end_time', to_char(a.ends_at at time zone 'Europe/Bucharest', 'HH24:MI'),
                       'service', a.service_code, 'service_name', sv.name, 'status', a.status, 'source', a.source,
                       'client', coalesce(public.first_name(a.client_id), a.guest_name),
                       'guest', a.client_id is null, 'phone', p.phone, 'note', a.note,
                       'no_shows', case when a.client_id is null then 0 else
                                     (select count(*) from public.appointments n where n.client_id = a.client_id
                                       and n.status = 'no_show' and n.starts_at > now() - interval '12 months') end)
                       order by a.starts_at, a.id), '[]')
                       from public.appointments a
                       join public.services sv on sv.code = a.service_code
                       left join public.profiles p on p.id = a.client_id
                      where a.starts_at >= v_from and a.starts_at < v_to),
    'blocks', (select coalesce(jsonb_agg(jsonb_build_object(
                 'id', o.id, 'barber_id', o.barber_id, 'barber', public.first_name(o.barber_id),
                 'from', o.starts_at, 'to', o.ends_at, 'note', o.note) order by o.starts_at), '[]')
                 from public.time_off o
                where tstzrange(o.starts_at, o.ends_at) && tstzrange(v_from, v_to))
  );
end $$;

-- A phone or walk-in booking by name. Salon hours and overlap apply; the 1-hour lead and horizon do not.
create function public.staff_book(p_barber uuid, p_service text, p_start timestamptz, p_guest_name text, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_barber uuid; v_end timestamptz; v_id bigint; v_name text := nullif(trim(coalesce(p_guest_name, '')), '');
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  if v_name is null then raise exception 'guest_name_required' using errcode = 'P0001'; end if;
  v_barber := public.check_barber(p_barber);
  v_end := public.booking_window(p_service, p_start, false);
  perform public.assert_barber_free(v_barber, p_start, v_end, null);
  begin
    insert into public.appointments (guest_name, barber_id, service_code, starts_at, ends_at, source, note, created_by)
    values (left(v_name, 60), v_barber, p_service, p_start, v_end, 'staff', left(nullif(trim(coalesce(p_note, '')), ''), 200), auth.uid())
    returning id into v_id;
  exception when exclusion_violation then
    raise exception 'slot_taken' using errcode = 'P0001';
  end;
  return public.appointment_json(v_id);
end $$;

create function public.staff_move(p_id bigint, p_start timestamptz, p_barber uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row public.appointments; v_barber uuid; v_end timestamptz;
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  select * into v_row from public.appointments where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if v_row.status = 'cancelled' then raise exception 'not_active' using errcode = 'P0001'; end if;
  v_barber := coalesce(p_barber, v_row.barber_id);
  if v_barber = v_row.client_id then raise exception 'self_barber' using errcode = 'P0001'; end if;
  v_end := public.booking_window(v_row.service_code, p_start, false);
  perform public.assert_barber_free(v_barber, p_start, v_end, p_id);
  begin
    update public.appointments
       set starts_at = p_start, ends_at = v_end, barber_id = v_barber, updated_at = now()
     where id = p_id;
  exception when exclusion_violation then
    raise exception 'slot_taken' using errcode = 'P0001';
  end;
  return public.appointment_json(p_id);
end $$;

-- booked / done (came) / no_show / cancelled. Re-opening a cancelled booking re-checks overlap.
create function public.staff_set_status(p_id bigint, p_status text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  if p_status is null or p_status not in ('booked', 'done', 'no_show', 'cancelled') then
    raise exception 'status_invalid' using errcode = 'P0001';
  end if;
  begin
    update public.appointments set status = p_status, updated_at = now() where id = p_id;
  exception when exclusion_violation then
    raise exception 'slot_taken' using errcode = 'P0001';
  end;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  return public.appointment_json(p_id);
end $$;

-- Blocks a barber's time (break, day off, holiday). p_barber null = the signed-in staff member.
create function public.staff_block(p_barber uuid, p_from timestamptz, p_to timestamptz, p_note text default null) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '62 days' then
    raise exception 'range_invalid' using errcode = 'P0001';
  end if;
  insert into public.time_off (barber_id, starts_at, ends_at, note, created_by)
  values (public.check_barber(p_barber), p_from, p_to, left(nullif(trim(coalesce(p_note, '')), ''), 80), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create function public.staff_unblock(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  delete from public.time_off where id = p_id;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
end $$;

-- ───────────────────────── GDPR ─────────────────────────

-- Data export: the previous version plus the client's appointments.
create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'exported_at', now(),
    'profile', (select to_jsonb(p) - 'role' - 'invited_by' - 'takes_bookings' || jsonb_build_object('invited_by', public.public_name(p.invited_by))
                  from public.profiles p where id = v_uid),
    'visits',  (select coalesce(jsonb_agg(jsonb_build_object('service', service_code, 'kind', kind, 'reward', reward_code,
                  'price_lei', price_lei, 'confirmed_at', confirmed_at,
                  'barber', public.public_name(coalesce(barber_id, confirmed_by))) order by confirmed_at), '[]')
                  from public.visits where client_id = v_uid),
    'points',  (select coalesce(jsonb_agg(jsonb_build_object('delta', delta, 'reason', reason, 'at', created_at) order by created_at), '[]')
                  from public.points_ledger where client_id = v_uid),
    'style_cards', (select coalesce(jsonb_agg(jsonb_build_object('at', c.created_at, 'barber', public.public_name(c.barber_id), 'note', c.note,
                  'photos_jpeg_base64', (select coalesce(jsonb_agg(encode(ph.data, 'base64') order by ph.id), '[]')
                                           from public.style_photos ph where ph.card_id = c.id)) order by c.created_at), '[]')
                  from public.style_cards c where c.client_id = v_uid),
    'appointments', (select coalesce(jsonb_agg(jsonb_build_object('at', a.starts_at, 'service', a.service_code,
                  'barber', public.public_name(a.barber_id), 'status', a.status, 'booked_at', a.created_at) order by a.starts_at), '[]')
                  from public.appointments a where a.client_id = v_uid),
    'balance', public.points_balance(v_uid)
  );
end $$;

-- Retention: an account with an upcoming booking is kept until that booking has passed.
create or replace function public.purge_inactive_accounts() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  with gone as (
    delete from auth.users u
     using public.profiles p
     where p.id = u.id and p.role = 'client'
       and coalesce(public.last_visit_at(p.id), p.created_at) < now() - interval '12 months'
       and not exists (select 1 from public.appointments a
                        where a.client_id = p.id and a.status = 'booked' and a.ends_at > now())
    returning u.id
  ) select count(*) into v_count from gone;
  delete from public.visit_codes where expires_at < now() - interval '1 day';
  return v_count;
end $$;

-- ───────────────────────── Function privileges ─────────────────────────

revoke execute on function
  public.booking_window(text, timestamptz, boolean), public.barber_free(uuid, timestamptz, timestamptz, bigint),
  public.assert_barber_free(uuid, timestamptz, timestamptz, bigint), public.appointment_json(bigint),
  public.my_changeable(bigint),
  public.available_slots(date, text, uuid),
  public.book_appointment(text, timestamptz, uuid), public.my_appointments(), public.cancel_my_appointment(bigint),
  public.move_my_appointment(bigint, timestamptz, uuid),
  public.staff_agenda(date), public.staff_book(uuid, text, timestamptz, text, text), public.staff_move(bigint, timestamptz, uuid),
  public.staff_set_status(bigint, text), public.staff_block(uuid, timestamptz, timestamptz, text), public.staff_unblock(bigint),
  public.export_my_data(), public.purge_inactive_accounts()
from public, anon, authenticated;

grant execute on function public.available_slots(date, text, uuid) to anon, authenticated;

grant execute on function
  public.book_appointment(text, timestamptz, uuid), public.my_appointments(), public.cancel_my_appointment(bigint),
  public.move_my_appointment(bigint, timestamptz, uuid),
  public.staff_agenda(date), public.staff_book(uuid, text, timestamptz, text, text), public.staff_move(bigint, timestamptz, uuid),
  public.staff_set_status(bigint, text), public.staff_block(uuid, timestamptz, timestamptz, text), public.staff_unblock(bigint),
  public.export_my_data()
to authenticated;
