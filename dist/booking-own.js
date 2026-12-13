// programare.html: the client picks a service, a day, a barber (or "Oricine") and a free time, then confirms.
// Free times come from available_slots() and need no account; confirming needs one (email code or Google).
// Every rule (hours, overlap, 2-hour cutoff, limits) is checked again in Postgres: this page only shows them.
(() => {
  const { $, message, showError, busy } = AristoUI;
  const TZ = 'Europe/Bucharest';
  const PENDING = 'aristocut.pendingBooking';
  const views = [...document.querySelectorAll('[data-view]')];
  const show = (name) => views.forEach((v) => { v.hidden = v.dataset.view !== name; });
  const { step } = AristoUI.mountSignin(() => afterSignIn());

  const state = {
    settings: null, services: [], service: null, day: null, barber: '', slot: null,
    data: null, moving: null, req: 0
  };

  // ---------- Dates in Bucharest time ----------

  const dayKey = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);        // YYYY-MM-DD
  const keyDate = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  const addDays = (key, n) => { const d = keyDate(key); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const isoDay = (key) => keyDate(key).getUTCDay() || 7;                                     // 1 = Monday
  const fmt = (opts, date) => new Intl.DateTimeFormat('ro-RO', { timeZone: TZ, ...opts }).format(date);
  const fmtKey = (opts, key) => new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', ...opts }).format(keyDate(key));
  const longWhen = (iso) => `${fmt({ weekday: 'long', day: 'numeric', month: 'long' }, new Date(iso))}, la ${fmt({ hour: '2-digit', minute: '2-digit' }, new Date(iso))}`;
  const barberLabel = (name) => (name ? `cu ${name}` : 'cu primul frizer liber');
  const cutoffText = () => {
    const m = state.settings?.cancel_min ?? 120;
    return m % 60 === 0 ? `${m / 60} ${m === 60 ? 'oră' : 'ore'}` : `${m} de minute`;
  };

  // ---------- Pending choice (kept across sign-in and the Google redirect) ----------

  const savePending = () => {
    try {
      sessionStorage.setItem(PENDING, JSON.stringify({
        service: state.service?.code, at: state.slot?.at, barber: state.barber, moving: state.moving?.id || null, t: Date.now()
      }));
    } catch { /* private mode */ }
  };
  const takePending = () => {
    try {
      const p = JSON.parse(sessionStorage.getItem(PENDING));
      sessionStorage.removeItem(PENDING);
      return p && Date.now() - (p.t || 0) < 15 * 60 * 1000 ? p : null;   // an abandoned sign-in never books later
    } catch { return null; }
  };

  // ---------- Services and days ----------

  const renderServices = () => {
    const box = $('[data-services]');
    box.querySelectorAll('.choice').forEach((n) => n.remove());
    for (const s of state.services) {
      const label = document.createElement('label');
      label.className = 'choice';
      label.innerHTML = '<input type="radio" name="service"><b></b><small></small>';
      Object.assign(label.firstChild, { value: s.code, checked: s.code === state.service?.code, disabled: !!state.moving });
      label.children[1].textContent = s.name;
      label.children[2].textContent = `${s.price_lei} lei · ${s.minutes} min`;
      box.append(label);
    }
  };
  $('[data-services]').addEventListener('change', (e) => {
    state.service = state.services.find((s) => s.code === e.target.value) || null;
    clearPick();
    loadSlots();
  });

  const renderDays = () => {
    const box = $('[data-days]');
    const today = dayKey(new Date());
    const open = state.settings.open_days || [];
    box.replaceChildren(...Array.from({ length: state.settings.horizon_days + 1 }, (_, i) => {
      const key = addDays(today, i);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'day';
      btn.dataset.day = key;
      const closed = !open.includes(isoDay(key));
      btn.disabled = closed;
      btn.setAttribute('aria-pressed', String(key === state.day));
      btn.setAttribute('aria-label', `${fmtKey({ weekday: 'long', day: 'numeric', month: 'long' }, key)}${closed ? ', închis' : ''}`);
      btn.innerHTML = '<small></small><b></b><small></small>';
      btn.children[0].textContent = i === 0 ? 'Azi' : i === 1 ? 'Mâine' : fmtKey({ weekday: 'short' }, key);
      btn.children[1].textContent = fmtKey({ day: 'numeric' }, key);
      btn.children[2].textContent = closed ? 'închis' : fmtKey({ month: 'short' }, key);
      return btn;
    }));
  };
  $('[data-days]').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-day]');
    if (!btn || btn.disabled) return;
    state.day = btn.dataset.day;
    for (const b of $('[data-days]').children) b.setAttribute('aria-pressed', String(b === btn));
    clearPick();
    loadSlots();
  });
  const firstOpenDay = () => [...$('[data-days]').children].find((b) => !b.disabled)?.dataset.day || null;

  // ---------- Barbers and free times ----------

  const renderBarbers = () => {
    const box = $('[data-barbers]');
    const list = [{ id: '', name: 'Oricine' }, ...(state.data?.barbers || [])];
    box.replaceChildren(...list.map((b) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.dataset.barber = b.id;
      btn.setAttribute('aria-pressed', String(b.id === state.barber));
      btn.textContent = b.name;
      return btn;
    }));
    box.hidden = list.length < 3;   // one barber: nothing to choose
  };
  $('[data-barbers]').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-barber]');
    if (!btn) return;
    state.barber = btn.dataset.barber;
    for (const b of $('[data-barbers]').children) b.setAttribute('aria-pressed', String(b === btn));
    clearPick();
    renderSlots();
  });

  const renderSlots = () => {
    const slots = (state.data?.slots || []).filter((s) => !state.barber || s.barbers.includes(state.barber));
    const box = $('[data-slots]');
    box.replaceChildren(...slots.map((s) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slot';
      btn.dataset.at = s.at;
      btn.textContent = s.time;
      btn.setAttribute('aria-pressed', String(state.slot?.at === s.at));
      return btn;
    }));
    const empty = $('[data-slots-empty]');
    empty.hidden = slots.length > 0;
    empty.textContent = !state.data?.open ? 'Salonul e închis în ziua aceasta.'
      : state.barber ? 'Frizerul ales nu mai are ore libere în ziua aceasta. Încearcă „Oricine” sau altă zi.'
        : 'Nu mai sunt ore libere în ziua aceasta. Alege altă zi.';
  };
  $('[data-slots]').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-at]');
    if (!btn) return;
    state.slot = state.data.slots.find((s) => s.at === btn.dataset.at) || null;
    for (const b of $('[data-slots]').children) b.setAttribute('aria-pressed', String(b === btn));
    renderPick();
  });

  const loadSlots = async () => {
    if (!state.service || !state.day) return;
    const req = ++state.req;
    const err = $('[data-slots-error]');
    err.hidden = true;
    $('[data-slots-title]').textContent = `3. Frizerul și ora · ${fmtKey({ weekday: 'long', day: 'numeric', month: 'long' }, state.day)}`;
    $('[data-slots-sub]').textContent = `${state.service.name}, ${state.service.minutes} de minute.`;
    state.data = null;
    $('[data-slots]').replaceChildren();
    $('[data-slots-empty]').hidden = true;
    $('[data-slots]').setAttribute('aria-busy', 'true');
    try {
      const data = await Supa.rpcPublic('available_slots', { p_date: state.day, p_service: state.service.code });
      if (req !== state.req) return;
      state.data = data;
      if (state.barber && !data.barbers.some((b) => b.id === state.barber)) state.barber = '';
      renderBarbers();
      renderSlots();
    } catch (e) {
      if (req === state.req) showError(err, e);
    } finally {
      if (req === state.req) $('[data-slots]').removeAttribute('aria-busy');
    }
  };

  // ---------- Confirm ----------

  const pickBarberName = () => {
    if (state.barber) return state.data?.barbers.find((b) => b.id === state.barber)?.name || '';
    const free = state.slot?.barbers || [];
    return free.length === 1 ? state.data?.barbers.find((b) => b.id === free[0])?.name || '' : '';
  };
  const pickText = () => `${state.service.name} · ${longWhen(state.slot.at)}`;

  const renderPick = () => {
    const form = $('[data-form="book"]');
    form.hidden = !state.slot;
    if (!state.slot) return;
    $('[data-pick-title]').textContent = pickText();
    $('[data-pick-sub]').textContent = `${barberLabel(pickBarberName())} · ${state.service.price_lei} lei, plătești la salon.`;
    $('[data-book-btn]').textContent = state.moving ? 'Mută programarea aici' : 'Confirmă programarea';
    $('[data-book-error]').hidden = true;
  };
  const clearPick = () => { state.slot = null; renderPick(); };

  $('[data-form="book"]').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!state.slot) return;
    if (!Supa.hasSession()) {
      savePending();
      $('[data-signin-pick]').textContent = `${pickText()}, ${barberLabel(pickBarberName())}.`;
      show('signin');
      step('email');
      return;
    }
    submit();
  });
  $('[data-signin-back]').addEventListener('click', () => { takePending(); show('book'); });

  const submit = async () => {
    const btn = $('[data-book-btn]');
    const err = $('[data-book-error]');
    busy(btn, true);
    err.hidden = true;
    try {
      const a = state.moving
        ? await Supa.rpc('move_my_appointment', { p_id: state.moving.id, p_start: state.slot.at, p_barber: state.barber || null })
        : await Supa.rpc('book_appointment', { p_service: state.service.code, p_start: state.slot.at, p_barber: state.barber || null });
      showDone(a);
    } catch (e) {
      show('book');
      if (e.message === 'no_consent') {
        err.dataset.tone = 'error';
        err.innerHTML = 'Mai întâi activează contul în <a class="link" href="cont.html">Contul meu</a> (durează un minut), apoi revino aici.';
        err.hidden = false;
      } else if (e.message === 'not_signed_in' || e.status === 401) {
        Supa.forget();
        savePending();
        show('signin');
        step('email');
      } else {
        showError(err, e);
        if (e.message === 'slot_taken') { clearPick(); loadSlots(); }
      }
    } finally {
      busy(btn, false);
    }
  };

  // ---------- Done and calendar ----------

  let lastBooked = null;
  const showDone = (a) => {
    lastBooked = a;
    state.moving = null;
    $('[data-done-when]').textContent = `${longWhen(a.at)}.`;
    $('[data-done-sub]').textContent = `${a.service_name}, ${barberLabel(a.barber === 'Frizer' ? '' : a.barber)}.`;
    show('done');
    $('[data-view="done"]').focus();
    window.AristoPush?.refresh();
  };
  const icsStamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  $('[data-done-ics]').addEventListener('click', () => {
    if (!lastBooked) return;
    const a = lastBooked;
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Aristocut//Programare//RO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VEVENT', `UID:programare-${a.id}@aristocut`, `DTSTAMP:${icsStamp(new Date().toISOString())}`,
      `DTSTART:${icsStamp(a.at)}`, `DTEND:${icsStamp(a.ends)}`,
      `SUMMARY:${a.service_name} la Aristocut${a.barber && a.barber !== 'Frizer' ? ` (${a.barber})` : ''}`,
      'LOCATION:Aristocut Barbershop\\, Strada Nițu Vasile nr. 67\\, București',
      'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', 'DESCRIPTION:Programare la Aristocut', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'
    ].join('\r\n');
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: 'programare-aristocut.ics' });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // ---------- My appointments: move and cancel ----------

  const pushTarget = new URLSearchParams(location.search).get('id');
  const focusPushBooking = () => {
    if (!pushTarget) return;
    const target = document.querySelector('.push-highlight') || $('[data-mine]:not([hidden]) h2');
    target?.scrollIntoView?.({ block: 'center' });
    if (target) { target.tabIndex = -1; target.focus({ preventScroll: true }); }
  };

  const renderMine = (mine) => {
    const panel = $('[data-mine]');
    const up = mine?.upcoming || [];
    panel.hidden = up.length === 0;
    $('[data-mine-list]').replaceChildren(...up.map((a) => {
      const li = document.createElement('li');
      li.className = 'appt';
      if (String(a.id) === pushTarget) li.classList.add('push-highlight');
      const text = document.createElement('div');
      const title = document.createElement('b');
      title.textContent = longWhen(a.at);
      const sub = document.createElement('span');
      sub.textContent = `${a.service_name}, ${barberLabel(a.barber === 'Frizer' ? '' : a.barber)}`;
      text.append(title, sub);
      li.append(text);
      if (a.can_change) {
        const actions = document.createElement('div');
        actions.className = 'row-actions';
        const moveBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'btn outline', textContent: 'Mută' });
        moveBtn.addEventListener('click', () => startMove(a));
        const cancelBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'btn text', textContent: 'Anulează' });
        cancelBtn.addEventListener('click', () => askCancel(a));
        actions.append(moveBtn, cancelBtn);
        li.append(actions);
      } else {
        const note = Object.assign(document.createElement('small'), { textContent: `Mai puțin de ${cutoffText()} până la programare: pentru schimbări, sună la salon.` });
        li.append(note);
      }
      return li;
    }));
    $('[data-mine-hint]').textContent = up.length >= (mine?.max_active || 2)
      ? `Poți avea cel mult ${mine.max_active} programări viitoare. Ca să faci alta, anulează sau mută una dintre ele.`
      : '';
  };
  const loadMine = async () => {
    if (!Supa.hasSession()) { renderMine(null); return null; }
    try { const mine = await Supa.rpc('my_appointments'); renderMine(mine); return mine; } catch { renderMine(null); return null; }
  };

  const startMove = (a, keepBarber = true) => {
    state.moving = a;
    state.service = state.services.find((s) => s.code === a.service) || state.service;
    state.barber = keepBarber ? a.barber_id : '';
    const note = $('[data-moving]');
    note.textContent = `Muți programarea de ${longWhen(a.at)}. Alege noua zi și oră.`;
    note.hidden = false;
    renderServices();
    clearPick();
    loadSlots();
    $('[data-days]').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const sheet = $('[data-cancel-sheet]');
  let toCancel = null;
  const askCancel = (a) => {
    toCancel = a;
    $('[data-cancel-details]').textContent = `${a.service_name}, ${longWhen(a.at)}. Ora devine liberă pentru alți clienți.`;
    $('[data-cancel-error]').hidden = true;
    sheet.showModal();
  };
  $('[data-cancel-confirm]').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    busy(btn, true);
    try {
      await Supa.rpc('cancel_my_appointment', { p_id: toCancel.id });
      sheet.close();
      if (state.moving?.id === toCancel.id) { state.moving = null; $('[data-moving]').hidden = true; renderServices(); }
      await loadMine();
      loadSlots();
    } catch (err) {
      showError($('[data-cancel-error]'), err);
    } finally {
      busy(btn, false);
    }
  });

  // ---------- Start ----------

  async function afterSignIn() {
    const p = takePending();
    await loadMine();
    show('book');
    focusPushBooking();
    if (p?.service && p?.at) {
      state.service = state.services.find((s) => s.code === p.service) || state.service;
      state.barber = p.barber || '';
      state.day = dayKey(new Date(p.at));
      if (p.moving) state.moving = { id: p.moving };
      renderServices();
      renderDays();
      await loadSlots();
      state.slot = state.data?.slots.find((s) => s.at === p.at) || null;
      renderSlots();
      renderPick();
      if (state.slot) submit();
      else showError($('[data-slots-error]'), 'Ora aleasă nu mai e liberă. Alege alta.');
    }
  }

  async function init() {
    if (!Supa.configured) { show('setup'); return; }
    show('loading');
    try {
      const [settings, services] = await Promise.all([
        Supa.selectPublic('booking_settings', 'select=open_days,opens,closes,horizon_days,cancel_min,max_active&limit=1'),
        Supa.selectPublic('services', 'select=code,name,price_lei,minutes&active=is.true&order=sort')
      ]);
      state.settings = settings[0];
      state.services = services;
      for (const n of document.querySelectorAll('[data-cancel-rule]')) n.textContent = cutoffText();
    } catch {
      show('setup');
      return;
    }
    if (!state.settings || !state.services.length) { show('setup'); return; }
    const wanted = new URLSearchParams(location.search).get('serviciu');
    state.service = state.services.find((s) => s.code === wanted) || state.services[0];
    renderServices();
    renderDays();
    state.day = firstOpenDay();
    renderDays();

    let signedIn = false;
    try { signedIn = !!(await Supa.consumeRedirect()) || !!(await Supa.session()); } catch { signedIn = false; }
    if (pushTarget && !signedIn) {
      show('signin');
      step('email', false);
      return;
    }
    if (signedIn && sessionStorage.getItem(PENDING)) { await afterSignIn(); return; }
    await loadMine();
    show('book');
    focusPushBooking();
    loadSlots();
  }

  init();
})();
