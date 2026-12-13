-- Extend the existing staff-only lookup after validating the loyalty code.
-- CREATE OR REPLACE preserves the grants on staff_lookup(text).
create or replace function public.staff_lookup(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_balance integer; v_p public.profiles; v_card public.style_cards; v_day date; v_service text;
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
  select * into v_card from public.style_cards where client_id = v_client order by created_at desc limit 1;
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
    'photos_ok', v_p.style_photos_ok,
    'style',    case when v_card.id is null then null else public.card_json(v_card) end,
    'services', (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'price', price_lei) order by sort)
                   from public.services where active),
    'rewards',  (select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'cost', cost_points,
                   'available', cost_points <= v_balance) order by sort) from public.rewards)
  );
end $$;
