'use strict';
// BG-ACC-01 lane A, contract C1: unit tests for src/media/hardenedSandbox.js. No real sandbox, network or provider is used: bwrap/prlimit are replaced by tiny shell stubs in a temp directory.
const { test, after } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
const sb = require('../src/media/hardenedSandbox');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-hs-test-')); after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const tool = (name, body) => { const f = path.join(tmp, `${name}-${Math.random().toString(36).slice(2)}`); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; };
const PASS = 'while [ "$1" != "--" ]; do shift; done; shift; exec "$@"'; // prlimit stub: skip its options, exec the rest
const base = { tmpfsBytes: 1048576, command: ['/usr/bin/ffprobe', '-version'] };

test('buildArgs: exact hardening set in contract order, read-only system binds, tmpfs, clean env, command last', () => {
  const a = sb.buildArgs({ ...base });
  assert.deepEqual(a, ['/usr/bin/bwrap', '--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--ro-bind', '/etc/alternatives', '/etc/alternatives', '--proc', '/proc', '--dev', '/dev', '--size', '1048576', '--tmpfs', '/tmp',
    '--clearenv', '--setenv', 'LANG', 'C', '--setenv', 'LC_ALL', 'C', '--', '/usr/bin/ffprobe', '-version']);
});
test('buildArgs: NO writable bind unless writable is passed explicitly; binds are read-only; order is dirs, ro binds, writable, chdir', () => {
  const none = sb.buildArgs({ ...base, binds: [{ host: '/h/a', inner: '/in/a' }], dirs: ['/in'] });
  for (const f of ['--bind', '--bind-try', '--dev-bind', '--chmod', '--remount-ro', '--overlay']) assert.ok(!none.includes(f), f);
  assert.equal(none.filter((x) => x === '--ro-bind').length, 5);
  const w = sb.buildArgs({ ...base, binds: [{ host: '/h/a', inner: '/in/a' }], writable: [{ host: '/h/out', inner: '/out' }], dirs: ['/in', '/out'], chdir: '/out' });
  assert.equal(w.filter((x) => x === '--bind').length, 1); const j = w.join(' ');
  assert.ok(j.indexOf('--dir /in') < j.indexOf('--ro-bind /h/a') && j.indexOf('--ro-bind /h/a') < j.indexOf('--bind /h/out /out') && j.indexOf('--bind /h/out /out') < j.indexOf('--chdir /out') && j.indexOf('--chdir /out') < j.indexOf('--clearenv'));
});
test('buildArgs: refuses malformed input (relative or NUL paths, bad sizes, empty or non-string command, root uid, non-array lists)', () => {
  const bads = [{ tmpfsBytes: 0 }, { tmpfsBytes: 1.5 }, { tmpfsBytes: 1 << 30 }, { tmpfsBytes: undefined }, { command: [] }, { command: 'ffprobe' }, { command: ['a', 3] }, { command: ['a\0b'] }, { uid: 0 }, { gid: 0 }, { uid: 'x' },
    { binds: [{ host: 'rel', inner: '/in/a' }] }, { binds: [{ host: '/h/a', inner: 'rel' }] }, { binds: [{ host: '/h/a\0', inner: '/in/a' }] }, { binds: [['/h/a', '/in/a']] }, { binds: 'x' }, { writable: [{ host: '/h', inner: '' }] }, { dirs: ['in'] }, { chdir: 'rel' }, { bwrap: 'bwrap' }];
  for (const b of bads) assert.throws(() => sb.buildArgs({ ...base, ...b }), /SANDBOX_ARGS_INVALID/, JSON.stringify(b));
});
test('buildArgs: custom uid/gid and bwrap path are honoured; the helper exposes no local or unsandboxed mode', () => {
  const a = sb.buildArgs({ ...base, uid: 1234, gid: 4321, bwrap: '/opt/bwrap' }); assert.equal(a[0], '/opt/bwrap'); assert.equal(a[a.indexOf('--uid') + 1], '1234'); assert.equal(a[a.indexOf('--gid') + 1], '4321');
  assert.deepEqual(Object.keys(sb).filter((k) => /local|unsandboxed|insecure|test/i.test(k)), []);
});

const prl = tool('prlimit', PASS); const run = (o) => sb.run({ argv: [o.bwrap, '--', ...(o.cmd || [])], bwrap: o.bwrap, prlimit: o.prlimit || prl, timeoutMs: o.timeoutMs || 2000, ...o.extra });
test('run: ok on a clean exit; stdout is returned only when a cap is requested; the environment is the fixed minimal one', async () => {
  const bw = tool('bwrap', 'echo hello; echo "$PATH|$LANG|$HOME|$SECRET" >&2; exit 0');
  const quiet = await run({ bwrap: bw }); assert.equal(quiet.status, 'ok'); assert.equal(quiet.code, 0); assert.equal(quiet.stdout, '');
  process.env.SECRET = 'leak'; const loud = await run({ bwrap: bw, extra: { stdoutCap: 1024 } }); delete process.env.SECRET; assert.equal(loud.status, 'ok'); assert.equal(loud.stdout.trim(), 'hello'); assert.equal(loud.stderr.trim(), '/usr/bin:/bin|C||');
});
test('run: expectJson returns the parsed object; arrays, scalars, garbage and empty output are invalid', async () => {
  const j = (body) => tool('bwrap', body); const o = { extra: { stdoutCap: 4096, expectJson: true } };
  const good = await run({ bwrap: j(`echo '{"a":1}'`), ...o }); assert.equal(good.status, 'ok'); assert.deepEqual(good.json, { a: 1 });
  for (const body of [`echo '[1]'`, `echo 5`, `echo null`, 'echo nope', 'exit 0']) assert.equal((await run({ bwrap: j(body), ...o })).status, 'invalid', body);
});
test('run: namespace denial, missing tools and spawn failure are unavailable (and the stub tool behind the sandbox never runs)', async () => {
  const marker = path.join(tmp, 'ran-' + Math.random().toString(36).slice(2));
  const denied = tool('bwrap-denied', `echo "bwrap: No permissions to create new namespace" >&2; exit 1`);
  assert.equal((await run({ bwrap: denied })).status, 'unavailable'); assert.equal((await run({ bwrap: '/nonexistent/bwrap' })).status, 'unavailable');
  assert.equal((await run({ bwrap: tool('bwrap', `touch ${marker}`), prlimit: '/nonexistent/prlimit' })).status, 'unavailable'); assert.ok(!fs.existsSync(marker));
  assert.equal((await run({ bwrap: tool('bwrap-127', 'exit 127') })).status, 'unavailable');
  assert.equal((await run({ bwrap: tool('bwrap-pr', 'echo "prlimit: failed to set the AS resource limit" >&2; exit 1') })).status, 'unavailable');
});
test('run: bad exit is invalid; timeout, output over the cap and a kill signal are limit', async () => {
  assert.equal((await run({ bwrap: tool('bwrap', 'exit 3') })).status, 'invalid'); assert.equal((await run({ bwrap: tool('bwrap', 'exit 3') })).code, 3);
  const slow = await run({ bwrap: tool('bwrap', 'sleep 5'), timeoutMs: 300 }); assert.equal(slow.status, 'limit'); assert.equal(slow.code, 124);
  const huge = await run({ bwrap: tool('bwrap', 'yes AAAAAAAAAAAAAAAAAAAAAAAA | head -c 600000'), extra: { stdoutCap: 4096 } }); assert.equal(huge.status, 'limit'); assert.equal(huge.stdout, '');
  assert.equal((await run({ bwrap: tool('bwrap', 'kill -9 $$') })).status, 'limit');
});
test('run: refuses any argv that is not the bubblewrap binary (no local mode, nothing executes) and malformed options', async () => {
  const marker = path.join(tmp, 'host-ran-' + Math.random().toString(36).slice(2)); const host = tool('ffmpeg', `touch ${marker}`);
  await assert.rejects(sb.run({ argv: [host, '-version'], timeoutMs: 1000 }), /SANDBOX_REQUIRED/); await assert.rejects(sb.run({ argv: [host], bwrap: '/usr/bin/bwrap', timeoutMs: 1000 }), /SANDBOX_REQUIRED/);
  await assert.rejects(sb.run({ argv: 'x', timeoutMs: 1000 }), /SANDBOX_REQUIRED/); await assert.rejects(sb.run({}), /SANDBOX_REQUIRED/); assert.ok(!fs.existsSync(marker));
  const argv = ['/usr/bin/bwrap']; for (const o of [{ timeoutMs: 0 }, { timeoutMs: 1.5 }, { timeoutMs: 1000, stdoutCap: -1 }, { timeoutMs: 1000, limits: { cpuSeconds: 0 } }]) await assert.rejects(sb.run({ argv, ...o }), /SANDBOX_ARGS_INVALID/, JSON.stringify(o));
});
test('run: resource limits reach prlimit exactly (address space, cpu, open files, file size, no core dumps)', async () => {
  const seen = path.join(tmp, 'prlimit-args-' + Math.random().toString(36).slice(2)); const rec = tool('prlimit-rec', `echo "$@" > ${seen}; ${PASS}`);
  await run({ bwrap: tool('bwrap', 'exit 0'), prlimit: rec, extra: { limits: { addressSpace: 123456, cpuSeconds: 7, openFiles: 33, fileSize: 999 } } });
  assert.match(fs.readFileSync(seen, 'utf8'), /^--as=123456 --cpu=7 --nofile=33 --fsize=999 --core=0 -- /);
});

test('writeImmutableCopy: exclusive 0444 single-link private copy in a 0700 directory; bounded; never follows a planted link; second copy refused', async () => {
  const d = fs.mkdtempSync(path.join(tmp, 'imm-')); const f = await sb.writeImmutableCopy(d, Buffer.alloc(2048, 1), 4096); const st = fs.lstatSync(f);
  assert.ok(st.isFile() && st.nlink === 1 && (st.mode & 0o777) === 0o444 && st.size === 2048); assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700); assert.equal(path.basename(f), 'verify.mp4');
  const d2 = fs.mkdtempSync(path.join(tmp, 'imm-')); fs.symlinkSync(path.join(d, 'verify'), path.join(d2, 'verify')); const code = (e) => e.code === 'SANDBOX_COPY_INVALID';
  await assert.rejects(sb.writeImmutableCopy(d2, Buffer.alloc(2048), 4096), code); await assert.rejects(sb.writeImmutableCopy(d, Buffer.alloc(2048), 4096), code);
  for (const b of [Buffer.alloc(0), Buffer.alloc(5000), 'x', null]) await assert.rejects(sb.writeImmutableCopy(fs.mkdtempSync(path.join(tmp, 'imm-')), b, 4096), code);
  const named = await sb.writeImmutableCopy(fs.mkdtempSync(path.join(tmp, 'imm-')), Buffer.alloc(8, 2), 16, { dirName: 'png', fileName: 'x.png' }); assert.equal(path.basename(named), 'x.png');
  for (const o of [{ dirName: '../x' }, { fileName: 'a/b' }, { fileName: '' }, { dirName: '.hidden' }]) await assert.rejects(sb.writeImmutableCopy(fs.mkdtempSync(path.join(tmp, 'imm-')), Buffer.alloc(8), 16, o), code, JSON.stringify(o));
});
test('readRegularFile: only a regular single-link file within the limit; symlinks, directories, FIFOs, hardlinks, empty and oversized files are refused', async () => {
  const d = fs.mkdtempSync(path.join(tmp, 'rd-')); const ok = path.join(d, 'ok.bin'); fs.writeFileSync(ok, Buffer.from('abc')); assert.deepEqual(await sb.readRegularFile(ok, 10), Buffer.from('abc'));
  const code = (e) => e.code === 'SANDBOX_FILE_INVALID'; fs.symlinkSync(ok, path.join(d, 'link')); fs.linkSync(ok, path.join(d, 'hard')); fs.writeFileSync(path.join(d, 'empty'), ''); fs.writeFileSync(path.join(d, 'big'), Buffer.alloc(100)); execFileSync('/usr/bin/mkfifo', [path.join(d, 'fifo')]);
  for (const n of ['link', 'hard', 'empty', 'big', 'fifo', 'missing']) await assert.rejects(sb.readRegularFile(path.join(d, n), n === 'big' ? 50 : 10), code, n);
  await assert.rejects(sb.readRegularFile(d, 10), code, 'directory'); fs.rmSync(path.join(d, 'hard'));
});
