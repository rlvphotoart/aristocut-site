import { timingSafeEqual } from 'node:crypto';

const encoder = new TextEncoder();

// Used only by the database workers. Never accept a public anon key or a client JWT here.
export function authorizedMailWorker(request: Request): boolean {
  const expected = encoder.encode(Deno.env.get('MAIL_WORKER_TOKEN') ?? '');
  const supplied = encoder.encode(request.headers.get('X-Mail-Token') ?? '');
  return expected.length > 0 && expected.length === supplied.length && timingSafeEqual(expected, supplied);
}
