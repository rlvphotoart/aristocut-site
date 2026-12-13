// Live open/closed line based on the regular schedule (Europe/Bucharest).
// Regular hours: Tuesday–Saturday, 11:00–20:00. On public holidays and over the
// winter holidays the line shows a holiday notice.
(() => {
  const OPEN = 11 * 60;
  const CLOSE = 20 * 60;
  const OPEN_DAYS = new Set([2, 3, 4, 5, 6]); // 0 = duminică
  globalThis.AristoHours = Object.freeze({ open: OPEN, close: CLOSE, weekdays: Object.freeze([...OPEN_DAYS]) });
  if (typeof document === 'undefined') return;
  const lines = document.querySelectorAll('[data-open-status]');
  if (!lines.length) return;
  const DAY_NAMES = ['duminică', 'luni', 'marți', 'miercuri', 'joi', 'vineri', 'sâmbătă'];
  // Fixed-date Romanian public holidays (MM-DD). Easter and Rusalii move each year.
  const HOLIDAYS = new Set(['01-01', '01-02', '01-06', '01-07', '01-24', '05-01', '06-01', '08-15', '11-30', '12-01', '12-25', '12-26']);
  const isWinterBreak = (md) => md >= '12-24' || md <= '01-07';

  const parts = (date) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Bucharest', weekday: 'short', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(date).map(({ type, value }) => [type, value]));
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
    return { weekday, md: `${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
  };

  const render = () => {
    const now = parts(new Date());
    let text;
    let state;

    if (HOLIDAYS.has(now.md) || isWinterBreak(now.md)) {
      text = 'Sărbători · verifică orele disponibile';
      state = 'holiday';
    } else if (OPEN_DAYS.has(now.weekday) && now.minutes >= OPEN && now.minutes < CLOSE) {
      const left = CLOSE - now.minutes;
      text = left <= 60 ? `Deschis · încă ${left} min, până la 20:00` : 'Deschis acum · până la 20:00';
      state = 'open';
    } else {
      let offset = 0;
      let day = now.weekday;
      if (!(OPEN_DAYS.has(day) && now.minutes < OPEN)) {
        do { offset += 1; day = (day + 1) % 7; } while (!OPEN_DAYS.has(day));
      }
      const when = offset === 0 ? 'azi' : offset === 1 ? 'mâine' : DAY_NAMES[day];
      text = `Închis · deschidem ${when} la 11:00`;
      state = 'closed';
    }

    for (const line of lines) {
      line.textContent = text;
      line.dataset.state = state;
      line.hidden = false;
    }
  };

  render();
  setInterval(render, 60 * 1000);
})();
