// Points and bonuses are computed in Postgres (staff_confirm_visit / staff_redeem); this page only shows them.
(() => {
  const { $, showError, busy } = AristoUI;
  const views = [...document.querySelectorAll('[data-view]')];
  const show = (name) => views.forEach((v) => { v.hidden = v.dataset.view !== name; });
  const { step } = AristoUI.mountSignin(() => route());

  const lookupForm = $('[data-form="lookup"]');
  const confirmForm = $('[data-form="confirm"]');
  const confirmBtn = $('[data-confirm]');
  const result = $('[data-result]');
  const empty = $('[data-client-empty]');
  let submitting = false;
  let current = null; // { code, data }
  let scanBooking = null;

  const normalise = (raw) => String(raw || '').replace(/^aristocut:/i, '').replace(/[^a-z0-9]/gi, '').toUpperCase();

  // ---------- Camera (BarcodeDetector: Chrome on Android, macOS and Windows) ----------

  const video = $('[data-video]');
  const scanner = $('[data-scanner]');
  const cameraBtn = $('[data-camera]');
  let stream = null;
  let scanTimer = null;
  let cameraRequest = 0;
  const canScan = !!navigator.mediaDevices?.getUserMedia;
  if (!canScan) {
    cameraBtn.hidden = true;
    $('[data-scanner-hint]').textContent = 'Browserul acesta nu citește coduri QR. Scrie codul de 6 caractere afișat sub QR.';
  }

  const stopCamera = () => {
    cameraRequest++;
    cameraBtn.disabled = false;
    clearTimeout(scanTimer);
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    scanner.classList.remove('is-live');
  };

  const startCamera = async () => {
    if (submitting || current) return;
    const err = $('#lookup-error');
    err.hidden = true;
    const request = ++cameraRequest;
    cameraBtn.disabled = true;
    try {
      const camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (request !== cameraRequest) { camera.getTracks().forEach((track) => track.stop()); return; }
      stream = camera;
      video.srcObject = stream;
      await video.play();
      let decoder = await StaffQR.chooseDecoder(window.BarcodeDetector);
      if (request !== cameraRequest) return;
      if (decoder.kind === 'typed') throw new Error('decoder unavailable');
      scanner.classList.add('is-live');
      const tick = async () => {
        if (request !== cameraRequest) return;
        if (!video.videoWidth) { scanTimer = setTimeout(tick, 250); return; }
        try {
          const hit = await decoder.read(video);
          if (request !== cameraRequest) return;
          if (hit) { stopCamera(); lookup(normalise(hit)); return; }
        } catch {
          decoder = decoder.kind === 'native' ? await StaffQR.chooseDecoder() : { kind: 'typed' };
          if (request !== cameraRequest) return;
          if (decoder.kind === 'typed') {
            stopCamera();
            showError(err, 'Camera nu poate citi codul. Scrie codul de sub QR.');
            return;
          }
        }
        if (request === cameraRequest) scanTimer = setTimeout(tick, 250);
      };
      tick();
    } catch (e) {
      if (request !== cameraRequest) return;
      stopCamera();
      showError(err, e?.name === 'NotAllowedError'
        ? 'Camera nu are permisiune. Permite accesul din setările browserului sau scrie codul.'
        : 'Camera nu a pornit. Scrie codul de sub QR.');
    }
  };
  cameraBtn.addEventListener('click', startCamera);
  window.addEventListener('pagehide', stopCamera);

  // ---------- Barbers ("Tuns de") ----------

  const BARBER_KEY = 'aristocut.barber';
  let staff = [];
  const loadStaff = async () => {
    try { staff = await Supa.rpc('staff_list'); } catch { staff = []; }
    const box = $('[data-barbers]');
    box.querySelectorAll('.barber-chip').forEach((n) => n.remove());
    let saved = '';
    try { saved = localStorage.getItem(BARBER_KEY) || ''; } catch { /* private mode */ }
    const pick = staff.find((s) => s.id === scanBooking?.barber_id) || staff.find((s) => s.id === saved) || staff.find((s) => s.me) || staff[0];
    for (const s of staff) {
      const label = document.createElement('label');
      label.className = 'barber-chip';
      label.innerHTML = '<input type="radio" name="barber"><span></span>';
      Object.assign(label.firstChild, { value: s.id, checked: s.id === pick?.id });
      label.lastChild.textContent = s.name;
      box.append(label);
    }
    box.hidden = staff.length < 2;   // one barber: nothing to choose
  };
  $('[data-barbers]').addEventListener('change', (e) => {
    try { localStorage.setItem(BARBER_KEY, e.target.value); } catch { /* private mode */ }
  });
  const barberId = () => confirmForm.querySelector('input[name="barber"]:checked')?.value || null;

  // ---------- Lookup ----------

  const choice = (name, value, title, meta, disabled = false) => {
    const label = document.createElement('label');
    label.className = 'choice';
    label.innerHTML = '<input type="radio"><b></b><small></small>';
    const input = label.firstChild;
    Object.assign(input, { name: 'pick', value, disabled });
    input.dataset.kind = name;
    label.children[1].textContent = title;
    label.children[2].textContent = meta;
    return label;
  };

  const bonusTotal = () => Number(current?.data?.bonus?.total) || 0;

  const updateConfirm = () => {
    const picked = confirmForm.querySelector('input[name="pick"]:checked');
    confirmBtn.disabled = submitting || !picked;
    if (!picked) { confirmBtn.textContent = 'Alege serviciul'; return; }
    const d = current.data;
    if (picked.dataset.kind === 'service') {
      const s = d.services.find((x) => x.code === picked.value);
      confirmBtn.textContent = `Confirmă ${s.name} · +${s.price + bonusTotal()} puncte`;
    } else {
      const r = d.rewards.find((x) => x.code === picked.value);
      confirmBtn.textContent = `Folosește ${r.name} · −${r.cost} puncte`;
    }
  };
  confirmForm.addEventListener('change', (e) => { if (e.target.name === 'pick') updateConfirm(); });

  const renderClient = (data) => {
    $('[data-client-name]').textContent = data.name;
    const visits = data.visits === 0 ? 'prima vizită' : `${data.visits} ${data.visits === 1 ? 'vizită' : 'vizite'}`;
    $('[data-client-meta]').textContent = [data.level && data.visits ? Club.LEVEL[data.level] : null, `${data.balance} puncte`, visits].filter(Boolean).join(' · ');
    $('[data-today]').hidden = !data.visited_today;
    $('[data-bday-note]').hidden = !data.birthday_month;

    const total = bonusTotal();
    const services = $('[data-services]');
    services.querySelectorAll('.choice').forEach((n) => n.remove());
    for (const s of data.services) {
      const option = choice('service', s.code, s.name, `${s.price} lei · +${s.price + total} p`, data.visited_today);
      option.firstChild.checked = !data.visited_today && s.code === data.booked_service;
      services.append(option);
    }
    const line = $('[data-bonus-line]');
    line.hidden = !total || data.visited_today;
    line.textContent = `Include bonusuri: ${Club.bonusLine(data.bonus)}.`;

    const rewards = $('[data-rewards]');
    rewards.querySelectorAll('.choice').forEach((n) => n.remove());
    for (const r of data.rewards) {
      rewards.append(choice('reward', r.code, r.name, r.available ? `−${r.cost} p` : `${r.cost} p · insuficient`, !r.available));
    }
    updateConfirm();
  };

  async function lookup(code) {
    if (submitting || current) return;
    const err = $('#lookup-error');
    err.hidden = true;
    if (code.length !== 6) { showError(err, 'Codul are 6 caractere, de exemplu K7MP2Q.'); return; }
    const btn = lookupForm.querySelector('[type="submit"]');
    if (btn.disabled) return;
    stopCamera();
    busy(btn, true);
    try {
      const data = await Supa.rpc('staff_lookup', { p_code: code });
      current = { code, data };
      renderClient(data);
      empty.hidden = true;
      result.hidden = true;
      confirmForm.hidden = false;
      lookupForm.closest('[data-scan-panel]').hidden = true;
      confirmForm.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    } catch (e) {
      showError(err, e);
    } finally {
      busy(btn, false);
    }
  }

  lookupForm.addEventListener('submit', (event) => {
    event.preventDefault();
    lookup(normalise(lookupForm.elements.code.value));
  });
  lookupForm.elements.code.addEventListener('input', (e) => { e.target.value = normalise(e.target.value).slice(0, 6); });

  // ---------- Confirm / redeem ----------

  const reset = () => {
    current = null;
    confirmForm.hidden = true;
    lookupForm.closest('[data-scan-panel]').hidden = false;
    result.hidden = true;
    empty.hidden = false;
    $('#confirm-error').hidden = true;
    lookupForm.reset();
    $('#lookup-error').hidden = true;
    scanBooking = null;
    $('[data-scan-booking]').hidden = true;
  };
  $('[data-reset]').addEventListener('click', () => { reset(); lookupForm.elements.code.focus(); });
  $('[data-next]').addEventListener('click', () => { reset(); if (canScan) startCamera(); else lookupForm.elements.code.focus(); });

  confirmForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const picked = confirmForm.querySelector('input[name="pick"]:checked');
    if (!picked || !current || submitting) return;
    submitting = true;
    const resetBtn = $('[data-reset]');
    resetBtn.disabled = true;
    const err = $('#confirm-error');
    err.hidden = true;
    busy(confirmBtn, true);
    try {
      let out;
      if (picked.dataset.kind === 'service') {
        out = await Supa.rpc('staff_confirm_visit', { p_code: current.code, p_service: picked.value, p_barber: barberId() });
        $('[data-result-eyebrow]').textContent = 'Vizită confirmată';
        $('[data-result-title]').textContent = `+${out.earned} puncte`;
        const extra = Club.bonusLine(out.bonus);
        $('[data-result-sub]').textContent = extra ? `Pentru ${current.data.name}, inclusiv ${extra}.` : `Pentru ${current.data.name}.`;
      } else {
        out = await Supa.rpc('staff_redeem', { p_code: current.code, p_reward: picked.value, p_barber: barberId() });
        $('[data-result-eyebrow]').textContent = 'Recompensă folosită';
        $('[data-result-title]').textContent = `${out.reward}`;
        $('[data-result-sub]').textContent = `Pentru ${current.data.name}. S-au scăzut ${out.spent} puncte. Nu se încasează nimic pentru acest serviciu.`;
      }
      $('[data-result-balance]').textContent = out.balance;
      if (!month || month === currentMonthKey) loadMonth(null);
      confirmForm.hidden = true;
      result.hidden = false;
      result.focus();
    } catch (e) {
      showError(err, e);
    } finally {
      submitting = false;
      resetBtn.disabled = false;
      busy(confirmBtn, false);
      updateConfirm();
    }
  });

  // ---------- My @aristocut.ro address ----------

  const loadMailbox = async () => {
    const el = $('[data-mailbox]');
    let m = null;
    try { m = await Supa.rpc('my_mailbox'); } catch { m = null; }
    if (!m?.address) { el.hidden = true; return; }
    const text = !m.enabled
      ? [`Adresa ta va fi ${m.address}. Pornește când e gata domeniul salonului.`, null]
      : m.status === 'active'
        ? [`Adresa ta: ${m.address}. Emailurile ajung în ${m.destination}.`, 'ok']
        : m.status === 'verify'
          ? [`Adresa ta ${m.address} e aproape gata: în ${m.destination} ai un email de la Cloudflare. Apasă „Verify email address” și în cel mult 10 minute începe să meargă.`, null]
          : m.status === 'error'
            ? [`Adresa ta ${m.address} nu merge încă. Spune-i lui Victor.`, 'error']
            : [`Adresa ta ${m.address} se pregătește.`, null];
    el.textContent = text[0];
    if (text[1]) el.dataset.tone = text[1]; else delete el.dataset.tone;
    el.hidden = false;
  };

  // ---------- Luna în cifre: monthly summary (staff_month_summary) ----------

  const monthBox = $('[data-month]');
  const monthName = new Intl.DateTimeFormat('ro-RO', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const num = new Intl.NumberFormat('ro-RO');
  let month = null;   // 'YYYY-MM' on screen
  let currentMonthKey = null;
  let monthReq = 0;

  const shiftMonth = (key, by) => {
    const [y, m] = key.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + by, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  const monthOnly = new Intl.DateTimeFormat('ro-RO', { month: 'long', timeZone: 'UTC' });
  const dateOf = (key) => { const [y, m] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, 1)); };
  // The month before, as context. While a month is still running, its total is compared with the whole
  // previous month only as a plain number: a percentage would always look like a drop.
  const compare = (now, before, key, isCurrent) => {
    if (!before) return '';
    const prev = monthOnly.format(dateOf(shiftMonth(key, -1)));
    if (isCurrent) return `${prev}: ${num.format(before)}`;
    const diff = Math.round(((now - before) / before) * 100);
    return diff === 0 ? `la fel ca în ${prev}` : `${diff > 0 ? '+' : '−'}${Math.abs(diff)}% față de ${prev}`;
  };

  const loadMonth = async (key) => {
    const req = ++monthReq;
    monthBox.setAttribute('aria-busy', 'true');
    const err = $('[data-month-error]');
    err.hidden = true;
    try {
      const d = await Supa.rpc('staff_month_summary', key ? { p_month: `${key}-01` } : {});
      if (req !== monthReq) return;
      month = d.month;
      if (d.current) currentMonthKey = d.month;
      $('[data-month-title]').textContent = monthName.format(dateOf(d.month));
      $('[data-month-eyebrow]').textContent = d.current ? 'Luna asta, până azi' : 'Luna în cifre';

      const v = d.visits;
      $('[data-stat="visits"]').textContent = num.format(v.total);
      $('[data-stat-note="visits"]').textContent = compare(v.total, d.prev_visits, d.month, d.current);
      $('[data-stat="members"]').textContent = num.format(d.new_members);
      $('[data-stat-note="members"]').textContent = compare(d.new_members, d.prev_new_members, d.month, d.current);
      $('[data-stat="points"]').textContent = num.format(d.redeemed.points);
      $('[data-stat-note="points"]').textContent = d.redeemed.count
        ? `${d.redeemed.count} ${d.redeemed.count === 1 ? 'recompensă' : 'recompense'}`
        : 'nicio recompensă';

      const top = d.barbers[0]?.visits;
      $('[data-month-barbers]').replaceChildren(...d.barbers.map((b) => {
        const li = document.createElement('li');
        li.classList.toggle('is-current', b.visits === top);
        const name = document.createElement('b');
        name.textContent = b.name || 'Fost coleg';
        const sub = document.createElement('span');
        sub.textContent = b.visits === b.paid ? 'toate plătite' : `${b.paid} plătite, ${b.visits - b.paid} cu recompensă`;
        const count = document.createElement('small');
        count.textContent = `${b.visits} ${b.visits === 1 ? 'vizită' : 'vizite'}`;
        li.append(name, sub, count);
        return li;
      }));
      $('[data-month-empty]').hidden = d.barbers.length > 0;

      $('[data-month-prev]').disabled = d.month <= d.first;
      $('[data-month-next]').disabled = d.current;
    } catch (e) {
      if (req !== monthReq) return;
      showError(err, e);
    } finally {
      if (req === monthReq) monthBox.setAttribute('aria-busy', 'false');
    }
  };
  $('[data-month-prev]').addEventListener('click', () => month && loadMonth(shiftMonth(month, -1)));
  $('[data-month-next]').addEventListener('click', () => month && loadMonth(shiftMonth(month, 1)));

  // ---------- Desk navigation ----------
  const desk = $('[data-view="desk"]');
  const agenda = $('[data-agenda]');
  const scanView = $('[data-desk-scan]');
  const tabs = [...desk.querySelectorAll('[data-desk-tab]')];
  const showTab = (name) => {
    const onAgenda = name === 'agenda';
    if (onAgenda) stopCamera();
    agenda.hidden = !onAgenda;
    scanView.hidden = onAgenda;
    document.body.classList.toggle('staff-agenda-active', onAgenda);
    for (const tab of tabs) {
      if (tab.dataset.deskTab === name) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (onAgenda) window.AristoAgenda.show();
  };
  for (const tab of tabs) tab.addEventListener('click', () => showTab(tab.dataset.deskTab));
  agenda.addEventListener('agenda-scan', ({ detail }) => {
    if (submitting || lookupForm.querySelector('[type="submit"]').disabled) return;
    reset();
    scanBooking = detail;
    const context = $('[data-scan-booking]');
    context.textContent = [detail.time, detail.client || 'Client', detail.service_name, detail.barber].filter(Boolean).join(' · ');
    context.hidden = false;
    const barber = [...confirmForm.querySelectorAll('[name="barber"]')].find((input) => input.value === detail.barber_id);
    if (barber) barber.checked = true;
    showTab('scan');
    if (canScan) {
      cameraBtn.focus();
      startCamera();
    } else lookupForm.elements.code.focus();
  });
  $('[data-client-tab]').addEventListener('click', () => { stopCamera(); Supa.mode.set('client'); });

  // ---------- Router ----------

  $('[data-signout]').addEventListener('click', async () => { stopCamera(); window.AristoAgenda.stop(); reset(); showTab('scan'); await Supa.signOut(); route(); });
  // Staff accounts can switch to their own client account; Contul meu remembers the choice until sign-out.
  $('[data-to-client]').addEventListener('click', () => { stopCamera(); Supa.mode.set('client'); });

  async function route() {
    const out = $('[data-signout]');
    out.hidden = true;
    $('[data-to-client]').hidden = true;
    if (!Supa.configured) { show('setup'); return; }
    show('loading');
    try { await Supa.consumeRedirect(); } catch (e) { show('signin'); showError($('#email-error'), e); return; }
    let s = null;
    try { s = await Supa.session(); } catch { s = null; }
    if (!s) { show('signin'); step('email', false); return; }
    out.hidden = false;
    try {
      const isStaff = await Supa.rpc('is_staff');
      if (isStaff === true) {
        Supa.mode.set('staff');
        $('[data-to-client]').hidden = false;
        const pushDay = new URLSearchParams(location.search).get('zi');
        const agendaDay = /^\d{4}-\d{2}-\d{2}$/.test(pushDay || '') ? pushDay : null;
        show('desk');
        showTab(agendaDay ? 'agenda' : 'scan');
        loadStaff();
        loadMailbox();
        loadMonth(null);
        window.AristoAgenda.start(agendaDay);
        window.AristoPush?.refresh();
        return;
      }
      $('[data-denied-email]').textContent = s.user?.email || '';
      show('denied');
    } catch (e) {
      if (e.status === 401) { Supa.forget(); show('signin'); step('email', false); return; }
      show('signin');
      showError($('#email-error'), e);
    }
  }

  route();
})();
