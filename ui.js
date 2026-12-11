// Shared helpers for Contul meu and /staff: Romanian error messages and the email-code / Google sign-in.
window.AristoUI = (() => {
  if (window.ARISTOCUT_CONFIG?.ownBooking === true) {
    for (const a of document.querySelectorAll('a[href^="https://l.fresha.com/"]:not([data-keep-fresha])')) a.href = 'programare.html';
  }
  const $ = (sel, root = document) => root.querySelector(sel);
  const ERRORS = {
    offline: 'Nu avem conexiune. Verifică internetul și încearcă din nou.',
    not_signed_in: 'Sesiunea a expirat. Intră din nou în cont.',
    no_consent: 'Activează mai întâi contul.',
    email_address_invalid: 'Adresa de email nu pare corectă.',
    otp_expired: 'Codul a expirat sau nu este corect. Cere unul nou.',
    over_email_send_rate_limit: 'Ai cerut prea multe coduri. Încearcă din nou peste un minut.',
    over_request_rate_limit: 'Prea multe încercări. Așteaptă un minut.',
    // Raised by the staff RPCs in supabase/migrations
    not_staff: 'Contul acesta nu are acces de personal.',
    code_unknown: 'Codul nu există. Cere-i clientului să-l arate din nou.',
    code_used: 'Codul a fost deja folosit. Clientul primește unul nou în câteva secunde.',
    code_expired: 'Codul a expirat. Cere-i clientului să redeschidă Contul meu.',
    own_code: 'Nu îți poți confirma propria vizită.',
    service_unknown: 'Alege un serviciu.',
    reward_unknown: 'Alege o recompensă.',
    already_today: 'Vizita de azi a acestui client e deja confirmată.',
    not_enough_points: 'Clientul nu are destule puncte pentru recompensa aleasă.',
    // Clubul Aristocut (supabase/migrations/20261206000001_club_style_reminders.sql)
    barber_unknown: 'Alege frizerul din listă.',
    visit_closed: 'Fișa se poate completa doar în 24 de ore de la vizită.',
    photos_not_allowed: 'Clientul n-a permis poze. Le poate activa din Contul meu, la Fișa ta de stil.',
    photos_full: 'Fișa are deja 2 poze. Șterge una ca să adaugi alta.',
    photo_invalid: 'Poza nu a putut fi citită. Încearcă din nou, cu camera telefonului.',
    photo_unknown: 'Poza nu mai există.',
    birthday_invalid: 'Data nu există. Verifică ziua și luna.',
    birthday_locked: 'Ziua de naștere e deja salvată. Pentru o corectură, întreabă la salon.',
    invite_unknown: 'Codul de invitație nu există. Verifică literele și cifrele.',
    invite_self: 'Nu poți folosi propriul cod de invitație.',
    invite_too_late: 'Codul de invitație se poate folosi doar înainte de prima vizită.',
    invite_already: 'Ai folosit deja un cod de invitație.',
    // Programări (supabase/migrations/20261211000001_bookings.sql)
    slot_taken: 'Ora tocmai s-a ocupat. Alege alta.',
    slot_invalid: 'Ora aleasă nu e în programul salonului.',
    too_soon: 'Ora e prea aproape pentru o programare online. Alege alta sau sună la salon.',
    too_far: 'Ziua e prea departe. Alege o zi din listă.',
    too_many: 'Ai atins numărul maxim de programări viitoare. Anulează sau mută una ca să faci alta.',
    too_many_recent: 'Ai făcut multe programări azi. Încearcă din nou mâine sau sună la salon.',
    self_barber: 'Nu te poți programa la tine.',
    not_found: 'Programarea nu mai există.',
    not_active: 'Programarea a fost deja anulată sau încheiată.',
    too_late: 'E prea aproape de programare ca s-o schimbi online. Sună la salon.',
    guest_name_required: 'Scrie numele clientului.',
    status_invalid: 'Alege o stare din listă.',
    range_invalid: 'Verifică intervalul: sfârșitul trebuie să fie după început.'
  };
  const message = (err) => {
    const key = String(err?.message || '');
    if (ERRORS[key]) return ERRORS[key];
    if (/expired|invalid/i.test(key) && /token|otp|code/i.test(key)) return ERRORS.otp_expired;
    if (/rate limit|seconds/i.test(key)) return ERRORS.over_email_send_rate_limit;
    if (err?.status === 401) return ERRORS.not_signed_in;
    return 'Ceva n-a mers. Încearcă din nou.';
  };
  const showError = (el, err, tone = 'error') => { el.dataset.tone = tone; el.textContent = typeof err === 'string' ? err : message(err); el.hidden = false; };
  const busy = (btn, on) => { btn.disabled = on; if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy'); };

  // Wires the sign-in panel (markup in cont.html / staff.html). Calls onSignedIn() after a valid code.
  const mountSignin = (onSignedIn) => {
    const emailForm = $('[data-form="email"]');
    const codeForm = $('[data-form="code"]');
    const emailInput = $('#email');
    const codeInput = $('#code');
    let pendingEmail = '';
    let resendAt = 0;

    const step = (name, focus = true) => {
      for (const s of document.querySelectorAll('[data-step]')) s.hidden = s.dataset.step !== name;
      if (focus) (name === 'code' ? codeInput : emailInput).focus();
    };

    const tickResend = () => {
      const btn = $('[data-resend]');
      const left = Math.ceil((resendAt - Date.now()) / 1000);
      btn.disabled = left > 0;
      btn.textContent = left > 0 ? `Trimite din nou (${left} s)` : 'Trimite din nou';
      if (left > 0) setTimeout(tickResend, 1000);
    };

    const sendCode = async (btn, errEl) => {
      busy(btn, true);
      errEl.hidden = true;
      try {
        await Supa.sendCode(pendingEmail);
        resendAt = Date.now() + 60000;
        $('[data-email-echo]').textContent = pendingEmail;
        step('code');
        tickResend();
      } catch (err) {
        showError(errEl, err);
      } finally {
        busy(btn, false);
        if (resendAt > Date.now()) tickResend();
      }
    };

    emailForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const err = $('#email-error');
      const value = emailInput.value.trim().toLowerCase();
      const ok = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
      emailInput.setAttribute('aria-invalid', String(!ok));
      if (!ok) { showError(err, 'Scrie adresa de email, de exemplu nume@exemplu.ro.'); emailInput.focus(); return; }
      pendingEmail = value;
      sendCode(emailForm.querySelector('[type="submit"]'), err);
    });

    codeForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const err = $('#code-error');
      const token = codeInput.value.replace(/\D/g, '');
      codeInput.setAttribute('aria-invalid', String(token.length !== 6));
      if (token.length !== 6) { showError(err, 'Codul are 6 cifre.'); codeInput.focus(); return; }
      const btn = codeForm.querySelector('[type="submit"]');
      busy(btn, true);
      err.hidden = true;
      try {
        await Supa.verifyCode(pendingEmail, token);
        codeInput.value = '';
        await onSignedIn();
      } catch (e) {
        showError(err, e);
        codeInput.select();
      } finally {
        busy(btn, false);
      }
    });
    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
      if (codeInput.value.length === 6) codeForm.requestSubmit();
    });
    $('[data-resend]').addEventListener('click', (e) => sendCode(e.currentTarget, $('#code-error')));
    $('[data-change-email]').addEventListener('click', () => step('email'));
    $('[data-google]').addEventListener('click', () => Supa.signInWithGoogle());
    return { step };
  };

  return { $, message, showError, busy, mountSignin };
})();
