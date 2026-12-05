// /staff: scan or type the client's rotating code, pick the service or reward, confirm.
// Points are computed in Postgres (staff_confirm_visit / staff_redeem); this page only shows them.
(() => {
  const { $, message, showError, busy } = AristoUI;
  const views = [...document.querySelectorAll('[data-view]')];
  const show = (name) => views.forEach((v) => { v.hidden = v.dataset.view !== name; });
  const { step } = AristoUI.mountSignin(() => route());

  const lookupForm = $('[data-form="lookup"]');
  const confirmForm = $('[data-form="confirm"]');
  const confirmBtn = $('[data-confirm]');
  const result = $('[data-result]');
  const empty = $('[data-client-empty]');
  let current = null; // { code, data }

  const normalise = (raw) => String(raw || '').replace(/^aristocut:/i, '').replace(/[^a-z0-9]/gi, '').toUpperCase();

  // ---------- Camera (BarcodeDetector: Chrome on Android, macOS and Windows) ----------

  const video = $('[data-video]');
  const scanner = $('[data-scanner]');
  const cameraBtn = $('[data-camera]');
  let stream = null;
  let scanTimer = null;
  const canScan = 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
  if (!canScan) {
    cameraBtn.hidden = true;
    $('[data-scanner-hint]').textContent = 'Browserul acesta nu citește coduri QR. Scrie codul de 6 caractere afișat sub QR.';
  }

  const stopCamera = () => {
    clearTimeout(scanTimer);
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    scanner.classList.remove('is-live');
  };

  const startCamera = async () => {
    const err = $('#lookup-error');
    err.hidden = true;
    try {
      const detector = new BarcodeDetector({ formats: ['qr_code'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      video.srcObject = stream;
      await video.play();
      scanner.classList.add('is-live');
      const tick = async () => {
        if (!stream) return;
        try {
          const codes = await detector.detect(video);
          const hit = codes.map((c) => c.rawValue).find((v) => /^aristocut:/i.test(v));
          if (hit) { stopCamera(); lookup(normalise(hit)); return; }
        } catch { /* frame not ready */ }
        scanTimer = setTimeout(tick, 250);
      };
      tick();
    } catch (e) {
      stopCamera();
      showError(err, e?.name === 'NotAllowedError'
        ? 'Camera nu are permisiune. Permite accesul din setările browserului sau scrie codul.'
        : 'Camera nu a pornit. Scrie codul de sub QR.');
    }
  };
  cameraBtn.addEventListener('click', startCamera);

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

  const updateConfirm = () => {
    const picked = confirmForm.querySelector('input[name="pick"]:checked');
    confirmBtn.disabled = !picked;
    if (!picked) { confirmBtn.textContent = 'Alege serviciul'; return; }
    const d = current.data;
    if (picked.dataset.kind === 'service') {
      const s = d.services.find((x) => x.code === picked.value);
      const bonus = d.visits === 0 ? 50 : 0;
      confirmBtn.textContent = `Confirmă ${s.name} · +${s.price + bonus} puncte`;
    } else {
      const r = d.rewards.find((x) => x.code === picked.value);
      confirmBtn.textContent = `Folosește ${r.name} · −${r.cost} puncte`;
    }
  };
  confirmForm.addEventListener('change', updateConfirm);

  const renderClient = (data) => {
    $('[data-client-name]').textContent = data.name;
    $('[data-client-meta]').textContent = `${data.balance} puncte · ${data.visits === 0 ? 'prima vizită' : `${data.visits} ${data.visits === 1 ? 'vizită' : 'vizite'}`}`;
    $('[data-today]').hidden = !data.visited_today;
    const services = $('[data-services]');
    services.querySelectorAll('.choice').forEach((n) => n.remove());
    for (const s of data.services) {
      const bonus = data.visits === 0 ? ' + 50 bun venit' : '';
      services.append(choice('service', s.code, s.name, `${s.price} lei · +${s.price} p${bonus}`, data.visited_today));
    }
    const rewards = $('[data-rewards]');
    rewards.querySelectorAll('.choice').forEach((n) => n.remove());
    for (const r of data.rewards) {
      rewards.append(choice('reward', r.code, r.name, r.available ? `−${r.cost} p` : `${r.cost} p · insuficient`, !r.available));
    }
    updateConfirm();
  };

  async function lookup(code) {
    const err = $('#lookup-error');
    err.hidden = true;
    if (code.length !== 6) { showError(err, 'Codul are 6 caractere, de exemplu K7MP2Q.'); return; }
    const btn = lookupForm.querySelector('[type="submit"]');
    busy(btn, true);
    try {
      const data = await Supa.rpc('staff_lookup', { p_code: code });
      current = { code, data };
      renderClient(data);
      empty.hidden = true;
      result.hidden = true;
      confirmForm.hidden = false;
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
    result.hidden = true;
    empty.hidden = false;
    $('#confirm-error').hidden = true;
    lookupForm.reset();
  };
  $('[data-reset]').addEventListener('click', () => { reset(); lookupForm.elements.code.focus(); });
  $('[data-next]').addEventListener('click', () => { reset(); if (canScan) startCamera(); else lookupForm.elements.code.focus(); });

  confirmForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const picked = confirmForm.querySelector('input[name="pick"]:checked');
    if (!picked || !current) return;
    const err = $('#confirm-error');
    err.hidden = true;
    busy(confirmBtn, true);
    try {
      let out;
      if (picked.dataset.kind === 'service') {
        out = await Supa.rpc('staff_confirm_visit', { p_code: current.code, p_service: picked.value });
        $('[data-result-eyebrow]').textContent = 'Vizită confirmată';
        $('[data-result-title]').textContent = `+${out.earned} puncte`;
        $('[data-result-sub]').textContent = out.welcome ? `Pentru ${current.data.name}, inclusiv 50 puncte bun venit.` : `Pentru ${current.data.name}.`;
      } else {
        out = await Supa.rpc('staff_redeem', { p_code: current.code, p_reward: picked.value });
        $('[data-result-eyebrow]').textContent = 'Recompensă folosită';
        $('[data-result-title]').textContent = `${out.reward}`;
        $('[data-result-sub]').textContent = `Pentru ${current.data.name}. S-au scăzut ${out.spent} puncte. Nu se încasează nimic pentru acest serviciu.`;
      }
      $('[data-result-balance]').textContent = out.balance;
      confirmForm.hidden = true;
      result.hidden = false;
      result.focus();
    } catch (e) {
      showError(err, e);
    } finally {
      busy(confirmBtn, false);
      updateConfirm();
    }
  });

  // ---------- Router ----------

  $('[data-signout]').addEventListener('click', async () => { stopCamera(); await Supa.signOut(); route(); });

  async function route() {
    const out = $('[data-signout]');
    out.hidden = true;
    if (!Supa.configured) { show('setup'); return; }
    show('loading');
    try { await Supa.consumeRedirect(); } catch (e) { show('signin'); showError($('#email-error'), e); return; }
    let s = null;
    try { s = await Supa.session(); } catch { s = null; }
    if (!s) { show('signin'); step('email', false); return; }
    out.hidden = false;
    try {
      const staff = await Supa.rpc('is_staff');
      if (staff === true) { show('desk'); return; }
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
