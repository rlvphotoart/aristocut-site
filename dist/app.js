// Aristocut web app — same behaviour as the iPhone app (Atelier).
(() => {
  const FRESHA = 'https://l.fresha.com/3wyk6qhjb';
  // config.js ownBooking: booking buttons open programare.html (own bookings) instead of Fresha.
  const OWN = window.ARISTOCUT_CONFIG?.ownBooking === true;
  const BOOK = OWN ? 'programare.html' : FRESHA;
  if (OWN) for (const a of document.querySelectorAll(`a[href="${FRESHA}"]`)) a.href = BOOK;
  const TZ = 'Europe/Bucharest';
  const OPEN = 11 * 60;
  const CLOSE = 20 * 60;
  const OPEN_DAYS = new Set([2, 3, 4, 5, 6]); // 0 = duminică
  const DAY_NAMES = ['duminică', 'luni', 'marți', 'miercuri', 'joi', 'vineri', 'sâmbătă'];
  const FIXED_HOLIDAYS = ['01-01', '01-02', '01-06', '01-07', '01-24', '05-01', '06-01', '08-15', '11-30', '12-01', '12-25', '12-26'];

  // ---------- Open / closed status ----------

  // Orthodox Easter (Julian computus + 13 days, valid 1900–2099), as MM-DD.
  const orthodoxEaster = (year) => {
    const a = year % 4, b = year % 7, c = year % 19;
    const d = (19 * c + 15) % 30;
    const e = (2 * a + 4 * b - d + 34) % 7;
    const month = Math.floor((d + e + 114) / 31);
    const day = ((d + e + 114) % 31) + 1;
    return new Date(Date.UTC(year, month - 1, day + 13));
  };
  const md = (date) => `${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  const movableHolidays = (year) => {
    const easter = orthodoxEaster(year);
    const shift = (days) => md(new Date(easter.getTime() + days * 86400000));
    // Vinerea Mare, Paște (2 zile), Rusalii (2 zile)
    return [shift(-2), shift(0), shift(1), shift(49), shift(50)];
  };

  const nowParts = (date = new Date()) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ, year: 'numeric', weekday: 'short', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(date).map(({ type, value }) => [type, value]));
    return {
      year: Number(p.year),
      weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
      md: `${p.month}-${p.day}`,
      minutes: Number(p.hour) * 60 + Number(p.minute)
    };
  };

  const isHoliday = ({ year, md: day }) =>
    FIXED_HOLIDAYS.includes(day) || movableHolidays(year).includes(day) || day >= '12-24' || day <= '01-07';

  const computeStatus = () => {
    const now = nowParts();
    if (isHoliday(now)) return { state: 'holiday', html: '<b>Sărbători</b> · verifică programul în Fresha' };
    if (OPEN_DAYS.has(now.weekday) && now.minutes >= OPEN && now.minutes < CLOSE) {
      const left = CLOSE - now.minutes;
      return { state: 'open', html: left <= 60 ? `<b>Deschis</b> · încă ${left} min` : '<b>Deschis acum</b> · până la 20:00' };
    }
    let offset = 0;
    let day = now.weekday;
    if (!(OPEN_DAYS.has(day) && now.minutes < OPEN)) {
      do { offset += 1; day = (day + 1) % 7; } while (!OPEN_DAYS.has(day));
    }
    const when = offset === 0 ? 'azi' : offset === 1 ? 'mâine' : DAY_NAMES[day];
    return { state: 'closed', html: `<b>Închis</b> · deschidem ${when} la 11:00` };
  };

  const renderStatus = () => {
    const { state, html } = computeStatus();
    for (const el of document.querySelectorAll('[data-open-status]')) {
      el.innerHTML = html;
      el.dataset.state = state;
      el.hidden = false;
    }
    const today = nowParts().weekday;
    for (const row of document.querySelectorAll('.week [data-day]')) {
      const isToday = Number(row.dataset.day) === today;
      row.classList.toggle('today', isToday);
      if (isToday) row.setAttribute('aria-current', 'date'); else row.removeAttribute('aria-current');
    }
  };
  renderStatus();
  setInterval(renderStatus, 60 * 1000);

  // ---------- Booking sheet ----------

  const sheet = document.querySelector('.sheet');
  const el = (sel) => sheet.querySelector(sel);
  let opener = null;

  const openSheet = ({ eyebrow, title, chips = [], details = '', step2, step3, own }, from) => {
    if (OWN) { window.location.href = own || BOOK; return; }
    el('[data-sheet-eyebrow]').textContent = eyebrow;
    el('#sheet-title').textContent = title;
    el('[data-sheet-chips]').replaceChildren(...chips.map((text) => Object.assign(document.createElement('span'), { textContent: text })));
    el('[data-sheet-details]').textContent = details;
    el('[data-sheet-step2]').textContent = step2;
    el('[data-sheet-step3]').textContent = step3;
    el('[data-sheet-continue]').href = FRESHA;
    opener = from;
    if (typeof sheet.showModal === 'function') sheet.showModal();
    else window.location.href = FRESHA;
  };
  sheet.addEventListener('close', () => opener?.focus());
  el('[data-sheet-continue]').addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (event) => { if (event.target === sheet) sheet.close(); });

  for (const row of document.querySelectorAll('[data-service]')) {
    row.setAttribute('aria-haspopup', 'dialog');
    row.addEventListener('click', () => {
      const { service, minutes, price, details } = row.dataset;
      openSheet({
        eyebrow: 'Serviciu',
        title: service,
        chips: [`${minutes} min`, `${price} lei`],
        details,
        step2: `În Fresha, alege „${service}”.`,
        step3: 'Alege frizerul și ora, apoi confirmă acolo.',
        own: `programare.html?serviciu=${encodeURIComponent(service.toLowerCase())}`
      }, row);
    });
  }

  const openBarber = (name, from) => openSheet({
    eyebrow: 'Frizer',
    title: name,
    details: 'Linkul Fresha este comun pentru tot salonul. Iată ce alegi acolo:',
    step2: 'În Fresha, alege serviciul dorit.',
    step3: `La frizer, alege-l pe ${name}, apoi ora și confirmă.`
  }, from);

  for (const btn of document.querySelectorAll('[data-book-barber]')) {
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.addEventListener('click', () => openBarber(btn.dataset.bookBarber, btn));
  }

  // ---------- Favourite barbers (kept on this device) ----------

  const KEY = 'favoriteBarbers';
  const readFavs = () => {
    try { return (localStorage.getItem(KEY) || '').split(',').filter(Boolean); } catch { return []; }
  };
  const writeFavs = (list) => { try { localStorage.setItem(KEY, list.join(',')); } catch { /* private mode */ } };

  const favAction = document.querySelector('[data-favourite-action]');
  // Signed-in clients see "Din nou: Premium cu Daniel" here instead (summary cached by Contul meu / home-account.js).
  let summary = window.Club ? Club.cachedSummary() : null;
  const rebook = () => (window.Club && window.Supa?.hasSession?.() ? Club.rebook(summary) : null);

  const renderFavs = () => {
    const favs = readFavs();
    for (const card of document.querySelectorAll('.barber')) {
      const name = card.dataset.barber;
      const on = favs.includes(name);
      card.classList.toggle('is-fav', on);
      const heart = card.querySelector('.heart-btn');
      heart.setAttribute('aria-pressed', String(on));
      heart.setAttribute('aria-label', on ? `Scoate-l pe ${name} de la favoriți` : `Salvează-l pe ${name} ca frizer preferat`);
      card.querySelector('.barber-sub').textContent = on ? 'Frizerul tău' : 'Frizer · Aristocut';
    }
    const first = favs[0];
    const initial = favAction.querySelector('[data-favourite-initial]');
    const again = rebook();
    if (again) {
      favAction.href = BOOK;
      favAction.querySelector('[data-favourite-title]').textContent = `Din nou: ${again.title}`;
      const last = summary.last_visit.at;
      favAction.querySelector('[data-favourite-sub]').textContent = Club.isDue(summary)
        ? `E timpul pentru tuns · ultima dată ${Club.weeksAgo(last)}`
        : `Ultima dată pe ${Club.date(last)}`;
      initial.textContent = (again.barber || again.service)[0];
      favAction.dataset.barber = again.barber || '';
      favAction.dataset.rebook = 'true';
    } else if (first) {
      delete favAction.dataset.rebook;
      favAction.href = BOOK;
      favAction.querySelector('[data-favourite-title]').textContent = `Cu frizerul meu · ${first}`;
      favAction.querySelector('[data-favourite-sub]').textContent = OWN ? `Alege-l pe ${first} la programare.` : `În Fresha, alege-l pe ${first}.`;
      initial.textContent = first[0];
      favAction.dataset.barber = first;
    } else {
      favAction.href = '#echipa';
      favAction.querySelector('[data-favourite-title]').textContent = 'Cu frizerul meu';
      favAction.querySelector('[data-favourite-sub]').textContent = 'Alege-ți frizerul preferat din Echipa.';
      initial.innerHTML = '<svg class="ico heart" viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/></svg>';
      delete favAction.dataset.barber;
      delete favAction.dataset.rebook;
    }
  };

  favAction.addEventListener('click', (event) => {
    if (favAction.dataset.rebook) {
      const again = rebook();
      if (!again) return;
      event.preventDefault();
      openSheet({
        eyebrow: 'Din nou',
        title: again.title,
        details: 'Linkul Fresha este comun pentru tot salonul. Iată ce alegi acolo:',
        step2: again.steps[0],
        step3: again.steps[1],
        own: `programare.html?serviciu=${encodeURIComponent(summary?.last_visit?.service || '')}`
      }, favAction);
      return;
    }
    const name = favAction.dataset.barber;
    if (!name) return; // scrolls to Echipa
    event.preventDefault();
    openBarber(name, favAction);
  });
  document.addEventListener('aristocut:summary', (event) => { summary = event.detail; renderFavs(); });

  for (const card of document.querySelectorAll('.barber')) {
    card.querySelector('.heart-btn').addEventListener('click', () => {
      const name = card.dataset.barber;
      const favs = readFavs();
      writeFavs(favs.includes(name) ? favs.filter((n) => n !== name) : [...favs, name]);
      renderFavs();
      if (navigator.vibrate) navigator.vibrate(8);
    });
  }
  renderFavs();

  // ---------- Share address ----------

  const shareBtn = document.querySelector('[data-share]');
  shareBtn?.addEventListener('click', async () => {
    const text = 'Aristocut Barbershop · Strada Nițu Vasile nr. 67, București, Sector 4';
    const url = 'https://www.google.com/maps/search/?api=1&query=Strada+Ni%C8%9Bu+Vasile+67%2C+Bucure%C8%99ti';
    const label = shareBtn.querySelector('[data-share-label]');
    try {
      if (navigator.share) { await navigator.share({ title: 'Aristocut Barbershop', text, url }); return; }
      await navigator.clipboard.writeText(`${text}\n${url}`);
      label.textContent = 'Adresă copiată';
      setTimeout(() => { label.textContent = 'Distribuie'; }, 2200);
    } catch { /* user cancelled */ }
  });

  // ---------- Install as an app (free, no App Store) ----------

  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone) document.querySelector('[data-installed]').hidden = false;

  let deferredPrompt = null;
  const installBtn = document.querySelector('[data-install]');
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    installBtn.hidden = false;
  });
  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    installBtn.hidden = true;
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  // ---------- Tab bar highlight ----------

  const tabs = new Map([...document.querySelectorAll('.tabbar [data-tab]')].map((a) => [a.dataset.tab, a]));
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const id = entry.target.id === 'idei' ? 'servicii' : entry.target.id === 'aplicatie' ? 'locatie' : entry.target.id;
        tabs.forEach((a, key) => {
          const on = key === id;
          a.classList.toggle('is-active', on);
          if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
        });
      }
    }, { rootMargin: '-45% 0px -50% 0px' });
    for (const id of ['acasa', 'servicii', 'idei', 'echipa', 'locatie', 'aplicatie']) {
      const section = document.getElementById(id);
      if (section) io.observe(section);
    }
  }
})();
