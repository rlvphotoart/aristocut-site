// mail-sync: copies public.mail_routes to Cloudflare Email Routing (free forwarding for @aristocut.ro).
//
// Called by Postgres (pg_net) right after a staff change and every 10 minutes by pg_cron. The database
// decides what should exist; this function only makes Cloudflare match, so calling it twice is harmless.
// Requires X-Mail-Token from Vault; it never returns addresses or emails.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   MAIL_WORKER_TOKEN   shared with Vault secret mail_worker_token (see SETUP.md)
//   CLOUDFLARE_API_TOKEN   token with Zone › Email Routing Rules: Edit and Account › Email Routing Addresses: Edit
//   CLOUDFLARE_ACCOUNT_ID  the Cloudflare account that holds aristocut.ro
//   CLOUDFLARE_ZONE_ID     the aristocut.ro zone
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.

import { authorizedMailWorker } from '../_shared/mail-auth.ts';

type Route = {
  id: number;
  local_part: string;
  kind: 'staff' | 'fixed';
  destination: string | null;
  wanted: boolean;
  status: string;
  cf_rule_id: string | null;
  synced_destination: string | null;
};
type Jobs = {
  settings: { domain: string; salon_inbox: string | null; enabled: boolean };
  in_use: string[];
  routes: Route[];
};
type Address = { id: string; email: string; verified: string | null };

const env = (k: string) => Deno.env.get(k) ?? '';
const SB_URL = env('SUPABASE_URL');
const SB_KEY = env('SUPABASE_SERVICE_ROLE_KEY');
const CF_BASE = env('CLOUDFLARE_API_BASE') || 'https://api.cloudflare.com/client/v4';   // overridable for tests
const CF_TOKEN = env('CLOUDFLARE_API_TOKEN');
const CF_ACCOUNT = env('CLOUDFLARE_ACCOUNT_ID');
const CF_ZONE = env('CLOUDFLARE_ZONE_ID');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`${SB_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : null) as T;
}

class CfError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

async function cf<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${CF_BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${CF_TOKEN}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const msg = data.errors?.map((e: { message: string }) => e.message).join('; ') || `HTTP ${res.status}`;
    throw new CfError(msg, res.status);
  }
  return data.result as T;
}

async function listAddresses(): Promise<Address[]> {
  const all: Address[] = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await cf<Address[]>('GET', `/accounts/${CF_ACCOUNT}/email/routing/addresses?per_page=50&page=${page}`);
    all.push(...batch);
    if (batch.length < 50) break;
  }
  return all;
}

const report = (id: number, status: string, extra: { rule?: string | null; dest?: string | null; error?: string | null } = {}) =>
  rpc('mail_sync_report', {
    p_id: id, p_status: status, p_rule_id: extra.rule ?? null, p_destination: extra.dest ?? null, p_error: extra.error ?? null
  });

async function sync() {
  const jobs = await rpc<Jobs>('mail_sync_jobs');
  if (!jobs.settings.enabled) return { skipped: 'disabled' };
  if (!CF_TOKEN || !CF_ACCOUNT || !CF_ZONE) return { skipped: 'cloudflare_secrets_missing' };
  if (!jobs.routes.length) return { done: 0 };

  const domain = jobs.settings.domain.toLowerCase();
  const inUse = new Set(jobs.in_use.map((e) => e.toLowerCase()));
  const addresses = await listAddresses();
  const counts: Record<string, number> = {};
  const count = (k: string) => { counts[k] = (counts[k] ?? 0) + 1; };

  for (const r of jobs.routes) {
    try {
      const dest = (r.kind === 'fixed' ? jobs.settings.salon_inbox : r.destination)?.toLowerCase() ?? null;

      // Removal (staff member left, or a fixed address lost its inbox)
      if (!r.wanted || (r.kind === 'fixed' && !dest && r.cf_rule_id)) {
        if (r.cf_rule_id) {
          await cf('DELETE', `/zones/${CF_ZONE}/email/routing/rules/${r.cf_rule_id}`).catch((e) => {
            if (!(e instanceof CfError && e.status === 404)) throw e;
          });
        }
        // Drop the barber's personal address from Cloudflare too, unless another route still uses it.
        const old = r.synced_destination ?? r.destination;
        const addr = old && !inUse.has(old) ? addresses.find((a) => a.email.toLowerCase() === old) : undefined;
        if (addr) await cf('DELETE', `/accounts/${CF_ACCOUNT}/email/routing/addresses/${addr.id}`).catch(() => {});
        await report(r.id, 'removed');
        count('removed');
        continue;
      }

      if (!dest) { await report(r.id, 'error', { error: 'no_destination' }); count('error'); continue; }
      if (dest.endsWith(`@${domain}`)) { await report(r.id, 'error', { error: 'forwarding_loop' }); count('error'); continue; }

      // 1. The destination must exist and be verified (Cloudflare emails its owner a link).
      let addr = addresses.find((a) => a.email.toLowerCase() === dest);
      if (!addr) {
        addr = await cf<Address>('POST', `/accounts/${CF_ACCOUNT}/email/routing/addresses`, { email: dest });
        addresses.push(addr);
      }
      if (!addr.verified) { await report(r.id, 'verify'); count('verify'); continue; }

      // 2. The rule local_part@domain → dest
      const rule = {
        name: `aristocut:${r.local_part}`,
        enabled: true,
        matchers: [{ type: 'literal', field: 'to', value: `${r.local_part}@${domain}` }],
        actions: [{ type: 'forward', value: [dest] }]
      };
      let ruleId = r.cf_rule_id;
      if (ruleId) {
        try {
          await cf('PUT', `/zones/${CF_ZONE}/email/routing/rules/${ruleId}`, rule);
        } catch (e) {
          if (!(e instanceof CfError && e.status === 404)) throw e;
          ruleId = null;   // deleted by hand in Cloudflare: create it again
        }
      }
      if (!ruleId) ruleId = (await cf<{ id: string }>('POST', `/zones/${CF_ZONE}/email/routing/rules`, rule)).id;

      // 3. A barber whose sign-in email changed: drop the old destination if nothing uses it.
      const prev = r.synced_destination;
      if (prev && prev !== dest && !inUse.has(prev)) {
        const old = addresses.find((a) => a.email.toLowerCase() === prev);
        if (old) await cf('DELETE', `/accounts/${CF_ACCOUNT}/email/routing/addresses/${old.id}`).catch(() => {});
      }

      await report(r.id, 'active', { rule: ruleId, dest });
      count('active');
    } catch (e) {
      await report(r.id, 'error', { error: String((e as Error).message).slice(0, 300) }).catch(() => {});
      count('error');
    }
  }
  return counts;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!authorizedMailWorker(req)) return json({ error: 'unauthorized' }, 401);
  try {
    return json(await sync());
  } catch {
    console.error('mail-sync failed');
    return json({ error: 'sync_failed' }, 500);
  }
});
