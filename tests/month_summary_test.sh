#!/usr/bin/env bash
# Tests staff_month_summary() ("Luna în cifre" on the Recepție page) against a throwaway local Postgres.
# Needs a running Postgres 15+ that the current user (or `sudo -u postgres`) can reach; pgcrypto must be available.
# Supabase-only pieces are stubbed: the auth schema, auth.uid() and the API roles. The cron and
# mail-routing migrations are skipped because they need pg_cron / pg_net and do not touch this function.
#
#   bash tests/month_summary_test.sh
set -euo pipefail
cd "$(dirname "$0")/.."

DB=aristocut_month_test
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

# Seed: 2 barbers, 4 clients, visits across Nov / Dec 2026 (Bucharest time), one reward.
run <<'SQL'
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d1', 'daniel@example.com',  '{"full_name":"Daniel Pop"}'),
  ('00000000-0000-0000-0000-0000000000b1', 'bogdan@example.com',  '{}'),
  ('00000000-0000-0000-0000-0000000000c1', 'ana@example.com',     '{"full_name":"Ana Ionescu"}'),
  ('00000000-0000-0000-0000-0000000000c2', 'mihai@example.com',   '{}'),
  ('00000000-0000-0000-0000-0000000000c3', 'ioana@example.com',   '{}'),
  ('00000000-0000-0000-0000-0000000000c4', 'radu@example.com',    '{}');
update public.profiles set role = 'staff', consent_at = '2026-11-02 10:00+02' where email in ('daniel@example.com', 'bogdan@example.com');
update public.profiles set consent_at = '2026-11-20 12:00+02' where email = 'ana@example.com';
update public.profiles set consent_at = '2026-12-01 00:30+02' where email = 'mihai@example.com';   -- Dec in Bucharest, Nov 30 in UTC
update public.profiles set consent_at = '2026-12-05 15:00+02' where email = 'ioana@example.com';
-- radu never accepted the terms: not a member

insert into public.visits (client_id, service_code, kind, price_lei, confirmed_by, barber_id, confirmed_at) values
  ('00000000-0000-0000-0000-0000000000c1', 'premium', 'paid',   70, '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '2026-11-21 12:00+02'),
  ('00000000-0000-0000-0000-0000000000c1', 'basic',   'paid',   50, '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1', '2026-12-01 00:10+02'),  -- Dec in Bucharest
  ('00000000-0000-0000-0000-0000000000c2', 'ultimate','paid',  100, '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '2026-12-03 13:00+02'),
  ('00000000-0000-0000-0000-0000000000c3', 'premium', 'paid',   70, '00000000-0000-0000-0000-0000000000b1', null,                                     '2026-12-06 16:00+02'),  -- falls back to confirmed_by
  ('00000000-0000-0000-0000-0000000000c2', 'basic',   'reward',  0, '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '2026-12-08 11:30+02'),
  ('00000000-0000-0000-0000-0000000000c3', 'basic',   'paid',   50, '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '2027-01-02 11:00+02');
insert into public.points_ledger (client_id, delta, reason, created_at) values
  ('00000000-0000-0000-0000-0000000000c2', -500, 'redeem', '2026-12-08 11:30+02'),
  ('00000000-0000-0000-0000-0000000000c1', -700, 'redeem', '2026-11-25 11:30+02'),
  ('00000000-0000-0000-0000-0000000000c2',  100, 'visit',  '2026-12-03 13:00+02');
SQL

as() {  # as <role> <uuid-or-empty> <sql>  → prints the single value
  run -At <<SQL
begin;
set local role $1;
select set_config('request.jwt.claim.sub', '$2', true);
$3;
rollback;
SQL
}
STAFF=00000000-0000-0000-0000-0000000000b1
CLIENT=00000000-0000-0000-0000-0000000000c1
fails=0
check() {  # check <description> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1: expected [$2], got [$3]"; fails=$((fails + 1)); fi
}

dec=$(as authenticated $STAFF "select public.staff_month_summary('2026-12-15')" | tail -1)
q() { jq -cr "$1" <<<"$dec"; }
check "month key"                        "2026-12" "$(q .month)"
check "visits total (Dec, Bucharest)"    "4"       "$(q .visits.total)"
check "visits paid"                      "3"       "$(q .visits.paid)"
check "visits with reward"               "1"       "$(q .visits.reward)"
check "distinct clients"                 "3"       "$(q .visits.clients)"
check "previous month visits"            "1"       "$(q .prev_visits)"
check "new members (clients only)"       "2"       "$(q .new_members)"
check "previous month new members"       "1"       "$(q .prev_new_members)"
check "points redeemed"                  "500"     "$(q .redeemed.points)"
check "rewards count"                    "1"       "$(q .redeemed.count)"
check "barbers ranked by visits, ties A–Z"         '[{"name":"bogdan","paid":2,"visits":2},{"name":"Daniel","paid":1,"visits":2}]' "$(q '.barbers | map(to_entries | sort_by(.key) | from_entries)')"
check "first month with data"            "2026-11" "$(q .first)"

now=$(as authenticated $STAFF "select public.staff_month_summary()" | tail -1)
check "default is the current month"     "true"    "$(jq -r .current <<<"$now")"

empty=$(as authenticated $STAFF "select public.staff_month_summary('2026-06-01')" | tail -1)
check "empty month: zero visits"         "0"       "$(jq -r .visits.total <<<"$empty")"
check "empty month: no barbers"          "[]"      "$(jq -c .barbers <<<"$empty")"
check "empty month: zero redeemed"       "0"       "$(jq -r .redeemed.points <<<"$empty")"
check "a past month is not current"      "false"   "$(jq -r .current <<<"$empty")"

denied=$(as authenticated $CLIENT "select public.staff_month_summary()" 2>&1 || true)
check "client is refused"                "yes"     "$(grep -q not_staff <<<"$denied" && echo yes || echo no)"
anon=$(as anon "" "select public.staff_month_summary()" 2>&1 || true)
check "anon cannot execute"              "yes"     "$(grep -q 'permission denied' <<<"$anon" && echo yes || echo no)"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "all checks passed"
