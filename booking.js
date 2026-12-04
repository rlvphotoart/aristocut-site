const bookingDialog = document.querySelector('.booking-dialog');

if (typeof bookingDialog.showModal === 'function') {
  const title = bookingDialog.querySelector('#booking-title');
  const guide = bookingDialog.querySelector('#booking-guide');
  const continueLink = bookingDialog.querySelector('.booking-continue');
  let opener;

  for (const link of document.querySelectorAll('[data-booking-kind]')) {
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;

      const { bookingKind, choice } = link.dataset;
      title.textContent = `Programare · ${choice}`;
      if (bookingKind === 'service') {
        guide.textContent = `În Fresha, alege serviciul ${choice}, apoi selectează frizerul și ora disponibilă.`;
      } else {
        guide.textContent = `În Fresha, alege serviciul dorit, apoi selectează-l pe ${choice} dacă este disponibil.`;
      }

      event.preventDefault();
      opener = link;
      continueLink.href = link.href;
      bookingDialog.showModal();
    });
  }

  bookingDialog.addEventListener('close', () => opener?.focus());
  continueLink.addEventListener('click', () => bookingDialog.close());
}

// Mobile: show the sticky booking bar only after the hero buttons scroll out of view,
// so the same two actions never appear twice on the first screen.
const heroActions = document.querySelector('[data-hero-actions]');
const mobileActions = document.querySelector('.mobile-actions');
if (heroActions && mobileActions && 'IntersectionObserver' in window) {
  mobileActions.classList.add('is-hidden');
  new IntersectionObserver(([entry]) => {
    const hidden = entry.isIntersecting || entry.boundingClientRect.top > 0;
    mobileActions.classList.toggle('is-hidden', hidden);
    mobileActions.inert = hidden;
  }).observe(heroActions);
}
