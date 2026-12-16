// booking-mail: sends the emails queued in public.booking_mail (new, moved or cancelled bookings) with Brevo.
//
// Called by Postgres (pg_net) right after a booking changes and every 5 minutes by pg_cron. The database
// decides what to send and claims each email before it is sent, so a second call never sends it twice.
// Requires X-Mail-Token from Vault; it never returns addresses or email content.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   MAIL_WORKER_TOKEN   shared with Vault secret mail_worker_token (see SETUP.md)
//   BREVO_API_KEY   a Brevo API key (SMTP & API → API Keys), not the SMTP key used for sign-in emails
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
// The sender (booking_mail_settings.from_email) must be a sender verified in Brevo.

import { authorizedMailWorker } from '../_shared/mail-auth.ts';

type Payload = {
  appointment_id: number;
  at: string;
  ends: string;
  prev_at: string | null;
  service_name: string;
  minutes: number;
  price: number;
  barber: string;
  client: string;
  phone: string | null;
  source: 'online' | 'staff';
};
type Job = { id: number; role: 'client' | 'barber'; kind: 'booked' | 'moved' | 'cancelled'; payload: Payload; to: string };
type Settings = { enabled: boolean; from_email: string | null; from_name: string; site_url: string };
type Mail = { subject: string; html: string; text: string; ics?: string };

const env = (k: string) => Deno.env.get(k) ?? '';
const SB_URL = env('SUPABASE_URL');
const SB_KEY = env('SUPABASE_SERVICE_ROLE_KEY');
const BREVO_KEY = env('BREVO_API_KEY');
const BREVO_BASE = env('BREVO_API_BASE') || 'https://api.brevo.com/v3';   // overridable for tests
const TZ = 'Europe/Bucharest';
const ADDRESS = 'Strada Nițu Vasile nr. 67, Sector 4, București';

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

// ---------- Wording ----------

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const day = (iso: string) => new Intl.DateTimeFormat('ro-RO', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso));
const hour = (iso: string) => new Intl.DateTimeFormat('ro-RO', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const when = (iso: string) => `${day(iso)}, la ${hour(iso)}`;
const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const plain = (lines: string[]) => lines.map((l) => l.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"));

function ics(p: Payload, site: string): string {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Aristocut//Programare//RO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', `UID:programare-${p.appointment_id}@aristocut`, `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(p.at)}`, `DTEND:${stamp(p.ends)}`,
    `SUMMARY:${p.service_name} la Aristocut (${p.barber})`,
    'LOCATION:Aristocut Barbershop\\, Strada Nițu Vasile nr. 67\\, București',
    `URL:${site}/programare.html`,
    'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', 'DESCRIPTION:Programare la Aristocut', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n');
}

// One short email in the site's colours. Lines are HTML built from escaped values only.
function layout(title: string, lines: string[], button?: { href: string; label: string }): string {
  const body = lines.map((l) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.5;color:#f7efdf">${l}</p>`).join('');
  const cta = button
    ? `<p style="margin:24px 0 8px"><a href="${esc(button.href)}" style="display:inline-block;background:#dfbd80;color:#222820;text-decoration:none;font-weight:600;padding:14px 22px;border-radius:14px">${esc(button.label)}</a></p>`
    : '';
  return `<!doctype html><html lang="ro"><body style="margin:0;background:#151c17;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:32px 24px">
<p style="margin:0 0 20px;font-family:Georgia,serif;font-size:22px;color:#f7efdf">aristocut <span style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:2px;color:#dfbd80">BARBERSHOP</span></p>
<h1 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:400;font-size:30px;line-height:1.15;color:#f7efdf">${esc(title)}</h1>
${body}${cta}
<p style="margin:28px 0 0;font-size:13px;line-height:1.5;color:#9aa08f">Aristocut Barbershop · ${esc(ADDRESS)}</p>
</div></body></html>`;
}

const mail = (subject: string, title: string, lines: string[], button: { href: string; label: string }, ics?: string): Mail => ({
  subject,
  html: layout(title, lines, button),
  text: `${title}\n\n${plain(lines).join('\n')}\n\n${button.label}: ${button.href}\n\nAristocut Barbershop · ${ADDRESS}`,
  ...(ics ? { ics } : {})
});

export function compose(job: Job, site: string): Mail {
  const p = job.payload;
  const what = `${p.service_name} · ${p.minutes} min · ${p.price} lei`;
  const book = { href: `${site}/programare.html`, label: 'Vezi sau schimbă programarea' };
  const agenda = { href: `${site}/staff.html`, label: 'Deschide agenda' };

  if (job.role === 'client') {
    if (job.kind === 'cancelled') {
      return mail(`Programare anulată: ${p.service_name}, ${when(p.at)}`, 'Programarea a fost anulată',
        [`Programarea de ${esc(when(p.at))}, ${esc(p.service_name)} la ${esc(p.barber)}, a fost anulată.`,
         'Te poți programa oricând din nou, la ora care îți convine.'],
        { href: book.href, label: 'Programează-te din nou' });
    }
    const moved = job.kind === 'moved';
    return mail(`${moved ? 'Programare mutată' : 'Programare confirmată'}: ${p.service_name}, ${when(p.at)}`,
      moved ? 'Programarea a fost mutată' : 'Programare confirmată',
      [`Salut, ${esc(p.client)}! Te așteptăm <b>${esc(when(p.at))}</b>, la ${esc(p.barber)}.`,
       ...(moved && p.prev_at ? [`Înainte era ${esc(when(p.prev_at))}.`] : []),
       `${esc(what)}. Plătești la salon.`,
       `Adresa: ${esc(ADDRESS)}.`,
       'Poți muta sau anula singur programarea până cu 2 ore înainte, din pagina de programare.'],
      book, ics(p, site));
  }

  // Barber
  if (job.kind === 'cancelled') {
    return mail(`Programare anulată: ${p.client}, ${when(p.at)}`, 'Programare anulată',
      [`${esc(p.client)} nu mai vine ${esc(when(p.at))} (${esc(p.service_name)}). Ora e din nou liberă.`], agenda);
  }
  const moved = job.kind === 'moved';
  const title = moved ? 'Programare mutată' : 'Programare nouă';
  return mail(`${title}: ${p.client}, ${when(p.at)}`, title,
    [`<b>${esc(p.client)}</b>${p.phone ? ` · telefon ${esc(p.phone)}` : ''}`,
     `${esc(when(p.at))} · ${esc(what)}`,
     ...(moved && p.prev_at ? [`Înainte era ${esc(when(p.prev_at))}.`] : []),
     p.source === 'online' ? 'Programare făcută online, pe site.' : 'Programare adăugată de personal.'],
    agenda);
}

const base64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

async function send(settings: Settings, job: Job, m: Mail): Promise<void> {
  const body: Record<string, unknown> = {
    sender: { email: settings.from_email, name: settings.from_name },
    to: [{ email: job.to }],
    subject: m.subject,
    htmlContent: m.html,
    textContent: m.text
  };
  if (m.ics) body.attachment = [{ name: 'programare-aristocut.ics', content: base64(m.ics) }];
  const res = await fetch(`${BREVO_BASE}/smtp/email`, {
    method: 'POST',
    headers: { 'api-key': BREVO_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`brevo HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!authorizedMailWorker(req)) return json({ error: 'unauthorized' }, 401);
  if (!SB_URL || !SB_KEY) return json({ ok: false, error: 'not_configured' }, 500);
  let data: { settings: Settings; jobs: Job[] };
  try {
    data = await rpc('booking_mail_jobs');
  } catch {
    return json({ ok: false, error: 'mail_failed' }, 502);
  }
  const { settings, jobs } = data;
  if (!settings.enabled) return json({ ok: true, sent: 0, disabled: true });
  if (!BREVO_KEY || !settings.from_email) {
    for (const job of jobs) await rpc('booking_mail_report', { p_id: job.id, p_ok: false, p_error: 'missing BREVO_API_KEY or from_email' }).catch(() => {});
    return json({ ok: false, error: 'not_configured' }, 500);
  }
  let sent = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      await send(settings, job, compose(job, settings.site_url.replace(/\/$/, '')));
      await rpc('booking_mail_report', { p_id: job.id, p_ok: true });
      sent++;
    } catch (e) {
      failed++;
      await rpc('booking_mail_report', { p_id: job.id, p_ok: false, p_error: String(e) }).catch(() => {});
    }
  }
  return json({ ok: failed === 0, sent, failed });
});
