// Home page extras that need Supabase:
//  1. refreshes the signed-in client's summary, so "Din nou: Premium cu Daniel" is current (app.js renders it);
//  2. loads the "Din salon" gallery (photos a barber picked and the client allowed) when it scrolls near.
(() => {
  if (!window.Supa?.configured) return;

  if (Supa.hasSession()) {
    Supa.rpc('my_summary')
      .then((s) => {
        Club.saveSummary(s);
        document.dispatchEvent(new CustomEvent('aristocut:summary', { detail: s }));
      })
      .catch((err) => { if (err.status === 401) Supa.forget(); });
  }

  const section = document.getElementById('din-salon');
  const grid = section?.querySelector('[data-gallery]');
  if (!grid) return;

  let loaded = false;
  const load = async () => {
    if (loaded) return;
    loaded = true;
    try {
      const photos = await Supa.rpcPublic('gallery');
      if (!Array.isArray(photos) || photos.length < 3) return;   // a thin gallery looks worse than none
      grid.replaceChildren(...photos.map((p) => {
        const fig = document.createElement('figure');
        fig.setAttribute('role', 'listitem');
        fig.append(Object.assign(document.createElement('img'), {
          src: `data:image/jpeg;base64,${p.jpeg}`, width: 640, height: 800, loading: 'lazy', decoding: 'async',
          alt: 'Tunsoare făcută la Aristocut'
        }));
        return fig;
      }));
      section.hidden = false;
    } catch { /* offline or not migrated yet: keep the section hidden */ }
  };

  const anchor = document.getElementById('idei') || section;
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); load(); }
    }, { rootMargin: '400px 0px' });
    io.observe(anchor);
  } else {
    load();
  }
})();
