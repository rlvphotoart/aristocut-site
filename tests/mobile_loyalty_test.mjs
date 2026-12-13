import { readdirSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const asset = (name) => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');

test('client phone navigation and installed shortcut lead to internal booking', () => {
  for (const page of ['index', 'cont', 'certificat']) {
    assert.match(asset(page + '.html'), /class="tab-book" href="programare\.html"/);
  }
  assert.equal(JSON.parse(asset('manifest.webmanifest')).shortcuts[0].url, './programare.html');
});

test('confirmation ends with the loyalty result and has no style editor', () => {
  assert.match(asset('staff.js'), /result\.hidden = false/);
  assert.doesNotMatch(asset('staff.js'), /staff_save_style|staff_add_style_photo|openStyle/);
  assert.doesNotMatch(asset('staff.html'), /data-form="style"/);
});

test('camera decoder prefers native QR, then local jsQR, then typed code', async () => {
  const window = {};
  runInNewContext(asset('staff-qr.js'), { window });
  let loads = 0;
  const load = async () => { loads++; return () => 'fallback'; };
  const native = class { detect() {} };
  assert.equal((await window.StaffQR.chooseDecoder(native, load)).kind, 'native');
  assert.equal(loads, 0);
  assert.equal((await window.StaffQR.chooseDecoder(undefined, load)).kind, 'jsqr');
  assert.equal(loads, 1);
  assert.equal((await window.StaffQR.chooseDecoder(undefined, async () => { throw Error(); })).kind, 'typed');
});

test('Fresha appears only in the historical privacy notice', () => {
  const dist = new URL('../dist/', import.meta.url);
  for (const file of readdirSync(dist, { recursive: true })) {
    if (file === 'confidentialitate.html' || !/\.(?:html|js|webmanifest)$/i.test(file)) continue;
    assert.doesNotMatch(asset(file), /fresha/i, file);
  }
  assert.match(asset('confidentialitate.html'), /https:\/\/www\.fresha\.com\/legal\/privacy/);
});

test('only the scanner requests the fallback decoder, outside the install precache', async () => {
  assert.doesNotMatch(asset('sw.js'), /vendor\/jsQR/);
  assert.doesNotMatch(asset('staff.html'), /vendor\/jsQR/);

  const window = {};
  const requests = [];
  const document = {
    createElement: () => ({}),
    head: { append(script) { requests.push(script.src); window.jsQR = () => {}; script.onload(); } }
  };
  runInNewContext(asset('staff-qr.js'), { window, document });
  assert.deepEqual(requests, []);
  assert.equal((await window.StaffQR.chooseDecoder(undefined)).kind, 'jsqr');
  assert.deepEqual(requests, ['vendor/jsQR.js']);
});
