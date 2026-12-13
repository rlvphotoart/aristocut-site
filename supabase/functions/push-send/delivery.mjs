// Only browser-operated push services may receive requests from this worker.
const pushHosts = new Set([
  'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com',
  'wns2-par02p.notify.windows.com'
]);

export function isPushEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash
      && (pushHosts.has(url.hostname) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname));
  } catch {
    return false;
  }
}

export async function deliver(job, prepare, transport = fetch) {
  if (!isPushEndpoint(job.endpoint)) return 'rejected';
  const remaining = Math.floor((Date.parse(job.expires_at) - Date.now()) / 1000);
  if (remaining < 0) return 'rejected';
  let request;
  try {
    request = prepare(job, Math.min(60, remaining));
  } catch {
    return 'rejected';
  }
  try {
    const response = await transport(request.endpoint, {
      method: 'POST', headers: request.headers, body: request.body,
      redirect: 'error', signal: AbortSignal.timeout(8000)
    });
    await response.body?.cancel().catch(() => {});
    if (response.ok) return 'sent';
    if (response.status === 404 || response.status === 410) return 'gone';
    return response.status >= 500 || response.status === 429 || response.status === 408 ? 'retry' : 'rejected';
  } catch {
    return 'retry';
  }
}
