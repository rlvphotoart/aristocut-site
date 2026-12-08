// Contul meu: sign in (email code or Google), consent, balance, rotating QR, history, GDPR tools,
// plus Clubul Aristocut: rebook, next haircut + calendar reminder, style card, levels, birthday, invites.
(() => {
  const cfg = window.ARISTOCUT_CONFIG || {};
  const $ = (sel, root = document) => root.querySelector(sel);
  const views = [...document.querySelectorAll('[data-view]')];
  const show = (name) => views.forEach((v) => { v.hidden = v.dataset.view !== name; });

  const { message, showError, busy } = AristoUI;
  const { step } = AristoUI.mountSignin(() => route());

  const fmtDate = Club.fullDate;
  const thousands = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const normaliseCode = (raw) => String(raw || '').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 6);

  // An invitation link (cont.html?invitatie=K7MP2Q) is kept until the account is activated.
  const INVITE_KEY = 'aristocut.invite';
  const urlInvite = normaliseCode(new URLSearchParams(location.search).get('invitatie'));
  if (urlInvite.length === 6) {
    try { localStorage.setItem(INVITE_KEY, urlInvite); } catch { /* private mode */ }
    history.replaceState(null, '', location.pathname);
  }
  const pendingInvite = () => { try { return localStorage.getItem(INVITE_KEY) || ''; } catch { return ''; } };
  const clearInvite = () => { try { localStorage.removeItem(INVITE_KEY); } catch { /* private mode */ } };

  const notice = (el, text, tone = 'ok') => { el.dataset.tone = tone; el.textContent = text; el.hidden = false; };

  // ---------- Consent ----------

  const consentForm = $('[data-form="consent"]');
  consentForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const err = $('#consent-error');
    const box = consentForm.elements.consent;
    if (!box.checked) { showError(err, 'Bifează acordul ca să activezi contul.'); box.focus(); return; }
    const btn = consentForm.querySelector('[type="submit"]');
    busy(btn, true);
    err.hidden = true;
    try {
      await Supa.rpc('accept_terms', {
        p_version: cfg.privacyVersion || '2026-12',
        p_full_name: consentForm.elements.full_name.value.trim() || null,
        p_phone: consentForm.elements.phone.value.trim() || null
      });
      const code = normaliseCode(consentForm.elements.invite.value);
      if (code.length === 6) {
        // A wrong code must not block the account; the client can enter it again in "Adu un prieten".
        try { await Supa.rpc('use_invite', { p_code: code }); clearInvite(); } catch { /* shown later in the invite panel */ }
      }
      await route();
    } catch (e) {
      showError(err, e);
    } finally {
      busy(btn, false);
    }
  });

  // ---------- Account ----------

  let profile = null;
  let summary = null;

  const renderSummary = (s) => {
    const bal = Number(s.balance) || 0;
    $('[data-balance]').textContent = thousands(bal);
    const fill = Math.min(bal, 700) / 700 * 100;
    $('[data-progress-fill]').style.width = `${fill}%`;
    $('[data-progress]').setAttribute('aria-valuenow', String(Math.min(bal, 700)));

    let next;
    if (bal >= 700) next = 'Ai un Premium gratuit. Spune-i frizerului la plată.';
    else if (bal >= 500) next = `Ai un Basic gratuit. Încă ${700 - bal} puncte până la un Premium gratuit.`;
    else if (!s.visits) next = 'La prima vizită confirmată primești +50 puncte bun venit.';
    else next = `Încă ${500 - bal} puncte până la un Basic gratuit.`;
    $('[data-next-reward]').textContent = next;

    // Bonus a paid visit today would add, on top of 1 point per leu
    const nb = $('[data-next-bonus]');
    const extra = (s.next_bonus?.items || []).filter((i) => i.reason !== 'welcome');
    if (s.visits && extra.length) {
      notice(nb, `La următoarea vizită plătită primești în plus +${extra.reduce((a, i) => a + i.points, 0)} puncte (${Club.bonusLine({ items: extra })}).`, 'ok');
    } else nb.hidden = true;

    $('[data-expiry]').textContent = s.expires_at && bal > 0
      ? `Punctele sunt valabile până la ${fmtDate(s.expires_at)}. Fiecare vizită le prelungește cu 12 luni.`
      : 'Punctele sunt valabile 12 luni după ultima vizită.';

    // Rebook in one tap: same service, same barber (Fresha has one link for the whole shop)
    const r = Club.rebook(s);
    const btn = $('[data-rebook]');
    const hint = $('[data-rebook-hint]');
    if (r) {
      const arrow = Object.assign(document.createElement('span'), { textContent: '↗' });
      arrow.setAttribute('aria-hidden', 'true');
      btn.replaceChildren(`Din nou: ${r.title} `, arrow);
      hint.textContent = r.steps.join(' ');
      hint.hidden = false;
    } else {
      hint.hidden = true;
    }
  };

  const renderNext = (s) => {
    const when = $('[data-next-when]');
    const why = $('[data-next-why]');
    const actions = $('[data-next-actions]');
    const note = $('[data-next-note]');
    const rhythm = $('[data-rhythm]');
    if (!s.next_due) {
      actions.hidden = true;
      note.hidden = true;
      rhythm.hidden = true;
      return;
    }
    const dueIso = Club.nextDue(s);
    const overdue = new Date(dueIso).getTime() < Date.now();
    when.textContent = overdue ? 'E timpul pentru tuns' : Club.longDate(dueIso);
    const last = `Ultima vizită: ${Club.date(s.last_visit_at)} (${Club.weeksAgo(s.last_visit_at)}).`;
    why.textContent = s.cadence_days
      ? `De obicei revii la ${Club.weeks(s.cadence_days)}. ${last}`
      : `Am pus 4 săptămâni, cât revin de obicei clienții. După încă o vizită calculăm ritmul tău. ${last}`;
    const until = s.rhythm_until && new Date(s.rhythm_until).getTime() > Date.now();
    const bonus = s.settings?.rhythm_bonus;
    if (until && bonus) {
      notice(rhythm, `Revino până pe ${Club.date(s.rhythm_until)} și primești +${bonus} puncte pentru ritm.`, 'ok');
    } else rhythm.hidden = true;
    actions.hidden = overdue;
    note.hidden = overdue;
    $('[data-gcal]').href = Club.googleCalendarUrl(s);
  };

  $('[data-ics]').addEventListener('click', () => {
    if (!summary?.next_due) return;
    const blob = Club.icsFile(summary);
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'aristocut-urmatorul-tuns.ics' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // ---------- Club: levels, perks, birthday ----------

  const renderClub = (s) => {
    const st = s.settings || {};
    const lvl = s.level || { key: 'client', visits_12m: 0 };
    const n = lvl.visits_12m || 0;
    const nextName = lvl.key === 'client' ? 'Obișnuit' : lvl.key === 'regular' ? 'Membru al casei' : null;
    const nextAt = lvl.key === 'client' ? st.regular_from : st.house_from;
    $('[data-level-line]').textContent = nextName
      ? `Ești ${Club.LEVEL[lvl.key]}: ${n} ${n === 1 ? 'vizită' : 'vizite'} în ultimele 12 luni. Încă ${Math.max(1, nextAt - n)} până la ${nextName}.`
      : `Ești Membru al casei: ${n} vizite în ultimele 12 luni. Mulțumim că ești cu noi.`;

    const levels = [
      ['client', 'Client', `0–${st.regular_from - 1} vizite pe an`, '1 punct pentru fiecare leu'],
      ['regular', 'Obișnuit', `de la ${st.regular_from} vizite pe an`, `+${st.regular_bonus} puncte la fiecare vizită`],
      ['house', 'Membru al casei', `de la ${st.house_from} vizite pe an`, `+${st.house_bonus} puncte la fiecare vizită`]
    ];
    $('[data-levels]').replaceChildren(...levels.map(([key, name, cond, perk]) => {
      const li = document.createElement('li');
      li.innerHTML = '<b></b><span></span><small></small>';
      li.children[0].textContent = name;
      li.children[1].textContent = cond;
      li.children[2].textContent = perk;
      if (key === lvl.key) { li.className = 'is-current'; li.setAttribute('aria-current', 'step'); }
      return li;
    }));

    const perks = [
      [`+${st.rhythm_bonus}`, `pentru ritm, când revii în cel mult ${st.rhythm_days} de zile`],
      [`+${st.birthday_bonus}`, 'la prima vizită din luna în care e ziua ta'],
      [`+${st.invite_bonus}`, 'pentru tine și un prieten, la prima lui vizită']
    ];
    $('[data-perks]').replaceChildren(...perks.map(([b, t]) => {
      const li = document.createElement('li');
      li.innerHTML = '<b></b><span></span>';
      li.children[0].textContent = b;
      li.children[1].textContent = t;
      return li;
    }));

    const form = $('[data-form="birthday"]');
    const saved = $('[data-bday-saved]');
    if (s.birthday) {
      form.hidden = true;
      const from = s.birthday.active_from && new Date(s.birthday.active_from).getTime() > Date.now()
        ? ` Bonusul merge de pe ${Club.date(s.birthday.active_from)}.` : '';
      saved.textContent = `Ziua ta: ${s.birthday.day} ${Club.MONTHS[s.birthday.month - 1]}. În luna ta, prima vizită vine cu +${st.birthday_bonus} puncte.${from}`;
      saved.hidden = false;
    } else {
      form.hidden = false;
      saved.hidden = true;
    }
  };

  // Day and month pickers, filled once
  (() => {
    const day = $('[data-bday-day]');
    const month = $('[data-bday-month]');
    day.append(new Option('Ziua', ''), ...Array.from({ length: 31 }, (_, i) => new Option(String(i + 1), String(i + 1))));
    month.append(new Option('Luna', ''), ...Club.MONTHS.map((m, i) => new Option(m, String(i + 1))));
  })();

  $('[data-form="birthday"]').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const msg = $('[data-bday-msg]');
    const d = Number(form.elements.day.value);
    const m = Number(form.elements.month.value);
    if (!d || !m) { notice(msg, 'Alege ziua și luna.', 'error'); return; }
    const btn = form.querySelector('[type="submit"]');
    busy(btn, true);
    try {
      await Supa.rpc('set_birthday', { p_day: d, p_month: m });
      msg.hidden = true;
      await refreshSummary();
    } catch (err) {
      notice(msg, message(err), 'error');
    } finally {
      busy(btn, false);
    }
  });

  // ---------- Invite a friend ----------

  const inviteUrl = (code) => new URL(`cont.html?invitatie=${code}`, location.href).href;

  const renderInvite = (s) => {
    $('[data-invite-code]').textContent = s.invite_code || '······';
    const n = Number(s.invites) || 0;
    $('[data-invite-count]').textContent = n
      ? `Ai adus ${n} ${n === 1 ? 'prieten' : 'prieteni'}. Mulțumim!`
      : `Maximum ${s.settings?.invite_yearly ?? 10} invitații cu bonus pe an.`;
    const form = $('[data-form="invite"]');
    form.hidden = !!s.visits || !!s.invited;
    if (!form.hidden && !form.elements.invite.value) form.elements.invite.value = pendingInvite();
  };

  $('[data-invite-share]').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const code = summary?.invite_code;
    if (!code) return;
    const url = inviteUrl(code);
    const text = `Te invit la Aristocut Barbershop, pe Nițu Vasile 67. Fă-ți cont cu codul meu ${code} și la prima tunsoare primim amândoi +50 puncte.`;
    try {
      if (navigator.share) { await navigator.share({ title: 'Invitație Aristocut', text, url }); return; }
      await navigator.clipboard.writeText(`${text}\n${url}`);
      btn.textContent = 'Invitația e copiată';
      setTimeout(() => { btn.textContent = 'Trimite invitația'; }, 2200);
    } catch { /* cancelled */ }
  });

  $('[data-form="invite"]').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const msg = $('[data-invite-msg]');
    const code = normaliseCode(form.elements.invite.value);
    if (code.length !== 6) { notice(msg, 'Codul are 6 caractere.', 'error'); return; }
    const btn = form.querySelector('[type="submit"]');
    busy(btn, true);
    try {
      const out = await Supa.rpc('use_invite', { p_code: code });
      clearInvite();
      await refreshSummary();
      notice($('[data-invite-count]'), `Gata. La prima ta vizită confirmată, tu și ${out.from || 'prietenul care te-a invitat'} primiți câte +${summary?.settings?.invite_bonus ?? 50} puncte.`, 'ok');
    } catch (err) {
      notice(msg, message(err), 'error');
    } finally {
      busy(btn, false);
    }
  });

  // ---------- Style card ----------

  const photoCache = new Map();
  const photoSrc = async (id) => {
    if (!photoCache.has(id)) {
      photoCache.set(id, Supa.rpc('style_photo', { p_id: id }).then((b64) => `data:image/jpeg;base64,${b64}`));
    }
    return photoCache.get(id);
  };

  const photoFigure = (p) => {
    const fig = document.createElement('figure');
    const img = Object.assign(document.createElement('img'), { alt: 'Tunsoarea ta, fotografiată de frizer', loading: 'lazy', width: 480, height: 600 });
    fig.append(img);
    photoSrc(p.id).then((src) => { img.src = src; }).catch(() => fig.remove());
    if (p.pick) {
      const label = document.createElement('label');
      label.className = 'check small';
      label.innerHTML = '<input type="checkbox"><span>Poate apărea în galeria de pe site, fără nume</span>';
      const box = label.firstChild;
      box.checked = p.public;
      box.addEventListener('change', async () => {
        box.disabled = true;
        try { await Supa.rpc('set_photo_public', { p_id: p.id, p_on: box.checked }); }
        catch (err) { box.checked = !box.checked; notice($('[data-style-msg]'), message(err), 'error'); }
        finally { box.disabled = false; }
      });
      fig.append(label);
    }
    return fig;
  };

  const cardMeta = (c) => [Club.date(c.at), [Club.SERVICE[c.service], c.barber && `cu ${c.barber}`].filter(Boolean).join(' ')].filter(Boolean).join(' · ');

  const renderStyle = (cards, photosOk) => {
    const latest = cards[0];
    $('[data-style-latest]').hidden = !latest;
    $('[data-style-empty]').hidden = !!latest;
    if (latest) {
      $('[data-style-meta]').textContent = cardMeta(latest);
      $('[data-style-note]').textContent = latest.note || 'Frizerul n-a lăsat o notă de data asta.';
      $('[data-style-note]').classList.toggle('is-empty', !latest.note);
      $('[data-style-photos]').replaceChildren(...latest.photos.map(photoFigure));
    }
    const older = cards.slice(1).filter((c) => c.note);
    $('[data-style-older]').hidden = !older.length;
    $('[data-style-older-list]').replaceChildren(...older.map((c) => {
      const li = document.createElement('li');
      li.innerHTML = '<small></small><span></span>';
      li.children[0].textContent = cardMeta(c);
      li.children[1].textContent = c.note;
      return li;
    }));
    $('[data-style-photos-ok]').checked = !!photosOk;
  };

  $('[data-style-photos-ok]').addEventListener('change', async (event) => {
    const box = event.currentTarget;
    const msg = $('[data-style-msg]');
    const on = box.checked;
    if (!on && $('[data-style-photos] figure') && !confirm('Pozele din fișa ta se șterg definitiv. Continui?')) { box.checked = true; return; }
    box.disabled = true;
    try {
      await Supa.rpc('set_style_photos', { p_on: on });
      notice(msg, on ? 'Frizerul poate adăuga poze la următoarea vizită.' : 'Pozele au fost șterse. Frizerul nu mai poate adăuga altele.', 'ok');
      if (!on) { photoCache.clear(); $('[data-style-photos]').replaceChildren(); }
    } catch (err) {
      box.checked = !on;
      notice(msg, message(err), 'error');
    } finally {
      box.disabled = false;
    }
  });

  // ---------- History ----------

  const REASON = {
    welcome: 'Bun venit', redeem: 'Recompensă folosită', expire: 'Puncte expirate',
    rhythm: 'Bonus de ritm', level: 'Bonus de nivel', birthday: 'Bonus de ziua ta', invite: 'Bonus de invitație'
  };

  const renderHistory = (rows) => {
    const list = $('[data-history]');
    list.replaceChildren(...rows.map((r) => {
      const li = document.createElement('li');
      const title = r.reason === 'visit' || !REASON[r.reason]
        ? (r.visits ? Club.SERVICE[r.visits.service_code] || r.visits.service_code : 'Vizită')
        : r.reason === 'redeem' && r.visits ? `${Club.SERVICE[r.visits.service_code]} gratuit` : REASON[r.reason];
      li.innerHTML = '<span class="h-title"></span><span class="h-date"></span><span class="h-pts"></span>';
      li.children[0].textContent = title;
      li.children[1].textContent = fmtDate(r.created_at);
      li.children[2].textContent = `${r.delta > 0 ? '+' : '−'}${Math.abs(r.delta)} p`;
      li.children[2].classList.toggle('neg', r.delta < 0);
      return li;
    }));
    $('[data-history-empty]').hidden = rows.length > 0;
  };

  const applySummary = (s) => {
    summary = s;
    Club.saveSummary(s);
    renderSummary(s);
    renderNext(s);
    renderClub(s);
    renderInvite(s);
  };

  const refreshSummary = async () => applySummary(await Supa.rpc('my_summary'));

  const loadAccount = async () => {
    const [s, history, cards] = await Promise.all([
      Supa.rpc('my_summary'),
      Supa.select('points_ledger', 'select=delta,reason,created_at,visits(service_code,kind)&order=created_at.desc,id.desc&limit=50'),
      Supa.rpc('my_style').catch(() => [])
    ]);
    const first = (profile.full_name || '').trim().split(/\s+/)[0];
    $('[data-first-name]').textContent = first ? `${first}.` : 'bine ai venit.';
    $('[data-email]').textContent = profile.email || '';
    const pf = $('[data-form="profile"]');
    pf.elements.full_name.value = profile.full_name || '';
    pf.elements.phone.value = profile.phone || '';
    applySummary(s);
    renderHistory(history);
    renderStyle(cards || [], s.style_photos_ok);
  };

  // Rotating QR: a new 6-character code every minute while the page is visible; each one lives 2 minutes.
  const qr = { timer: null, expires: 0, code: '' };
  const qrFrame = $('[data-qr]');
  const qrError = $('[data-qr-error]');
  const ROTATE_MS = 60000;

  const drawQr = () => {
    const left = Math.max(0, Math.round((qr.expires - Date.now()) / 1000));
    const rotateIn = Math.max(0, Math.round((qr.issued + ROTATE_MS - Date.now()) / 1000));
    $('[data-qr-timer]').textContent = left > 0 ? `Se schimbă singur în ${rotateIn} s` : 'Codul a expirat';
    qrFrame.classList.toggle('is-stale', left === 0);
  };
  const refreshQr = async () => {
    clearTimeout(qr.timer);
    if (document.hidden || $('[data-view="account"]').hidden) return;
    try {
      const { code, expires_at } = await Supa.rpc('issue_visit_code');
      qr.code = code;
      qr.issued = Date.now();
      qr.expires = Math.min(new Date(expires_at).getTime(), Date.now() + 120000);
      qrFrame.innerHTML = QR.svg(`aristocut:${code}`, { label: `Cod QR pentru salon: ${code}` });
      $('[data-qr-code]').textContent = code;
      qrError.hidden = true;
      drawQr();
    } catch (err) {
      showError(qrError, err);
    }
    qr.timer = setTimeout(refreshQr, ROTATE_MS);
  };
  setInterval(() => { if (qr.issued) drawQr(); }, 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(qr.timer); return; }
    refreshQr();
    // Back from the salon: pick up the points and the style card the barber just saved.
    if (!$('[data-view="account"]').hidden && profile) loadAccount().catch(() => {});
  });

  $('[data-form="profile"]').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const msg = $('[data-profile-msg]');
    const btn = form.querySelector('[type="submit"]');
    busy(btn, true);
    try {
      const patch = { full_name: form.elements.full_name.value.trim() || null, phone: form.elements.phone.value.trim() || null };
      await Supa.update('profiles', `id=eq.${profile.id}`, patch);
      Object.assign(profile, patch);
      msg.dataset.tone = 'ok';
      msg.textContent = 'Salvat.';
      const first = (profile.full_name || '').split(/\s+/)[0];
      $('[data-first-name]').textContent = first ? `${first}.` : 'bine ai venit.';
    } catch (err) {
      msg.dataset.tone = 'error';
      msg.textContent = message(err);
    } finally {
      msg.hidden = false;
      busy(btn, false);
    }
  });

  $('[data-export]').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    busy(btn, true);
    try {
      const data = await Supa.rpc('export_my_data');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'aristocut-datele-mele.json' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) {
      alert(message(err));
    } finally {
      busy(btn, false);
    }
  });

  const deleteSheet = $('[data-delete-sheet]');
  let deleteOpener = null;
  const askDelete = (from) => { deleteOpener = from; deleteSheet.showModal(); };
  deleteSheet.addEventListener('close', () => deleteOpener?.focus());
  deleteSheet.addEventListener('click', (e) => { if (e.target === deleteSheet) deleteSheet.close(); });
  $('[data-delete]').addEventListener('click', (e) => askDelete(e.currentTarget));
  $('[data-decline]').addEventListener('click', (e) => askDelete(e.currentTarget));
  $('[data-delete-confirm]').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    busy(btn, true);
    try {
      await Supa.rpc('delete_my_account');
      Supa.forget();
      deleteOpener = null;
      deleteSheet.close();
      clearTimeout(qr.timer);
      await route();
      showError($('#email-error'), 'Contul și datele tale au fost șterse.', 'ok');
    } catch (err) {
      alert(message(err));
    } finally {
      busy(btn, false);
    }
  });

  $('[data-signout]').addEventListener('click', async () => {
    clearTimeout(qr.timer);
    await Supa.signOut();
    route();
  });

  // ---------- Client or staff (staff accounts only) ----------

  document.querySelectorAll('[data-mode]').forEach((btn) => btn.addEventListener('click', () => {
    Supa.mode.set(btn.dataset.mode);
    if (btn.dataset.mode === 'staff') location.href = 'staff.html';
    else route();
  }));
  $('[data-to-staff]').addEventListener('click', () => Supa.mode.set('staff'));
  $('[data-signout-mode]').addEventListener('click', async () => {
    await Supa.signOut();
    route();
  });

  // ---------- Router ----------

  async function route() {
    if (!Supa.configured) { show('setup'); return; }
    show('loading');
    try {
      await Supa.consumeRedirect();
    } catch (err) {
      show('signin');
      showError($('#email-error'), err);
      return;
    }
    let s = null;
    try { s = await Supa.session(); } catch { s = null; }
    if (!s) { show('signin'); step('email', false); return; }
    try {
      // Staff accounts choose once per sign-in: their own client account, or the salon's Recepție.
      const staff = (await Supa.rpc('is_staff').catch((err) => { if (err.status === 401) throw err; return false; })) === true;
      $('[data-to-staff]').hidden = !staff;
      if (staff) {
        const mode = Supa.mode.get();
        if (mode === 'staff') { location.replace('staff.html'); return; }
        if (mode !== 'client') { show('mode'); return; }
      }
      const uid = s.user?.id;
      const rows = await Supa.select('profiles', `select=id,email,full_name,phone,consent_at&id=eq.${uid}`);
      profile = rows[0];
      if (!profile) throw Object.assign(new Error('not_signed_in'), { status: 401 });
      if (!profile.consent_at) {
        const f = $('[data-form="consent"]');
        if (!f.elements.full_name.value) f.elements.full_name.value = profile.full_name || '';
        if (!f.elements.invite.value) f.elements.invite.value = pendingInvite();
        show('consent');
        return;
      }
      show('account');
      await loadAccount();
      refreshQr();
    } catch (err) {
      if (err.status === 401) { Supa.forget(); show('signin'); step('email', false); return; }
      show('signin');
      showError($('#email-error'), err);
    }
  }

  route();
})();
