// "Primul tuns" certificate: drawn on a canvas in the browser, downloaded or shared as a PNG. Nothing is stored.
(() => {
  const form = document.querySelector('[data-form="cert"]');
  const canvas = document.querySelector('[data-cert]');
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const C = { deep: '#101610', canvas: '#151c17', cream: '#f7efdf', muted: '#d2c6b1', brass: '#dfbd80', hair: 'rgba(210,198,177,0.28)' };
  const MONTHS = ['ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie'];

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest' }).format(new Date());
  form.elements.date.value = today;

  const fontsReady = Promise.all([
    document.fonts.load('400 120px "Instrument Serif"'),
    document.fonts.load('italic 400 120px "Instrument Serif"')
  ]).catch(() => {});

  const fit = (text, font, size, max) => {
    let s = size;
    do { ctx.font = font.replace('{s}', s); s -= 4; } while (ctx.measureText(text).width > max && s > 40);
  };

  const plate = (cx, cy) => {
    const w = 132; const h = 112;
    const g = ctx.createLinearGradient(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
    g.addColorStop(0, '#f5e0b5'); g.addColorStop(0.55, '#dfbd80'); g.addColorStop(1, '#b38750');
    ctx.fillStyle = g;
    ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
    ctx.strokeStyle = 'rgba(39,35,21,0.35)'; ctx.lineWidth = 2;
    ctx.strokeRect(cx - w / 2 + 9, cy - h / 2 + 9, w - 18, h - 18);
    ctx.fillStyle = '#272315';
    ctx.font = '400 84px "Instrument Serif", serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('67', cx, cy + 6);
  };

  const draw = () => {
    const name = form.elements.name.value.trim() || 'Prenumele';
    const [y, m, d] = (form.elements.date.value || today).split('-').map(Number);
    const barber = form.elements.barber.value.trim();

    ctx.fillStyle = C.canvas; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = C.hair; ctx.lineWidth = 2;
    ctx.strokeRect(48, 48, W - 96, H - 96);
    ctx.strokeRect(60, 60, W - 120, H - 120);

    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = C.brass;
    ctx.font = '650 26px system-ui, -apple-system, sans-serif';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '8px';
    ctx.fillText('ARISTOCUT BARBERSHOP', W / 2, 190);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

    ctx.fillStyle = C.cream;
    ctx.font = '400 150px "Instrument Serif", serif';
    ctx.fillText('Primul', W / 2, 410);
    ctx.fillStyle = C.brass;
    ctx.font = 'italic 400 150px "Instrument Serif", serif';
    ctx.fillText('tuns.', W / 2, 545);

    ctx.fillStyle = C.muted;
    ctx.font = '400 34px system-ui, -apple-system, sans-serif';
    ctx.fillText('Un certificat pentru', W / 2, 680);

    ctx.fillStyle = C.cream;
    fit(name, '400 {s}px "Instrument Serif", serif', 168, W - 220);
    ctx.fillText(name, W / 2, 860);

    ctx.strokeStyle = C.hair; ctx.beginPath(); ctx.moveTo(W / 2 - 200, 920); ctx.lineTo(W / 2 + 200, 920); ctx.stroke();

    ctx.fillStyle = C.muted;
    ctx.font = '400 34px system-ui, -apple-system, sans-serif';
    const when = d && m && y ? `${d} ${MONTHS[m - 1]} ${y}` : '';
    ctx.fillText([when, barber && `cu ${barber}`].filter(Boolean).join(' · '), W / 2, 990);

    plate(W / 2, 1150);
    ctx.fillStyle = C.muted;
    ctx.font = '400 26px system-ui, -apple-system, sans-serif';
    ctx.fillText('Strada Nițu Vasile nr. 67 · București', W / 2, 1262);
  };

  fontsReady.then(draw);
  draw();
  form.addEventListener('input', draw);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const err = document.querySelector('[data-cert-error]');
    const name = form.elements.name.value.trim();
    if (!name) { err.textContent = 'Scrie prenumele copilului.'; err.hidden = false; form.elements.name.focus(); return; }
    err.hidden = true;
    await fontsReady;
    draw();
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    const file = new File([blob], `primul-tuns-${name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-')}.png`, { type: 'image/png' });
    try {
      if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Primul tuns la Aristocut' }); return; }
    } catch (e) { if (e?.name === 'AbortError') return; }
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
})();
