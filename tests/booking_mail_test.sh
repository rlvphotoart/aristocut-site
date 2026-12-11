#!/usr/bin/env bash
# Tests which booking emails get queued (public.booking_mail) and how booking-mail claims them,
# against a throwaway local Postgres. Same setup as tests/bookings_test.sh (pg_net and pg_cron are not needed:
# the kick only logs a warning without them).
#
#   bash tests/booking_mail_test.sh
set -euo pipefail
cd "$(dirname "$0")/.."

DB=aristocut_booking_mail_test
PSQL=(psql -X -q -v ON_ERROR_STOP=1)
if ! psql -Atc 'select 1' postgres >/dev/null 2>&1; then PSQL=(sudo -u postgres "${PSQL[@]}"); fi
run() { "${PSQL[@]}" -d "$DB" "$@"; }

"${PSQL[@]}" -d postgres -c "drop database if exists $DB" -c "create database $DB"
trap '"${PSQL[@]}" -d postgres -c "drop database if exists $DB" >/dev/null' EXIT

run <<'SQL'
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema extensions;
create extension pgcrypto with schema extensions;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth, extensions to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
SQL

for f in supabase/migrations/*.sql; do
  case "$f" in *retention_cron*|*mail_routes*) continue ;; esac
  run -f "$f"
done

run <<'SQL'
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d1', 'daniel@example.com', '{"full_name":"Daniel Pop"}'),
  ('00000000-0000-0000-0000-0000000000b1', 'bogdan@example.com', '{"full_name":"Bogdan Ene"}'),
  ('00000000-0000-0000-0000-0000000000c1', 'Ana@Example.com',    '{"full_name":"Ana Ionescu"}');
update public.profiles set role = 'staff', consent_at = now() where email in ('daniel@example.com', 'bogdan@example.com');
update public.profiles set consent_at = now(), phone = '0722000000' where id = '00000000-0000-0000-0000-0000000000c1';
SQL

sql_as() {
  run -At <<SQL 2>&1
set role $1;
select set_config('request.jwt.claim.sub', '$2', false) is not null as _;
$3;
SQL
}
as() { sql_as "$@" | grep -v WARNING | tail -1; }
DANIEL=00000000-0000-0000-0000-0000000000d1
BOGDAN=00000000-0000-0000-0000-0000000000b1
ANA=00000000-0000-0000-0000-0000000000c1
fails=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1: expected [$2], got [$3]"; fails=$((fails + 1)); fi; }
queued() { run -At -c "select coalesce(string_agg(m.role || ':' || m.kind || ':' || lower(split_part(p.email, '@', 1)), ',' order by m.id), '')
                        from public.booking_mail m join public.profiles p on p.id = m.recipient_id where m.id > $1"; }
last() { run -At -c "select coalesce(max(id), 0) from public.booking_mail"; }

DAY=$(run -At -c "select d::date from generate_series((now() at time zone 'Europe/Bucharest')::date + 2,
  (now() at time zone 'Europe/Bucharest')::date + 8, interval '1 day') d where extract(isodow from d) between 2 and 6 order by d limit 1")
at() { echo "${DAY} $1 Europe/Bucharest"; }

# Disabled (default): nothing is queued.
as authenticated $ANA "select public.book_appointment('basic', '$(at 11:00)', '$DANIEL')" >/dev/null
check "disabled: no emails queued"                 "0" "$(last)"
as authenticated $ANA "select public.cancel_my_appointment((public.my_appointments() -> 'upcoming' -> 0 ->> 'id')::bigint)" >/dev/null
run -c "update public.booking_mail_settings set enabled = true, from_email = 'salon@example.com'"

m=$(last); A=$(as authenticated $ANA "select public.book_appointment('premium', '$(at 12:00)', '$DANIEL')" | jq -r .id)
check "client books: client + barber emails"       "client:booked:ana,barber:booked:daniel" "$(queued $m)"
check "payload has names, service and phone"       "Ana|Daniel|Premium|0722000000|online" "$(run -At -c "select concat_ws('|', payload->>'client', payload->>'barber', payload->>'service_name', payload->>'phone', payload->>'source') from public.booking_mail where id = $m + 1")"

m=$(last); as authenticated $DANIEL "select public.staff_book(null, 'basic', '$(at 15:00)', 'Domnul Pop', null)" >/dev/null
check "barber books for himself: no email"         "" "$(queued $m)"
m=$(last); as authenticated $BOGDAN "select public.staff_book('$DANIEL', 'basic', '$(at 16:00)', 'Domnul Ion', null)" >/dev/null
check "colleague books for Daniel: Daniel told"    "barber:booked:daniel" "$(queued $m)"

m=$(last); as authenticated $ANA "select public.move_my_appointment($A, '$(at 13:00)', null)" >/dev/null
check "client moves: client + barber 'moved'"      "client:moved:ana,barber:moved:daniel" "$(queued $m)"
check "moved email keeps the previous time"        "12:00" "$(run -At -c "select to_char((payload->>'prev_at')::timestamptz at time zone 'Europe/Bucharest', 'HH24:MI') from public.booking_mail where id = $m + 1")"

m=$(last); as authenticated $BOGDAN "select public.staff_move($A, '$(at 13:00)', '$BOGDAN')" >/dev/null
check "Bogdan takes it over: client moved, Daniel cancelled, Bogdan not told (he did it)" \
  "client:moved:ana,barber:cancelled:daniel" "$(queued $m)"

m=$(last); as authenticated $BOGDAN "select public.staff_set_status($A, 'done')" >/dev/null
check "marking 'A venit' sends nothing"            "" "$(queued $m)"
as authenticated $BOGDAN "select public.staff_set_status($A, 'booked')" >/dev/null

m=$(last); as authenticated $ANA "select public.cancel_my_appointment($A)" >/dev/null
check "client cancels: client + barber"            "client:cancelled:ana,barber:cancelled:bogdan" "$(queued $m)"

# Claiming for the Edge Function
denied() { grep -q 'permission denied' <<<"$1" && echo yes || echo no; }
check "anon cannot claim emails"                   "yes" "$(denied "$(sql_as anon '' "select public.booking_mail_jobs()" || true)")"
check "a client cannot claim emails"               "yes" "$(denied "$(sql_as authenticated $ANA "select public.booking_mail_jobs()" || true)")"
total=$(run -At -c "select count(*) from public.booking_mail where sent_at is null")
jobs=$(as service_role "" "select public.booking_mail_jobs()")
check "service role claims every unsent email"     "$total" "$(jq '.jobs | length' <<<"$jobs")"
check "recipient address is lower-cased"           "ana@example.com" "$(jq -r '[.jobs[] | select(.role == "client")][0].to' <<<"$jobs")"
check "sender settings come along"                 "salon@example.com" "$(jq -r .settings.from_email <<<"$jobs")"
check "a second run right after gets nothing"      "0" "$(as service_role "" "select public.booking_mail_jobs()" | jq '.jobs | length')"
FIRST=$(jq -r '.jobs[0].id' <<<"$jobs"); SECOND=$(jq -r '.jobs[1].id' <<<"$jobs")
as service_role "" "select public.booking_mail_report($FIRST, true)" >/dev/null
as service_role "" "select public.booking_mail_report($SECOND, false, 'brevo HTTP 401')" >/dev/null
check "sent email is marked sent"                  "t" "$(run -At -c "select sent_at is not null from public.booking_mail where id = $FIRST")"
again=$(as service_role "" "select public.booking_mail_jobs()")
check "a failed email is retried on the next run"  "$SECOND" "$(jq -r '.jobs[0].id' <<<"$again")"
check "…and counts its attempts"                   "2" "$(run -At -c "select attempts from public.booking_mail where id = $SECOND")"
# A client deletes the account with an upcoming booking: the barber is told, the client gets nothing.
run -c "insert into auth.users (id, email, raw_user_meta_data) values ('00000000-0000-0000-0000-0000000000c9', 'ion@example.com', '{\"full_name\":\"Ion Pop\"}')"
run -c "update public.profiles set consent_at = now() where id = '00000000-0000-0000-0000-0000000000c9'"
as authenticated 00000000-0000-0000-0000-0000000000c9 "select public.book_appointment('basic', '$(at 17:00)', '$DANIEL')" >/dev/null
m=$(last); as authenticated 00000000-0000-0000-0000-0000000000c9 "select public.delete_my_account()" >/dev/null
check "account deleted: the booking is gone"       "0" "$(run -At -c "select count(*) from public.appointments where client_id = '00000000-0000-0000-0000-0000000000c9'")"
check "account deleted: barber gets 'cancelled'"   "barber:cancelled:daniel" "$(queued $m)"
check "…with the client's name kept for the email" "Ion" "$(run -At -c "select payload->>'client' from public.booking_mail where id > $m and role = 'barber'")"

run -c "update public.booking_mail_settings set enabled = false"
check "disabled: the function gets no jobs"        "0" "$(as service_role "" "select public.booking_mail_jobs()" | jq '.jobs | length')"
run -c "delete from auth.users where id = '$ANA'"
check "deleting the account removes its emails"    "0" "$(run -At -c "select count(*) from public.booking_mail where recipient_id = '$ANA'")"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "all checks passed"
