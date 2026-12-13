(() => {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;

  const workers = navigator.serviceWorker;
  let controller = workers.controller;
  workers.addEventListener('controllerchange', () => {
    const previous = controller;
    controller = workers.controller;
    if (!previous || !controller || document.querySelector('[data-update]')) return;

    const notice = document.createElement('aside');
    notice.className = 'update-notice';
    notice.dataset.update = '';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'btn outline';
    reload.textContent = 'Reîncarcă';
    reload.addEventListener('click', () => location.reload());
    notice.append(status, reload);
    document.body.append(notice);
    status.textContent = 'E disponibilă o versiune nouă.';
  });
  workers.register('sw.js').catch(() => {});
})();
