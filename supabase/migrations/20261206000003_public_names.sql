-- Names shown to clients (barber on a visit or style card, the friend who invited them)
-- come only from a real profile name. Without one they are null and the page writes
-- a neutral phrase, so no part of an email address ever reaches another person.
-- Staff screens keep public.first_name(), which falls back to the email for identification.

create function public.public_name(p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select nullif(split_part(trim(coalesce(full_name, '')), ' ', 1), '')
    from public.profiles where id = p_id;
$$;
revoke execute on function public.public_name(uuid) from public, anon, authenticated;

create or replace function public.card_json(p_card public.style_cards) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_card.id, 'visit_id', p_card.visit_id, 'at', p_card.created_at,
    'barber', public.public_name(p_card.barber_id), 'note', p_card.note,
    'service', (select service_code from public.visits where id = p_card.visit_id),
    'photos', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'pick', barber_pick, 'public', public_ok) order by id), '[]')
                 from public.style_photos where card_id = p_card.id)
  );
$$;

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
                       'barber', public.public_name(coalesce(v_lastv.barber_id, v_lastv.confirmed_by))) end,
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

create or replace function public.use_invite(p_code text) returns jsonb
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
  return jsonb_build_object('from', public.public_name(v_from));
end $$;

create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'exported_at', now(),
    'profile', (select to_jsonb(p) - 'role' - 'invited_by' || jsonb_build_object('invited_by', public.public_name(p.invited_by))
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
    'balance', public.points_balance(v_uid)
  );
end $$;

