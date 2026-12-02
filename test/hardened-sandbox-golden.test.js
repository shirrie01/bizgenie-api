'use strict';
// BG-ACC-01 lane A, contract C1 refactor rule: every sandbox argument list must stay BYTE-IDENTICAL to the one captured BEFORE the refactor
// (test/fixtures/sandbox-args.golden.json, committed first). Nothing is executed: child_process.spawn is stubbed (see test/helpers/sandboxArgCapture.js).
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
const { captureAll } = require('./helpers/sandboxArgCapture');
const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sandbox-args.golden.json'), 'utf8'));
const have = fs.existsSync('/usr/bin/ffmpeg');
test('golden: compositor, probe, inspection and decode sandbox argument lists are byte-identical to the pre-refactor capture', { skip: !have }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-golden-')); const f = path.join(dir, 'g.mp4');
  try {
    execFileSync('/usr/bin/ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
    const now = await captureAll(fs.readFileSync(f));
    assert.deepEqual(Object.keys(now).sort(), Object.keys(golden).sort());
    for (const k of Object.keys(golden)) assert.equal(JSON.stringify(now[k]), JSON.stringify(golden[k]), k);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('golden fixture sanity: every sandbox list keeps the full hardening set and the read-only system binds', () => {
  for (const key of ['compositor_main_sandbox_args', 'compositor_probe_sandbox_args']) {
    const a = golden[key]; for (const f of ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--clearenv']) assert.ok(a.includes(f), `${key} ${f}`);
    for (const p of ['/usr', '/lib', '/lib64', '/etc/alternatives']) assert.ok(a.join(' ').includes(`--ro-bind ${p} ${p}`), `${key} ${p}`);
  }
});
