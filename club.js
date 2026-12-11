// Clubul Aristocut: shared wording and date helpers for Contul meu, the home page and /staff.
// The rules themselves (points, levels, bonuses) live in Postgres; this file only describes them.
window.Club = (() => {
  const TZ = 'Europe/Bucharest';
  const FRESHA = 'https://l.fresha.com/3wyk6qhjb';
  const BOOKING = 'https://rlvphotoart.github.io/aristocut-site/programare.html';
  const DAY = 86400000;

  const SERVICE = { basic: 'Basic', premium: 'Premium', ultimate: 'Ultimate' };
  const LEVEL = { client: 'Client', regular: 'Obișnuit', house: 'Membru al casei' };
  const BONUS = {
    welcome: 'bun venit',
    rhythm: 'ritm',
    level: 'nivel',
    birthday: 'zi de naștere',
    invite: 'invitație'
  };
  const MONTHS = ['ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie'];

  const fmt = (opts) => new Intl.DateTimeFormat('ro-RO', { timeZone: TZ, ...opts });
  const dayMonth = fmt({ day: 'numeric', month: 'long' });
  const weekdayDay = fmt({ weekday: 'long', day: 'numeric', month: 'long' });
  const full = fmt({ day: 'numeric', month: 'long', year: 'numeric' });
  const ymd = fmt({ year: 'numeric', month: '2-digit', day: '2-digit' });

  const date = (iso) => dayMonth.format(new Date(iso));
  const longDate = (iso) => weekdayDay.format(new Date(iso));
  const fullDate = (iso) => full.format(new Date(iso));
  // YYYYMMDD of the calendar day in Bucharest
  const compact = (d) => {
    const p = Object.fromEntries(ymd.formatToParts(d).map(({ type, value }) => [type, value]));
    return `${p.year}${p.month}${p.day}`;
  };

  const daysSince = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY));
  const weeksAgo = (iso) => {
    const d = daysSince(iso);
    if (d === 0) return 'azi';
    if (d === 1) return 'ieri';
    if (d < 7) return `acum ${d} zile`;
    const w = Math.round(d / 7);
    return w === 1 ? 'acum o săptămână' : `acum ${w} săptămâni`;
  };
  const weeks = (days) => {
    const w = Math.round(days / 7);
    return w <= 1 ? 'o săptămână' : `${w} săptămâni`;
  };

  // The usual gap can land on a day the shop is closed (Sunday, Monday, public holidays, 24 Dec–7 Jan);
  // move the suggestion to the next open day. Same rules as the open/closed line in app.js.
  const FIXED_HOLIDAYS = ['01-01', '01-02', '01-06', '01-07', '01-24', '05-01', '06-01', '08-15', '11-30', '12-01', '12-25', '12-26'];
  const partsOf = (d) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map(({ type, value }) => [type, value]));
  const isOpenDay = (d) => {
    const p = partsOf(d);
    const md = `${p.month}-${p.day}`;
    return !['Sun', 'Mon'].includes(p.weekday) && !FIXED_HOLIDAYS.includes(md) && !(md >= '12-24' || md <= '01-07');
  };
  const openDay = (iso) => {
    let d = new Date(iso);
    for (let i = 0; i < 20 && !isOpenDay(d); i += 1) d = new Date(d.getTime() + DAY);
    return d.toISOString();
  };
  const nextDue = (summary) => (summary?.next_due ? openDay(summary.next_due) : null);

  // "due" once we're within 3 days of the usual gap
  const isDue = (summary) => !!summary?.next_due && new Date(summary.next_due).getTime() - Date.now() < 3 * DAY;

  const rebook = (summary) => {
    const v = summary?.last_visit;
    if (!v) return null;
    const service = SERVICE[v.service] || v.service;
    return {
      service,
      barber: v.barber,
      title: v.barber ? `${service} cu ${v.barber}` : service,
      steps: [`La programare, alege „${service}”.`, v.barber ? `La frizer, alege-l pe ${v.barber}, apoi ora și confirmă.` : 'Alege frizerul și ora, apoi confirmă.']
    };
  };

  const bonusLine = (bonus) => (bonus?.items || [])
    .map((i) => `${BONUS[i.reason] || i.reason} +${i.points}`)
    .join(' · ');

  // ---------- Calendar reminder (no server, no notifications permission) ----------

  const icsEscape = (s) => String(s).replace(/[\\;,]/g, (m) => `\\${m}`).replace(/\n/g, '\\n');

  const reminderText = (summary) => {
    const r = rebook(summary);
    return {
      title: 'Tuns la Aristocut',
      details: `E timpul pentru tuns.${r ? ` Ultima dată: ${r.title}.` : ''} Programează-te: ${BOOKING}`
    };
  };

  // All-day event on the due day with an alert at 10:00, as an .ics file the phone's calendar opens.
  const icsFile = (summary) => {
    const due = new Date(nextDue(summary));
    const next = new Date(due.getTime() + DAY);
    const { title, details } = reminderText(summary);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const body = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Aristocut//Contul meu//RO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${compact(due)}-tuns@aristocut`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(due)}`,
      `DTEND;VALUE=DATE:${compact(next)}`,
      `SUMMARY:${icsEscape(title)}`,
      `DESCRIPTION:${icsEscape(details)}`,
      `URL:${BOOKING}`,
      'LOCATION:Aristocut Barbershop\\, Strada Nițu Vasile nr. 67\\, București',
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(title)}`, 'TRIGGER:PT10H', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'
    ].join('\r\n');
    return new Blob([body], { type: 'text/calendar;charset=utf-8' });
  };

  const googleCalendarUrl = (summary) => {
    const due = new Date(nextDue(summary));
    const { title, details } = reminderText(summary);
    const q = new URLSearchParams({
      action: 'TEMPLATE',
      text: title,
      dates: `${compact(due)}/${compact(new Date(due.getTime() + DAY))}`,
      details,
      location: 'Aristocut Barbershop, Strada Nițu Vasile nr. 67, București'
    });
    return `https://calendar.google.com/calendar/render?${q}`;
  };

  // ---------- Cache for the home page ----------

  const CACHE = 'aristocut.summary';
  const saveSummary = (s) => { try { localStorage.setItem(CACHE, JSON.stringify({ at: Date.now(), s })); } catch { /* private mode */ } };
  const cachedSummary = () => { try { return JSON.parse(localStorage.getItem(CACHE))?.s || null; } catch { return null; } };

  return {
    FRESHA, SERVICE, LEVEL, BONUS, MONTHS,
    date, longDate, fullDate, weeksAgo, weeks, daysSince, isDue, nextDue, rebook, bonusLine,
    icsFile, googleCalendarUrl, saveSummary, cachedSummary
  };
})();
