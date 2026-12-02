'use strict';
// BG-ACCELERATION-01 lane A, contract C1: the ONE bubblewrap hardening helper for sandboxed media tools.
// Extracted from the production compositor (#275/#282): the hardening set, the read-only system binds, the prlimit wrapper, the fail-closed result classification, the
// immutable private copy and the O_NOFOLLOW regular-file reader live here once, and consumers (compositor, and later lanes B/C/D) reuse them.
//   buildArgs()          -> argv for /usr/bin/bwrap (exact hardening flags; read-only /usr /lib /lib64 /etc/alternatives; NO writable bind unless `writable` is passed).
//   run()                -> { status: 'ok' | 'unavailable' | 'invalid' | 'limit', code, stdout, stderr }.
//   writeImmutableCopy() -> exclusive-created 0444 single-link private copy.   readRegularFile() -> O_NOFOLLOW regular single-link read.
// There is NO local, unsandboxed or "test" mode in this module: run() refuses (rejects) any argv whose program is not the bubblewrap binary, and a missing sandbox is `unavailable`,
// never a fallback. No network, no shell, fixed minimal environment. Nothing here is wired into a route or a job.
const { spawn } = require('node:child_process');
const { constants: FS } = require('node:fs');
const { mkdir, writeFile, lstat, open } = require('node:fs/promises');
const path = require('node:path');

const MiB = 1024 * 1024;
const BWRAP = '/usr/bin/bwrap';
const PRLIMIT = '/usr/bin/prlimit';
const NOBODY = 65534;
const RO_SYSTEM_BINDS = Object.freeze(['/usr', '/lib', '/lib64', '/etc/alternatives']);
const DEFAULT_LIMITS = Object.freeze({ addressSpace: 1024 * MiB, cpuSeconds: 10, openFiles: 64, fileSize: 1 * MiB });
const STDERR_CAP = 4096;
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

const prlimitArgs = (l) => [`--as=${l.addressSpace}`, `--cpu=${l.cpuSeconds}`, `--nofile=${l.openFiles}`, `--fsize=${l.fileSize}`, '--core=0', '--'];
function checkLimits(limits) {
  const l = { ...DEFAULT_LIMITS, ...(limits || {}) };
  for (const k of ['addressSpace', 'cpuSeconds', 'openFiles', 'fileSize']) if (!Number.isInteger(l[k]) || l[k] < 1) bad(`limits.${k}`);
  return l;
}

// Runs a bubblewrap argv (from buildArgs) under prlimit. Never throws for tool failures; every failure maps to a status:
//   unavailable: spawn failure, prlimit/bwrap missing (exit 127), namespace denial (bwrap:/prlimit: on stderr)  -> caller must fail closed and may retry later
//   limit:       timeout, stdout over the cap, killed by a signal (resource limit)
//   invalid:     any other non-zero exit, or (expectJson) stdout that is not a JSON object
//   ok:          exit 0 (and parsable JSON object when expectJson)
// stdoutCap 0 discards stdout. A host process is NEVER started instead of the sandbox. A non-bubblewrap argv is a programming error and rejects.
function run({ argv, limits, timeoutMs, stdoutCap = 0, expectJson = false, bwrap = BWRAP, prlimit = PRLIMIT } = {}) {
  if (!Array.isArray(argv) || argv[0] !== bwrap || !absPath(bwrap) || !absPath(prlimit)) return Promise.reject(new TypeError('SANDBOX_REQUIRED'));
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000 || !Number.isInteger(stdoutCap) || stdoutCap < 0 || stdoutCap > 16 * MiB) return Promise.reject(new TypeError('SANDBOX_ARGS_INVALID:run'));
  let l; try { l = checkLimits(limits); } catch (e) { return Promise.reject(e); }
  return new Promise((resolve) => {
    let child, stdout = '', stderr = '', stopped = null, bytes = 0;
    const done = (status, code, extra = {}) => resolve({ status, code, stdout: status === 'ok' || status === 'invalid' ? stdout : '', stderr, ...extra });
    const stop = (why) => { stopped ||= why; try { child.kill('SIGKILL'); } catch { /* already gone */ } };
    try { child = spawn(prlimit, [...prlimitArgs(l), ...argv], { shell: false, stdio: ['ignore', stdoutCap > 0 ? 'pipe' : 'ignore', 'pipe'], env: { ...RUN_ENV } }); } catch { return resolve({ status: 'unavailable', code: 127, stdout: '', stderr: 'spawn' }); }
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    if (stdoutCap > 0) child.stdout.on('data', (d) => { bytes += d.length; if (bytes > stdoutCap) stop('output'); else stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < STDERR_CAP) stderr += String(d).slice(0, STDERR_CAP - stderr.length); });
    child.on('error', () => { stopped ||= 'spawn'; });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      if (stopped === 'spawn' || code === 127 || /(?:bwrap:|prlimit:)/.test(stderr)) return done('unavailable', code === null ? 127 : code);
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
  try { await mkdir(d, { mode: 0o700 }); await writeFile(f, bytes, { mode: 0o444, flag: 'wx' }); st = await lstat(f); } catch { fail(); }
  if (!st.isFile() || st.nlink !== 1 || st.size !== bytes.length) fail(); return f;
}

// The sandboxed process may write into a bound directory, so the host must never follow a link or accept a special file there.
// Reads only a regular, single-link file opened with O_NOFOLLOW, re-checked by descriptor, and never more than the limit. Throws HardenedSandboxError('SANDBOX_FILE_INVALID').
async function readRegularFile(file, maxBytes) {
  const fail = () => { throw new HardenedSandboxError('SANDBOX_FILE_INVALID'); };
  const before = await lstat(file).catch(() => null); if (!before || !before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > maxBytes) fail();
  let fh; try { fh = await open(file, FS.O_RDONLY | FS.O_NOFOLLOW); } catch { fail(); }
  try { const st = await fh.stat(); if (!st.isFile() || st.nlink !== 1 || st.size !== before.size || st.ino !== before.ino || st.dev !== before.dev) fail(); const buf = Buffer.alloc(st.size); const { bytesRead } = await fh.read(buf, 0, st.size, 0); if (bytesRead !== st.size) fail(); return buf; } finally { await fh.close(); }
}

module.exports = { buildArgs, run, writeImmutableCopy, readRegularFile, HardenedSandboxError, BWRAP, PRLIMIT, NOBODY, RO_SYSTEM_BINDS, DEFAULT_LIMITS };
