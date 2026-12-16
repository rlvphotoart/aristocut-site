-- RLV-104: remove identifying fields from guest bookings after 12 months.
-- Uses the existing monthly aristocut-retention job (no new cron required).
-- Installing this definition does not run the purge. First scheduled run also
-- clears the existing backlog. Return value remains the number of deleted accounts.
-- Forward rollback: restore the prior function definition in a NEW migration.
-- Cleared names/notes are intentionally irreversible; do not restore personal data.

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
  -- The outbox freezes the guest name in payload.client; clearing appointments
  -- alone would leave that identifying copy behind, even for already-cleared rows.
  delete from public.booking_mail m
   using public.appointments a
   where m.appointment_id = a.id and a.client_id is null
     and a.ends_at < now() - interval '12 months';
  -- All statuses qualify, including old bookings never marked done/no_show.
  -- Avoid rewriting rows already anonymised by a previous run.
  update public.appointments
     set guest_name = 'Client', note = null
   where client_id is null
     and ends_at < now() - interval '12 months'
     and (guest_name is distinct from 'Client' or note is not null);
  return v_count;
end $$;

-- Preserve the existing API boundary explicitly after replacing the function.
revoke execute on function public.purge_inactive_accounts() from public, anon, authenticated;
