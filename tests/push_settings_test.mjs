import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Window } from 'happy-dom';

const script = readFileSync(new URL('../dist/push-settings.js', import.meta.url), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('permission requires a tap and dismissing twice shows recovery instructions', async () => {
  const { document, localStorage } = new Window({ url: 'https://example.test/cont.html' });
  document.body.innerHTML = '<section data-push-settings="client"></section>';
  let prompts = 0;
  const Notification = { permission: 'default', requestPermission: async () => { prompts++; return 'default'; } };
  const window = { Notification, PushManager: class {} };
  const navigator = { userAgent: 'Synthetic browser', serviceWorker: {
    getRegistration: async () => ({ pushManager: { getSubscription: async () => null } })
  } };
  runInNewContext(script, { window, navigator, document, localStorage, Notification, Supa: { select: async () => [] } });
  await window.AristoPush.refresh();
  assert.equal(prompts, 0);
  document.querySelector('button').click();
  await settle();
  assert.equal(prompts, 1);
  document.querySelector('button').click();
  await settle();
  assert.equal(prompts, 2);
  assert.match(document.body.textContent, /Ai refuzat notificările/);
  assert.equal(document.activeElement.className, 'notice');
  document.querySelector('button').click();
  await settle();
  assert.equal(prompts, 2);
});

test('unsupported iPhone shows installation instructions without an activation button', async () => {
  const { document, localStorage } = new Window({ url: 'https://example.test/cont.html' });
  document.body.innerHTML = '<section data-push-settings="client"></section>';
  const window = {};
  const navigator = { standalone: false, userAgent: 'iPhone OS 17_2' };
  runInNewContext(script, { window, navigator, document, localStorage });
  await window.AristoPush.refresh();
  assert.equal(document.querySelectorAll('ol li').length, 3);
  assert.equal(document.querySelector('button'), null);
});

test('sign-out unsubscribes this device and deletes its push row before logout', async () => {
  const supaScript = readFileSync(new URL('../dist/supa.js', import.meta.url), 'utf8');
  const endpoint = 'https://push.example.test/device?a=1&b=2';
  const calls = [];
  const localStorage = new Map([
    ['aristocut.session', JSON.stringify({
      access_token: 'synthetic-token',
      expires_at: Math.floor(Date.now() / 1000) + 3600
    })]
  ]);
  const window = {
    ARISTOCUT_CONFIG: { supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'synthetic-key' }
  };
  runInNewContext(supaScript, {
    window, URLSearchParams, location: { hash: '' },
    localStorage: {
      getItem: (key) => localStorage.get(key),
      removeItem: (key) => localStorage.delete(key)
    },
    navigator: { serviceWorker: {
      getRegistration: async () => ({ pushManager: {
        getSubscription: async () => ({
          endpoint, unsubscribe: async () => { calls.push('unsubscribe'); return true; }
        })
      } })
    } },
    fetch: async (url, { method, headers }) => {
      const target = new URL(url);
      calls.push([method, target.pathname, target.searchParams.get('endpoint'), headers.Authorization]);
      if (target.pathname === '/auth/v1/logout') calls.push(localStorage.has('aristocut.session'));
      return { ok: true, text: async () => '' };
    }
  });

  await window.Supa.signOut();

  assert.deepEqual(calls, [
    'unsubscribe',
    ['DELETE', '/rest/v1/push_subscriptions', 'eq.' + endpoint, 'Bearer synthetic-token'],
    ['POST', '/auth/v1/logout', null, 'Bearer synthetic-token'],
    false
  ]);
  assert.equal(window.Supa.hasSession(), false);
});
