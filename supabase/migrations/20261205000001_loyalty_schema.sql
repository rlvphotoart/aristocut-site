-- Aristocut accounts + loyalty (Option B)
-- Runs on Supabase Free (Postgres 15+). Paste into SQL Editor, or `supabase db push`.
--
-- Rules enforced here, never in the browser:
--   * 1 point per leu, from the fixed service list (Basic 50, Premium 70, Ultimate 100 lei)
--   * +50 welcome points on the first confirmed visit
--   * 500 points = free Basic, 700 points = free Premium; points have no cash value
--   * points expire 12 months after the last visit
--   * clients read only their own rows; only staff confirm visits or redeem, via RPCs below

-- ───────────────────────── Tables ─────────────────────────

create table public.profiles (
  id              uuid primary key references auth.users (id) on delete cascade,
  email           text,
  full_name       text check (char_length(full_name) <= 80),
  phone           text check (char_length(phone) <= 24),          -- optional, never verified
  role            text not null default 'client' check (role in ('client', 'staff')),
  consent_at      timestamptz,                                    -- explicit consent, set by accept_terms()
  consent_version text,
  created_at      timestamptz not null default now()
);

create table public.services (
  code      text primary key,
  name      text not null,
  price_lei integer not null check (price_lei > 0),
  minutes   integer not null check (minutes > 0),
  active    boolean not null default true,
  sort      integer not null default 0
);

insert into public.services (code, name, price_lei, minutes, sort) values
  ('basic',    'Basic',     50, 25, 1),
  ('premium',  'Premium',   70, 35, 2),
  ('ultimate', 'Ultimate', 100, 45, 3);

create table public.rewards (
  code         text primary key,
  name         text not null,
  cost_points  integer not null check (cost_points > 0),
  service_code text not null references public.services (code),
  sort         integer not null default 0
);

insert into public.rewards (code, name, cost_points, service_code, sort) values
  ('free_basic',   'Basic gratuit',   500, 'basic',   1),
  ('free_premium', 'Premium gratuit', 700, 'premium', 2);

create table public.visits (
  id           bigint generated always as identity primary key,
  client_id    uuid not null references public.profiles (id) on delete cascade,
  service_code text not null references public.services (code),
  kind         text not null check (kind in ('paid', 'reward')),
  reward_code  text references public.rewards (code),
  price_lei    integer not null default 0,                         -- snapshot of the price at the visit
  confirmed_by uuid references public.profiles (id) on delete set null,
  confirmed_at timestamptz not null default now()
);
create index visits_client_idx on public.visits (client_id, confirmed_at desc);

create table public.points_ledger (
  id         bigint generated always as identity primary key,
  client_id  uuid not null references public.profiles (id) on delete cascade,
  visit_id   bigint references public.visits (id) on delete cascade,
  delta      integer not null,
  reason     text not null check (reason in ('visit', 'welcome', 'redeem', 'expire')),
  created_at timestamptz not null default now()
);
create index points_ledger_client_idx on public.points_ledger (client_id, created_at desc);

-- Short-lived codes behind the rotating QR. Never readable by clients directly.
create table public.visit_codes (
  code       text primary key,
  client_id  uuid not null references public.profiles (id) on delete cascade,
  expires_at timestamptz not null,
  used_at    timestamptz
);
create index visit_codes_client_idx on public.visit_codes (client_id);

-- ───────────────────────── Row Level Security ─────────────────────────

alter table public.profiles      enable row level security;
alter table public.services      enable row level security;
alter table public.rewards       enable row level security;
alter table public.visits        enable row level security;
alter table public.points_ledger enable row level security;
alter table public.visit_codes   enable row level security;

create policy "profiles: read own"   on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy "profiles: update own" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "services: public read" on public.services for select to anon, authenticated using (true);
create policy "rewards: public read"  on public.rewards  for select to anon, authenticated using (true);

create policy "visits: read own" on public.visits        for select to authenticated using (client_id = (select auth.uid()));
create policy "ledger: read own" on public.points_ledger for select to authenticated using (client_id = (select auth.uid()));
-- visit_codes: RLS on, no policies → no direct access at all.

-- Column privileges: clients may edit only their name and phone (never role or consent).
revoke all on public.profiles, public.visits, public.points_ledger, public.visit_codes from anon;
revoke insert, update, delete on public.profiles, public.visits, public.points_ledger, public.visit_codes,
  public.services, public.rewards from authenticated;
revoke all on public.visit_codes from authenticated;
grant update (full_name, phone) on public.profiles to authenticated;
-- Explicit read grants (newer Supabase projects no longer grant table access to the API roles by default).
grant select on public.profiles, public.visits, public.points_ledger to authenticated;
grant select on public.services, public.rewards to anon, authenticated;

-- ───────────────────────── Helpers ─────────────────────────

-- Create a profile for every new auth user (email code or Google).
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, nullif(left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 80), ''));
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users for each row execute function public.handle_new_user();

create function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'staff');
$$;

create function public.last_visit_at(p_client uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select max(confirmed_at) from public.visits where client_id = p_client;
$$;

-- Balance with lazy expiry: 0 when the last visit is more than 12 months old.
create function public.points_balance(p_client uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case
    when public.last_visit_at(p_client) < now() - interval '12 months' then 0
    else coalesce((select sum(delta) from public.points_ledger where client_id = p_client), 0)::integer
  end;
$$;

-- Writes the expiry into the ledger so later sums start from zero.
create function public.settle_expiry(p_client uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_raw integer;
begin
  if public.last_visit_at(p_client) < now() - interval '12 months' then
    select coalesce(sum(delta), 0) into v_raw from public.points_ledger where client_id = p_client;
    if v_raw > 0 then
      insert into public.points_ledger (client_id, delta, reason) values (p_client, -v_raw, 'expire');
    end if;
  end if;
end $$;

-- Resolves a scanned/typed code to its client, locking the row. Staff only.
create function public.claim_code(p_code text, p_consume boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_row public.visit_codes;
begin
  if not public.is_staff() then
    raise exception 'not_staff' using errcode = 'P0001';
  end if;
  select * into v_row from public.visit_codes
   where code = upper(regexp_replace(coalesce(p_code, ''), '^aristocut:|[^A-Za-z0-9]', '', 'gi'))
   for update;
  if not found then raise exception 'code_unknown' using errcode = 'P0001'; end if;
  if v_row.used_at is not null then raise exception 'code_used' using errcode = 'P0001'; end if;
  if v_row.expires_at < now() then raise exception 'code_expired' using errcode = 'P0001'; end if;
  if v_row.client_id = auth.uid() then raise exception 'own_code' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.profiles where id = v_row.client_id and consent_at is not null) then
    raise exception 'no_consent' using errcode = 'P0001';
  end if;
  if p_consume then
    update public.visit_codes set used_at = now() where code = v_row.code;
  end if;
  return v_row.client_id;
end $$;

-- ───────────────────────── Client RPCs ─────────────────────────

create function public.accept_terms(p_version text, p_full_name text default null, p_phone text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  update public.profiles
     set consent_at = coalesce(consent_at, now()),
         consent_version = p_version,
         full_name = coalesce(nullif(left(trim(p_full_name), 80), ''), full_name),
         phone = coalesce(nullif(left(trim(p_phone), 24), ''), phone)
   where id = auth.uid();
end $$;

create function public.my_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_last timestamptz;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  v_last := public.last_visit_at(v_uid);
  return jsonb_build_object(
    'balance',       public.points_balance(v_uid),
    'last_visit_at', v_last,
    'expires_at',    case when v_last is null then null else v_last + interval '12 months' end,
    'visits',        (select count(*) from public.visits where client_id = v_uid),
    'rewards',       (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'name', name, 'cost', cost_points) order by sort), '[]')
                        from public.rewards)
  );
end $$;

-- Issues a fresh 6-character code for the QR; any older code of this client stops working.
create function public.issue_visit_code() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- 32 symbols, no 0/O/1/I
  v_code text; v_bytes bytea; v_expires timestamptz := now() + interval '2 minutes';
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.profiles where id = v_uid and consent_at is not null) then
    raise exception 'no_consent' using errcode = 'P0001';
  end if;
  delete from public.visit_codes where client_id = v_uid or expires_at < now() - interval '1 day';
  loop
    v_bytes := extensions.gen_random_bytes(6);
    v_code := '';
    for i in 0..5 loop
      v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
    end loop;
    begin
      insert into public.visit_codes (code, client_id, expires_at) values (v_code, v_uid, v_expires);
      exit;
    exception when unique_violation then
      -- extremely rare collision: try another code
    end;
  end loop;
  return jsonb_build_object('code', v_code, 'expires_at', v_expires);
end $$;

-- GDPR: everything we hold about the signed-in client, as one JSON document.
create function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'exported_at', now(),
    'profile', (select to_jsonb(p) - 'role' from public.profiles p where id = v_uid),
    'visits',  (select coalesce(jsonb_agg(jsonb_build_object('service', service_code, 'kind', kind, 'reward', reward_code,
                  'price_lei', price_lei, 'confirmed_at', confirmed_at) order by confirmed_at), '[]')
                  from public.visits where client_id = v_uid),
    'points',  (select coalesce(jsonb_agg(jsonb_build_object('delta', delta, 'reason', reason, 'at', created_at) order by created_at), '[]')
                  from public.points_ledger where client_id = v_uid),
    'balance', public.points_balance(v_uid)
  );
end $$;

-- GDPR: deletes the auth user; profile, visits, points and codes cascade.
create function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  delete from auth.users where id = auth.uid();
end $$;

-- ───────────────────────── Staff RPCs ─────────────────────────

-- What the barber sees after scanning: first name, balance, rewards it can afford. Does not use the code.
create function public.staff_lookup(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_balance integer;
begin
  v_client := public.claim_code(p_code, false);
  v_balance := public.points_balance(v_client);
  return jsonb_build_object(
    'name',     (select coalesce(nullif(split_part(full_name, ' ', 1), ''), split_part(email, '@', 1)) from public.profiles where id = v_client),
    'balance',  v_balance,
    'visits',   (select count(*) from public.visits where client_id = v_client),
    'visited_today', exists (select 1 from public.visits where client_id = v_client and kind = 'paid'
                       and (confirmed_at at time zone 'Europe/Bucharest')::date = (now() at time zone 'Europe/Bucharest')::date),
    'services', (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'price', price_lei) order by sort)
                   from public.services where active),
    'rewards',  (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'cost', cost_points,
                   'available', cost_points <= v_balance) order by sort) from public.rewards)
  );
end $$;

create function public.staff_confirm_visit(p_code text, p_service text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid; v_price integer; v_visit bigint; v_first boolean; v_earned integer;
begin
  v_client := public.claim_code(p_code, true);
  select price_lei into v_price from public.services where code = p_service and active;
  if v_price is null then raise exception 'service_unknown' using errcode = 'P0001'; end if;
  if exists (select 1 from public.visits where client_id = v_client and kind = 'paid'
               and (confirmed_at at time zone 'Europe/Bucharest')::date = (now() at time zone 'Europe/Bucharest')::date) then
    raise exception 'already_today' using errcode = 'P0001';
  end if;

  perform public.settle_expiry(v_client);
  v_first := not exists (select 1 from public.visits where client_id = v_client);

  insert into public.visits (client_id, service_code, kind, price_lei, confirmed_by)
  values (v_client, p_service, 'paid', v_price, auth.uid()) returning id into v_visit;

  insert into public.points_ledger (client_id, visit_id, delta, reason) values (v_client, v_visit, v_price, 'visit');
  v_earned := v_price;
  if v_first then
    insert into public.points_ledger (client_id, visit_id, delta, reason) values (v_client, v_visit, 50, 'welcome');
    v_earned := v_earned + 50;
  end if;

  return jsonb_build_object('earned', v_earned, 'welcome', v_first, 'balance', public.points_balance(v_client));
end $$;

create function public.staff_redeem(p_code text, p_reward text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_reward public.rewards; v_visit bigint; v_balance integer;
begin
  v_client := public.claim_code(p_code, true);
  select * into v_reward from public.rewards where code = p_reward;
  if not found then raise exception 'reward_unknown' using errcode = 'P0001'; end if;

  -- Serialise redemptions per client so two devices cannot spend the same points.
  perform 1 from public.profiles where id = v_client for update;
  perform public.settle_expiry(v_client);
  v_balance := public.points_balance(v_client);
  if v_balance < v_reward.cost_points then raise exception 'not_enough_points' using errcode = 'P0001'; end if;

  insert into public.visits (client_id, service_code, kind, reward_code, price_lei, confirmed_by)
  values (v_client, v_reward.service_code, 'reward', v_reward.code, 0, auth.uid()) returning id into v_visit;
  insert into public.points_ledger (client_id, visit_id, delta, reason) values (v_client, v_visit, -v_reward.cost_points, 'redeem');

  return jsonb_build_object('spent', v_reward.cost_points, 'reward', v_reward.name, 'balance', public.points_balance(v_client));
end $$;

-- ───────────────────────── Retention ─────────────────────────

-- Deletes client accounts 12 months after the last visit (or 12 months after sign-up with no visit).
-- Scheduled monthly by the pg_cron migration; never callable from the API.
create function public.purge_inactive_accounts() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  with gone as (
    delete from auth.users u
     using public.profiles p
     where p.id = u.id and p.role = 'client'
       and coalesce(public.last_visit_at(p.id), p.created_at) < now() - interval '12 months'
    returning u.id
  ) select count(*) into v_count from gone;
  delete from public.visit_codes where expires_at < now() - interval '1 day';
  return v_count;
end $$;

-- ───────────────────────── Function privileges ─────────────────────────
-- Supabase grants EXECUTE to anon by default; lock everything down, then open what the app calls.

revoke execute on function
  public.handle_new_user(), public.is_staff(), public.last_visit_at(uuid), public.points_balance(uuid),
  public.settle_expiry(uuid), public.claim_code(text, boolean), public.accept_terms(text, text, text),
  public.my_summary(), public.issue_visit_code(), public.export_my_data(), public.delete_my_account(),
  public.staff_lookup(text), public.staff_confirm_visit(text, text), public.staff_redeem(text, text),
  public.purge_inactive_accounts()
from public, anon, authenticated;

grant execute on function
  public.is_staff(), public.accept_terms(text, text, text), public.my_summary(), public.issue_visit_code(),
  public.export_my_data(), public.delete_my_account(),
  public.staff_lookup(text), public.staff_confirm_visit(text, text), public.staff_redeem(text, text)
to authenticated;
