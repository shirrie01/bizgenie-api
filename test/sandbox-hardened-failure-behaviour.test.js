'use strict';
// BG-SANDBOX-FIX-02: BEHAVIOURAL tests of the hardened (bubblewrap) media isolation. child_process.spawn is replaced before the modules load, so nothing real runs and every spawned command is recorded.
// Proves: the exact hardened argument list (including the read-only /etc/alternatives bind), fail-closed results for namespace denial, missing tool, resource kill, timeout, spawn error and
// corrupt input, and that there is NEVER an unsandboxed fallback (every spawn is prlimit -> bwrap, exactly once, no retry with a direct ffprobe/ffmpeg).
const assert = require('node:assert/strict'); const { test } = require('node:test'); const cp = require('node:child_process'); const { EventEmitter } = require('node:events'); const fs = require('node:fs'); const path = require('node:path');
const MP4 = fs.readFileSync(path.join(__dirname, 'fixtures', 'video-inspection', 'silent-h264.mp4'));
function load(mod, behave) {
  const calls = []; const orig = cp.spawn; const stray = []; const origs = {}; for (const k of ['exec', 'execFile', 'execSync', 'execFileSync', 'spawnSync', 'fork']) { origs[k] = cp[k]; cp[k] = (...a) => { stray.push(k); throw new Error('unsandboxed child_process.' + k + ' must never be used'); }; }
  cp.spawn = (cmd, args, opts) => { calls.push({ cmd, args: [...args], opts }); if (behave === 'throw') throw new Error('spawn failed'); const ch = new EventEmitter(); ch.stdout = new EventEmitter(); ch.stderr = new EventEmitter(); ch.kill = () => { ch.killed = true; }; setImmediate(() => behave(ch)); return ch; };
  const file = require.resolve(mod); delete require.cache[file]; const m = require(file);
  return { m, calls, stray, restore() { cp.spawn = orig; for (const k of Object.keys(origs)) cp[k] = origs[k]; delete require.cache[file]; } };
}
const denial = (ch) => { ch.stderr.emit('data', Buffer.from('bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces.\n')); ch.emit('close', 1, null); };
const FLAGS = ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534', '--clearenv'];
const afterDash = (args) => args.slice(args.indexOf('--', args.indexOf('/usr/bin/bwrap')) + 1);
function assertHardened(call, tool) {
  assert.equal(call.cmd, '/usr/bin/prlimit'); const i = call.args.indexOf('/usr/bin/bwrap'); assert.ok(i > 0, 'bwrap wraps the tool'); for (const f of FLAGS) assert.ok(call.args.includes(f), f);
  const j = call.args.join(' '); assert.match(j, /--ro-bind \/etc\/alternatives \/etc\/alternatives/); assert.ok(!/ --bind /.test(j), 'no writable bind'); assert.ok(!/--share-net|--unshare-all --share/.test(j)); assert.equal(afterDash(call.args)[0], tool, 'the tool runs only after the sandbox options');
}
for (const [name, mod, make, tool] of [['inspection', '../src/media/videoInspection.js', (m) => m.createHardenedVideoInspector({ timeoutMs: 5000 }), '/usr/bin/ffprobe'], ['decode', '../src/media/videoDecode.js', (m) => m.createVideoDecodeCheck({ isolation: 'bubblewrap' }), '/usr/bin/ffmpeg']]) {
  const failure = name === 'inspection' ? { sandbox: 'INSPECTION_SANDBOX_UNAVAILABLE', tool: 'INSPECTION_TOOL_UNAVAILABLE', limit: 'INSPECTION_RESOURCE_LIMIT' } : { sandbox: 'DECODE_SANDBOX_UNAVAILABLE', tool: 'DECODE_SANDBOX_UNAVAILABLE', limit: 'DECODE_RESOURCE_LIMIT' };
  test(`${name}: namespace denial fails closed as unavailable with ONE sandboxed spawn and no unsandboxed retry`, async () => {
    const t = load(mod, denial); try { const r = await make(t.m)(MP4); assert.equal(r.status, 'unavailable'); assert.equal(r.reason, failure.sandbox); assert.equal(t.calls.length, 1); assertHardened(t.calls[0], tool); assert.ok(t.calls.every((c) => c.cmd === '/usr/bin/prlimit')); } finally { t.restore(); }
  });
  test(`${name}: a missing tool inside the sandbox (exit 127) is unavailable, never a pass and never retried outside`, async () => {
    const t = load(mod, (ch) => ch.emit('close', 127, null)); try { const r = await make(t.m)(MP4); assert.equal(r.status, 'unavailable'); assert.equal(r.reason, failure.tool); assert.equal(t.calls.length, 1); } finally { t.restore(); }
  });
  test(`${name}: a resource-limit kill (signal) is unavailable with the resource reason`, async () => {
    const t = load(mod, (ch) => ch.emit('close', null, 'SIGKILL')); try { const r = await make(t.m)(MP4); assert.equal(r.status, 'unavailable'); assert.equal(r.reason, failure.limit); } finally { t.restore(); }
  });
  test(`${name}: a spawn error is unavailable and a throw from spawn is unavailable (no fallback)`, async () => {
    const e = load(mod, (ch) => { ch.emit('error', new Error('ENOENT')); ch.emit('close', -2, null); }); try { const r = await make(e.m)(MP4); assert.equal(r.status, 'unavailable'); } finally { e.restore(); }
    const th = load(mod, 'throw'); try { const r = await make(th.m)(MP4); assert.equal(r.status, 'unavailable'); assert.equal(th.calls.length, 1); } finally { th.restore(); }
  });
  test(`${name}: a tool failure that is not a sandbox failure is INVALID input (exit 1, no bwrap/prlimit message), still one sandboxed spawn`, async () => {
    const t = load(mod, (ch) => { ch.stderr.emit('data', Buffer.from('moov atom not found\n')); ch.emit('close', 1, null); }); try { const r = await make(t.m)(MP4); assert.equal(r.status, 'invalid'); assert.equal(t.calls.length, 1); assertHardened(t.calls[0], tool); } finally { t.restore(); }
  });
  test(`${name}: the factory offers no way to downgrade: bubblewrap mode never spawns a bare tool`, async () => {
    const t = load(mod, denial); try { await make(t.m)(MP4); await make(t.m)(MP4); assert.equal(t.calls.length, 2); assert.ok(t.calls.every((c) => c.args.includes('/usr/bin/bwrap') && c.args.includes('--assert-userns-disabled'))); } finally { t.restore(); }
  });
}
test('decode: a clean exit with empty stderr inside the sandbox is the only success', async () => {
  const ok = load('../src/media/videoDecode.js', (ch) => ch.emit('close', 0, null)); try { const r = await ok.m.createVideoDecodeCheck({ isolation: 'bubblewrap' })(MP4); assert.equal(r.status, 'decoded'); assertHardened(ok.calls[0], '/usr/bin/ffmpeg'); } finally { ok.restore(); }
  const warn = load('../src/media/videoDecode.js', (ch) => { ch.stderr.emit('data', Buffer.from('[h264] error while decoding\n')); ch.emit('close', 0, null); }); try { const r = await warn.m.createVideoDecodeCheck({ isolation: 'bubblewrap' })(MP4); assert.equal(r.status, 'invalid'); } finally { warn.restore(); }
});

const { limits } = require('../src/media/inspectionLimits');
test('timeout: a hung sandboxed child is killed and reported as unavailable (inspection and decode), with one sandboxed spawn and no stray exec', async () => {
  const hang = (ch) => { ch.kill = () => { ch.killed = true; setImmediate(() => ch.emit('close', null, 'SIGKILL')); }; };
  const a = load('../src/media/videoInspection.js', hang); try { const r = await a.m.createHardenedVideoInspector({ timeoutMs: 20 })(MP4); assert.equal(r.status, 'unavailable'); assert.equal(r.reason, 'INSPECTION_TIMEOUT'); assert.equal(a.calls.length, 1); assert.equal(a.calls[0].cmd, '/usr/bin/prlimit'); assert.deepEqual(a.stray, []); } finally { a.restore(); }
  const b = load('../src/media/videoDecode.js', hang); try { const r = await b.m.createVideoDecodeCheck({ isolation: 'bubblewrap', timeoutMs: 20 })(MP4); assert.equal(r.status, 'unavailable'); assert.equal(r.reason, 'DECODE_TIMEOUT'); assert.equal(b.calls.length, 1); assert.deepEqual(b.stray, []); } finally { b.restore(); }
});
test('output limit: oversize probe output kills the sandboxed child and is unavailable, never parsed', async () => {
  const flood = (ch) => { ch.kill = () => { setImmediate(() => ch.emit('close', null, 'SIGKILL')); }; ch.stdout.emit('data', Buffer.alloc(limits.probe.maxOutputBytes + 1, 0x20)); };
  const t = load('../src/media/videoInspection.js', flood); try { const r = await t.m.createHardenedVideoInspector({ timeoutMs: 5000 })(MP4); assert.equal(r.status, 'unavailable'); assert.equal(r.reason, 'INSPECTION_OUTPUT_LIMIT'); assert.equal(t.calls.length, 1); } finally { t.restore(); }
});
test('no stray child_process use: no exec/execFile/spawnSync/fork on any failure path', async () => {
  for (const mod of ['../src/media/videoInspection.js', '../src/media/videoDecode.js']) for (const behave of [denial, (ch) => ch.emit('close', 127, null), 'throw']) {
    const t = load(mod, behave); try { const f = mod.includes('Inspection') ? t.m.createHardenedVideoInspector({ timeoutMs: 5000 }) : t.m.createVideoDecodeCheck({ isolation: 'bubblewrap' }); const r = await f(MP4); assert.equal(r.status, 'unavailable'); assert.deepEqual(t.stray, []); assert.ok(t.calls.every((c) => c.cmd === '/usr/bin/prlimit')); } finally { t.restore(); }
  }
});
for (const [mod, make] of [['../src/media/videoInspection.js', (m) => m.createHardenedVideoInspector({ timeoutMs: 5000 })], ['../src/media/videoDecode.js', (m) => m.createVideoDecodeCheck({ isolation: 'bubblewrap' })]]) {
  test(`bind regression (${mod.split('/').pop()}): /etc/alternatives is bound read-only exactly once, after /lib64, with no writable bind`, async () => {
    const t = load(mod, denial); try { await make(t.m)(MP4); const a = t.calls[0].args; const idx = a.reduce((n, v, i) => (v === '--ro-bind' && a[i + 1] === '/etc/alternatives' && a[i + 2] === '/etc/alternatives' ? [...n, i] : n), []); assert.equal(idx.length, 1); assert.ok(idx[0] > a.indexOf('/lib64')); assert.ok(!a.includes('--bind')); } finally { t.restore(); }
  });
}
