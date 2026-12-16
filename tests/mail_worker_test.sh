#!/usr/bin/env bash
# Run only against a local test cluster. The database is created and dropped by this script.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="aristocut_mail_worker_test_$$"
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
run <<'SQL'
-- Local substitutes only: record requests instead of doing HTTP; Vault values are synthetic.
create schema net;
create table net.requests (url text, headers jsonb);
create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int)
returns bigint language plpgsql as $$
begin
  insert into net.requests values (url, headers);
  return 1;
end $$;
create schema vault;
create table vault.decrypted_secrets (name text unique, decrypted_secret text);
create schema cron;
create function cron.schedule(text, text, text) returns bigint language sql as $$ select 1::bigint $$;
SQL
for migration in supabase/migrations/*.sql; do
  case "$migration" in
    *retention_cron*) continue ;;
    *20261206000002_mail_routes*)
      sed '/^create extension if not exists pg_net;/d' "$migration" | run
      continue ;;
  esac
  run -f "$migration"
done
run -f tests/mail_worker_test.sql
echo 'Mail worker SQL checks passed'
