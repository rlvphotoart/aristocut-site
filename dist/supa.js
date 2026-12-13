// Minimal Supabase client (Auth + RPC + table reads) on plain fetch — no SDK, no CDN, no build step.
// Covers exactly what Contul meu, /staff and the home page need: email code, Google, refresh, sign-out,
// RPC (signed-in or public), select.
window.Supa = (() => {
  const cfg = window.ARISTOCUT_CONFIG || {};
  const URL_OK = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(cfg.supabaseUrl || '');
  const KEY_OK = !!cfg.supabaseAnonKey && !/^YOUR-/.test(cfg.supabaseAnonKey);
  const configured = URL_OK && KEY_OK;
  const base = cfg.supabaseUrl;
  const STORE = 'aristocut.session';
  const SUMMARY = 'aristocut.summary';   // last Contul meu summary, cached for the home page
  const PUSH_RETURN = 'aristocut.push.return';
  const MODE = 'aristocut.mode';         // staff accounts: 'client' or 'staff', chosen once per sign-in

  class SupaError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  const read = () => { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } };
  const write = (s) => {
    try {
      if (s) localStorage.setItem(STORE, JSON.stringify(s));
      else { localStorage.removeItem(STORE); localStorage.removeItem(SUMMARY); localStorage.removeItem(MODE); }
    } catch { /* private mode */ }
  };

  const request = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
    if (!configured) throw new SupaError('not_configured', 0);
    const h = { apikey: cfg.supabaseAnonKey, ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new SupaError('offline', 0);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const msg = (data && (data.message || data.msg || data.error_code || data.error_description || data.error)) || `http_${res.status}`;
      throw new SupaError(String(msg), res.status);
    }
    return data;
  };

  const store = (d) => {
    const session = {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: d.expires_at || Math.floor(Date.now() / 1000) + Number(d.expires_in || 3600),
      user: d.user || null
    };
    write(session);
    return session;
  };

  let refreshing = null;
  const session = async () => {
    const s = read();
    if (!s) return null;
    if (s.expires_at - 60 > Date.now() / 1000) return s;
    refreshing ||= request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: s.refresh_token } })
      .then(store)
      .catch((err) => { if (err.status >= 400 && err.status < 500) write(null); throw err; })
      .finally(() => { refreshing = null; });
    return refreshing;
  };

  // Google returns to this page with #access_token=… (implicit flow). Store it and clean the URL.
  try {
    if (location.hash.includes('access_token=')) {
      const pending = JSON.parse(sessionStorage.getItem(PUSH_RETURN));
      sessionStorage.removeItem(PUSH_RETURN);
      if (pending?.path === location.pathname && Date.now() - pending.savedAt < 15 * 60 * 1000) {
        history.replaceState(null, '', location.pathname + pending.search + location.hash);
      }
    }
  } catch { /* private mode */ }

  const consumeRedirect = async () => {
    if (!location.hash.includes('access_token=') && !location.hash.includes('error=')) return null;
    const p = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, '', location.pathname + location.search);
    if (p.get('error')) throw new SupaError(p.get('error_description') || p.get('error'), 400);
    const s = store({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: p.get('expires_in'), expires_at: Number(p.get('expires_at')) || undefined });
    s.user = await request('/auth/v1/user', { token: s.access_token });
    write(s);
    return s;
  };

  const authed = async (fn) => {
    const s = await session();
    if (!s) throw new SupaError('not_signed_in', 401);
    return fn(s.access_token);
  };

  return {
    configured,
    SupaError,
    session,
    consumeRedirect,
    sendCode: (email) => request('/auth/v1/otp', { method: 'POST', body: { email, create_user: true } }),
    verifyCode: async (email, token) => store(await request('/auth/v1/verify', { method: 'POST', body: { type: 'email', email, token } })),
    signInWithGoogle: (returnTo = location.origin + location.pathname) => {
      const target = new URLSearchParams(location.search);
      if (target.has('zi') && target.has('ora')) {
        try {
          sessionStorage.setItem(PUSH_RETURN, JSON.stringify({
            path: location.pathname, search: location.search, savedAt: Date.now()
          }));
        } catch { /* private mode */ }
      }
      location.href = `${base}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(returnTo)}`;
    },
    signOut: async () => {
      try {
        const registration = await navigator.serviceWorker?.getRegistration();
        const subscription = await registration?.pushManager?.getSubscription();
        if (subscription) {
          const query = new URLSearchParams({ endpoint: 'eq.' + subscription.endpoint });
          await Promise.allSettled([
            subscription.unsubscribe(),
            authed((token) => request(`/rest/v1/push_subscriptions?${query}`, { method: 'DELETE', token }))
          ]);
        }
      } catch { /* push may be unavailable; still clear the session */ }
      const s = read();
      write(null);
      if (s) await request('/auth/v1/logout', { method: 'POST', token: s.access_token }).catch(() => {});
    },
    forget: () => write(null),
    hasSession: () => !!read(),
    // How a staff account chose to use the app after this sign-in. Tied to the user id, so a different
    // account on the same phone is asked again; cleared on sign-out, so every new sign-in asks again.
    mode: {
      get: () => {
        try {
          const m = JSON.parse(localStorage.getItem(MODE));
          return m && m.uid === read()?.user?.id ? m.mode : null;
        } catch { return null; }
      },
      set: (mode) => {
        try { localStorage.setItem(MODE, JSON.stringify({ uid: read()?.user?.id, mode })); } catch { /* private mode */ }
      }
    },
    rpc: (name, args = {}) => authed((t) => request(`/rest/v1/rpc/${name}`, { method: 'POST', body: args, token: t })),
    rpcPublic: (name, args = {}) => request(`/rest/v1/rpc/${name}`, { method: 'POST', body: args }),
    selectPublic: (table, query) => request(`/rest/v1/${table}?${query}`),
    select: (table, query) => authed((t) => request(`/rest/v1/${table}?${query}`, { token: t })),
    pushKey: () => request('/functions/v1/push-send'),
    insert: (table, body, ignore = false) => authed((t) => request(`/rest/v1/${table}`, {
      method: 'POST', body, token: t,
      headers: { Prefer: ignore ? 'resolution=ignore-duplicates,return=minimal' : 'return=representation' }
    })),
    remove: (table, query) => authed((t) => request(`/rest/v1/${table}?${query}`, { method: 'DELETE', token: t })),
    update: (table, query, patch) => authed((t) => request(`/rest/v1/${table}?${query}`, { method: 'PATCH', body: patch, token: t, headers: { Prefer: 'return=minimal' } }))
  };
})();
