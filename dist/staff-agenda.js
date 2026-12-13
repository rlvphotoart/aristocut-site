// Recepție day view. Booking rules and authorisation are enforced by the existing RPCs.
window.AristoAgenda = (() => {
  const { $, showError, busy } = AristoUI;
  const TZ = 'Europe/Bucharest';
  const box = $('[data-agenda]');
  if (!box) return { start: () => {} };

  let day = null;
  let data = null;
  let services = [];
  let req = 0;

  // ---------- Dates ----------

  const dateParts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dateKey = (date) => {
    const parts = Object.fromEntries(dateParts.formatToParts(date).map(({ type, value }) => [type, value]));
    return [parts.year, parts.month, parts.day].join('-');
  };
  const todayKey = () => dateKey(new Date());
  const keyDate = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  const addDays = (key, n) => { const d = keyDate(key); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dayTitle = (key) => new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short' }).format(keyDate(key));
  const timeOf = (iso) => new Intl.DateTimeFormat('ro-RO', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  // "2026-12-15" + "11:30" → "2026-12-15T11:30:00+02:00" (Bucharest offset on that day, summer time included)
  const offsetAt = (date) => (new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' })
    .formatToParts(date).find((p) => p.type === 'timeZoneName')?.value || 'GMT+02:00').replace('GMT', '') || '+00:00';
  // The offset is read at the instant itself (guessed from noon, then re-checked), so the nights when
  // summer time starts or ends still give the right hour.
  const atLocal = (key, hhmm) => {
    const guess = `${key}T${hhmm}:00${offsetAt(new Date(`${key}T12:00:00Z`))}`;
    return `${key}T${hhmm}:00${offsetAt(new Date(guess))}`;
  };

  const { minutes, time, bounds, position, lastSlot, slotAt, layout, actions, runAction, formRequest } = AristoTimeline;
  const scroll = $('[data-agenda-scroll]');
  const grid = $('[data-agenda-grid]');
  const chips = $('[data-agenda-chips]');
  const dialog = $('[data-agenda-sheet]');
  const title = $('#agenda-sheet-title');
  const details = $('[data-booking-details]');
  const segment = $('[data-add-segment]');
  const forms = [...dialog.querySelectorAll('form')];
  const addButton = $('[data-agenda-add]');
  const toast = $('[data-agenda-toast]');
  const undoButton = $('[data-agenda-undo]');
  let barber = null;
  let loadedDay = null;
  let loadedAt = null;
  let pending = false;
  let failed = false;
  let saving = false;
  let scrollOnShow = false;
  let trigger = null;
  let selected = null;
  let sheetDay = null;
  let undo = null;
  let toastTimer;
  const TOAST_MS = 10000;
  const STATUS = { booked: 'Programat', done: 'A venit', no_show: 'Nu a venit', cancelled: 'Anulat', block: 'Blocat' };
  const LABEL = {
    scan: 'Confirmă vizita · scanează QR', move: 'Mută', cancelled: 'Anulează',
    no_show: 'Nu a venit', booked: 'Înapoi la programat', unblock: 'Deblochează'
  };

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  const button = (text, cls) => Object.assign(el('button', cls, text), { type: 'button' });
  const schedule = (key = day) => bounds(key, data?.settings ?? undefined);
  const localMinute = (iso) => dateKey(new Date(iso)) < day ? 0
    : dateKey(new Date(iso)) > day ? 1440 : minutes(timeOf(iso));
  const canEdit = () => navigator.onLine && !pending && !failed && loadedDay === day && !!barber;
  const currentEntries = () => loadedDay !== day ? [] : [
    ...data.appointments.filter((a) => a.barber_id === barber).map((a) => ({
      ...a, start: localMinute(a.at), end: localMinute(a.ends)
    })),
    ...data.blocks.filter((b) => b.barber_id === barber).map((b) => ({
      ...b, status: 'block', start: localMinute(b.from), end: localMinute(b.to)
    }))
  ];

  const updateNow = () => {
    grid.querySelector('.agenda-now')?.remove();
    if (day !== todayKey()) return;
    const { open, close } = schedule();
    const label = timeOf(new Date());
    const now = minutes(label);
    if (now < open || now >= close) return;
    const line = el('div', 'agenda-now', label);
    line.style.top = position(now, open) + 'px';
    grid.append(line);
  };
  const placeScroll = () => {
    if (box.hidden || !scrollOnShow) return;
    const { open, close } = schedule();
    const now = minutes(timeOf(new Date()));
    scroll.scrollTop = day === todayKey() ? Math.max(0, position(Math.min(now, close) - 60, open)) : 0;
    scrollOnShow = false;
  };
  let pushEntry = null;
  const renderCard = (card, open) => {
    const name = card.status === 'block' ? 'Timp blocat' : card.client || 'Client';
    const range = `${time(card.start)}–${time(card.end)}`;
    const height = position(card.displayEnd, card.displayStart);
    const node = button('', `agenda-card is-${card.status}`);
    node.setAttribute('aria-label', [range, name, card.service_name, STATUS[card.status]].filter(Boolean).join(', '));
    node.dataset.entry = `${card.status === 'block' ? 'block' : 'booking'}-${card.id}`;
    if (node.dataset.entry === pushEntry) node.classList.add('push-highlight');
    node.style.top = position(card.displayStart, open) + 'px';
    node.style.height = height + 'px';
    node.style.left = (100 * card.lane / card.lanes) + '%';
    node.style.width = (100 / card.lanes) + '%';
    const head = el('span', 'agenda-card-head');
    head.append(el('b', null, name), el('small', null, card.status === 'booked' ? time(card.start) : STATUS[card.status]));
    node.append(head);
    if (height >= 52) node.append(el('span', 'agenda-card-meta', [range, card.service_name || card.note].filter(Boolean).join(' · ')));
    node.addEventListener('click', () => openDetails(card, node));
    return node;
  };

  const render = () => {
    const { open, close, closed, step } = schedule();
    const relative = Math.round((keyDate(day) - keyDate(todayKey())) / 86400000);
    $('[data-agenda-title]').textContent = dayTitle(day);
    $('[data-agenda-relative]').textContent = ({ '-1': 'Ieri', 0: 'Azi', 1: 'Mâine' })[relative] || (relative > 1 ? `În ${relative} zile` : '');
    $('[data-agenda-today]').disabled = relative === 0;
    $('[data-agenda-refresh]').disabled = pending;
    $('[data-agenda-retry]').disabled = pending;
    $('[data-agenda-closed]').hidden = !closed;
    scroll.setAttribute('aria-busy', String(pending));
    const offline = !navigator.onLine;
    const alert = $('[data-agenda-alert]');
    alert.hidden = !offline && !failed;
    alert.dataset.tone = offline ? '' : 'error';
    $('[data-agenda-error]').textContent = offline
      ? 'Ești offline' + (loadedAt && loadedDay === day ? ` · agenda de la ${timeOf(loadedAt)}` : '')
      : 'Nu am putut încărca agenda. Încearcă din nou.';

    const activeChip = document.activeElement?.name === 'agenda-barber';
    const chipOffset = chips.scrollLeft;
    chips.querySelectorAll('label').forEach((label) => label.remove());
    const barbers = [...(data?.barbers || [])].sort((a, b) => Number(b.me) - Number(a.me));
    for (const b of barbers) {
      const label = el('label', 'agenda-chip');
      const input = Object.assign(el('input'), { type: 'radio', name: 'agenda-barber', value: b.id, checked: b.id === barber });
      label.append(input, el('span', null, b.me ? `Eu · ${b.name}` : b.name));
      chips.append(label);
      if (activeChip && input.checked) input.focus({ preventScroll: true });
    }
    chips.scrollLeft = chipOffset;
    chips.hidden = !barbers.length;
    addButton.disabled = !canEdit();

    const focusEntry = document.activeElement?.dataset.entry;
    grid.style.height = position(close, open) + 'px';
    grid.replaceChildren();
    for (let mark = open; mark <= close; mark += 30) {
      const full = (mark - open) % 60 === 0;
      const line = el('div', full ? 'agenda-hour' : 'agenda-half', full ? time(mark) : '');
      line.style.top = position(mark, open) + 'px';
      grid.append(line);
    }
    const lane = el('div', 'agenda-lane');
    grid.append(lane);
    lane.addEventListener('click', (event) => {
      if (event.target !== lane || !canEdit()) return;
      const at = slotAt(event.clientY - lane.getBoundingClientRect().top, open, close, step);
      const slotFlash = el('div', 'agenda-ghost');
      slotFlash.style.top = position(at, open) + 'px';
      lane.append(slotFlash);
      setTimeout(() => slotFlash.remove(), 150);
      openAdd(at, addButton);
    });
    const cards = layout(currentEntries(), open, close);
    for (const card of cards) {
      const node = renderCard(card, open);
      lane.append(node);
      if (focusEntry === node.dataset.entry) node.focus({ preventScroll: true });
    }
    if (focusEntry && !grid.contains(document.activeElement)) {
      const fallback = addButton.disabled ? $('[data-agenda-next]') : addButton;
      fallback.focus({ preventScroll: true });
    }
    if (pending && !cards.length) {
      const loader = el('div', 'skeleton agenda-state');
      loader.setAttribute('role', 'status');
      loader.append(el('span', 'visually-hidden', 'Se încarcă agenda…'), el('div'), el('div'));
      lane.append(loader);
    } else if (!cards.length && !failed && !offline) {
      const empty = el('div', 'agenda-state');
      const hasBarber = !!barber;
      empty.append(el('strong', null, hasBarber ? 'Nicio programare' : 'Niciun frizer disponibil'));
      if (hasBarber) empty.append(el('p', null, 'Atinge o oră liberă ca să adaugi una.'));
      lane.append(empty);
    }
    updateNow();
    placeScroll();
  };

  const load = async (key = day) => {
    if (!key) return;
    if (day !== key || !loadedDay) scrollOnShow = true;
    day = key;
    const mine = ++req;
    pending = navigator.onLine;
    failed = false;
    render();
    if (!pending) return;
    try {
      const [next, catalog] = await Promise.all([
        Supa.rpc('staff_agenda', { p_date: key }),
        services.length ? services : Supa.selectPublic('services', 'select=code,name,minutes&active=is.true&order=sort')
      ]);
      if (mine !== req) return;
      data = next;
      services = catalog;
      loadedDay = key;
      loadedAt = new Date();
      if (!data.barbers.some((b) => b.id === barber)) barber = (data.barbers.find((b) => b.me) || data.barbers[0])?.id || null;
    } catch {
      if (mine === req) failed = true;
    } finally {
      if (mine === req) {
        pending = false;
        render();
      }
    }
  };

  $('[data-agenda-prev]').addEventListener('click', () => load(addDays(day, -1)));
  $('[data-agenda-next]').addEventListener('click', () => load(addDays(day, 1)));
  $('[data-agenda-today]').addEventListener('click', () => load(todayKey()));
  $('[data-agenda-refresh]').addEventListener('click', () => load());
  $('[data-agenda-retry]').addEventListener('click', () => load());
  chips.addEventListener('change', (event) => {
    barber = event.target.value;
    render();
  });
  window.addEventListener('online', () => load());
  window.addEventListener('offline', () => {
    if (!day) return;
    ++req;
    if (dialog.open && !saving) dialog.close();
    pending = false;
    render();
  });
  setInterval(() => { if (!box.hidden && day) updateNow(); }, 60000);

  const setMode = (mode) => {
    details.hidden = mode !== 'details';
    segment.hidden = !mode.startsWith('agenda-');
    for (const form of forms) form.hidden = form.dataset.form !== mode;
    for (const control of segment.children) control.setAttribute('aria-pressed', String(control.dataset.addMode === mode));
    if (mode === 'agenda-book') title.textContent = 'Adaugă programare';
    if (mode === 'agenda-block') title.textContent = 'Blochează timp';
  };
  const showSheet = (node) => {
    trigger = node;
    if (!dialog.open) dialog.showModal();
    title.focus();
  };
  const setOptions = (select, list, selectedValue) => {
    select.replaceChildren(...list.map(({ value, label }) => Object.assign(el('option', null, label), {
      value, selected: value === selectedValue
    })));
  };
  const picker = (name) => dialog.querySelector(`[data-step="${name}"]`);
  const setStep = (name, value, { min, max, step } = {}) => {
    const control = picker(name);
    Object.assign(control.dataset, { value, min: min ?? '', max: max ?? '', increment: step ?? 1 });
    control.querySelector('output').textContent = name === 'move-day' ? dayTitle(value) : time(value);
    control.querySelector('[data-delta="-1"]').setAttribute('aria-disabled', String(min != null && value <= min));
    control.querySelector('[data-delta="1"]').setAttribute('aria-disabled', String(max != null && value >= max));
  };
  const stepTime = (name, value, key, end = false) => {
    const { open, close, step } = schedule(key);
    const max = end ? close : lastSlot(open, close, step);
    const snapped = open + Math.round((value - open) / step) * step;
    setStep(name, Math.min(max, Math.max(open, snapped)), { min: open, max, step });
  };
  const stepValue = (name) => picker(name).dataset.value;
  const fillBarber = (form, selectedBarber) => setOptions(form.elements.barber,
    data.barbers.map((b) => ({ value: b.id, label: b.name })), selectedBarber);
  const openAdd = (minute, node) => {
    if (!canEdit()) return;
    sheetDay = day;
    const { step, closed } = schedule();
    for (const form of forms) {
      form.reset();
      fillBarber(form, barber);
      form.querySelector('[data-sheet-error]').hidden = true;
    }
    setOptions(forms[0].elements.service, services.map((s) => ({ value: s.code, label: `${s.name} · ${s.minutes} min` })));
    stepTime('book-time', minute, sheetDay);
    stepTime('block-from', minute, sheetDay);
    stepTime('block-to', minute + step, sheetDay, true);
    $('[data-block-times]').hidden = false;
    $('[data-sheet-caption]').textContent = dayTitle(sheetDay);
    segment.querySelector('[data-add-mode="agenda-book"]').disabled = closed || !services.length;
    setMode(closed || !services.length ? 'agenda-block' : 'agenda-book');
    showSheet(node);
  };
  addButton.addEventListener('click', () => {
    const { open, close, step } = schedule();
    const now = day === todayKey() ? minutes(timeOf(new Date())) : open;
    const duration = schedule().closed ? step : services[0]?.minutes ?? step;
    const occupied = currentEntries().filter((entry) => entry.status !== 'cancelled');
    const free = [];
    for (let start = open; start + duration <= close; start += step) {
      if (!occupied.some((entry) => entry.start < start + duration && start < entry.end)) free.push(start);
    }
    openAdd(free.find((start) => start >= now) ?? free[0] ?? open, addButton);
  });

  const openMove = (entry) => {
    sheetDay = day;
    const form = forms.find((f) => f.dataset.form === 'move');
    fillBarber(form, entry.barber_id);
    form.querySelector('[data-sheet-error]').hidden = true;
    setStep('move-day', sheetDay);
    stepTime('move-time', entry.start, sheetDay);
    title.textContent = 'Mută programarea';
    setMode('move');
    title.focus();
  };

  const openDetails = (entry, node) => {
    selected = entry;
    const block = entry.status === 'block';
    $('[data-sheet-caption]').textContent = `${block ? 'Timp blocat' : 'Programare'} · ${time(entry.start)}–${time(entry.end)}`;
    title.textContent = block ? 'Timp blocat' : entry.client || 'Client';
    details.replaceChildren(el('p', 'sheet-details', block ? entry.note : [entry.service_name, STATUS[entry.status]].join(' · ')));
    if (entry.phone) {
      const call = el('a', 'btn outline', 'Sună');
      call.href = `tel:${entry.phone.replace(/[^\d+]/g, '')}`;
      details.append(call);
    }
    if (entry.no_shows > 0) details.append(el('p', 'badge-warn',
      `${entry.no_shows} ${entry.no_shows === 1 ? 'neprezentare' : 'neprezentări'} în ultimul an`));
    const row = el('div', 'agenda-action-row');
    for (const action of actions(entry)) {
      const secondary = action === 'move' || action === 'cancelled';
      const control = button(LABEL[action], secondary ? 'btn outline' : action === 'no_show' ? 'btn text' : 'btn primary block');
      control.disabled = !canEdit();
      control.addEventListener('click', () => act(action, control));
      if (secondary) {
        row.append(control);
        if (!row.isConnected) details.append(row);
      } else details.append(control);
    }
    const error = el('p', 'notice');
    error.dataset.tone = 'error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    details.append(error);
    setMode('details');
    showSheet(node);
  };

  const clearToast = () => {
    clearTimeout(toastTimer);
    toast.hidden = true;
    undo = null;
  };
  const showToast = (action, entry) => {
    clearToast();
    const message = {
      cancelled: 'Programarea a fost anulată.',
      no_show: 'Programarea a fost marcată ca neprezentare.',
      unblock: 'Timpul a fost deblocat.'
    }[action];
    if (!message) return;
    undo = action === 'unblock'
      ? ['staff_block', { p_barber: entry.barber_id, p_from: entry.from, p_to: entry.to, p_note: entry.note || null }]
      : ['staff_set_status', { p_id: entry.id, p_status: 'booked' }];
    undoButton.hidden = false;
    toast.hidden = false;
    // Fill the live region only after it is visible, so screen readers announce it (audit A3).
    const status = toast.querySelector('[role="status"]');
    status.textContent = '';
    setTimeout(() => { status.textContent = message; }, 50);
    toastTimer = setTimeout(clearToast, TOAST_MS);
  };
  // Keep the undo toast open while it has focus or the pointer is on it (audit A3).
  const pauseToast = () => clearTimeout(toastTimer);
  const resumeToast = () => {
    if (toast.hidden || toast.contains(document.activeElement)) return;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(clearToast, TOAST_MS);
  };
  toast.addEventListener('focusin', pauseToast);
  toast.addEventListener('pointerenter', pauseToast);
  toast.addEventListener('focusout', () => setTimeout(resumeToast, 0));
  toast.addEventListener('pointerleave', resumeToast);
  undoButton.addEventListener('click', async () => {
    if (!undo || !navigator.onLine || saving) return;
    clearTimeout(toastTimer);
    busy(undoButton, true);
    try {
      await Supa.rpc(...undo);
      clearToast();
      await load();
    } catch (error) {
      showError(toast.querySelector('[role="status"]'), error);
      toastTimer = setTimeout(clearToast, TOAST_MS);
    } finally {
      busy(undoButton, false);
    }
  });

  // One write at a time per sheet. Keep the form and its values on an RPC error.
  const save = async (control, errorNode, run, after) => {
    if (saving || !canEdit()) return;
    saving = true;
    errorNode.hidden = true;
    busy(control, true);
    try {
      await run();
      dialog.close();
      after?.();
      await load();
    } catch (error) {
      showError(errorNode, error);
    } finally {
      saving = false;
      busy(control, false);
    }
  };
  const act = (action, control) => {
    if (saving || !canEdit()) return;
    const entry = selected;
    const run = () => runAction(action, entry, {
      rpc: (...args) => Supa.rpc(...args),
      move: openMove,
      scan: (appointment) => {
        dialog.close();
        box.dispatchEvent(new CustomEvent('agenda-scan', { detail: appointment }));
      }
    });
    if (action === 'scan' || action === 'move') run();
    else save(control, details.querySelector('[role="alert"]'), run, () => showToast(action, entry));
  };

  dialog.addEventListener('click', (event) => {
    if (saving) return;
    const control = event.target.closest('button');
    if (control?.dataset.addMode) {
      const old = forms.find((f) => !f.hidden);
      const next = forms.find((f) => f.dataset.form === control.dataset.addMode);
      next.elements.barber.value = old.elements.barber.value;
      setMode(control.dataset.addMode);
    }
    if (control?.dataset.delta) {
      if (control.getAttribute('aria-disabled') === 'true') return;
      const stepper = control.closest('[data-step]');
      const { increment, value, min, max } = stepper.dataset;
      const delta = Number(control.dataset.delta);
      if (stepper.dataset.step === 'move-day') {
        const newDay = addDays(value, delta);
        setStep('move-day', newDay);
        stepTime('move-time', Number(stepValue('move-time')), newDay);
      } else {
        const next = Math.min(Number(max), Math.max(Number(min), Number(value) + delta * Number(increment)));
        setStep(stepper.dataset.step, next, { min: Number(min), max: Number(max), step: Number(increment) });
      }
    }
    if (control?.matches('[data-sheet-close]')) dialog.close();
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientY < rect.top || event.clientY > rect.bottom || event.clientX < rect.left || event.clientX > rect.right) dialog.close();
  });
  let swipeStart = null;
  dialog.querySelector('.sheet-grab').addEventListener('pointerdown', (event) => {
    swipeStart = event.clientY;
    event.target.setPointerCapture(event.pointerId);
  });
  dialog.querySelector('.sheet-grab').addEventListener('pointerup', (event) => {
    if (!saving && swipeStart != null && event.clientY - swipeStart > 45) dialog.close();
    swipeStart = null;
  });
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (box.hidden || !trigger) return;
    const replacement = [...grid.querySelectorAll('[data-entry]')].find((node) => node.dataset.entry === trigger.dataset.entry);
    const target = trigger.isConnected ? trigger : replacement || $('[data-agenda-next]');
    target.focus({ preventScroll: true });
  });
  forms[1].elements.whole.addEventListener('change', (event) => { $('[data-block-times]').hidden = event.target.checked; });
  for (const form of forms) form.addEventListener('submit', (event) => {
    event.preventDefault();
    const fields = form.elements;
    const mode = form.dataset.form;
    const start = mode === 'agenda-book' ? atLocal(sheetDay, time(Number(stepValue('book-time'))))
      : mode === 'move' ? atLocal(stepValue('move-day'), time(Number(stepValue('move-time'))))
        : atLocal(sheetDay, fields.whole.checked ? '00:00' : time(Number(stepValue('block-from'))));
    const end = mode === 'agenda-block'
      ? (fields.whole.checked ? atLocal(addDays(sheetDay, 1), '00:00') : atLocal(sheetDay, time(Number(stepValue('block-to')))))
      : undefined;
    const error = form.querySelector('[data-sheet-error]');
    if (end && Date.parse(end) <= Date.parse(start)) {
      showError(error, 'Sfârșitul trebuie să fie după început.');
      return;
    }
    const args = formRequest(mode, {
      id: selected?.id, barber: fields.barber.value, service: fields.service?.value,
      start, end, guest: fields.guest?.value.trim(), note: fields.note?.value
    });
    save(event.submitter || form.querySelector('[type="submit"]'), error, () => Supa.rpc(...args));
  });

  return {
    show: () => { if (day) { updateNow(); placeScroll(); } },
    start: async (targetDay) => {
      barber = null;
      const id = new URLSearchParams(location.search).get('id');
      pushEntry = targetDay && /^\d+$/.test(id || '') ? 'booking-' + id : null;
      await load(targetDay || todayKey());
      if (pushEntry) grid.querySelector('.push-highlight')?.scrollIntoView?.({ block: 'center' });
    },
    stop: () => {
      ++req;
      day = loadedDay = loadedAt = data = barber = selected = null;
      pending = failed = false;
      if (dialog.open) dialog.close();
      clearToast();
      trigger = null;
      details.replaceChildren();
      title.textContent = '';
      for (const form of forms) form.reset();
      grid.replaceChildren();
    }
  };
})();
