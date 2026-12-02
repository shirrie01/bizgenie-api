'use strict';
// BG-ACCELERATION-01 lane A, contract C1: the ONE bubblewrap hardening helper for sandboxed media tools.
// Extracted from the production compositor (#275/#282): the hardening set, the read-only system binds, the prlimit wrapper, the fail-closed result classification, the
// immutable private copy and the O_NOFOLLOW regular-file reader live here once, and consumers (compositor, and later lanes B/C/D) reuse them.
//   buildArgs()          -> argv for /usr/bin/bwrap (exact hardening flags; read-only /usr /lib /lib64 /etc/alternatives; NO writable bind unless `writable` is passed).
//   run()                -> { status: 'ok' | 'unavailable' | 'invalid' | 'limit', code, stdout, stderr }.
//   writeImmutableCopy() -> exclusive-created 0444 single-link private copy.   readRegularFile() -> O_NOFOLLOW regular single-link read.
// There is NO local, unsandboxed or "test" mode in this module: run() refuses (rejects) any argv whose program is not the bubblewrap binary, and a missing sandbox is `unavailable`,
// never a fallback. No network, no shell, fixed minimal environment. Nothing here is wired into a route or a job.
// HOST REQUIREMENTS (BG-ACC-01 lane A-2, review item M3). This helper bounds what it can from the host side (prlimit address space / cpu / open files / per-file size, optional --nproc, a 1-4 MiB tmpfs /tmp,
// an optional watcher that kills the sandbox when the writable output directory grows past a byte or entry budget, a timeout). It does NOT and cannot provide, and the deploying runtime MUST:
//   1. a pid / process-count limit for the container (cgroup pids.max or the platform's equivalent; RLIMIT_NPROC is per real UID host-wide so it is opt-in via limits.processes, never defaulted);
//   2. a memory limit for the container (the tmpfs /tmp, the --dev tmpfs and the root tmpfs of the sandbox are memory; only /tmp is size-capped here);
//   3. a disk quota or a size-limited filesystem under os.tmpdir() (the writable output bind is host disk; the watcher is a poll, so a burst between polls is bounded only by --fsize x the entry budget);
//   4. user namespaces permitted for bubblewrap (otherwise every run is `unavailable`, fail closed), and ideally a seccomp profile at the container level. No bwrap --seccomp filter is passed: that needs a
//      pre-compiled BPF program handed over by file descriptor, which this argv-only helper (and its golden argv) does not carry. DEFERRED, see the lane A-2 report.
const { spawn } = require('node:child_process');
const { mkdirExact, mkdtempExact, writeFileExact } = require('./exactFs');
const { constants: FS } = require('node:fs');
const { mkdir, writeFile, lstat, open, readdir } = require('node:fs/promises');
const path = require('node:path');

const MiB = 1024 * 1024;
const BWRAP = '/usr/bin/bwrap';
const PRLIMIT = '/usr/bin/prlimit';
const NOBODY = 65534;
const RO_SYSTEM_BINDS = Object.freeze(['/usr', '/lib', '/lib64', '/etc/alternatives']);
const DEFAULT_LIMITS = Object.freeze({ addressSpace: 1024 * MiB, cpuSeconds: 10, openFiles: 64, fileSize: 1 * MiB });
const STDERR_CAP = 4096;
// bwrap/prlimit setup failures are one short line that STARTS the stderr ("bwrap: ..."). A hostile tool printing the text later, or over several lines, must not turn a permanent refusal into a retryable `unavailable` (review m4; partial: a hostile tool that prints exactly one such line first still can).
const SETUP_FAILURE = /^(?:bwrap|prlimit): [^\n]{0,300}\n?$/;
const HOST_REQUIREMENTS = Object.freeze(['container pid limit', 'container memory limit', 'disk quota under tmpdir', 'user namespaces for bubblewrap', 'seccomp at the container level (no bwrap --seccomp filter is passed)']);
const RUN_ENV = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' });

class HardenedSandboxError extends Error { constructor(code) { super(code); this.name = 'HardenedSandboxError'; this.code = code; } }
const bad = (what) => { throw new TypeError(`SANDBOX_ARGS_INVALID:${what}`); };
const absPath = (p) => typeof p === 'string' && p.startsWith('/') && p.length > 1 && !p.includes('\0');
const checkBinds = (list, name) => { if (!Array.isArray(list)) bad(name); for (const b of list) if (!b || typeof b !== 'object' || !absPath(b.host) || !absPath(b.inner)) bad(name); return list; };

// Pure. The bubblewrap argv. Order is part of the contract (golden tests): hardening, read-only system binds, proc/dev/tmpfs, private dirs, read-only binds, writable binds, chdir, clean env, `--`, command.
function buildArgs({ binds = [], writable = [], dirs = [], tmpfsBytes, command, chdir, uid = NOBODY, gid = NOBODY, bwrap = BWRAP } = {}) {
  if (!absPath(bwrap)) bad('bwrap');
  if (!Number.isInteger(tmpfsBytes) || tmpfsBytes < 1 || tmpfsBytes > 64 * MiB) bad('tmpfsBytes');
  if (!Array.isArray(command) || command.length < 1 || command.some((c) => typeof c !== 'string' || c.includes('\0'))) bad('command');
  if (!Number.isInteger(uid) || !Number.isInteger(gid) || uid < 1 || gid < 1) bad('uid');
  if (!Array.isArray(dirs) || dirs.some((d) => !absPath(d))) bad('dirs');
  if (chdir !== undefined && !absPath(chdir)) bad('chdir');
  checkBinds(binds, 'binds'); checkBinds(writable, 'writable');
  const a = [bwrap, '--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', String(uid), '--gid', String(gid)];
  for (const p of RO_SYSTEM_BINDS) a.push('--ro-bind', p, p);
  a.push('--proc', '/proc', '--dev', '/dev', '--size', String(tmpfsBytes), '--tmpfs', '/tmp');
  for (const d of dirs) a.push('--dir', d);
  for (const b of binds) a.push('--ro-bind', b.host, b.inner);
  for (const b of writable) a.push('--bind', b.host, b.inner);
  if (chdir !== undefined) a.push('--chdir', chdir);
  a.push('--clearenv', '--setenv', 'LANG', 'C', '--setenv', 'LC_ALL', 'C', '--', ...command);
  return a;
}

const prlimitArgs = (l) => [`--as=${l.addressSpace}`, `--cpu=${l.cpuSeconds}`, `--nofile=${l.openFiles}`, `--fsize=${l.fileSize}`, '--core=0', ...(l.processes === undefined ? [] : [`--nproc=${l.processes}`]), '--'];
function checkLimits(limits) {
  const l = { ...DEFAULT_LIMITS, ...(limits || {}) };
  for (const k of ['addressSpace', 'cpuSeconds', 'openFiles', 'fileSize']) if (!Number.isInteger(l[k]) || l[k] < 1) bad(`limits.${k}`);
  if (l.processes !== undefined && (!Number.isInteger(l.processes) || l.processes < 1 || l.processes > 4096)) bad('limits.processes');
  return l;
}

// Bounded scan of a writable output directory: counts entries and bytes (lstat, never follows links), depth 3, gives up past the budget. Returns { entries, bytes, over }.
async function scanDir(dir, { maxEntries, maxBytes }) {
  const r = { entries: 0, bytes: 0, over: false };
  const walk = async (d, depth) => {
    let names; try { names = await readdir(d); } catch { return; }
    for (const n of names) {
      if (r.over) return; r.entries += 1; if (r.entries > maxEntries) { r.over = true; return; }
      let st; try { st = await lstat(path.join(d, n)); } catch { continue; }
      r.bytes += st.isFile() ? st.size : 0; if (r.bytes > maxBytes) { r.over = true; return; }
      if (st.isDirectory()) { if (depth >= 3) { r.over = true; return; } await walk(path.join(d, n), depth + 1); }
    }
  };
  await walk(dir, 1); return r;
}
function checkWatch(w) {
  if (w === undefined) return null;
  if (!w || typeof w !== 'object' || !absPath(w.dir) || !Number.isInteger(w.maxBytes) || w.maxBytes < 1 || !Number.isInteger(w.maxEntries) || w.maxEntries < 1 || w.maxEntries > 1024 || (w.intervalMs !== undefined && (!Number.isInteger(w.intervalMs) || w.intervalMs < 10 || w.intervalMs > 5000))) bad('watch');
  return { dir: w.dir, maxBytes: w.maxBytes, maxEntries: w.maxEntries, intervalMs: w.intervalMs || 200 };
}

// Runs a bubblewrap argv (from buildArgs) under prlimit. Never throws for tool failures; every failure maps to a status:
//   unavailable: spawn failure, prlimit/bwrap missing (exit 127), namespace denial (bwrap:/prlimit: on stderr)  -> caller must fail closed and may retry later
//   limit:       timeout, stdout over the cap, killed by a signal (resource limit)
//   invalid:     any other non-zero exit, or (expectJson) stdout that is not a JSON object
//   ok:          exit 0 (and parsable JSON object when expectJson)
// stdoutCap 0 discards stdout. A host process is NEVER started instead of the sandbox. A non-bubblewrap argv is a programming error and rejects.
function run({ argv, limits, timeoutMs, stdoutCap = 0, expectJson = false, bwrap = BWRAP, prlimit = PRLIMIT, watch } = {}) {
  if (!Array.isArray(argv) || argv[0] !== bwrap || !absPath(bwrap) || !absPath(prlimit)) return Promise.reject(new TypeError('SANDBOX_REQUIRED'));
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000 || !Number.isInteger(stdoutCap) || stdoutCap < 0 || stdoutCap > 16 * MiB) return Promise.reject(new TypeError('SANDBOX_ARGS_INVALID:run'));
  let l, w; try { l = checkLimits(limits); w = checkWatch(watch); } catch (e) { return Promise.reject(e); }
  return new Promise((resolve) => {
    let child, stdout = '', stderr = '', stopped = null, bytes = 0;
    const done = (status, code, extra = {}) => resolve({ status, code, stdout: status === 'ok' || status === 'invalid' ? stdout : '', stderr, ...extra });
    const stop = (why) => { stopped ||= why; try { child.kill('SIGKILL'); } catch { /* already gone */ } };
    try { child = spawn(prlimit, [...prlimitArgs(l), ...argv], { shell: false, stdio: ['ignore', stdoutCap > 0 ? 'pipe' : 'ignore', 'pipe'], env: { ...RUN_ENV } }); } catch { return resolve({ status: 'unavailable', code: 127, stdout: '', stderr: 'spawn' }); }
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    let poll = null, scanning = false;
    if (w) poll = setInterval(() => { if (scanning || stopped) return; scanning = true; scanDir(w.dir, w).then((r) => { if (r.over) stop('output'); }).catch(() => {}).finally(() => { scanning = false; }); }, w.intervalMs);
    if (stdoutCap > 0) child.stdout.on('data', (d) => { bytes += d.length; if (bytes > stdoutCap) stop('output'); else stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < STDERR_CAP) stderr += String(d).slice(0, STDERR_CAP - stderr.length); });
    child.on('error', () => { stopped ||= 'spawn'; });
    child.on('close', (code, sig) => {
      clearTimeout(timer); if (poll) clearInterval(poll);
      if (stopped === 'spawn' || code === 127 || (code !== 0 && SETUP_FAILURE.test(stderr))) return done('unavailable', code === null ? 127 : code);
      if (stopped === 'timeout') return done('limit', 124);
      if (stopped || sig) return done('limit', code);
      if (code !== 0) return done('invalid', code);
      if (expectJson) { try { const json = JSON.parse(stdout); return Array.isArray(json) || !json || typeof json !== 'object' ? done('invalid', code) : done('ok', code, { json }); } catch { return done('invalid', code); } }
      return done('ok', code);
    });
  });
}

// An immutable private copy: a fresh 0700 directory, an exclusive-create 0444 file, bounded size, verified as a regular single-link file afterwards.
// Never follows a pre-planted link (mkdir and 'wx' both fail on an existing entry). Throws HardenedSandboxError('SANDBOX_COPY_INVALID').
async function writeImmutableCopy(parentDir, bytes, maxBytes, { dirName = 'verify', fileName = 'verify.mp4' } = {}) {
  const fail = () => { throw new HardenedSandboxError('SANDBOX_COPY_INVALID'); };
  const simple = (n) => typeof n === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(n);
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > maxBytes || !simple(dirName) || !simple(fileName)) fail();
  const d = path.join(parentDir, dirName), f = path.join(d, fileName); let st;
  try { await mkdirExact(d, 0o700); await writeFileExact(f, bytes, 0o444); st = await lstat(f); } catch { fail(); }
  if (!st.isFile() || st.nlink !== 1 || st.size !== bytes.length) fail(); return f;
}

// The sandboxed process may write into a bound directory, so the host must never follow a link or accept a special file there.
// Reads only a regular, single-link file opened with O_NOFOLLOW, re-checked by descriptor, and never more than the limit. Throws HardenedSandboxError('SANDBOX_FILE_INVALID').
async function readRegularFile(file, maxBytes) {
  const fail = () => { throw new HardenedSandboxError('SANDBOX_FILE_INVALID'); };
  const before = await lstat(file).catch(() => null); if (!before || !before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > maxBytes) fail();
  let fh; try { fh = await open(file, FS.O_RDONLY | FS.O_NOFOLLOW | FS.O_NONBLOCK); } catch { fail(); }
  try { const st = await fh.stat(); if (!st.isFile() || st.nlink !== 1 || st.size !== before.size || st.ino !== before.ino || st.dev !== before.dev) fail(); const buf = Buffer.alloc(st.size); const { bytesRead } = await fh.read(buf, 0, st.size, 0); if (bytesRead !== st.size) fail(); return buf; } finally { await fh.close(); }
}

module.exports = { buildArgs, run, writeImmutableCopy, readRegularFile, HardenedSandboxError, BWRAP, PRLIMIT, NOBODY, RO_SYSTEM_BINDS, DEFAULT_LIMITS, HOST_REQUIREMENTS, scanDir };
