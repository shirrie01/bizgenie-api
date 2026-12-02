'use strict';
// BG-ACC-01 lane D: the SINGLE seam between the still/carousel/audio tools and the hardened media sandbox (contract C1).
// D-2: production (bubblewrap) runs now go through src/media/hardenedSandbox.js run() / buildArgs() (argv[0] must be the bubblewrap binary, optional output-directory watcher,
// anchored bwrap:/prlimit: setup-failure classification, resource limits). The duplicated hand-rolled hardening argv and the unanchored stderr regex are gone.
// The ONLY non-C1 runner left is isolation 'local', which the tools allow solely with allowUnsandboxedForTests (disposable tests, injectable spawn); it never classifies stderr.
// Reviewed primitives are still re-exported from the video compositor (lane A owns that file; it is not edited here).
const { spawn: nodeSpawn } = require('node:child_process');
const { QuoteError } = require('../generation-quotes/service');
const hardened = require('../generation-quotes/ffmpegHybridCompositor');
const sandbox = require('./hardenedSandbox');

const { buildSandboxArgs, probeHardened, writeImmutableCopy, readRegularOutput, PROBE_LIMITS, FONT_ROOTS } = hardened;
const MiB = 1024 * 1024;
const fail = (code, status = 422) => { throw new QuoteError(code, status); };
const SAFE_PATH = /^\/[A-Za-z0-9/_.-]+$/;
const SAFE_ENV = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' });

// Read-only sandbox: every bind is read-only, /tmp is a tiny tmpfs, no writable host mount exists. Built by the C1 helper (byte-identical to the previous hand-rolled argv; pinned by test).
function buildReadOnlySandboxArgs({ bwrap = '/usr/bin/bwrap', files, command, tmpfsBytes = PROBE_LIMITS.tmpfsBytes }) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 8 || !Array.isArray(command) || command.length < 1) throw new TypeError('SANDBOX_ARGS_INVALID');
  for (const [host, inner] of files) if (!SAFE_PATH.test(host) || !/^\/in\/[A-Za-z0-9_.-]+$/.test(inner)) throw new TypeError('SANDBOX_ARGS_INVALID');
  return sandbox.buildArgs({ bwrap, dirs: ['/in'], binds: files.map(([host, inner]) => ({ host, inner })), tmpfsBytes, chdir: '/in', command });
}

// Test-only runner for isolation 'local' (the tools refuse it without allowUnsandboxedForTests). Never throws. 124 = timeout kill, 127 = spawn failure. Does NOT classify stderr.
function runLocalForTests(argv, { timeoutMs, env = SAFE_ENV, prlimit = '/usr/bin/prlimit', limits = {}, spawn = nodeSpawn, stdoutCap = 0 } = {}) {
  const L = { addressSpace: 3072 * MiB, cpuSeconds: 120, openFiles: 128, fileSize: 17 * MiB, ...limits };
  return new Promise((resolve) => {
    let child, head = '', tail = '', out = '', stopped = false, done = false;
    const finish = (code, extra = {}) => { if (done) return; done = true; const status = code === 127 ? 'unavailable' : code === 124 ? 'limit' : code === 0 ? 'ok' : 'invalid'; resolve({ status, code, stderr: head, tail, stdout: out, ...extra }); };
    const pre = [`--as=${L.addressSpace}`, `--cpu=${L.cpuSeconds}`, `--nofile=${L.openFiles}`, `--fsize=${L.fileSize}`, '--core=0', '--'];
    try { child = spawn(prlimit, [...pre, ...argv], { shell: false, stdio: ['ignore', stdoutCap ? 'pipe' : 'ignore', 'pipe'], env }); } catch { return finish(127, { stderr: 'spawn' }); }
    const timer = setTimeout(() => { stopped = true; try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    if (stdoutCap && child.stdout) child.stdout.on('data', (d) => { if (out.length + d.length > stdoutCap) { stopped = true; try { child.kill('SIGKILL'); } catch { /* gone */ } } else out += d; });
    if (child.stderr) child.stderr.on('data', (d) => { const x = String(d); if (head.length < 4096) head += x.slice(0, 4096 - head.length); tail = (tail + x).slice(-8192); });
    child.on('error', () => { clearTimeout(timer); finish(127, { stderr: 'spawn', tail: '', stdout: '' }); });
    child.on('close', (code) => { clearTimeout(timer); finish(stopped ? 124 : code); });
  });
}

// Runs argv under prlimit. Never throws for tool failures. Resolves { status: 'ok'|'unavailable'|'invalid'|'limit', code, stdout, stderr, tail }.
// isolation 'bubblewrap' (the default) delegates to hardenedSandbox.run(): argv[0] must equal `bwrap` (a non-bubblewrap argv REJECTS with SANDBOX_REQUIRED, never runs a host process),
// `watch` ({ dir, maxBytes, maxEntries }) kills the sandbox when the writable output directory outgrows its budget. Any other isolation except 'local' is refused.
async function runHardened(argv, { isolation = 'bubblewrap', bwrap = '/usr/bin/bwrap', timeoutMs, prlimit = '/usr/bin/prlimit', limits = {}, spawn, stdoutCap = 0, watch } = {}) {
  if (isolation === 'local') return runLocalForTests(argv, { timeoutMs, prlimit, limits, spawn, stdoutCap });
  if (isolation !== 'bubblewrap') throw new TypeError('SANDBOX_REQUIRED');
  const L = { addressSpace: 3072 * MiB, cpuSeconds: 120, openFiles: 128, fileSize: 17 * MiB, ...limits };
  const r = await sandbox.run({ argv, bwrap, prlimit, timeoutMs, stdoutCap, limits: L, ...(watch ? { watch } : {}) });
  return { status: r.status, code: r.code, stdout: r.stdout || '', stderr: r.stderr || '', tail: r.stderr || '' };
}
// Sandbox could not run (spawn failure, missing tool, namespace denial). Classification comes from run(): anchored, never a bare stderr search. isolation is kept for call-site compatibility.
const sandboxDenied = (res) => res.status === 'unavailable';

// Generic hardened inspection of ONE immutable private copy. Resolves { ok, stdout, tail } | { unavailable } | { invalid }. Never throws, never falls back to a host tool under bubblewrap.
async function inspectFileHardened({ file, innerName, command, isolation = 'bubblewrap', bwrap = '/usr/bin/bwrap', prlimit = '/usr/bin/prlimit', timeoutMs = PROBE_LIMITS.timeoutMs, stdoutCap = PROBE_LIMITS.stdoutBytes, spawn, cpuSeconds = PROBE_LIMITS.cpuSeconds }) {
  const inner = `/in/${innerName}`;
  const argv = isolation === 'local' ? command(file) : buildReadOnlySandboxArgs({ bwrap, files: [[file, inner]], command: command(inner) });
  let res; try { res = await runHardened(argv, { isolation, bwrap, timeoutMs, prlimit, spawn, stdoutCap, limits: { addressSpace: PROBE_LIMITS.addressSpace, cpuSeconds, openFiles: PROBE_LIMITS.openFiles, fileSize: PROBE_LIMITS.fileSize } }); } catch { return { unavailable: true }; }
  if (sandboxDenied(res)) return { unavailable: true };
  if (res.status !== 'ok') return { invalid: true };
  return { ok: true, stdout: res.stdout, tail: res.tail };
}
// ffprobe JSON for one image/audio file with a caller-chosen demuxer whitelist (file protocol only, drefs off, bounded allocation).
async function probeFileHardened({ file, innerName, formats, ffprobe = '/usr/bin/ffprobe', ...rest }) {
  if (!/^[a-z0-9_,]+$/.test(formats)) throw new TypeError('PROBE_FORMATS_INVALID');
  const command = (p) => [ffprobe, '-v', 'error', '-max_alloc', '16777216', '-threads', '1', '-protocol_whitelist', 'file', '-format_whitelist', formats, '-print_format', 'json', '-show_format', '-show_streams', p];
  const r = await inspectFileHardened({ file, innerName, command, ...rest });
  if (!r.ok) return r;
  try { const info = JSON.parse(r.stdout); return info && typeof info === 'object' && !Array.isArray(info) ? { ok: true, info } : { invalid: true }; } catch { return { invalid: true }; }
}

module.exports = { buildSandboxArgs, probeHardened, writeImmutableCopy, readRegularOutput, PROBE_LIMITS, FONT_ROOTS, buildReadOnlySandboxArgs, runHardened, inspectFileHardened, probeFileHardened, sandboxDenied, fail, SAFE_ENV, MiB };
