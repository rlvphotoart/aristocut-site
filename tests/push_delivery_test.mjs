import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import webPush from 'web-push';
import { deliver } from '../supabase/functions/push-send/delivery.mjs';

const vapidKeys = webPush.generateVAPIDKeys();
const browserKeys = createECDH('prime256v1');
const p256dh = browserKeys.generateKeys().toString('base64url');
const auth = randomBytes(16).toString('base64url');
const job = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic',
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  payload: { type: 'next_haircut', url: 'programare.html' }
};
const prepare = (item, TTL) => webPush.generateRequestDetails(
  { endpoint: item.endpoint, keys: { p256dh, auth } }, JSON.stringify(item.payload),
  { TTL, vapidDetails: { ...vapidKeys, subject: 'mailto:push@example.test' } }
);

for (const [status, outcome] of [[200, 'sent'], [503, 'retry'], [429, 'retry'], [404, 'gone'], [410, 'gone'], [403, 'rejected']]) {
  test(`VAPID delivery classifies HTTP ${status} as ${outcome}`, async () => {
    const actual = await deliver(job, prepare, async (url, request) => {
      assert.equal(url, job.endpoint);
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');
      assert.match(request.headers.Authorization, /^vapid /);
      assert.equal(request.headers['Content-Encoding'], 'aes128gcm');
      assert.ok(Number(request.headers.TTL) <= 60);
      assert.equal(request.body.includes(Buffer.from('programare.html')), false);
      return new Response(null, { status });
    });
    assert.equal(actual, outcome);
  });
}

test('rejects non-provider endpoints and expired jobs before network access', async () => {
  const unexpected = () => { assert.fail('transport was called'); };
  assert.equal(await deliver({ ...job, endpoint: 'https://fcm.googleapis.com.example.test/' }, prepare, unexpected), 'rejected');
  assert.equal(await deliver({ ...job, expires_at: '2020-01-01T00:00:00Z' }, prepare, unexpected), 'rejected');
});
