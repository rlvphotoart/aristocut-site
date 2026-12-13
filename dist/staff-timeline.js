// Scheduling and action contracts shared by the staff UI and Node tests.
globalThis.AristoTimeline = (() => {
  const minutes = (time) => {
    const [hour, minute] = time.split(':').map(Number);
    return hour * 60 + minute;
  };
  const time = (minute) => [Math.floor(minute / 60), minute % 60].map((n) => String(n).padStart(2, '0')).join(':');
  const bounds = (date, settings = {}) => {
    const hours = globalThis.AristoHours;
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
    return {
      open: settings.opens ? minutes(settings.opens) : hours.open,
      close: settings.closes ? minutes(settings.closes) : hours.close,
      closed: settings.open_days ? !settings.open_days.includes(weekday || 7) : !hours.weekdays.includes(weekday),
      step: settings.step_min ?? 15
    };
  };
  const position = (minute, open) => (minute - open) * 88 / 60;
  const lastSlot = (open, close, step) => open + Math.floor((close - open - 1) / step) * step;
  const slotAt = (pixels, open, close, step) =>
    Math.max(open, Math.min(lastSlot(open, close, step), open + Math.round(pixels * 60 / 88 / step) * step));
  const layout = (entries, open, close) => {
    // Give short events a full touch target and reserve its space in the lane allocator.
    const minDuration = 30;
    const visible = entries.filter(({ start, end }) => end > open && start < close).map((entry) => {
      const start = Math.min(Math.max(entry.start, open), close - minDuration);
      return { ...entry, displayStart: start, displayEnd: Math.min(close, Math.max(entry.end, start + minDuration)) };
    }).sort((a, b) => a.displayStart - b.displayStart || b.displayEnd - a.displayEnd);
    let ends = [];
    let group = [];
    const sizeGroup = () => group.forEach((card) => { card.lanes = ends.length; });
    for (const card of visible) {
      if (ends.every((end) => end <= card.displayStart)) {
        sizeGroup();
        group = [];
        ends = [];
      }
      const lane = ends.findIndex((end) => end <= card.displayStart);
      card.lane = lane < 0 ? ends.length : lane;
      ends[card.lane] = card.displayEnd;
      group.push(card);
    }
    sizeGroup();
    return visible;
  };
  const actions = (entry) => {
    if (entry.status === 'block') return ['unblock'];
    if (entry.status === 'booked') return ['scan', 'move', 'cancelled', 'no_show'];
    return ['booked'];
  };
  const runAction = (action, entry, { rpc, scan, move }) => {
    if (!actions(entry).includes(action)) throw new Error('Acțiunea nu este disponibilă.');
    if (action === 'scan') return scan(entry);
    if (action === 'move') return move(entry);
    if (action === 'unblock') return rpc('staff_unblock', { p_id: entry.id });
    return rpc('staff_set_status', { p_id: entry.id, p_status: action });
  };
  const formRequest = (form, { id, barber, service, start, end, guest, note }) => {
    if (form === 'agenda-book') return ['staff_book', { p_barber: barber, p_service: service, p_start: start, p_guest_name: guest }];
    if (form === 'agenda-block') return ['staff_block', { p_barber: barber, p_from: start, p_to: end, p_note: note || null }];
    return ['staff_move', { p_id: id, p_start: start, p_barber: barber }];
  };
  return { minutes, time, bounds, position, lastSlot, slotAt, layout, actions, runAction, formRequest };
})();
