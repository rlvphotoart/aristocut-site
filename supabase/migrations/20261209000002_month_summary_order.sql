-- Aristocut: "Luna în cifre", follow-up. Barbers with the same number of visits are listed
-- alphabetically regardless of capital letters, so the order is the same on every database
-- (sorting by b.name alone depended on the database's collation).

create or replace function public.staff_month_summary(p_month date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz    constant text := 'Europe/Bucharest';
  v_today date := (now() at time zone 'Europe/Bucharest')::date;
  v_month date := date_trunc('month', coalesce(p_month, v_today)::timestamp)::date;
  v_from  timestamptz := v_month::timestamp at time zone v_tz;
  v_to    timestamptz := (v_month + interval '1 month')::timestamp at time zone v_tz;
  v_pfrom timestamptz := (v_month - interval '1 month')::timestamp at time zone v_tz;
  v_first date;
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = 'P0001'; end if;

  -- Earliest month with any data, so the page knows how far back the arrows go.
  select date_trunc('month', min(confirmed_at) at time zone v_tz)::date into v_first from public.visits;

  return jsonb_build_object(
    'month',   to_char(v_month, 'YYYY-MM'),
    'current', v_month = date_trunc('month', v_today::timestamp)::date,
    'first',   to_char(coalesce(least(v_first, v_month), v_month), 'YYYY-MM'),
    'visits', (
      select jsonb_build_object(
        'total',  count(*),
        'paid',   count(*) filter (where kind = 'paid'),
        'reward', count(*) filter (where kind = 'reward'),
        'clients', count(distinct client_id))
      from public.visits where confirmed_at >= v_from and confirmed_at < v_to),
    'prev_visits', (select count(*) from public.visits where confirmed_at >= v_pfrom and confirmed_at < v_from),
    'new_members', (select count(*) from public.profiles
                     where role = 'client' and consent_at >= v_from and consent_at < v_to),
    'prev_new_members', (select count(*) from public.profiles
                          where role = 'client' and consent_at >= v_pfrom and consent_at < v_from),
    'redeemed', (
      select jsonb_build_object('points', coalesce(sum(-delta), 0), 'count', count(*))
      from public.points_ledger where reason = 'redeem' and created_at >= v_from and created_at < v_to),
    'barbers', (
      select coalesce(jsonb_agg(jsonb_build_object('name', b.name, 'visits', b.visits, 'paid', b.paid)
                                order by b.visits desc, lower(b.name), b.name), '[]')
      from (
        select public.first_name(coalesce(barber_id, confirmed_by)) as name,
               count(*) as visits, count(*) filter (where kind = 'paid') as paid
          from public.visits
         where confirmed_at >= v_from and confirmed_at < v_to
         group by coalesce(barber_id, confirmed_by)
      ) b)
  );
end $$;
