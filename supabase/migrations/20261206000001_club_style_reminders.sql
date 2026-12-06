-- Aristocut: Clubul Aristocut, style cards, rebook and reminders, birthday, invite a friend, gallery.
-- Runs after 20261205000001_loyalty_schema.sql on Supabase Free. Paste into SQL Editor → Run.
-- Safe on a live project: it only adds tables/columns and replaces functions; no existing row is changed
-- except visits.barber_id, which is back-filled from confirmed_by.
--
-- New rules (all values live in public.club_settings, so they can be changed without code):
--   * Rhythm bonus:  +15 points when a paid visit comes within 35 days of the previous visit
--   * Levels (visits in the last 12 months, before today's): Client 0–2, Obișnuit 3–7 (+10/visit), Membru al casei 8+ (+20/visit)
--   * Birthday:      +50 points on the first paid visit in the birthday month, once a year
--                    (only once the date has been saved for 30 days, so it can't be set on the spot)
--   * Invite:        +50 for both when an invited friend's first visit is confirmed (max 10 invites a year)
-- Style photos are stored in the database (not Storage) on purpose: account deletion and the
-- 12-month retention job run in SQL, and Storage files can't be deleted from SQL. Rows here cascade.

-- ───────────────────────── Settings ─────────────────────────

create table public.club_settings (
  id              smallint primary key default 1 check (id = 1),
  rhythm_days     integer not null default 35  check (rhythm_days between 7 and 120),
  rhythm_bonus    integer not null default 15  check (rhythm_bonus >= 0),
  regular_from    integer not null default 3   check (regular_from >= 1),
  house_from      integer not null default 8   check (house_from > regular_from),
  regular_bonus   integer not null default 10  check (regular_bonus >= 0),
  house_bonus     integer not null default 20  check (house_bonus >= 0),
  birthday_bonus  integer not null default 50  check (birthday_bonus >= 0),
  invite_bonus    integer not null default 50  check (invite_bonus >= 0),
  invite_yearly   integer not null default 10  check (invite_yearly >= 0)
);
insert into public.club_settings default values;
alter table public.club_settings enable row level security;
create policy "club_settings: public read" on public.club_settings for select to anon, authenticated using (true);
grant select on public.club_settings to anon, authenticated;

-- ───────────────────────── Columns ─────────────────────────

alter table public.profiles
  add column birthday_day    smallint check (birthday_day between 1 and 31),
  add column birthday_month  smallint check (birthday_month between 1 and 12),
  add column birthday_set_at timestamptz,                             -- the bonus counts 30 days after saving
  add column style_photos_ok boolean not null default false,          -- client allows photos on the style card
  add column invite_code     text unique,
  add column invited_by      uuid references public.profiles (id) on delete set null,
  add constraint birthday_pair check ((birthday_day is null) = (birthday_month is null));

alter table public.visits
  add column barber_id uuid references public.profiles (id) on delete set null;
update public.visits set barber_id = confirmed_by where barber_id is null;

alter table public.points_ledger drop constraint points_ledger_reason_check;
alter table public.points_ledger add constraint points_ledger_reason_check
  check (reason in ('visit', 'welcome', 'redeem', 'expire', 'rhythm', 'level', 'birthday', 'invite'));

-- ───────────────────────── Style cards ─────────────────────────

create table public.style_cards (
  id         bigint generated always as identity primary key,
  client_id  uuid not null references public.profiles (id) on delete cascade,
  visit_id   bigint not null unique references public.visits (id) on delete cascade,
  barber_id  uuid references public.profiles (id) on delete set null,
  note       text check (char_length(note) <= 600),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index style_cards_client_idx on public.style_cards (client_id, created_at desc);

create table public.style_photos (
  id          bigint generated always as identity primary key,
  card_id     bigint not null references public.style_cards (id) on delete cascade,
  client_id   uuid not null references public.profiles (id) on delete cascade,
  data        bytea not null check (octet_length(data) between 1000 and 200000),   -- one compressed JPEG
  barber_pick boolean not null default false,   -- the barber thinks it suits the public gallery
  public_ok   boolean not null default false,   -- the client allows it on the site (only if barber_pick)
  created_at  timestamptz not null default now()
);
create index style_photos_card_idx on public.style_photos (card_id);
create index style_photos_gallery_idx on public.style_photos (created_at desc) where barber_pick and public_ok;

alter table public.style_cards  enable row level security;
alter table public.style_photos enable row level security;
-- No policies: everything goes through the RPCs below.
revoke all on public.style_cards, public.style_photos from anon, authenticated;

-- ───────────────────────── Helpers ─────────────────────────

create function public.first_name(p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(split_part(trim(full_name), ' ', 1), ''), split_part(email, '@', 1))
    from public.profiles where id = p_id;
$$;

-- Distinct visit days in the 12 months before p_at (today's visit not included).
create function public.visits_last_year(p_client uuid, p_at timestamptz default now()) returns integer
language sql stable security definer set search_path = '' as $$
  select count(distinct (confirmed_at at time zone 'Europe/Bucharest')::date)::integer
    from public.visits
   where client_id = p_client
     and confirmed_at >= p_at - interval '12 months'
     and (confirmed_at at time zone 'Europe/Bucharest')::date < (p_at at time zone 'Europe/Bucharest')::date;
$$;

create function public.level_of(p_visits integer) returns text
language sql stable security definer set search_path = '' as $$
  select case when p_visits >= s.house_from then 'house' when p_visits >= s.regular_from then 'regular' else 'client' end
    from public.club_settings s;
$$;

-- Usual gap between visits: median of the last 6 gaps between distinct visit days, clamped to 10–90 days.
create function public.cadence_days(p_client uuid) returns integer
language sql stable security definer set search_path = '' as $$
  with days as (
    select distinct (confirmed_at at time zone 'Europe/Bucharest')::date as d
      from public.visits where client_id = p_client
     order by d desc limit 7
  ), gaps as (
    select d - lead(d) over (order by d desc) as g from days
  )
  select case when count(g) = 0 then null
              else least(90, greatest(10, round(percentile_cont(0.5) within group (order by g))))::integer end
    from gaps where g is not null;
$$;

-- Bonuses a paid visit confirmed now would earn, before it is inserted. One source of truth for
-- the staff preview (staff_lookup) and the real booking (staff_confirm_visit).
create function public.visit_bonuses(p_client uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.club_settings;
  v_last timestamptz := public.last_visit_at(p_client);
  v_first boolean := v_last is null;
  v_level text := public.level_of(public.visits_last_year(p_client));
  v_p public.profiles;
  v_items jsonb := '[]';
  v_month integer := extract(month from now() at time zone 'Europe/Bucharest');
  v_year integer := extract(year from now() at time zone 'Europe/Bucharest');
begin
  select * into s from public.club_settings;
  select * into v_p from public.profiles where id = p_client;

  if v_first then
    v_items := v_items || jsonb_build_object('reason', 'welcome', 'points', 50);
    if v_p.invited_by is not null and s.invite_bonus > 0 then
      v_items := v_items || jsonb_build_object('reason', 'invite', 'points', s.invite_bonus);
    end if;
  elsif now() - v_last <= make_interval(days => s.rhythm_days) and s.rhythm_bonus > 0 then
    v_items := v_items || jsonb_build_object('reason', 'rhythm', 'points', s.rhythm_bonus);
  end if;

  if v_level = 'regular' and s.regular_bonus > 0 then
    v_items := v_items || jsonb_build_object('reason', 'level', 'points', s.regular_bonus, 'level', v_level);
  elsif v_level = 'house' and s.house_bonus > 0 then
    v_items := v_items || jsonb_build_object('reason', 'level', 'points', s.house_bonus, 'level', v_level);
  end if;

  if v_p.birthday_month = v_month and v_p.birthday_set_at < now() - interval '30 days' and s.birthday_bonus > 0 and not exists (
       select 1 from public.points_ledger where client_id = p_client and reason = 'birthday'
          and extract(year from created_at at time zone 'Europe/Bucharest') = v_year) then
    v_items := v_items || jsonb_build_object('reason', 'birthday', 'points', s.birthday_bonus);
  end if;

  return jsonb_build_object(
    'items', v_items,
    'total', (select coalesce(sum((i ->> 'points')::integer), 0) from jsonb_array_elements(v_items) i)
  );
end $$;

create function public.ensure_invite_code(p_client uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_code text;
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
begin
  select invite_code into v_code from public.profiles where id = p_client;
  if v_code is not null then return v_code; end if;
  loop
    v_bytes := extensions.gen_random_bytes(6);
    v_code := '';
    for i in 0..5 loop v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1); end loop;
    begin
      update public.profiles set invite_code = v_code where id = p_client and invite_code is null;
      exit;
    exception when unique_violation then end;
  end loop;
  return (select invite_code from public.profiles where id = p_client);
end $$;

create function public.card_json(p_card public.style_cards) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_card.id, 'visit_id', p_card.visit_id, 'at', p_card.created_at,
    'barber', public.first_name(p_card.barber_id), 'note', p_card.note,
    'service', (select service_code from public.visits where id = p_card.visit_id),
    'photos', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'pick', barber_pick, 'public', public_ok) order by id), '[]')
                 from public.style_photos where card_id = p_card.id)
  );
$$;

-- ───────────────────────── Client RPCs ─────────────────────────

create or replace function public.my_summary() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_last timestamptz;
  v_lastv public.visits;
  v_p public.profiles;
  s public.club_settings;
  v_count integer;
  v_cadence integer;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  select * into s from public.club_settings;
  select * into v_p from public.profiles where id = v_uid;
  v_last := public.last_visit_at(v_uid);
  select * into v_lastv from public.visits where client_id = v_uid order by confirmed_at desc, id desc limit 1;
  v_count := public.visits_last_year(v_uid, now() + interval '1 day');   -- include today for the client's view
  v_cadence := public.cadence_days(v_uid);
  return jsonb_build_object(
    'balance',       public.points_balance(v_uid),
    'last_visit_at', v_last,
    'expires_at',    case when v_last is null then null else v_last + interval '12 months' end,
    'visits',        (select count(*) from public.visits where client_id = v_uid),
    'rewards',       (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'name', name, 'cost', cost_points) order by sort), '[]')
                        from public.rewards),
    'last_visit',    case when v_lastv.id is null then null else jsonb_build_object(
                       'service', v_lastv.service_code, 'kind', v_lastv.kind, 'at', v_lastv.confirmed_at,
                       'barber', public.first_name(coalesce(v_lastv.barber_id, v_lastv.confirmed_by))) end,
    'cadence_days',  v_cadence,
    'next_due',      case when v_last is null then null else v_last + make_interval(days => coalesce(v_cadence, 28)) end,
    'rhythm_until',  case when v_last is null then null else v_last + make_interval(days => s.rhythm_days) end,
    'level',         jsonb_build_object('key', public.level_of(v_count), 'visits_12m', v_count,
                       'regular_from', s.regular_from, 'house_from', s.house_from),
    'next_bonus',    public.visit_bonuses(v_uid),
    'birthday',      case when v_p.birthday_month is null then null
                          else jsonb_build_object('day', v_p.birthday_day, 'month', v_p.birthday_month,
                                 'active_from', v_p.birthday_set_at + interval '30 days') end,
    'invite_code',   public.ensure_invite_code(v_uid),
    'invited',       v_p.invited_by is not null,
    'invites',       (select count(*) from public.points_ledger where client_id = v_uid and reason = 'invite' and visit_id is null),
    'style_photos_ok', v_p.style_photos_ok,
    'settings',      to_jsonb(s) - 'id'
  );
end $$;

-- Birthday: day and month only (no year), and only once, so it can't be moved to chase the bonus.
create function public.set_birthday(p_day integer, p_month integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  if p_month not between 1 and 12 or p_day not between 1 and
     extract(day from (make_date(2024, p_month, 1) + interval '1 month - 1 day'))::integer then
    raise exception 'birthday_invalid' using errcode = 'P0001';
  end if;
  update public.profiles set birthday_day = p_day, birthday_month = p_month, birthday_set_at = now()
   where id = auth.uid() and birthday_month is null;
  if not found then raise exception 'birthday_locked' using errcode = 'P0001'; end if;
end $$;

-- Invite: a new client (no visits yet) enters a friend's code once.
create function public.use_invite(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_from uuid;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  select id into v_from from public.profiles
   where invite_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if v_from is null then raise exception 'invite_unknown' using errcode = 'P0001'; end if;
  if v_from = v_uid then raise exception 'invite_self' using errcode = 'P0001'; end if;
  if exists (select 1 from public.visits where client_id = v_uid) then raise exception 'invite_too_late' using errcode = 'P0001'; end if;
  update public.profiles set invited_by = v_from where id = v_uid and invited_by is null;
  if not found then raise exception 'invite_already' using errcode = 'P0001'; end if;
  return jsonb_build_object('from', public.first_name(v_from));
end $$;

-- Photos on the style card are opt-in; switching off deletes every photo at once.
create function public.set_style_photos(p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  update public.profiles set style_photos_ok = coalesce(p_on, false) where id = auth.uid();
  if not coalesce(p_on, false) then
    delete from public.style_photos where client_id = auth.uid();
  end if;
end $$;

create function public.my_style() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  return (select coalesce(jsonb_agg(public.card_json(c) order by c.created_at desc), '[]')
            from public.style_cards c
           where c.id in (select id from public.style_cards where client_id = auth.uid() order by created_at desc limit 6));
end $$;

-- One photo as base64. The owner or any staff member may read it.
create function public.style_photo(p_id bigint) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_row public.style_photos;
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  select * into v_row from public.style_photos where id = p_id;
  if not found or (v_row.client_id <> auth.uid() and not public.is_staff()) then
    raise exception 'photo_unknown' using errcode = 'P0001';
  end if;
  return encode(v_row.data, 'base64');
end $$;

create function public.set_photo_public(p_id bigint, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  update public.style_photos set public_ok = coalesce(p_on, false)
   where id = p_id and client_id = auth.uid() and (barber_pick or not coalesce(p_on, false));
  if not found then raise exception 'photo_unknown' using errcode = 'P0001'; end if;
end $$;

-- Public gallery: photos the barber picked AND the client allowed. No names, no dates.
create function public.gallery() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'jpeg', encode(data, 'base64')) order by created_at desc), '[]')
    from (select id, data, created_at from public.style_photos
           where barber_pick and public_ok order by created_at desc limit 6) p;
$$;

create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'exported_at', now(),
    'profile', (select to_jsonb(p) - 'role' - 'invited_by' || jsonb_build_object('invited_by', public.first_name(p.invited_by))
                  from public.profiles p where id = v_uid),
    'visits',  (select coalesce(jsonb_agg(jsonb_build_object('service', service_code, 'kind', kind, 'reward', reward_code,
                  'price_lei', price_lei, 'confirmed_at', confirmed_at,
                  'barber', public.first_name(coalesce(barber_id, confirmed_by))) order by confirmed_at), '[]')
                  from public.visits where client_id = v_uid),
    'points',  (select coalesce(jsonb_agg(jsonb_build_object('delta', delta, 'reason', reason, 'at', created_at) order by created_at), '[]')
                  from public.points_ledger where client_id = v_uid),
    'style_cards', (select coalesce(jsonb_agg(jsonb_build_object('at', c.created_at, 'barber', public.first_name(c.barber_id), 'note', c.note,
                  'photos_jpeg_base64', (select coalesce(jsonb_agg(encode(ph.data, 'base64') order by ph.id), '[]')
                                           from public.style_photos ph where ph.card_id = c.id)) order by c.created_at), '[]')
                  from public.style_cards c where c.client_id = v_uid),
    'balance', public.points_balance(v_uid)
  );
end $$;

-- ───────────────────────── Staff RPCs ─────────────────────────

create function public.staff_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', public.first_name(id), 'me', id = auth.uid())
                   order by public.first_name(id)), '[]')
            from public.profiles where role = 'staff');
end $$;

create or replace function public.staff_lookup(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_balance integer; v_p public.profiles; v_card public.style_cards;
begin
  v_client := public.claim_code(p_code, false);
  v_balance := public.points_balance(v_client);
  select * into v_p from public.profiles where id = v_client;
  select * into v_card from public.style_cards where client_id = v_client order by created_at desc limit 1;
  return jsonb_build_object(
    'name',     public.first_name(v_client),
    'balance',  v_balance,
    'visits',   (select count(*) from public.visits where client_id = v_client),
    'visited_today', exists (select 1 from public.visits where client_id = v_client and kind = 'paid'
                       and (confirmed_at at time zone 'Europe/Bucharest')::date = (now() at time zone 'Europe/Bucharest')::date),
    'level',    public.level_of(public.visits_last_year(v_client)),
    'birthday_month', v_p.birthday_month = extract(month from now() at time zone 'Europe/Bucharest'),
    'bonus',    public.visit_bonuses(v_client),
    'photos_ok', v_p.style_photos_ok,
    'style',    case when v_card.id is null then null else public.card_json(v_card) end,
    'services', (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'price', price_lei) order by sort)
                   from public.services where active),
    'rewards',  (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'cost', cost_points,
                   'available', cost_points <= v_balance) order by sort) from public.rewards)
  );
end $$;

create function public.check_barber(p_barber uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_barber is null then return auth.uid(); end if;
  if not exists (select 1 from public.profiles where id = p_barber and role = 'staff') then
    raise exception 'barber_unknown' using errcode = 'P0001';
  end if;
  return p_barber;
end $$;

drop function public.staff_confirm_visit(text, text);
create function public.staff_confirm_visit(p_code text, p_service text, p_barber uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid; v_price integer; v_visit bigint; v_bonus jsonb; v_item jsonb; v_earned integer;
  v_from uuid; s public.club_settings; v_barber uuid;
begin
  v_client := public.claim_code(p_code, true);
  v_barber := public.check_barber(p_barber);
  select * into s from public.club_settings;
  select price_lei into v_price from public.services where code = p_service and active;
  if v_price is null then raise exception 'service_unknown' using errcode = 'P0001'; end if;
  if exists (select 1 from public.visits where client_id = v_client and kind = 'paid'
               and (confirmed_at at time zone 'Europe/Bucharest')::date = (now() at time zone 'Europe/Bucharest')::date) then
    raise exception 'already_today' using errcode = 'P0001';
  end if;

  perform 1 from public.profiles where id = v_client for update;
  perform public.settle_expiry(v_client);
  v_bonus := public.visit_bonuses(v_client);    -- computed before the visit row exists

  insert into public.visits (client_id, service_code, kind, price_lei, confirmed_by, barber_id)
  values (v_client, p_service, 'paid', v_price, auth.uid(), v_barber) returning id into v_visit;

  insert into public.points_ledger (client_id, visit_id, delta, reason) values (v_client, v_visit, v_price, 'visit');
  v_earned := v_price;
  for v_item in select * from jsonb_array_elements(v_bonus -> 'items') loop
    insert into public.points_ledger (client_id, visit_id, delta, reason)
    values (v_client, v_visit, (v_item ->> 'points')::integer, v_item ->> 'reason');
    v_earned := v_earned + (v_item ->> 'points')::integer;
  end loop;

  -- The friend who sent the invite gets the same bonus, without a visit link (so it survives the
  -- new client's account deletion), up to invite_yearly a year.
  if exists (select 1 from jsonb_array_elements(v_bonus -> 'items') i where i ->> 'reason' = 'invite') then
    select invited_by into v_from from public.profiles where id = v_client;
    if v_from is not null and (select count(*) from public.points_ledger where client_id = v_from and reason = 'invite'
          and visit_id is null and created_at > now() - interval '12 months') < s.invite_yearly then
      insert into public.points_ledger (client_id, delta, reason) values (v_from, s.invite_bonus, 'invite');
    end if;
  end if;

  return jsonb_build_object('visit_id', v_visit, 'earned', v_earned, 'bonus', v_bonus,
    'welcome', exists (select 1 from jsonb_array_elements(v_bonus -> 'items') i where i ->> 'reason' = 'welcome'),
    'balance', public.points_balance(v_client), 'photos_ok', (select style_photos_ok from public.profiles where id = v_client));
end $$;

drop function public.staff_redeem(text, text);
create function public.staff_redeem(p_code text, p_reward text, p_barber uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_reward public.rewards; v_visit bigint; v_balance integer; v_barber uuid;
begin
  v_client := public.claim_code(p_code, true);
  v_barber := public.check_barber(p_barber);
  select * into v_reward from public.rewards where code = p_reward;
  if not found then raise exception 'reward_unknown' using errcode = 'P0001'; end if;

  perform 1 from public.profiles where id = v_client for update;
  perform public.settle_expiry(v_client);
  v_balance := public.points_balance(v_client);
  if v_balance < v_reward.cost_points then raise exception 'not_enough_points' using errcode = 'P0001'; end if;

  insert into public.visits (client_id, service_code, kind, reward_code, price_lei, confirmed_by, barber_id)
  values (v_client, v_reward.service_code, 'reward', v_reward.code, 0, auth.uid(), v_barber) returning id into v_visit;
  insert into public.points_ledger (client_id, visit_id, delta, reason) values (v_client, v_visit, -v_reward.cost_points, 'redeem');

  return jsonb_build_object('visit_id', v_visit, 'spent', v_reward.cost_points, 'reward', v_reward.name,
    'balance', public.points_balance(v_client), 'photos_ok', (select style_photos_ok from public.profiles where id = v_client));
end $$;

-- Note on the style card of a visit confirmed in the last 24 hours (insert or update).
create function public.staff_save_style(p_visit bigint, p_note text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_v public.visits; v_id bigint;
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  select * into v_v from public.visits where id = p_visit;
  if not found or v_v.confirmed_at < now() - interval '24 hours' then raise exception 'visit_closed' using errcode = 'P0001'; end if;
  insert into public.style_cards (client_id, visit_id, barber_id, note)
  values (v_v.client_id, v_v.id, coalesce(v_v.barber_id, auth.uid()), nullif(left(trim(p_note), 600), ''))
  on conflict (visit_id) do update set note = excluded.note, updated_at = now()
  returning id into v_id;
  return v_id;
end $$;

-- Adds one compressed JPEG (base64) to a style card, if the client allowed photos. Max 2 per card.
-- Keeps photos only on the newest card (plus any the client made public), so storage stays small.
create function public.staff_add_style_photo(p_card bigint, p_jpeg text, p_pick boolean default false) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_c public.style_cards; v_data bytea; v_id bigint;
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  select * into v_c from public.style_cards where id = p_card;
  if not found or v_c.created_at < now() - interval '24 hours' then raise exception 'visit_closed' using errcode = 'P0001'; end if;
  if not (select style_photos_ok from public.profiles where id = v_c.client_id) then
    raise exception 'photos_not_allowed' using errcode = 'P0001';
  end if;
  if (select count(*) from public.style_photos where card_id = p_card) >= 2 then
    raise exception 'photos_full' using errcode = 'P0001';
  end if;
  begin
    v_data := decode(p_jpeg, 'base64');
  exception when others then raise exception 'photo_invalid' using errcode = 'P0001'; end;
  if octet_length(v_data) > 200000 or octet_length(v_data) < 1000 or substring(v_data from 1 for 3) <> '\xffd8ff'::bytea then
    raise exception 'photo_invalid' using errcode = 'P0001';
  end if;
  insert into public.style_photos (card_id, client_id, data, barber_pick)
  values (p_card, v_c.client_id, v_data, coalesce(p_pick, false)) returning id into v_id;
  delete from public.style_photos
   where client_id = v_c.client_id and card_id <> p_card and not public_ok;
  return v_id;
end $$;

create function public.staff_delete_style_photo(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;
  delete from public.style_photos p using public.style_cards c
   where p.id = p_id and c.id = p.card_id and c.created_at > now() - interval '24 hours';
  if not found then raise exception 'visit_closed' using errcode = 'P0001'; end if;
end $$;

-- ───────────────────────── Function privileges ─────────────────────────

revoke execute on function
  public.first_name(uuid), public.visits_last_year(uuid, timestamptz), public.level_of(integer),
  public.cadence_days(uuid), public.visit_bonuses(uuid), public.ensure_invite_code(uuid), public.card_json(public.style_cards),
  public.check_barber(uuid),
  public.my_summary(), public.set_birthday(integer, integer), public.use_invite(text), public.set_style_photos(boolean),
  public.my_style(), public.style_photo(bigint), public.set_photo_public(bigint, boolean), public.gallery(),
  public.export_my_data(),
  public.staff_list(), public.staff_lookup(text), public.staff_confirm_visit(text, text, uuid),
  public.staff_redeem(text, text, uuid), public.staff_save_style(bigint, text),
  public.staff_add_style_photo(bigint, text, boolean), public.staff_delete_style_photo(bigint)
from public, anon, authenticated;

grant execute on function
  public.my_summary(), public.set_birthday(integer, integer), public.use_invite(text), public.set_style_photos(boolean),
  public.my_style(), public.style_photo(bigint), public.set_photo_public(bigint, boolean), public.export_my_data(),
  public.staff_list(), public.staff_lookup(text), public.staff_confirm_visit(text, text, uuid),
  public.staff_redeem(text, text, uuid), public.staff_save_style(bigint, text),
  public.staff_add_style_photo(bigint, text, boolean), public.staff_delete_style_photo(bigint)
to authenticated;

grant execute on function public.gallery() to anon, authenticated;
