// Recepție → Agenda: one day of appointments per barber, with "A venit", "Nu a venit", "Mută" and "Anulează",
// phone / walk-in bookings by name, and blocked time (breaks, days off). staff.js calls AristoAgenda.start()
// once the desk is shown. Every rule is checked again in Postgres (staff_* functions in the bookings migration).
window.AristoAgenda = (() => {
  const { $, showError, busy } = AristoUI;
  const TZ = 'Europe/Bucharest';
  const box = $('[data-agenda]');
  if (!box) return { start: () => {} };

  let day = null;
  let data = null;
  let services = [];
  let req = 0;
  let moving = null;

  // ---------- Dates ----------

  const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const keyDate = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  const addDays = (key, n) => { const d = keyDate(key); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dayTitle = (key) => new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(keyDate(key));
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

  const STATUS = {
    booked: 'Programat', done: 'A venit', no_show: 'Nu a venit', cancelled: 'Anulat'
  };

  // ---------- Render ----------

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const actionBtn = (label, act, id, cls = 'btn text') => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.dataset.act = act;
    b.dataset.id = id;
    return b;
  };

  const renderAppointment = (a) => {
    const li = el('li', `agenda-item is-${a.status}`);
    const head = el('div', 'agenda-time', `${a.time}–${a.end_time}`);
    const body = el('div', 'agenda-body');
    const who = el('b', null, a.client || 'Client');
    body.append(who);
    const meta = [a.service_name, STATUS[a.status]];
    if (a.source === 'staff') meta.push(a.guest ? 'programat de personal' : 'online');
    else meta.push('online');
    body.append(el('span', null, meta.join(' · ')));
    if (a.phone) {
      const tel = el('a', 'link', a.phone);
      tel.href = `tel:${a.phone.replace(/[^\d+]/g, '')}`;
      body.append(tel);
    }
    if (a.no_shows > 0) body.append(el('small', 'badge-warn', `${a.no_shows} ${a.no_shows === 1 ? 'neprezentare' : 'neprezentări'} în ultimul an`));
    if (a.note) body.append(el('small', null, a.note));
    li.append(head, body);

    const actions = el('div', 'row-actions');
    if (a.status === 'booked') {
      actions.append(
        actionBtn('A venit', 'done', a.id, 'btn outline'),
        actionBtn('Nu a venit', 'no_show', a.id),
        actionBtn('Mută', 'move', a.id),
        actionBtn('Anulează', 'cancelled', a.id)
      );
    } else {
      actions.append(actionBtn('Înapoi la programat', 'booked', a.id));
    }
    li.append(actions);
    return li;
  };

  const renderBlock = (o) => {
    const li = el('li', 'agenda-item is-block');
    li.append(el('div', 'agenda-time', `${timeOf(o.from)}–${timeOf(o.to)}`));
    const body = el('div', 'agenda-body');
    body.append(el('b', null, 'Timp blocat'), el('span', null, o.note || 'pauză'));
    li.append(body);
    const actions = el('div', 'row-actions');
    actions.append(actionBtn('Deblochează', 'unblock', o.id));
    li.append(actions);
    return li;
  };

  const render = () => {
    $('[data-agenda-title]').textContent = dayTitle(day);
    $('[data-agenda-today]').disabled = day === todayKey();
    const cols = data.barbers.map((b) => {
      const col = el('section', 'agenda-col');
      col.setAttribute('aria-label', `Agenda lui ${b.name}`);
      const items = [
        ...data.appointments.filter((a) => a.barber_id === b.id).map((a) => ({ at: a.at, node: renderAppointment(a) })),
        ...data.blocks.filter((o) => o.barber_id === b.id).map((o) => ({ at: o.from, node: renderBlock(o) }))
      ].sort((x, y) => x.at.localeCompare(y.at));
      const active = data.appointments.filter((a) => a.barber_id === b.id && a.status !== 'cancelled').length;
      col.append(el('h3', 'agenda-name', `${b.name}${b.me ? ' (tu)' : ''}`), el('p', 'panel-sub', `${active} ${active === 1 ? 'programare' : 'programări'}`));
      const list = el('ol', 'agenda-list');
      list.setAttribute('role', 'list');
      if (items.length) list.append(...items.map((i) => i.node));
      else list.append(el('li', 'panel-sub', 'Nicio programare.'));
      col.append(list);
      return col;
    });
    $('[data-agenda-cols]').replaceChildren(...cols);
    $('[data-agenda-closed]').hidden = (data.settings?.open_days || []).includes(keyDate(day).getUTCDay() || 7);
    fillSelects();
  };

  const fillSelects = () => {
    for (const sel of box.ownerDocument.querySelectorAll('[data-agenda-barber]')) {
      const keep = sel.value;
      sel.replaceChildren(...data.barbers.map((b) => Object.assign(document.createElement('option'), { value: b.id, textContent: b.name, selected: b.id === keep || (!keep && b.me) })));
    }
    const svc = $('[data-agenda-service]');
    if (!svc.options.length) {
      svc.replaceChildren(...services.map((s) => Object.assign(document.createElement('option'), { value: s.code, textContent: `${s.name} · ${s.minutes} min` })));
    }
  };

  // ---------- Load ----------

  const load = async (key = day) => {
    day = key;
    const mine = ++req;
    const err = $('[data-agenda-error]');
    err.hidden = true;
    box.setAttribute('aria-busy', 'true');
    try {
      if (!services.length) services = await Supa.selectPublic('services', 'select=code,name,minutes&active=is.true&order=sort');
      const d = await Supa.rpc('staff_agenda', { p_date: day });
      if (mine !== req) return;
      data = d;
      render();
    } catch (e) {
      if (mine === req) showError(err, e);
    } finally {
      if (mine === req) box.setAttribute('aria-busy', 'false');
    }
  };

  $('[data-agenda-prev]').addEventListener('click', () => load(addDays(day, -1)));
  $('[data-agenda-next]').addEventListener('click', () => load(addDays(day, 1)));
  $('[data-agenda-today]').addEventListener('click', () => load(todayKey()));
  $('[data-agenda-refresh]').addEventListener('click', () => load());

  // ---------- Actions on an appointment ----------

  const moveSheet = $('[data-move-sheet]');
  $('[data-agenda-cols]').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const act = btn.dataset.act;
    const err = $('[data-agenda-error]');
    err.hidden = true;
    if (act === 'move') {
      moving = data.appointments.find((a) => a.id === id);
      $('[data-move-details]').textContent = `${moving.client}, ${moving.service_name}, acum la ${moving.time} cu ${moving.barber}.`;
      $('[data-move-day]').value = day;
      $('[data-move-time]').value = moving.time;
      fillSelects();
      $('[data-move-barber]').value = moving.barber_id;
      $('[data-move-error]').hidden = true;
      moveSheet.showModal();
      return;
    }
    busy(btn, true);
    try {
      if (act === 'unblock') await Supa.rpc('staff_unblock', { p_id: id });
      else await Supa.rpc('staff_set_status', { p_id: id, p_status: act });
      await load();
    } catch (ex) {
      showError(err, ex);
    } finally {
      busy(btn, false);
    }
  });

  $('[data-form="move"]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter || e.target.querySelector('[type="submit"]');
    busy(btn, true);
    try {
      await Supa.rpc('staff_move', {
        p_id: moving.id,
        p_start: atLocal($('[data-move-day]').value, $('[data-move-time]').value),
        p_barber: $('[data-move-barber]').value || null
      });
      moveSheet.close();
      await load();
    } catch (ex) {
      showError($('[data-move-error]'), ex);
    } finally {
      busy(btn, false);
    }
  });

  // ---------- New booking by name, blocked time ----------

  $('[data-form="agenda-book"]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const err = $('[data-agenda-book-error]');
    const btn = f.querySelector('[type="submit"]');
    err.hidden = true;
    busy(btn, true);
    try {
      await Supa.rpc('staff_book', {
        p_barber: f.barber.value || null,
        p_service: f.service.value,
        p_start: atLocal(day, f.time.value),
        p_guest_name: f.guest.value,
        p_note: f.note.value || null
      });
      f.guest.value = '';
      f.note.value = '';
      showError(err, 'Programarea a fost adăugată.', 'ok');
      await load();
    } catch (ex) {
      showError(err, ex);
    } finally {
      busy(btn, false);
    }
  });

  $('[data-form="agenda-block"]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const err = $('[data-agenda-block-error]');
    const btn = f.querySelector('[type="submit"]');
    err.hidden = true;
    busy(btn, true);
    try {
      const to = f.whole.checked ? atLocal(addDays(day, 1), '00:00') : atLocal(day, f.to.value);
      const from = f.whole.checked ? atLocal(day, '00:00') : atLocal(day, f.from.value);
      await Supa.rpc('staff_block', { p_barber: f.barber.value || null, p_from: from, p_to: to, p_note: f.note.value || null });
      f.note.value = '';
      showError(err, 'Timpul a fost blocat.', 'ok');
      await load();
    } catch (ex) {
      showError(err, ex);
    } finally {
      busy(btn, false);
    }
  });
  $('[data-form="agenda-block"]').whole.addEventListener('change', (e) => {
    const f = e.target.form;
    f.from.disabled = f.to.disabled = e.target.checked;
  });

  return { start: () => load(todayKey()) };
})();
