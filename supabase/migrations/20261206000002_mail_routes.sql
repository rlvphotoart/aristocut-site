-- Aristocut: @aristocut.ro addresses, free, via Cloudflare Email Routing (forwarding).
--
--   * every staff member gets prenume@aristocut.ro, forwarded to the email they sign in with;
--     it is created when their role becomes 'staff' and removed when it stops being 'staff'
--   * contact@ and receptie@ forward to the salon's shared inbox (mail_settings.salon_inbox)
--   * this table is the source of truth; the Edge Function `mail-sync` copies it to Cloudflare
--     (destination address + routing rule) and is called right after a change and every 10 minutes
--   * nothing happens while mail_settings.enabled is false (until the domain is on Cloudflare)
--
-- Cloudflare only forwards to a destination after its owner clicks the verification email it sends,
-- so a new address stays in status 'verify' until the barber clicks; the 10-minute run then activates it.

create extension if not exists pg_net;

-- ───────────────────────── Settings ─────────────────────────

create table public.mail_settings (
  id           smallint primary key default 1 check (id = 1),
  domain       text not null default 'aristocut.ro',
  salon_inbox  text check (salon_inbox ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),   -- where contact@ and receptie@ go
  enabled      boolean not null default false,
  function_url text,                                                   -- the mail-sync Edge Function
  last_kick_at timestamptz
);
insert into public.mail_settings (function_url)
values ('https://acsdgzkqitjlvmcsxiav.supabase.co/functions/v1/mail-sync');
alter table public.mail_settings enable row level security;
revoke all on public.mail_settings from anon, authenticated;

-- ───────────────────────── Routes ─────────────────────────

create table public.mail_routes (
  id                 bigint generated always as identity primary key,
  local_part         text not null unique check (local_part ~ '^[a-z0-9]([a-z0-9.]{0,38}[a-z0-9])?$'),
  kind               text not null check (kind in ('staff', 'fixed')),
  profile_id         uuid unique references public.profiles (id) on delete set null,
  destination        text,                       -- staff: their sign-in email; fixed: salon_inbox is used
  wanted             boolean not null default true,   -- false = remove from Cloudflare, then delete the row
  status             text not null default 'pending' check (status in ('pending', 'verify', 'active', 'error')),
  cf_rule_id         text,
  synced_destination text,
  last_error         text,
  updated_at         timestamptz not null default now()
);
alter table public.mail_routes enable row level security;
revoke all on public.mail_routes from anon, authenticated;

insert into public.mail_routes (local_part, kind) values ('contact', 'fixed'), ('receptie', 'fixed');

-- ───────────────────────── Picking prenume@ ─────────────────────────

create function public.mail_slug(p text) returns text
language sql immutable set search_path = '' as $$
  select left(regexp_replace(
           translate(lower(coalesce(p, '')), 'ăâîșşțţéèëêáàäíìïóòöôúùüçñ', 'aaisstteeeeaaaiiioooouuucn'),
           '[^a-z0-9]', '', 'g'), 30);
$$;

-- daniel → daniel.p (second Daniel, by last-name initial) → daniel2, daniel3 …; never a reserved name.
create function public.mail_pick_local(p_full_name text, p_email text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_words text[] := regexp_split_to_array(trim(coalesce(p_full_name, '')), '\s+');
  v_first text := public.mail_slug(v_words[1]);
  v_last  text := public.mail_slug(v_words[array_length(v_words, 1)]);
  v_try   text;
  v_n     integer := 2;
  reserved constant text[] := array['contact', 'receptie', 'programari', 'info', 'office', 'admin', 'noreply',
                                    'postmaster', 'abuse', 'hostmaster', 'webmaster', 'security', 'mailer'];
begin
  if v_first = '' then v_first := public.mail_slug(split_part(coalesce(p_email, ''), '@', 1)); end if;
  if v_first = '' then v_first := 'frizer'; end if;
  v_try := v_first;
  if v_try = any (reserved) or exists (select 1 from public.mail_routes where local_part = v_try) then
    if array_length(v_words, 1) > 1 and v_last <> '' then
      v_try := v_first || '.' || left(v_last, 1);
    end if;
    while v_try = any (reserved) or exists (select 1 from public.mail_routes where local_part = v_try) loop
      v_try := v_first || v_n;
      v_n := v_n + 1;
    end loop;
  end if;
  return v_try;
end $$;

-- ───────────────────────── Calling the sync function ─────────────────────────

-- Fire-and-forget POST to mail-sync (pg_net), only when enabled and there is work. Never raises:
-- a mail problem must not block a sign-up or a role change.
create function public.mail_kick() returns void
language plpgsql security definer set search_path = '' as $$
declare s public.mail_settings;
begin
  select * into s from public.mail_settings;
  if not s.enabled or s.function_url is null then return; end if;
  if not exists (
    select 1 from public.mail_routes r
     where not r.wanted or r.status in ('pending', 'verify', 'error')
        or (r.kind = 'fixed' and r.synced_destination is distinct from lower(s.salon_inbox))
  ) then return; end if;
  update public.mail_settings set last_kick_at = now();
  perform net.http_post(url := s.function_url, body := '{}'::jsonb,
                        headers := '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds := 20000);
exception when others then
  raise warning 'mail_kick: %', sqlerrm;
end $$;

-- ───────────────────────── Following the staff list ─────────────────────────

create function public.mail_on_profile_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role = 'staff' then
    if exists (select 1 from public.mail_routes where profile_id = new.id) then
      update public.mail_routes
         set status = case when wanted and destination is not distinct from lower(new.email) and status <> 'error'
                           then status else 'pending' end,
             wanted = true, destination = lower(new.email), updated_at = now()
       where profile_id = new.id;
    else
      insert into public.mail_routes (local_part, kind, profile_id, destination)
      values (public.mail_pick_local(new.full_name, new.email), 'staff', new.id, lower(new.email));
    end if;
  elsif tg_op = 'UPDATE' and old.role = 'staff' then
    -- while switched off nothing reached Cloudflare: just forget it; otherwise let mail-sync clean up there
    delete from public.mail_routes where profile_id = new.id and not (select enabled from public.mail_settings);
    update public.mail_routes set wanted = false, status = 'pending', updated_at = now() where profile_id = new.id;
  end if;
  perform public.mail_kick();
  return null;
end $$;

create function public.mail_on_profile_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.mail_routes where profile_id = old.id and not (select enabled from public.mail_settings);
  update public.mail_routes set wanted = false, status = 'pending', updated_at = now() where profile_id = old.id;
  perform public.mail_kick();
  return old;
end $$;

create trigger mail_staff_change after insert or update of role, email on public.profiles
  for each row execute function public.mail_on_profile_change();
create trigger mail_staff_delete before delete on public.profiles
  for each row execute function public.mail_on_profile_delete();

-- Staff who already exist get their address now.
insert into public.mail_routes (local_part, kind, profile_id, destination)
select public.mail_pick_local(p.full_name, p.email), 'staff', p.id, lower(p.email)
  from public.profiles p
 where p.role = 'staff' and not exists (select 1 from public.mail_routes r where r.profile_id = p.id)
 order by p.created_at;

-- ───────────────────────── RPCs for mail-sync (service role only) ─────────────────────────

create function public.mail_sync_jobs() returns jsonb
language sql security definer set search_path = '' as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('domain', domain, 'salon_inbox', lower(salon_inbox), 'enabled', enabled)
                   from public.mail_settings),
    'in_use',   (select coalesce(jsonb_agg(distinct d), '[]') from (
                   select coalesce(r.destination, (select lower(salon_inbox) from public.mail_settings)) d
                     from public.mail_routes r where r.wanted) x where d is not null),
    'routes',   (select coalesce(jsonb_agg(jsonb_build_object(
                   'id', r.id, 'local_part', r.local_part, 'kind', r.kind, 'destination', r.destination,
                   'wanted', r.wanted, 'status', r.status, 'cf_rule_id', r.cf_rule_id,
                   'synced_destination', r.synced_destination) order by r.id), '[]')
                   from public.mail_routes r, public.mail_settings s
                  where not r.wanted or r.status in ('pending', 'verify', 'error')
                     or (r.kind = 'fixed' and r.synced_destination is distinct from lower(s.salon_inbox)))
  );
$$;

create function public.mail_sync_report(p_id bigint, p_status text, p_rule_id text default null,
                                        p_destination text default null, p_error text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status = 'removed' then
    delete from public.mail_routes where id = p_id and kind = 'staff';
    update public.mail_routes set cf_rule_id = null, synced_destination = null, status = 'pending', updated_at = now()
     where id = p_id and kind = 'fixed';
    return;
  end if;
  update public.mail_routes
     set status = p_status,
         cf_rule_id = coalesce(p_rule_id, cf_rule_id),
         synced_destination = coalesce(p_destination, synced_destination),
         last_error = p_error,
         updated_at = now()
   where id = p_id;
end $$;

-- What a barber sees on /staff: their address and whether it already forwards.
create function public.my_mailbox() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then return null; end if;
  return (select jsonb_build_object('address', r.local_part || '@' || s.domain, 'status', r.status,
                                    'enabled', s.enabled, 'destination', r.destination)
            from public.mail_routes r, public.mail_settings s
           where r.profile_id = auth.uid() and r.wanted);
end $$;

revoke execute on function public.mail_slug(text), public.mail_pick_local(text, text), public.mail_kick(),
  public.mail_on_profile_change(), public.mail_on_profile_delete(), public.mail_sync_jobs(),
  public.mail_sync_report(bigint, text, text, text, text), public.my_mailbox()
from public, anon, authenticated;
grant execute on function public.mail_sync_jobs(), public.mail_sync_report(bigint, text, text, text, text) to service_role;
grant execute on function public.my_mailbox() to authenticated;

-- ───────────────────────── Every 10 minutes ─────────────────────────
-- Picks up barbers who clicked Cloudflare's verification email, and retries errors. Does nothing while disabled.
select cron.schedule('aristocut-mail-sync', '*/10 * * * *', $$ select public.mail_kick(); $$);
