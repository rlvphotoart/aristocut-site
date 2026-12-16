// Runs supabase/functions/booking-mail under Node against a fake Supabase REST API and a fake Brevo,
// and checks what is sent and reported. No network, no real keys.
//
//   node tests/booking_mail_fn_test.mjs
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const FN = fileURLToPath(new URL('../supabase/functions/booking-mail/index.ts', import.meta.url));
const AT = '2026-12-12T10:00:00Z';   // 12:00 in Bucharest
const job = (id, role, kind, to, extra = {}) => ({
  id, role, kind, to,
  payload: { appointment_id: 7, at: AT, ends: '2026-12-12T10:35:00Z', prev_at: null, service: 'premium', service_name: 'Premium',
             minutes: 35, price: 70, barber: 'Daniel', client: 'Ana <b>', phone: '0722000000', source: 'online', ...extra }
});
let settings = { enabled: true, from_email: 'salon@example.com', from_name: 'Aristocut Barbershop', site_url: 'https://example.test/site/' };
let jobs = [
  job(1, 'client', 'booked', 'ana@example.com'),
  job(2, 'barber', 'booked', 'daniel@example.com'),
  job(3, 'client', 'moved', 'fail@example.com', { prev_at: '2026-12-12T09:00:00Z' })
];
const sent = [];
const reports = [];

const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const data = body ? JSON.parse(body) : {};
  if (req.url === '/rest/v1/rpc/booking_mail_jobs') {
    if (req.headers.authorization !== 'Bearer service-key') { res.writeHead(401).end('{}'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ settings, jobs }));
  } else if (req.url === '/rest/v1/rpc/booking_mail_report') {
    reports.push(data);
    res.writeHead(204).end();
  } else if (req.url === '/v3/smtp/email') {
    if (req.headers['api-key'] !== 'brevo-test-key') { res.writeHead(401).end('{"message":"Key not found"}'); return; }
    if (data.to[0].email === 'fail@example.com') { res.writeHead(400).end('{"message":"invalid email"}'); return; }
    sent.push(data);
    res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"messageId":"<x@brevo>"}');
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, { MAIL_WORKER_TOKEN: 'local-test-worker-token', SUPABASE_URL: base, SUPABASE_SERVICE_ROLE_KEY: 'service-key', BREVO_API_KEY: 'brevo-test-key', BREVO_API_BASE: `${base}/v3` });

let handler;
globalThis.Deno = { env: { get: (k) => process.env[k] }, serve: (h) => { handler = h; } };
await import(FN);
const call = async () => { const r = await handler(new Request('http://localhost/', { method: 'POST', headers: { 'X-Mail-Token': 'local-test-worker-token' }, body: '{}' })); return { status: r.status, body: await r.json() }; };

let fails = 0;
const check = (name, ok, got = '') => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${got}`}`); if (!ok) fails++; };

const r1 = await call();
check('two sent, one failed', r1.body.sent === 2 && r1.body.failed === 1, JSON.stringify(r1.body));
const client = sent.find((m) => m.to[0].email === 'ana@example.com');
const barber = sent.find((m) => m.to[0].email === 'daniel@example.com');
check('sender from settings', client?.sender?.email === 'salon@example.com' && client?.sender?.name === 'Aristocut Barbershop');
check('client subject: confirmed, day and hour', /^Programare confirmată: Premium, sâmbătă, 12 decembrie, la 12:00$/.test(client?.subject || ''), client?.subject);
check('client email has the calendar file', client?.attachment?.[0]?.name === 'programare-aristocut.ics'
  && Buffer.from(client.attachment[0].content, 'base64').toString().includes('DTSTART:20261212T100000Z'));
check('client link to the booking page (no double slash)', client?.htmlContent.includes('https://example.test/site/programare.html'));
check('names are escaped in HTML', client?.htmlContent.includes('Ana &lt;b&gt;') && !client?.htmlContent.includes('Ana <b>'));
check('plain-text part is readable', client?.textContent.includes('Salut, Ana <b>! Te așteptăm sâmbătă, 12 decembrie, la 12:00, la Daniel.'), client?.textContent);
check('barber subject: new booking with client name', barber?.subject === 'Programare nouă: Ana <b>, sâmbătă, 12 decembrie, la 12:00', barber?.subject);
check('barber email has phone and agenda link', barber?.htmlContent.includes('0722000000') && barber?.htmlContent.includes('/site/staff.html'));
check('barber email has no calendar file', !barber?.attachment);
check('reports: 1 and 2 ok, 3 failed with the reason',
  reports.find((x) => x.p_id === 1)?.p_ok === true && reports.find((x) => x.p_id === 2)?.p_ok === true
  && reports.find((x) => x.p_id === 3)?.p_ok === false && /brevo HTTP 400/.test(reports.find((x) => x.p_id === 3)?.p_error || ''),
  JSON.stringify(reports));

// Disabled: nothing is sent.
settings = { ...settings, enabled: false }; jobs = [job(4, 'client', 'cancelled', 'ana@example.com')]; sent.length = 0;
const r2 = await call();
check('disabled: nothing sent', r2.body.disabled === true && sent.length === 0);

// Missing sender: jobs are reported as failed, nothing sent.
settings = { ...settings, enabled: true, from_email: null }; reports.length = 0;
const r3 = await call();
check('no sender: reported as failed, nothing sent', r3.status === 500 && sent.length === 0 && reports[0]?.p_ok === false);

// Cancelled email for the client.
settings = { ...settings, from_email: 'salon@example.com' };
await call();
check('client cancellation subject', sent[0]?.subject === 'Programare anulată: Premium, sâmbătă, 12 decembrie, la 12:00', sent[0]?.subject);

server.close();
if (fails) { console.log(`${fails} check(s) failed`); process.exit(1); }
console.log('all checks passed');
