#!/usr/bin/env bash
# Run only against a local test cluster. The database is created and dropped by this script.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="aristocut_push_test_$$"
PSQL=(psql -X -q -v ON_ERROR_STOP=1)
run() { "${PSQL[@]}" -d "$DB" "$@"; }
"${PSQL[@]}" -d postgres -c "create database $DB"
trap '"${PSQL[@]}" -d postgres -c "drop database $DB" >/dev/null' EXIT

run <<'SQL'
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema extensions;
create extension pgcrypto with schema extensions;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema public, auth, extensions to anon, authenticated, service_role;
SQL
for migration in supabase/migrations/*.sql; do
  case "$migration" in *retention_cron*|*mail_routes*) continue ;; esac
  run -f "$migration"
done
run -f tests/push_test.sql
echo 'Web Push SQL checks passed'
