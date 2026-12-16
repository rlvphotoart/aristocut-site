// Real-browser checks: happy-dom does not enforce CSP. All backend traffic is
// intercepted; these tests never sign in to or mutate the live Supabase project.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const supabase = 'https://acsdgzkqitjlvmcsxiav.supabase.co';
const pages = ['staff.html', 'programare.html', 'cont.html'];
const user = { id: '00000000-0000-4000-8000-000000000001', email: 'csp-test@example.invalid' };
const session = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, user };
const barber = { id: 'b1', name: 'Frizer Test', me: true };
let server, browser, origin;

before(async () => {
  server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/csp-probe.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end("try { window.eval('window.evalRan = true'); window.evalBlocked = false; } catch { window.evalBlocked = true; } window.probeDone = true;");
        return;
      }
      if (!/^\/[a-zA-Z0-9_./-]+$/.test(path) || path.includes('..')) throw new Error('path');
      const body = await readFile(new URL('../dist' + path, import.meta.url));
      const ext = path.split('.').pop();
      res.setHeader('Content-Type', { html: 'text/html', js: 'text/javascript', css: 'text/css', webmanifest: 'application/manifest+json' }[ext] || 'application/octet-stream');
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await new Promise(resolve => server?.close(resolve));
});

async function open(t, file) {
  const context = await browser.newContext();
  t.after(() => context.close());
  const calls = [];
  const unexpected = [];
  await context.route(supabase + '/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    calls.push({ path: url.pathname, body: request.postDataJSON() });
    if (url.pathname === '/auth/v1/authorize') {
      const redirect = new URL('https://accounts.google.com/csp-fixture');
      redirect.searchParams.set('return', url.searchParams.get('redirect_to'));
      return route.fulfill({ contentType: 'text/html', body: `<a id="fixture-google" href="${redirect.href.replaceAll('&', '&amp;')}">Google fixture</a>` });
    }
    const settings = { open_days: [1, 2, 3, 4, 5, 6, 7], opens: '11:00', closes: '20:00', horizon_days: 1, cancel_min: 120, max_active: 2 };
    const data = {
      '/auth/v1/otp': {}, '/auth/v1/verify': session, '/auth/v1/user': user,
      '/rest/v1/booking_settings': [settings],
      '/rest/v1/services': [{ code: 'basic', name: 'Basic', price_lei: 50, minutes: 45 }],
      '/rest/v1/profiles': [{ ...user, full_name: 'Cont Test', consent_at: null }],
      '/rest/v1/rpc/is_staff': file === 'staff.html',
      '/rest/v1/rpc/staff_list': [barber], '/rest/v1/rpc/my_mailbox': null,
      '/rest/v1/rpc/staff_month_summary': { month: '2026-12-01', current: true, visits: { total: 0 }, redeemed: { points: 0, count: 0 }, barbers: [] },
      '/rest/v1/rpc/my_appointments': [],
      '/rest/v1/rpc/staff_agenda': { barbers: [barber], appointments: [], blocks: [], settings },
      '/rest/v1/rpc/available_slots': { open: true, barbers: [barber], slots: [{ at: '2026-12-18T12:00:00+02:00', time: '12:00', barbers: ['b1'] }] },
      '/rest/v1/rpc/book_appointment': { id: 1, at: '2026-12-18T12:00:00+02:00', service_name: 'Basic', barber: barber.name },
      '/rest/v1/push_preferences': [], '/rest/v1/push_subscriptions': []
    };
    if (!(url.pathname in data)) unexpected.push(url.pathname);
    return route.fulfill({ status: url.pathname in data ? 200 : 500, json: data[url.pathname] ?? {} });
  });
  await context.route('https://accounts.google.com/**', route => {
    const callback = new URL(new URL(route.request().url()).searchParams.get('return'));
    callback.hash = 'access_token=fixture-access&refresh_token=fixture-refresh&expires_in=3600';
    return route.fulfill({ contentType: 'text/html', body: `<a id="fixture-return" href="${callback.href.replaceAll('&', '&amp;')}">Approve fixture sign-in</a>` });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('aristocut.push.firstOpen', 'done');
    window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', event => window.cspViolations.push(event.effectiveDirective));
  });
  await page.goto(origin + '/' + file);
  await page.waitForFunction(() => window.Supa && window.AristoUI);
  t.after(() => { assert.deepEqual(errors, [], 'no application errors'); assert.deepEqual(unexpected, [], 'all backend requests are accounted for'); });
  return { page, calls };
}

for (const file of pages) {
  test(`${file}: CSP blocks injected scripts, eval and foreign connections`, async t => {
    const { page } = await open(t, file);
    assert.equal(await page.locator('html').getAttribute('class'), 'js');
    // Let normal startup settle before deliberately violating the policy.
    await page.waitForFunction(() => document.querySelector('[data-view="loading"]').hidden);
    assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
    assert.equal(await page.evaluate(() => document.querySelector('meta[name="referrer"]')?.content), 'strict-origin-when-cross-origin');
    const result = await page.evaluate(async () => {
      const script = document.createElement('script');
      script.textContent = 'window.inlineRan = true';
      document.head.append(script);
      const button = document.createElement('button');
      button.setAttribute('onclick', 'window.handlerRan = true');
      document.body.append(button);
      button.click();
      // DevTools evaluation bypasses CSP's eval restriction. Execute that probe
      // from an ordinary same-origin script instead of the automation context.
      const probe = document.createElement('script');
      probe.src = '/csp-probe.js';
      document.head.append(probe);
      let foreignFetchBlocked = false;
      try { await fetch('https://example.invalid/exfiltrate'); } catch { foreignFetchBlocked = true; }
      return { inlineRan: !!window.inlineRan, handlerRan: !!window.handlerRan, foreignFetchBlocked };
    });
    assert.deepEqual(result, { inlineRan: false, handlerRan: false, foreignFetchBlocked: true });
    await page.waitForFunction(() => window.probeDone);
    assert.equal(await page.evaluate(() => window.evalBlocked), true);
    await page.waitForFunction(() => window.cspViolations.includes('connect-src'));
    const violations = await page.evaluate(() => window.cspViolations);
    for (const directive of ['script-src-elem', 'script-src-attr', 'script-src', 'connect-src']) assert.ok(violations.includes(directive), directive);
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).active.scriptURL), origin + '/sw.js');
  });

  test(`${file}: email code and Google return work under CSP`, async t => {
    const { page, calls } = await open(t, file);
    if (file === 'programare.html') {
      await page.locator('[data-slots] button').first().click();
      await page.locator('[data-book-btn]').click();
    }
    await page.locator('#email').fill(user.email);
    await page.locator('[data-form="email"] [type="submit"]').click();
    await page.locator('#code').fill('123456');
    const view = file === 'staff.html' ? 'desk' : file === 'cont.html' ? 'consent' : 'done';
    await page.locator(`[data-view="${view}"]`).waitFor({ state: 'visible' });
    assert.ok(calls.some(call => call.path === '/auth/v1/otp' && call.body.email === user.email));
    assert.ok(calls.some(call => call.path === '/auth/v1/verify' && call.body.token === '123456'));
    if (file === 'programare.html') {
      assert.ok(calls.some(call => call.path === '/rest/v1/rpc/book_appointment' && call.body.p_service === 'basic'));
      const download = page.waitForEvent('download');
      await page.locator('[data-done-ics]').click();
      assert.match((await download).suggestedFilename(), /\.ics$/);
    }
    if (file === 'staff.html') {
      await page.locator('[data-desk-tab="agenda"]').click();
      await page.locator('[data-agenda-add]').waitFor({ state: 'visible' });
      assert.ok(calls.some(call => call.path === '/rest/v1/rpc/staff_agenda'));
      assert.equal(await page.evaluate(async () => (await StaffQR.chooseDecoder()).kind), 'jsqr');
    }
    assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
    await page.evaluate(() => localStorage.clear());
    await page.goto(origin + '/' + file);
    if (file === 'programare.html') {
      await page.locator('[data-slots] button').first().click();
      await page.locator('[data-book-btn]').click();
    }
    await page.locator('[data-google]').click();
    await page.locator('#fixture-google').click();
    await page.locator('#fixture-return').click();
    await page.waitForURL(origin + '/' + file);
    await page.locator(`[data-view="${view}"]`).waitFor({ state: 'visible' });
    assert.ok(calls.some(call => call.path === '/auth/v1/user'));
    assert.equal(await page.evaluate(() => location.hash), '');
    assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
  });
}
