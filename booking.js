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
