-- Aristocut: emails about bookings (programări), sent with Brevo by the Edge Function `booking-mail`.
--
--   * the client gets a confirmation when a booking is made, moved or cancelled (with a calendar file)
--   * the barber gets an email for a new, moved or cancelled booking, unless they made the change themselves
--   * a trigger on public.appointments writes one row per email into public.booking_mail (the outbox) with
--     what the email needs at that moment, then calls the function; pg_cron retries every 5 minutes
--   * nothing is queued while booking_mail_settings.enabled is false (no backlog is sent when it is switched on)
-- The Brevo API key is an Edge Function secret (BREVO_API_KEY), never stored in the database.

do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  end if;
end $$;

-- ───────────────────────── Settings ─────────────────────────

create table public.booking_mail_settings (
  id           smallint primary key default 1 check (id = 1),
  enabled      boolean not null default false,
  from_email   text check (from_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),   -- a sender verified in Brevo
  from_name    text not null default 'Aristocut Barbershop' check (char_length(from_name) <= 60),
  site_url     text not null default 'https://rlvphotoart.github.io/aristocut-site',
  function_url text default 'https://acsdgzkqitjlvmcsxiav.supabase.co/functions/v1/booking-mail',
  last_kick_at timestamptz
);
insert into public.booking_mail_settings default values;
alter table public.booking_mail_settings enable row level security;
revoke all on public.booking_mail_settings from anon, authenticated;

-- ───────────────────────── Outbox ─────────────────────────

create table public.booking_mail (
  id             bigint generated always as identity primary key,
  appointment_id bigint references public.appointments (id) on delete cascade,
  recipient_id   uuid not null references public.profiles (id) on delete cascade,
  role           text not null check (role in ('client', 'barber')),
  kind           text not null check (kind in ('booked', 'moved', 'cancelled')),
  payload        jsonb not null,
  created_at     timestamptz not null default now(),
  sent_at        timestamptz,
  claimed_at     timestamptz,                    -- taken by a function run; free again after 2 minutes
  attempts       integer not null default 0,
  last_error     text
);
create index booking_mail_unsent_idx on public.booking_mail (created_at) where sent_at is null;
alter table public.booking_mail enable row level security;
revoke all on public.booking_mail from anon, authenticated;

-- What an email about one appointment shows, frozen when the email is queued.
create function public.booking_mail_payload(a public.appointments, p_prev_at timestamptz default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'appointment_id', a.id, 'at', a.starts_at, 'ends', a.ends_at, 'prev_at', p_prev_at,
    'service', a.service_code, 'service_name', s.name, 'minutes', s.minutes, 'price', s.price_lei,
    'barber', coalesce(public.public_name(a.barber_id), public.first_name(a.barber_id), 'Frizer'),
    'client', coalesce(public.first_name(a.client_id), a.guest_name, 'Client'),
    'phone', (select phone from public.profiles where id = a.client_id),
    'source', a.source)
  from public.services s where s.code = a.service_code;
$$;

create function public.booking_mail_kick() returns void
language plpgsql security definer set search_path = '' as $$
declare s public.booking_mail_settings;
begin
  select * into s from public.booking_mail_settings;
  if not s.enabled or s.function_url is null then return; end if;
  if not exists (select 1 from public.booking_mail where sent_at is null and attempts < 5
                   and created_at > now() - interval '2 days') then return; end if;
  update public.booking_mail_settings set last_kick_at = now();
  perform net.http_post(url := s.function_url, body := '{}'::jsonb,
                        headers := '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds := 20000);
exception when others then
  raise warning 'booking_mail_kick: %', sqlerrm;
end $$;

-- Queues the emails for one change. The barber gets no email about a change they made themselves;
-- a client always gets a confirmation of their own booking, move or cancellation.
create function public.booking_mail_on_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_queued boolean := false;
begin
  if not coalesce((select enabled from public.booking_mail_settings), false) then return new; end if;

  if tg_op = 'INSERT' then
    if new.status = 'booked' then
      if new.client_id is not null then
        insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload)
        values (new.id, new.client_id, 'client', 'booked', public.booking_mail_payload(new));
        v_queued := true;
      end if;
      if v_actor is distinct from new.barber_id then
        insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload)
        values (new.id, new.barber_id, 'barber', 'booked', public.booking_mail_payload(new));
        v_queued := true;
      end if;
    end if;

  elsif old.status = 'booked' and new.status = 'cancelled' then
    if new.client_id is not null then
      insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload)
      values (new.id, new.client_id, 'client', 'cancelled', public.booking_mail_payload(new));
      v_queued := true;
    end if;
    if v_actor is distinct from new.barber_id then
      insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload)
      values (new.id, new.barber_id, 'barber', 'cancelled', public.booking_mail_payload(new));
      v_queued := true;
    end if;

  elsif new.status = 'booked' and old.status = 'booked'
        and (new.starts_at is distinct from old.starts_at or new.barber_id is distinct from old.barber_id) then
    if new.client_id is not null then
      insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload)
      values (new.id, new.client_id, 'client', 'moved', public.booking_mail_payload(new, old.starts_at));
      v_queued := true;
    end if;
    if new.barber_id is distinct from old.barber_id then
      -- the old barber loses the booking, the new one gets it
      if v_actor is distinct from old.barber_id then
        insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload)
        values (new.id, old.barber_id, 'barber', 'cancelled', public.booking_mail_payload(old));
        v_queued := true;
      end if;
      if v_actor is distinct from new.barber_id then
        insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload)
        values (new.id, new.barber_id, 'barber', 'booked', public.booking_mail_payload(new));
        v_queued := true;
      end if;
    elsif v_actor is distinct from new.barber_id then
      insert into public.booking_mail (appointment_id, recipient_id, role, kind, payload)
      values (new.id, new.barber_id, 'barber', 'moved', public.booking_mail_payload(new, old.starts_at));
      v_queued := true;
    end if;
  end if;

  if v_queued then perform public.booking_mail_kick(); end if;
  return new;
end $$;

create trigger booking_mail_change after insert or update of status, starts_at, barber_id on public.appointments
  for each row execute function public.booking_mail_on_change();

-- ───────────────────────── RPCs for booking-mail (service role only) ─────────────────────────

-- Claims up to 25 unsent emails (each is tried at most 5 times, for 2 days) with the recipient's address.
-- A claimed email is not handed to another run for 2 minutes, so overlapping runs never send it twice.
create function public.booking_mail_jobs() returns jsonb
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
       and (claimed_at is null or claimed_at < now() - interval '2 minutes')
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

create function public.booking_mail_report(p_id bigint, p_ok boolean, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  update public.booking_mail
     set sent_at = case when p_ok then now() else sent_at end,
         claimed_at = case when p_ok then claimed_at else null end,
         last_error = case when p_ok then null else left(p_error, 300) end
   where id = p_id;
$$;

revoke execute on function public.booking_mail_payload(public.appointments, timestamptz), public.booking_mail_kick(),
  public.booking_mail_on_change(), public.booking_mail_jobs(), public.booking_mail_report(bigint, boolean, text)
from public, anon, authenticated;
grant execute on function public.booking_mail_jobs(), public.booking_mail_report(bigint, boolean, text) to service_role;

-- ───────────────────────── Every 5 minutes ─────────────────────────
-- Retries emails that failed (Brevo down, a wrong key). Does nothing while disabled or with nothing to send.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('aristocut-booking-mail', '*/5 * * * *', 'select public.booking_mail_kick();');
  end if;
end $$;
