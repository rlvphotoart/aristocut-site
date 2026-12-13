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
