// Runs the Deno edge function under Node: provides a minimal Deno global, then calls the handler once.
let handler;
globalThis.Deno = { env: { get: (k) => process.env[k] }, serve: (h) => { handler = h; } };
await import(process.argv[2]);
const res = await handler(new Request('http://localhost/', { method: 'POST', body: '{}' }));
console.log(res.status, await res.text());
