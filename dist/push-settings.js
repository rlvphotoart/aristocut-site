(() => {
  const options = {
    client: [
      ['client_confirmation', 'Confirmare programare', 'Imediat după ce te programezi.'],
      ['client_reminder', 'Reamintire', 'Înainte de programare, în ziua respectivă.'],
      ['next_haircut', 'Următorul tuns', 'Cu două zile înainte de data estimată.']
    ],
    staff: [
      ['staff_new', 'Programare nouă', 'Când apare o programare în agenda ta.'],
      ['staff_cancelled', 'Anulare', 'Când se anulează o programare din agenda ta.'],
      ['staff_moved', 'Mutare', 'Când se mută o programare din agenda ta.']
    ]
  };
  const make = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
  const button = (text, style, onClick) => {
    const node = Object.assign(make('button', text, 'btn ' + style), { type: 'button' });
    node.addEventListener('click', onClick);
    return node;
  };
  const get = (key) => { try { return localStorage.getItem('aristocut.push.' + key); } catch { return null; } };
  const set = (key, value) => { try { localStorage.setItem('aristocut.push.' + key, value); } catch { /* private browsing */ } };
  const dismissed = (key) => Number(get(key)) > Date.now();
  const hideFor = (key, days) => set(key, Date.now() + days * 86400000);
  const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const ios = typeof navigator.standalone === 'boolean' || /iPad|iPhone|iPod/.test(navigator.userAgent);
  const firstOpenKey = 'firstOpen';
  const canInstallOnIOS = () => {
    const version = navigator.userAgent.match(/OS (\d+)_(\d+)/);
    const modern = !version || Number(version[1]) > 16 || (Number(version[1]) === 16 && Number(version[2]) >= 4);
    return ios && modern && navigator.standalone === false;
  };
  let current = 0;
  const endpointQuery = (endpoint) => new URLSearchParams({ endpoint: 'eq.' + endpoint }).toString();
  const deviceQuery = (id) => 'id=eq.' + id;

  const guide = (container, text, steps, note) => {
    container.append(make('p', text, 'notice'));
    if (steps.length) {
      const list = make('ol', '', 'push-steps');
      list.append(...steps.map((step) => make('li', step)));
      container.append(list);
    }
    if (note) container.append(make('p', note, 'hint'));
  };

  function showUnsupported(container) {
    if (canInstallOnIOS()) {
      guide(container, 'Pe iPhone, notificările merg doar după ce adaugi Aristocut pe ecranul principal.',
        ['Apasă Partajează.', 'Alege Adaugă pe ecranul principal.', 'Deschide Aristocut de pe ecranul principal și activează din Contul meu.'],
        'Ai nevoie de iOS 16.4 sau mai nou. Emailurile despre programare merg oricum.');
    } else {
      guide(container, 'Telefonul sau browserul acesta nu poate primi notificări de la site (pe iPhone, e nevoie de iOS 16.4 sau mai nou).', [],
        'Poți actualiza iPhone-ul din Setări → General → Actualizare software, sau poți deschide site-ul în Chrome pe Android. Până atunci, primești emailuri pentru fiecare programare.');
    }
  }

  function showSheet(target, title, install, activate) {
    const key = install ? 'installGuide' : firstOpenKey;
    const state = get(key);
    if (state && (state === 'done' || Number(state) > Date.now())) return;

    const sheet = make('dialog', '', 'sheet push-sheet');
    if (typeof sheet.showModal !== 'function') return;
    const heading = make('h2', install ? 'Adaugă pe ecranul principal' : 'Notificări');
    heading.id = 'push-sheet-title';
    sheet.setAttribute('aria-labelledby', heading.id);
    const details = make('div', '', 'sheet-details');
    const actions = make('div', '', 'sheet-actions');
    const close = () => {
      sheet.close();
      sheet.remove();
      title.focus();
    };
    const later = () => {
      if (!install && !state) hideFor(key, 7);
      close();
    };
    const secondary = button(install ? 'Închide' : 'Mai târziu', 'text', later);
    if (install) {
      showUnsupported(details);
    } else {
      details.append(make('p', 'Primești notificări despre programările tale.'));
      actions.append(button('Activează notificările', 'primary', (event) => {
        close();
        activate(event);
      }));
    }
    secondary.autofocus = true;
    actions.append(secondary);
    sheet.append(heading, details, actions);
    sheet.addEventListener('cancel', (event) => {
      event.preventDefault();
      later();
    });
    sheet.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const first = actions.firstElementChild;
      if (first === secondary || document.activeElement === (event.shiftKey ? first : secondary)) {
        event.preventDefault();
        (event.shiftKey ? secondary : first).focus();
      }
    });
    target.append(sheet);
    sheet.showModal();
    secondary.focus();
    set(key, 'done');
  }

  async function refresh() {
    const panel = document.querySelector('[data-push-settings]');
    const compact = document.querySelector('[data-push-booked]');
    const target = panel || compact;
    if (!target) return;
    const generation = ++current;
    const kind = panel?.dataset.pushSettings || 'client';
    const title = make('h2', compact ? 'Vrei o reamintire pe telefon?' : 'Notificări');
    title.tabIndex = -1;
    const content = make('div', '', 'push-content');
    const status = make('p', '', 'hint');
    status.setAttribute('role', 'status');
    target.replaceChildren(title, content, status);
    if (compact) compact.hidden = true;
    if (!supported()) {
      if (panel) {
        showUnsupported(content);
        if (canInstallOnIOS() && /Version\/[\d.]+.*Safari\//.test(navigator.userAgent)
          && !['denied', 'granted'].includes(window.Notification?.permission)) {
          showSheet(panel, title, true);
        }
      }
      return;
    }

    let registration;
    let subscription;
    let device;
    let prefs;
    try {
      [registration, prefs] = await Promise.all([
        navigator.serviceWorker.getRegistration(),
        Supa.select('push_preferences', 'select=*&limit=1').then(([row]) => row)
      ]);
      subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        [device] = await Supa.select('push_subscriptions', endpointQuery(subscription.endpoint) + '&select=id');
      }
    } catch {
      if (generation === current && panel) {
        status.textContent = 'Nu am putut încărca setările de notificări.';
        content.append(button('Încearcă din nou', 'outline', refresh));
      }
      return;
    }
    if (generation !== current) return;

    if (device) {
      Supa.update('push_subscriptions', deviceQuery(device.id), { last_seen: new Date().toISOString() }).catch(() => {});
    }
    const blocked = () => Notification.permission === 'denied'
      || (Notification.permission === 'default' && Number(get('dismissals')) >= 2);

    const act = async (control, action, errorText) => {
      control.disabled = true;
      control.setAttribute('aria-busy', 'true');
      status.textContent = '';
      try { await action(); } catch { status.textContent = errorText; }
      finally { control.disabled = false; control.removeAttribute('aria-busy'); }
    };

    const activate = (event) => act(event.currentTarget, async () => {
      const showResult = (message) => render(true, message);
      if (blocked()) { showResult(); return; }
      // Must be called directly from the user gesture, before any network or worker await.
      const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (generation !== current) return;
      if (permission !== 'granted') {
        if (permission === 'default') set('dismissals', Number(get('dismissals')) + 1);
        showResult();
        return;
      }
      set('dismissals', 0);
      const session = await Supa.session();
      if (!session || generation !== current) return;
      const config = await Supa.pushKey();
      if (!registration) await navigator.serviceWorker.register('sw.js');
      registration = await navigator.serviceWorker.ready;
      if (subscription && !device) await subscription.unsubscribe();
      const key = config.publicKey.replace(/-/g, '+').replace(/_/g, '/');
      const applicationServerKey = Uint8Array.from(atob(key), (character) => character.charCodeAt(0));
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      try {
        await Supa.insert('push_preferences', { user_id: session.user.id }, true);
        const { endpoint, keys } = subscription.toJSON();
        [device] = await Supa.insert('push_subscriptions', {
          user_id: session.user.id, endpoint, p256dh: keys.p256dh, auth: keys.auth, user_agent: navigator.userAgent.slice(0, 512)
        });
        if (generation !== current || session.user.id !== (await Supa.session())?.user?.id) {
          await subscription.unsubscribe();
          return;
        }
      } catch (error) {
        await subscription.unsubscribe().catch(() => {});
        throw error;
      }
      [prefs] = await Supa.select('push_preferences', 'select=*&limit=1');
      showResult('Gata, notificările sunt active.');
    }, 'Nu am putut activa notificările. Încearcă din nou.');

    function switches(disabled) {
      const rows = make('div', '', 'push-options');
      for (const [key, label, help] of options[kind]) {
        const name = make('strong', label);
        name.id = 'push-label-' + key;
        const description = make('small', help);
        description.id = 'push-help-' + key;
        const words = make('span', '');
        words.append(name, description);
        const control = button('', 'push-switch', (event) => act(event.currentTarget, async () => {
          const value = !prefs[key];
          await Supa.update('push_preferences', '', { [key]: value });
          prefs[key] = value;
          control.setAttribute('aria-checked', String(value));
        }, 'Nu am putut salva alegerea. Încearcă din nou.'));
        control.append(words, make('span', '', 'push-track'));
        control.setAttribute('role', 'switch');
        control.setAttribute('aria-checked', String(prefs[key]));
        control.setAttribute('aria-labelledby', name.id);
        control.setAttribute('aria-describedby', description.id);
        if (disabled) { control.disabled = true; control.setAttribute('aria-disabled', 'true'); }
        rows.append(control);
      }
      return rows;
    }

    function render(focus = false, message = '') {
      content.replaceChildren();
      status.textContent = message;
      if (compact) {
        compact.hidden = (device && !focus) || dismissed('booking');
        if (compact.hidden) return;
      }
      let focusTarget = title;
      if (blocked()) {
        guide(content, 'Ai refuzat notificările pentru Aristocut, așa că nu le mai putem cere de aici. Le poți porni tu din setările telefonului.',
          ios ? ['Deschide Setări.', 'Alege Notificări.', 'Alege Aristocut și permite notificările.']
            : ['Apasă pictograma de lângă adresă.', 'Deschide Permisiuni.', 'Permite notificările.']);
        focusTarget = content.firstElementChild;
        focusTarget.tabIndex = -1;
        content.append(button('Verifică din nou', 'outline', () => render(true)));
        if (device && panel) {
          content.append(switches(true));
          content.append(stopButton());
        }
      } else if (device) {
        title.textContent = 'Notificări';
        content.append(make('p', '● Active pe acest telefon', 'notice'));
        if (panel) {
          content.append(switches(false));
          if (kind === 'client') content.append(button('Trimite o notificare de probă', 'outline', (event) =>
            act(event.currentTarget, async () => {
              try { await Supa.rpc('push_test', { p_subscription: device.id }); }
              catch (error) {
                if (error.message !== 'push_quiet_hours') throw error;
                status.textContent = 'Poți trimite o notificare de probă între 08:30 și 21:00.';
                return;
              }
              status.textContent = 'Notificarea de probă a fost pusă în coadă.';
            }, 'Nu am putut trimite notificarea de probă.')));
          content.append(stopButton());
        }
      } else {
        const label = prefs && !compact ? 'Activează pe acest telefon' : 'Activează notificările';
        content.append(make('p', prefs && panel
          ? 'Ai alegerile salvate în cont, dar acest telefon nu primește încă notificări.'
          : kind === 'staff' ? 'Primești anunțuri despre programările tale.' : 'Primești notificări despre programările tale.', 'panel-sub'));
        if (prefs && panel) content.append(switches(true));
        content.append(button(label, compact ? 'outline' : 'primary', activate));
        if (compact) content.append(button('Nu, mulțumesc', 'text', () => {
          hideFor('booking', 30);
          compact.hidden = true;
          document.querySelector('[data-view="done"]')?.focus();
        }));
        content.append(make('p', 'Telefonul te va întreba dacă ești de acord. Poți opri oricând de aici.', 'hint'));
      }
      if (focus) focusTarget.focus();
    }

    function stopButton() {
      return button('Oprește notificările pe acest telefon', 'text', (event) => act(event.currentTarget, async () => {
        await Supa.remove('push_subscriptions', deviceQuery(device.id));
        await subscription.unsubscribe().catch(() => {});
        device = subscription = null;
        render(true, 'Notificările sunt oprite pe acest telefon.');
      }, 'Nu am putut opri notificările. Încearcă din nou.'));
    }

    render();
    if (panel && !subscription && Notification.permission === 'default' && !blocked()) {
      showSheet(panel, title, false, activate);
    }
  }

  window.AristoPush = { refresh };
})();
