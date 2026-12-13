import { timingSafeEqual } from "node:crypto";
import webPush from "npm:web-push@3.6.7";
import { deliver } from "./delivery.mjs";

const env = (name: string) => Deno.env.get(name) || "";
const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
const encoder = new TextEncoder();
const vapidDetails = {
  subject: env("VAPID_SUBJECT"),
  publicKey: env("VAPID_PUBLIC_KEY"),
  privateKey: env("VAPID_PRIVATE_KEY"),
};

async function rpc(name: string, args: Record<string, unknown> = {}) {
  const response = await fetch(env("SUPABASE_URL") + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: "Bearer " + serviceKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("push_database");
  return response.status === 204 ? null : response.json();
}

type Job = {
  id: number;
  attempt: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  expires_at: string;
  payload: { type: string; url: string };
};

Deno.serve(async (request) => {
  const cors = { "Access-Control-Allow-Origin": "https://rlvphotoart.github.io",
    "Access-Control-Allow-Headers": "apikey", "Access-Control-Allow-Methods": "GET, OPTIONS" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method === "GET") {
    return vapidDetails.publicKey
      ? Response.json({ publicKey: vapidDetails.publicKey }, { headers: cors })
      : new Response(null, { status: 503, headers: cors });
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const expected = encoder.encode(env("PUSH_SEND_TOKEN"));
  const supplied = encoder.encode(request.headers.get("X-Push-Token") || "");
  if (!expected.length || expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    return new Response(null, { status: 401 });
  }
  try {
    webPush.setVapidDetails(vapidDetails.subject, vapidDetails.publicKey, vapidDetails.privateKey);
    const jobs: Job[] = await rpc("push_claim");
    const results = await Promise.allSettled(jobs.map(async (job) => {
      const result = await deliver(job, (item: Job, TTL: number) => webPush.generateRequestDetails(
        { endpoint: item.endpoint, keys: { p256dh: item.p256dh, auth: item.auth } },
        JSON.stringify({ type: item.payload.type, url: item.payload.url }),
        { vapidDetails, TTL },
      ));
      await rpc("push_report", { p_id: job.id, p_attempt: job.attempt, p_result: result });
    }));
    return new Response(null, { status: results.some((result) => result.status === "rejected") ? 503 : 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
});
