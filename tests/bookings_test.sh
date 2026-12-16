#!/usr/bin/env bash
# Tests the own booking system (programări) against a throwaway local Postgres:
# free slots, booking rules, no double booking, client cancel / move with the 2-hour cutoff,
# the staff agenda and blocked time, and who may call what.
# Same setup as tests/month_summary_test.sh: Postgres 15+ with pgcrypto and btree_gist; the Supabase-only
# pieces (auth schema, auth.uid(), API roles) are stubbed; cron and mail-routing migrations are skipped.
#
#   bash tests/bookings_test.sh
set -euo pipefail
cd "$(dirname "$0")/.."

DB=aristocut_bookings_test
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

run -f tests/staff_loyalty_privacy.sql >/dev/null

# Two barbers (Daniel, Bogdan), two clients with consent, one without.
run <<'SQL'
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d1', 'daniel@example.com', '{"full_name":"Daniel Pop"}'),
  ('00000000-0000-0000-0000-0000000000b1', 'bogdan@example.com', '{"full_name":"Bogdan Ene"}'),
  ('00000000-0000-0000-0000-0000000000c1', 'ana@example.com',    '{"full_name":"Ana Ionescu"}'),
  ('00000000-0000-0000-0000-0000000000c2', 'mihai@example.com',  '{}'),
  ('00000000-0000-0000-0000-0000000000c3', 'radu@example.com',   '{}');
update public.profiles set role = 'staff', consent_at = now() where email in ('daniel@example.com', 'bogdan@example.com');
update public.profiles set consent_at = now(), phone = '0722000000' where email = 'ana@example.com';
update public.profiles set consent_at = now() where email = 'mihai@example.com';
-- radu never accepted the terms
SQL

sql_as() {  # sql_as <role> <uuid-or-empty> <sql>  → raw psql output; the statement is committed
  run -At <<SQL
set role $1;
select set_config('request.jwt.claim.sub', '$2', false) is not null as _;
$3;
SQL
}
as() { sql_as "$@" | tail -1; }              # the value of the last statement
err() { sql_as "$@" 2>&1 || true; }          # the error text instead of failing

DANIEL=00000000-0000-0000-0000-0000000000d1
BOGDAN=00000000-0000-0000-0000-0000000000b1
ANA=00000000-0000-0000-0000-0000000000c1
MIHAI=00000000-0000-0000-0000-0000000000c2
RADU=00000000-0000-0000-0000-0000000000c3
fails=0
check() {  # check <description> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1: expected [$2], got [$3]"; fails=$((fails + 1)); fi
}
has() { grep -q -- "$1" <<<"$2" && echo yes || echo no; }
yes_if_true() { sed 's/^true$/yes/'; }

# A working day (Tuesday–Saturday) between 2 and 8 days ahead, in Bucharest time.
DAY=$(run -At -c "select d::date from generate_series((now() at time zone 'Europe/Bucharest')::date + 2,
  (now() at time zone 'Europe/Bucharest')::date + 8, interval '1 day') d where extract(isodow from d) between 2 and 6 order by d limit 1")
# The next Monday (closed) within a week.
MONDAY=$(run -At -c "select d::date from generate_series((now() at time zone 'Europe/Bucharest')::date + 1,
  (now() at time zone 'Europe/Bucharest')::date + 7, interval '1 day') d where extract(isodow from d) = 1 limit 1")
at() { echo "${DAY} $1 Europe/Bucharest"; }   # at 11:00 → timestamptz literal on DAY
echo "test day: $DAY (closed Monday: $MONDAY)"

# ── Free slots ─────────────────────────────────────────────────────
slots=$(as anon "" "select public.available_slots('$DAY', 'basic')")
check "anon sees the day as open"                   "true"  "$(jq -r .open <<<"$slots")"
check "first slot at 11:00"                         "11:00" "$(jq -r '.slots[0].time' <<<"$slots")"
check "last Basic slot 19:30 (25 min, close 20:00)" "19:30" "$(jq -r '.slots[-1].time' <<<"$slots")"
check "15-minute steps: 35 Basic slots"             "35"    "$(jq -r '.slots | length' <<<"$slots")"
check "both barbers free at 11:00"                  "2"     "$(jq -r '.slots[0].barbers | length' <<<"$slots")"
check "barbers listed with their public first name" '["Bogdan","Daniel"]' "$(jq -c '[.barbers[].name] | sort' <<<"$slots")"
ult=$(as anon "" "select public.available_slots('$DAY', 'ultimate')")
check "last Ultimate slot 19:15 (45 min)"           "19:15" "$(jq -r '.slots[-1].time' <<<"$ult")"
closed=$(as anon "" "select public.available_slots('$MONDAY', 'basic')")
check "Monday is closed"                            "false" "$(jq -r .open <<<"$closed")"
check "no slots on a closed day"                    "0"     "$(jq -r '.slots | length' <<<"$closed")"
check "unknown service is refused"                  "yes"   "$(has service_unknown "$(err anon "" "select public.available_slots('$DAY', 'nope')")")"

# ── Client books ───────────────────────────────────────────────────
check "anon cannot book"          "yes" "$(has 'permission denied' "$(err anon "" "select public.book_appointment('basic', '$(at 11:00)', '$DANIEL')")")"
check "no consent, no booking"    "yes" "$(has no_consent "$(err authenticated $RADU "select public.book_appointment('basic', '$(at 11:00)', '$DANIEL')")")"
b1=$(as authenticated $ANA "select public.book_appointment('basic', '$(at 11:00)', '$DANIEL')")
A1=$(jq -r .id <<<"$b1")
check "booking returns the barber's public name"   "Daniel" "$(jq -r .barber <<<"$b1")"
check "booking ends after the service time"        "11:25"  "$(run -At -c "select to_char(ends_at at time zone 'Europe/Bucharest', 'HH24:MI') from public.appointments where id = $A1")"
check "same barber, overlapping time: refused"     "yes" "$(has slot_taken "$(err authenticated $MIHAI "select public.book_appointment('premium', '$(at 11:15)', '$DANIEL')")")"
check "touching end-to-start is allowed"           "yes" "$(as authenticated $MIHAI "select public.book_appointment('basic', '$(at 11:30)', '$DANIEL')" | jq -r 'has("id")' | yes_if_true)"
check "off-grid minute is refused"                 "yes" "$(has slot_invalid "$(err authenticated $MIHAI "select public.book_appointment('basic', '$(at 12:10)', '$BOGDAN')")")"
check "before opening is refused"                  "yes" "$(has slot_invalid "$(err authenticated $MIHAI "select public.book_appointment('basic', '$(at 10:45)', '$BOGDAN')")")"
check "running past closing is refused"            "yes" "$(has slot_invalid "$(err authenticated $MIHAI "select public.book_appointment('ultimate', '$(at 19:30)', '$BOGDAN')")")"
check "closed day is refused"                      "yes" "$(has slot_invalid "$(err authenticated $MIHAI "select public.book_appointment('basic', '$MONDAY 12:00 Europe/Bucharest', '$BOGDAN')")")"
check "too soon (under 1 hour ahead) is refused"   "yes" "$(has too_soon "$(err authenticated $MIHAI "select public.book_appointment('basic', date_trunc('hour', now()) + interval '30 min', '$BOGDAN')")")"
check "beyond 30 days is refused"                  "yes" "$(has too_far "$(err authenticated $MIHAI "select public.book_appointment('basic', '$(at 12:00)'::timestamptz + interval '35 days', '$BOGDAN')")")"
check "a barber cannot be booked with himself"     "yes" "$(has self_barber "$(err authenticated $DANIEL "select public.book_appointment('basic', '$(at 15:00)', '$DANIEL')")")"
as authenticated $MIHAI "select public.book_appointment('basic', '$(at 16:00)', '$BOGDAN')" >/dev/null
check "client limit: third active booking refused" "yes" "$(has too_many "$(err authenticated $MIHAI "select public.book_appointment('basic', '$(at 17:00)', '$BOGDAN')")")"

# Squatting guard: at most max_per_day new bookings in 24 h, cancelled ones included (lowered to 4 for the test).
run -c "update public.booking_settings set max_per_day = 4"
for t in 17:00 17:30; do as authenticated $MIHAI "select public.cancel_my_appointment((select (public.my_appointments() -> 'upcoming' -> 0 ->> 'id')::bigint))" >/dev/null
  as authenticated $MIHAI "select public.book_appointment('basic', '$(at $t)', '$BOGDAN')" >/dev/null; done
check "24-hour limit counts cancelled bookings"     "yes" "$(has too_many_recent "$(err authenticated $MIHAI "select public.cancel_my_appointment((select (public.my_appointments() -> 'upcoming' -> 0 ->> 'id')::bigint)); select public.book_appointment('basic', '$(at 18:30)', '$BOGDAN')")")"
run -c "update public.booking_settings set max_per_day = 6"

# "Oricine": no barber chosen → a free barber.
any=$(as authenticated $ANA "select public.book_appointment('premium', '$(at 11:00)', null)")
check "any barber at 11:00 picks the free one"     "Bogdan" "$(jq -r .barber <<<"$any")"
check "11:00 now shows no free barber"             "0" "$(as anon "" "select public.available_slots('$DAY', 'basic')" | jq -r '[.slots[] | select(.time == "11:00")] | length')"

# ── Client cancels and moves ───────────────────────────────────────
mine=$(as authenticated $ANA "select public.my_appointments()")
check "client sees own upcoming bookings"          "2" "$(jq -r '.upcoming | length' <<<"$mine")"
check "client cannot cancel someone else's"        "yes" "$(has not_found "$(err authenticated $MIHAI "select public.cancel_my_appointment($A1)")")"
mv=$(as authenticated $ANA "select public.move_my_appointment($A1, '$(at 13:00)', null)")
check "move keeps the barber when none is given"   "Daniel" "$(jq -r .barber <<<"$mv")"
check "move changes the start"                     "13:00" "$(run -At -c "select to_char(starts_at at time zone 'Europe/Bucharest', 'HH24:MI') from public.appointments where id = $A1")"
as authenticated $ANA "select public.cancel_my_appointment($A1)" >/dev/null
check "client cancels own booking"                 "cancelled" "$(run -At -c "select status from public.appointments where id = $A1")"
check "cancelled booking frees the slot"           "yes" "$(as authenticated $ANA "select public.book_appointment('basic', '$(at 13:00)', '$DANIEL')" | jq -r 'has("id")' | yes_if_true)"
# A booking 90 minutes from now (inserted directly) cannot be cancelled or moved by the client.
SOON=$(run -At -c "insert into public.appointments (client_id, barber_id, service_code, starts_at, ends_at, source, created_by)
  values ('$MIHAI', '$DANIEL', 'basic', now() + interval '90 min', now() + interval '115 min', 'staff', '$DANIEL') returning id")
check "cancel under 2 hours: refused"              "yes" "$(has too_late "$(err authenticated $MIHAI "select public.cancel_my_appointment($SOON)")")"
check "move under 2 hours: refused"                "yes" "$(has too_late "$(err authenticated $MIHAI "select public.move_my_appointment($SOON, '$(at 18:00)', null)")")"

# ── Staff agenda ───────────────────────────────────────────────────
check "client cannot read the agenda"              "yes" "$(has not_staff "$(err authenticated $ANA "select public.staff_agenda('$DAY')")")"
check "anon cannot read the agenda"                "yes" "$(has 'permission denied' "$(err anon "" "select public.staff_agenda('$DAY')")")"
G=$(as authenticated $BOGDAN "select public.staff_book('$DANIEL', 'ultimate', '$(at 18:00)', 'Domnul Popescu', 'a sunat')" | jq -r .id)
ag=$(as authenticated $BOGDAN "select public.staff_agenda('$DAY')")
check "agenda lists the barbers"                   '["Bogdan","Daniel"]' "$(jq -c '[.barbers[].name] | sort' <<<"$ag")"
check "phone booking shows the guest name"         "Domnul Popescu" "$(jq -r --argjson g "$G" '.appointments[] | select(.id == $g) | .client' <<<"$ag")"
check "client booking shows first name and phone"  "Ana 0722000000" "$(jq -r '.appointments[] | select(.client == "Ana" and .status == "booked") | "\(.client) \(.phone)"' <<<"$ag" | head -1)"
check "cancelled bookings stay visible as such"    "cancelled" "$(jq -r --argjson a "$A1" '.appointments[] | select(.id == $a) | .status' <<<"$ag")"
check "staff cannot double-book either"            "yes" "$(has slot_taken "$(err authenticated $BOGDAN "select public.staff_book('$DANIEL', 'basic', '$(at 18:15)', 'Altcineva', null)")")"
check "phone booking needs a name"                 "yes" "$(has guest_name_required "$(err authenticated $BOGDAN "select public.staff_book('$DANIEL', 'basic', '$(at 17:00)', '  ', null)")")"

as authenticated $DANIEL "select public.staff_set_status($G, 'no_show')" >/dev/null
check "staff marks a no-show"                      "no_show" "$(run -At -c "select status from public.appointments where id = $G")"
check "unknown status is refused"                  "yes" "$(has status_invalid "$(err authenticated $DANIEL "select public.staff_set_status($G, 'gone')")")"
check "client cannot set a status"                 "yes" "$(has not_staff "$(err authenticated $ANA "select public.staff_set_status($G, 'done')")")"
MOVED=$(as authenticated $DANIEL "select public.staff_book('$BOGDAN', 'basic', '$(at 14:00)', 'Ion', null)" | jq -r .id)
as authenticated $DANIEL "select public.staff_move($MOVED, '$(at 14:30)', '$DANIEL')" >/dev/null
check "staff moves to another barber and time"     "$DANIEL 14:30" "$(run -At -c "select barber_id || ' ' || to_char(starts_at at time zone 'Europe/Bucharest', 'HH24:MI') from public.appointments where id = $MOVED")"

# Blocked time: Bogdan off 15:00–17:00.
OFF=$(as authenticated $BOGDAN "select public.staff_block(null, '$(at 15:00)', '$(at 17:00)', 'dentist')")
fr=$(as anon "" "select public.available_slots('$DAY', 'basic', '$BOGDAN')")
check "blocked time hides Bogdan's 15:00"          "0" "$(jq -r '[.slots[] | select(.time == "15:00")] | length' <<<"$fr")"
check "slot ending before the block stays (14:30)" "1" "$(jq -r '[.slots[] | select(.time == "14:30")] | length' <<<"$fr")"
# (Ana and Mihai already hold their 2 bookings each, so the staff path is used here.)
check "booking into blocked time is refused"       "yes" "$(has slot_taken "$(err authenticated $DANIEL "select public.staff_book('$BOGDAN', 'basic', '$(at 15:30)', 'Test', null)")")"
check "client too: blocked time is refused"        "yes" "$(has slot_taken "$(err authenticated $ANA "select public.cancel_my_appointment(id) from (select ($(as authenticated $ANA "select public.my_appointments()" | jq -r '.upcoming[0].id'))::bigint as id) x; select public.book_appointment('basic', '$(at 15:30)', '$BOGDAN')")")"
check "agenda shows the block"                     "dentist" "$(as authenticated $BOGDAN "select public.staff_agenda('$DAY')" | jq -r '.blocks[0].note')"
as authenticated $BOGDAN "select public.staff_unblock($OFF)" >/dev/null
check "unblocking frees the time again"            "1" "$(as anon "" "select public.available_slots('$DAY', 'basic', '$BOGDAN')" | jq -r '[.slots[] | select(.time == "15:00")] | length')"

# Same-day loyalty suggestions are scoped to the validated code's client.
run <<SQL
insert into public.visit_codes (code, client_id, expires_at) values
  ('A1B2C3', '$ANA', now() + interval '10 minutes'),
  ('D4E5F6', '$MIHAI', now() + interval '10 minutes');
insert into public.appointments (client_id, barber_id, service_code, starts_at, ends_at, status, source)
select client_id::uuid, '$DANIEL', service_code, t, t + interval '30 minutes', status, 'online'
from (values ('$ANA', 'premium', 'done', 12), ('$MIHAI', 'ultimate', 'cancelled', 13))
     as f(client_id, service_code, status, h)
cross join lateral (select (((now() at time zone 'Europe/Bucharest')::date + make_interval(hours => h))
                            at time zone 'Europe/Bucharest') as t) x;
SQL
check "staff lookup suggests own same-day service after agenda check-in" "premium" "$(as authenticated $DANIEL "select public.staff_lookup('A1B2C3')->>'booked_service'")"
check "cancelled and future bookings leave the service unselected" "" "$(as authenticated $DANIEL "select public.staff_lookup('D4E5F6')->>'booked_service'")"
check "clients cannot use the staff lookup" "yes" "$(has not_staff "$(err authenticated $MIHAI "select public.staff_lookup('A1B2C3')")")"
check "looking up a service does not consume the loyalty code" "premium" "$(as authenticated $BOGDAN "select public.staff_lookup('A1B2C3')->>'booked_service'")"

# ── Data protection ────────────────────────────────────────────────
run -f tests/guest_retention.sql
check "clients cannot read appointments directly"  "yes" "$(has 'permission denied' "$(err authenticated $ANA "select count(*) from public.appointments")")"
pub=$(as anon "" "select public.available_slots('$DAY', 'basic')")
check "free slots never carry client data"         "no"  "$( (grep -qi 'ana\|0722\|popescu' <<<"$pub" && echo yes) || echo no)"
check "data export includes appointments"          "yes" "$(as authenticated $ANA "select public.export_my_data()" | jq -r '(.appointments | length) > 0' | yes_if_true)"
run -c "delete from auth.users where id = '$ANA'"
check "deleting the account removes its bookings"  "0" "$(run -At -c "select count(*) from public.appointments where client_id = '$ANA'")"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "all checks passed"
