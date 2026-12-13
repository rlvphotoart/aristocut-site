import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Window } from 'happy-dom';

const date = '2026-12-15';
const barbers = [{ id: 'b1', name: 'Frizer Test', me: true }];
const appointment = {
  id: 2, barber_id: 'b1', barber: 'Frizer Test', client: 'Client Test',
  time: '12:00', end_time: '12:45', at: date + 'T12:00:00+02:00',
  ends: date + 'T12:45:00+02:00', service_name: 'Tuns', status: 'booked'
};

const scenarios = [
  ['agenda-book', 'staff_book', {
    p_barber: 'b1', p_service: 'cut', p_start: date + 'T11:30:00+02:00', p_guest_name: 'Client Nou'
  }, ({ click, step, document }) => {
    click('[data-agenda-add]');
    document.querySelector('#ab-guest').value = ' Client Nou ';
    document.querySelector('#ab-service').value = 'cut';
    step('book-time', 1, '11:30');
    step('book-time', -1, '11:15');
    step('book-time', 1, '11:30');
  }],
  ['agenda-block', 'staff_block', {
    p_barber: 'b1', p_from: date + 'T11:30:00+02:00',
    p_to: date + 'T11:45:00+02:00', p_note: 'Pauză'
  }, ({ click, step, document }) => {
    click('[data-agenda-add]');
    click('[data-add-mode="agenda-block"]');
    document.querySelector('#bl-note').value = 'Pauză';
    step('block-from', 1, '11:30');
    step('block-to', 1, '11:45');
    step('block-to', 1, '12:00');
    step('block-to', -1, '11:45');
    assert.equal(document.querySelector('[data-step="book-time"] output').textContent, '11:15');
  }],
  ['move', 'staff_move', {
    p_id: 2, p_barber: 'b1', p_start: '2026-12-16T11:45:00+02:00'
  }, ({ click, step, document }) => {
    click('[data-entry="booking-2"]');
    const move = [...document.querySelectorAll('[data-booking-details] button')]
      .find((button) => button.textContent === 'Mută');
    move.click();
    click('[data-step="move-day"] [data-delta="1"]');
    click('[data-step="move-day"] [data-delta="-1"]');
    click('[data-step="move-day"] [data-delta="1"]');
    step('move-time', 1, '12:15');
    step('move-time', -1, '12:00');
    step('move-time', -1, '11:45');
  }]
];

for (const [mode, rpc, args, interact] of scenarios) {
  test(`${mode} steppers submit the selected values`, async (t) => {
    const browser = new Window({ settings: { disableJavaScriptEvaluation: false } });
    t.after(() => browser.happyDOM.close());
    const { document } = browser;
    document.write(readFileSync('dist/staff.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ''));
    browser.eval(`
      const RealDate = Date;
      window.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : ['2026-12-15T09:15:00Z'])); }
      };
    `);
    const submissions = [];
    browser.Supa = {
      configured: true, mode: { set() {} }, consumeRedirect() {}, session: () => ({ user: {} }),
      selectPublic: async () => [{ code: 'cut', name: 'Tuns', minutes: 45 }],
      async rpc(name, payload) {
        if (name === 'is_staff') return true;
        if (name === 'staff_list') return barbers;
        if (name === 'my_mailbox') return null;
        if (name === 'staff_agenda') return { barbers, appointments: [appointment], blocks: [] };
        if (['staff_book', 'staff_block', 'staff_move'].includes(name)) {
          submissions.push([name, structuredClone(payload)]);
        }
        return {};
      }
    };
    for (const script of ['ui', 'club', 'hours', 'staff-timeline', 'staff-agenda', 'staff-qr', 'staff']) {
      browser.eval(readFileSync(`dist/${script}.js`, 'utf8'));
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    const click = (selector) => {
      const button = document.querySelector(selector);
      assert.ok(button, `Missing ${selector}`);
      button.click();
    };
    const step = (name, delta, expected) => {
      const control = `[data-step="${name}"]`;
      click(`${control} [data-delta="${delta}"]`);
      assert.equal(document.querySelector(`${control} output`).textContent, expected);
    };
    click('[data-desk-tab="agenda"]');
    interact({ click, step, document });
    click(`[data-form="${mode}"] button[type="submit"]`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(submissions, [[rpc, args]]);
    assert.equal(document.querySelector('[data-agenda-sheet]').open, false);
  });
}
