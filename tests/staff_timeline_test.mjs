import assert from 'node:assert/strict';
import test from 'node:test';
import '../dist/hours.js';
import '../dist/staff-timeline.js';

const timeline = globalThis.AristoTimeline;

test('quarter hours snap within the salon grid', () => {
  assert.equal(timeline?.position(675, 660), 22);
  assert.equal(timeline.slotAt(21, 660, 1200, 15), 675);
  assert.equal(timeline.slotAt(792, 660, 1200, 15), 1185);
  assert.equal(timeline.slotAt(22, 670, 1210, 15), 685);
});

test('overlap groups share lanes and release them at touching endpoints', () => {
  const events = [{ start: 660, end: 720 }, { start: 675, end: 705 }, { start: 720, end: 750 }];
  assert.deepEqual(timeline?.layout(events, 660, 1200).map(({ lane, lanes }) => [lane, lanes]),
    [[0, 2], [1, 2], [0, 1]]);
});

test('closed days retain regular grid bounds; server settings may override', () => {
  assert.deepEqual(timeline?.bounds('2026-12-13'), { open: 660, close: 1200, closed: true, step: 15 });
  assert.deepEqual(timeline.bounds('2026-12-15', { opens: '10:00:00', closes: '18:00:00' }),
    { open: 600, close: 1080, closed: false, step: 15 });
});

test('booking actions route to QR or the existing RPC with the expected arguments', () => {
  const entry = { id: 21, status: 'booked' };
  const calls = [];
  const handlers = { scan: (a) => calls.push(['qr', a.id]), rpc: (...args) => calls.push(args) };
  assert.deepEqual(timeline?.actions(entry), ['scan', 'move', 'cancelled', 'no_show']);
  assert.deepEqual(timeline.actions({ ...entry, status: 'cancelled' }), ['booked']);
  timeline.runAction('scan', entry, handlers);
  timeline.runAction('cancelled', entry, handlers);
  timeline.runAction('booked', { ...entry, status: 'cancelled' }, handlers);
  timeline.runAction('unblock', { ...entry, status: 'block' }, handlers);
  assert.throws(() => timeline.runAction('done', entry, handlers));
  assert.deepEqual(calls, [
    ['qr', 21],
    ['staff_set_status', { p_id: 21, p_status: 'cancelled' }],
    ['staff_set_status', { p_id: 21, p_status: 'booked' }],
    ['staff_unblock', { p_id: 21 }]
  ]);
});

test('manual bookings omit the note, while blocks keep their reason', () => {
  assert.deepEqual(timeline?.formRequest('agenda-book', { barber: 'b', service: 'cut', start: 'date', guest: 'Test', note: 'ignored' }),
    ['staff_book', { p_barber: 'b', p_service: 'cut', p_start: 'date', p_guest_name: 'Test' }]);
  assert.deepEqual(timeline.formRequest('agenda-block', { barber: 'b', start: 'from', end: 'to', note: 'Pauză' }),
    ['staff_block', { p_barber: 'b', p_from: 'from', p_to: 'to', p_note: 'Pauză' }]);
  assert.deepEqual(timeline.formRequest('move', { id: 21, barber: 'b', start: 'date' }),
    ['staff_move', { p_id: 21, p_start: 'date', p_barber: 'b' }]);
});
