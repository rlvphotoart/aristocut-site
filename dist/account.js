// Contul meu: sign in (email code or Google), consent, balance, rotating QR, history, GDPR tools.
(() => {
  const cfg = window.ARISTOCUT_CONFIG || {};
  const $ = (sel, root = document) => root.querySelector(sel);
  const views = [...document.querySelectorAll('[data-view]')];
  const show = (name) => views.forEach((v) => { v.hidden = v.dataset.view !== name; });

  const { message, showError, busy } = AristoUI;
  const { step } = AristoUI.mountSignin(() => route());

  const dateFmt = new Intl.DateTimeFormat('ro-RO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Bucharest' });
  const fmtDate = (iso) => dateFmt.format(new Date(iso));
  const thousands = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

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
      await route();
    } catch (e) {
      showError(err, e);
    } finally {
      busy(btn, false);
    }
  });

  // ---------- Account ----------

  let profile = null;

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

    $('[data-expiry]').textContent = s.expires_at && bal > 0
      ? `Punctele sunt valabile până la ${fmtDate(s.expires_at)}. Fiecare vizită le prelungește cu 12 luni.`
      : 'Punctele sunt valabile 12 luni după ultima vizită.';
  };

  const SERVICE = { basic: 'Basic', premium: 'Premium', ultimate: 'Ultimate' };
  const REASON = { welcome: 'Bun venit', redeem: 'Recompensă folosită', expire: 'Puncte expirate' };

  const renderHistory = (rows) => {
    const list = $('[data-history]');
    list.replaceChildren(...rows.map((r) => {
      const li = document.createElement('li');
      const title = r.reason === 'visit' || !REASON[r.reason]
        ? (r.visits ? SERVICE[r.visits.service_code] || r.visits.service_code : 'Vizită')
        : r.reason === 'redeem' && r.visits ? `${SERVICE[r.visits.service_code]} gratuit` : REASON[r.reason];
      li.innerHTML = '<span class="h-title"></span><span class="h-date"></span><span class="h-pts"></span>';
      li.children[0].textContent = title;
      li.children[1].textContent = fmtDate(r.created_at);
      li.children[2].textContent = `${r.delta > 0 ? '+' : '−'}${Math.abs(r.delta)} p`;
      li.children[2].classList.toggle('neg', r.delta < 0);
      return li;
    }));
    $('[data-history-empty]').hidden = rows.length > 0;
  };

  const loadAccount = async () => {
    const [summary, history] = await Promise.all([
      Supa.rpc('my_summary'),
      Supa.select('points_ledger', 'select=delta,reason,created_at,visits(service_code,kind)&order=created_at.desc,id.desc&limit=50')
    ]);
    const first = (profile.full_name || '').trim().split(/\s+/)[0];
    $('[data-first-name]').textContent = first ? `${first}.` : 'bine ai venit.';
    $('[data-email]').textContent = profile.email || '';
    const pf = $('[data-form="profile"]');
    pf.elements.full_name.value = profile.full_name || '';
    pf.elements.phone.value = profile.phone || '';
    renderSummary(summary);
    renderHistory(history);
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
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshQr(); else clearTimeout(qr.timer); });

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
      const uid = s.user?.id;
      const rows = await Supa.select('profiles', `select=id,email,full_name,phone,consent_at&id=eq.${uid}`);
      profile = rows[0];
      if (!profile) throw Object.assign(new Error('not_signed_in'), { status: 401 });
      if (!profile.consent_at) {
        const f = $('[data-form="consent"]');
        if (!f.elements.full_name.value) f.elements.full_name.value = profile.full_name || '';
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
