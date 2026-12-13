import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

test('displays Romanian booking text and opens only the assigned agenda URL', async () => {
  const handlers = {};
  const scope = 'https://example.test/aristocut-site/';
  const notifications = [];
  const opened = [];
  const self = {
    registration: { scope, showNotification: (...args) => notifications.push(args) },
    addEventListener: (type, handler) => { handlers[type] = handler; },
    clients: { matchAll: async () => [], openWindow: (url) => opened.push(url) }
  };
  runInNewContext(readFileSync(new URL('../dist/sw.js', import.meta.url), 'utf8'), { self, URL, Intl, Date });
  let completion;
  const event = { waitUntil: (promise) => { completion = promise; } };
  handlers.push({ ...event, data: { json: () => ({ type: 'staff_moved', url: 'staff.html?zi=2026-12-16&ora=12%3A00&id=42' }) } });
  await completion;
  assert.equal(notifications[0][0], 'Programare mutată');
  assert.equal(notifications[0][1].body, 'Acum miercuri, 12:00');
  const notification = { data: notifications[0][1].data, close() {} };
  handlers.notificationclick({ ...event, notification });
  await completion;
  assert.equal(opened[0], scope + 'staff.html?zi=2026-12-16&ora=12%3A00&id=42');
  handlers.push({ ...event, data: { json: () => ({ type: 'staff_moved', url: 'https://other.test/staff.html' }) } });
  await completion;
  assert.equal(notifications.length, 1);
});
