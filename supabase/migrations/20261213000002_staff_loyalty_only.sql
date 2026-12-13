-- Restrict staff QR and visit responses to loyalty data. Keep existing API grants.
begin;

create or replace function public.staff_lookup(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_balance integer; v_p public.profiles; v_day date; v_service text;
begin
  v_client := public.claim_code(p_code, false);
  v_day := (now() at time zone 'Europe/Bucharest')::date;
  -- Multiple bookings for the same service still give an unambiguous suggestion.
  select case when count(distinct a.service_code) = 1 then min(a.service_code) end
    into v_service
    from public.appointments a join public.services s on s.code = a.service_code and s.active
   where a.client_id = v_client and a.source = 'online' and a.status in ('booked', 'done')
     and a.starts_at >= (v_day::timestamp at time zone 'Europe/Bucharest')
     and a.starts_at < ((v_day + 1)::timestamp at time zone 'Europe/Bucharest');
  v_balance := public.points_balance(v_client);
  select * into v_p from public.profiles where id = v_client;
  return jsonb_build_object(
    'name',     public.first_name(v_client),
    'booked_service', v_service,
    'balance',  v_balance,
    'visits',   (select count(*) from public.visits where client_id = v_client),
    'visited_today', exists (select 1 from public.visits where client_id = v_client and kind = 'paid'
                       and (confirmed_at at time zone 'Europe/Bucharest')::date = (now() at time zone 'Europe/Bucharest')::date),
    'level',    public.level_of(public.visits_last_year(v_client)),
    'birthday_month', v_p.birthday_month = extract(month from now() at time zone 'Europe/Bucharest'),
    'bonus',    public.visit_bonuses(v_client),
    'services', (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'price', price_lei) order by sort)
                   from public.services where active),
    'rewards',  (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'cost', cost_points,
                   'available', cost_points <= v_balance) order by sort) from public.rewards)
  );
end $$;

create or replace function public.staff_confirm_visit(p_code text, p_service text, p_barber uuid default null) returns jsonb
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
    'balance', public.points_balance(v_client));
end $$;

create or replace function public.staff_redeem(p_code text, p_reward text, p_barber uuid default null) returns jsonb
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
    'balance', public.points_balance(v_client));
end $$;

-- The client can still retrieve their own private photo. Gallery access is separate.
create or replace function public.style_photo(p_id bigint) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_row public.style_photos;
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  select * into v_row from public.style_photos where id = p_id;
  if not found or v_row.client_id <> auth.uid() then
    raise exception 'photo_unknown' using errcode = 'P0001';
  end if;
  return encode(v_row.data, 'base64');
end $$;

-- Retire the staff write endpoints without changing any stored cards or photos.
revoke execute on function
  public.staff_save_style(bigint, text),
  public.staff_add_style_photo(bigint, text, boolean),
  public.staff_delete_style_photo(bigint)
from public, anon, authenticated;

commit;
