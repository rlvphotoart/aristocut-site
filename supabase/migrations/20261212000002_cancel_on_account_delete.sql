-- Aristocut: a client who deletes their account with an upcoming booking.
--
-- Before: the account deletion cascaded to public.appointments, so the booking vanished from the barber's
-- agenda without any notice. Now delete_my_account() first cancels the client's upcoming bookings, so the
-- booking-mail trigger queues the usual "Programare anulată" email for the barber, and that email survives the
-- deletion (booking_mail.appointment_id is set to null instead of deleting the row). The client's own emails are
-- deleted with the account (booking_mail.recipient_id cascades), so nothing is sent to a deleted account.

alter table public.booking_mail drop constraint booking_mail_appointment_id_fkey;
alter table public.booking_mail add constraint booking_mail_appointment_id_fkey
  foreign key (appointment_id) references public.appointments (id) on delete set null;

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = 'P0001'; end if;
  update public.appointments set status = 'cancelled', updated_at = now()
   where client_id = auth.uid() and status = 'booked' and ends_at > now();
  delete from auth.users where id = auth.uid();
end $$;

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- The outbox keeps an email (with the client's first name and phone) only as long as it is useful:
-- rows older than 30 days are removed every night.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('aristocut-booking-mail-cleanup', '30 3 * * *',
      $job$ delete from public.booking_mail where created_at < now() - interval '30 days' $job$);
  end if;
end $$;
