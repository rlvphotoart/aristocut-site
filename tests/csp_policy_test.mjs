import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Window } from 'happy-dom';

for (const file of ['staff.html', 'programare.html', 'cont.html']) {
  test(`${file}: security policy precedes resources and permits only required origins`, async t => {
    const window = new Window();
    t.after(() => window.happyDOM.close());
    const html = readFileSync('dist/' + file, 'utf8');
    window.document.write(html);
    const meta = window.document.querySelector('meta[http-equiv="Content-Security-Policy"]');
    assert.ok(meta, 'sensitive pages require a CSP');
    assert.ok(html.indexOf(meta.outerHTML) < html.search(/<(?:script|link|style)\b/i), 'CSP must precede all resources');
    const directives = Object.fromEntries(meta.content.split(';').filter(part => part.trim()).map(part => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }));
    assert.deepEqual(directives['default-src'], ["'self'"]);
    assert.deepEqual(directives['script-src'], ["'self'"]);
    assert.deepEqual(directives['style-src'], ["'self'"]);
    assert.deepEqual(directives['worker-src'], ["'self'"]);
    assert.deepEqual(directives['object-src'], ["'none'"]);
    assert.deepEqual(directives['frame-src'], ["'none'"]);
    assert.deepEqual(directives['base-uri'], ["'none'"]);
    assert.deepEqual(directives['form-action'], ["'self'"]);
    assert.deepEqual(directives['connect-src'], ["'self'", 'https://acsdgzkqitjlvmcsxiav.supabase.co', 'wss://acsdgzkqitjlvmcsxiav.supabase.co']);
    assert.ok(!meta.content.includes('unsafe-'));
    assert.ok(!('frame-ancestors' in directives), 'frame-ancestors requires an HTTP header');
    for (const script of window.document.scripts) {
      assert.ok(script.getAttribute('src'), 'executable inline scripts would be blocked');
    }
    assert.equal(window.document.querySelectorAll('[style]').length, 0, 'inline styles would be blocked');
    assert.equal(window.document.querySelector('meta[name="referrer"]')?.content, 'strict-origin-when-cross-origin');
  });
}
