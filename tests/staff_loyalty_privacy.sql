-- Synthetic fixture only. Run after the booking and loyalty migrations.
begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000020', 'qr-client@example.test'),
  ('00000000-0000-0000-0000-000000000021', 'qr-staff@example.test');
update public.profiles set consent_at = now()
where id in ('00000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000021');
update public.profiles set role = 'staff' where id = '00000000-0000-0000-0000-000000000021';
update public.profiles set style_photos_ok = true where id = '00000000-0000-0000-0000-000000000020';

with visit as (
  insert into public.visits (client_id, service_code, kind, price_lei, confirmed_by, confirmed_at)
  values ('00000000-0000-0000-0000-000000000020', 'basic', 'paid', 50,
          '00000000-0000-0000-0000-000000000021', now() - interval '7 days')
  returning id, client_id
), card as (
  insert into public.style_cards (client_id, visit_id, note)
  select client_id, id, 'Synthetic historical note' from visit returning id, client_id
), photo as (
  insert into public.style_photos (card_id, client_id, data)
  select id, client_id, decode(repeat('00', 1000), 'hex') from card returning id
)
select set_config('test.style_photo_id', id::text, true) from photo;

insert into public.visit_codes (code, client_id, expires_at)
values ('QRL020', '00000000-0000-0000-0000-000000000020', now() + interval '10 minutes'),
       ('QRL021', '00000000-0000-0000-0000-000000000020', now() + interval '10 minutes');
insert into public.points_ledger (client_id, delta, reason)
values ('00000000-0000-0000-0000-000000000020', 500, 'visit');
insert into public.appointments (client_id, barber_id, service_code, starts_at, ends_at, status, source)
values ('00000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000021',
        'premium', now(), now() + interval '30 minutes', 'done', 'online');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000021', true);
do $$
declare
  lookup jsonb := public.staff_lookup('QRL020');
begin
  if lookup ?| array['style', 'photos_ok'] then
    raise exception 'staff_lookup exposed style data';
  end if;
  if lookup ->> 'booked_service' is distinct from 'premium' then
    raise exception 'staff_lookup lost the same-day service';
  end if;
  if has_function_privilege('public.staff_save_style(bigint,text)', 'EXECUTE')
    or has_function_privilege('public.staff_add_style_photo(bigint,text,boolean)', 'EXECUTE')
    or has_function_privilege('public.staff_delete_style_photo(bigint)', 'EXECUTE') then
    raise exception 'staff can still modify style cards';
  end if;
  begin
    perform public.style_photo(current_setting('test.style_photo_id')::bigint);
  exception when raise_exception then
    if sqlerrm = 'photo_unknown' then return; end if;
    raise;
  end;
  raise exception 'staff could read another client''s private photo';
end $$;

do $$
begin
  if public.staff_confirm_visit('QRL020', 'premium') ? 'photos_ok'
    or public.staff_redeem('QRL021', 'free_basic') ? 'photos_ok' then
    raise exception 'staff loyalty action exposed photo consent';
  end if;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000020', true);
do $$
declare
  card jsonb := public.my_style() -> 0;
  photo_id bigint := current_setting('test.style_photo_id')::bigint;
begin
  if card ->> 'note' is distinct from 'Synthetic historical note'
    or (card -> 'photos' -> 0 ->> 'id')::bigint is distinct from photo_id
    or public.style_photo(photo_id) is distinct from encode(decode(repeat('00', 1000), 'hex'), 'base64') then
    raise exception 'client lost their own card or photo';
  end if;
end $$;

rollback;
