// Exercise the real handlers; replace only external HTTP calls and the Deno runtime adapter.
import assert from 'node:assert/strict';
import { test } from 'node:test';

for (const worker of ['booking-mail', 'mail-sync']) {
  test(`${worker}: authenticates before any RPC or provider call`, async () => {
    const calls = [];
    const env = {
      MAIL_WORKER_TOKEN: 'local-test-worker-token',
      SUPABASE_URL: 'https://database.example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
      BREVO_API_KEY: 'test-brevo', CLOUDFLARE_API_TOKEN: 'test-cloudflare',
      CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_ZONE_ID: 'test-zone'
    };
    let handler;
    let rpcFails = false;
    const originalFetch = globalThis.fetch;
    const originalDeno = globalThis.Deno;
    globalThis.Deno = { env: { get: (name) => env[name] }, serve: (fn) => { handler = fn; } };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (rpcFails) return new Response('private RPC detail', { status: 500 });
      if (String(url).endsWith('/booking_mail_jobs')) return Response.json({ settings: { enabled: false }, jobs: [] });
      if (String(url).endsWith('/mail_sync_jobs')) return Response.json({ settings: { enabled: false }, routes: [], in_use: [] });
      throw new Error('Unexpected provider request');
    };
    const invoke = (token, method = 'POST') => handler(new Request('https://worker.example.test', {
      method, headers: token === undefined ? {} : { 'X-Mail-Token': token }
    }));
    try {
      await import(`../supabase/functions/${worker}/index.ts`);
      for (const token of [undefined, '', 'wrong', 'local-test-worker-tokem', 'é'.repeat(23)]) {
        const response = await invoke(token);
        assert.equal(response.status, 401, 'missing or incorrect credential must be refused');
        assert.equal(calls.length, 0, 'unauthenticated requests must not access the database/providers');
      }
      delete env.MAIL_WORKER_TOKEN;
      assert.equal((await invoke('local-test-worker-token')).status, 401, 'missing server secret fails closed');
      assert.equal(calls.length, 0);
      env.MAIL_WORKER_TOKEN = 'local-test-worker-token';
      for (const method of ['GET', 'OPTIONS', 'PUT']) {
        assert.equal((await invoke(env.MAIL_WORKER_TOKEN, method)).status, 405);
        assert.equal(calls.length, 0);
      }
      assert.equal((await invoke(env.MAIL_WORKER_TOKEN)).status, 200);
      assert.equal(calls.length, 1, 'valid token reaches the jobs RPC');
      rpcFails = true;
      const failed = await invoke(env.MAIL_WORKER_TOKEN);
      assert.ok(failed.status >= 500);
      assert.doesNotMatch(await failed.text(), /private RPC detail|booking_mail_jobs|mail_sync_jobs/);
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.Deno = originalDeno;
    }
  });
}
