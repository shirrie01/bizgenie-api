'use strict';
// BG-ACC-01 lane D: the SINGLE seam between the still/carousel/audio tools and the hardened media sandbox (contract C1).
// Today it re-exports the reviewed primitives from the video compositor (lane A owns that file; it is not edited here). When lane A delivers
// src/media/hardenedSandbox.js the captain swaps THIS file only. Anything below the re-export block is a thin, read-only generalisation of the
// compositor's output-probe pattern (the compositor probe is pinned to an MP4 name and a mov-only demuxer whitelist, so it cannot inspect PNG/JPEG/WAV).
// There is NO unsandboxed mode for production: isolation 'local' exists only for disposable tests and callers must additionally pass allowUnsandboxedForTests.
const { spawn: nodeSpawn } = require('node:child_process');
const { QuoteError } = require('../generation-quotes/service');
const hardened = require('../generation-quotes/ffmpegHybridCompositor');

const { buildSandboxArgs, probeHardened, writeImmutableCopy, readRegularOutput, PROBE_LIMITS, FONT_ROOTS } = hardened;
const MiB = 1024 * 1024;
const fail = (code, status = 422) => { throw new QuoteError(code, status); };
const SAFE_PATH = /^\/[A-Za-z0-9/_.-]+$/;
const SAFE_ENV = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' });

// Read-only sandbox: every bind is read-only, /tmp is a tiny tmpfs, no writable host mount exists. Same hardening set as buildSandboxArgs / buildProbeSandboxArgs.
function buildReadOnlySandboxArgs({ bwrap = '/usr/bin/bwrap', files, command, tmpfsBytes = PROBE_LIMITS.tmpfsBytes }) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 8 || !Array.isArray(command) || command.length < 1) throw new TypeError('SANDBOX_ARGS_INVALID');
  const a = [bwrap, '--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--ro-bind', '/etc/alternatives', '/etc/alternatives', '--proc', '/proc', '--dev', '/dev', '--size', String(tmpfsBytes), '--tmpfs', '/tmp', '--dir', '/in'];
  for (const [host, inner] of files) { if (!SAFE_PATH.test(host) || !/^\/in\/[A-Za-z0-9_.-]+$/.test(inner)) throw new TypeError('SANDBOX_ARGS_INVALID'); a.push('--ro-bind', host, inner); }
  a.push('--chdir', '/in', '--clearenv', '--setenv', 'LANG', 'C', '--setenv', 'LC_ALL', 'C', '--', ...command);
  return a;
}

// Runs argv under prlimit. Never throws. Resolves { code, stderr (head, 4 KiB), tail (last 8 KiB), stdout (capped) }. 124 = timeout kill, 127 = spawn failure.
function runHardened(argv, { timeoutMs, env = SAFE_ENV, prlimit = '/usr/bin/prlimit', limits = {}, spawn = nodeSpawn, stdoutCap = 0 } = {}) {
  const L = { addressSpace: 3072 * MiB, cpuSeconds: 120, openFiles: 128, fileSize: 17 * MiB, ...limits };
  return new Promise((resolve) => {
    let child, head = '', tail = '', out = '', stopped = false, done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const pre = [`--as=${L.addressSpace}`, `--cpu=${L.cpuSeconds}`, `--nofile=${L.openFiles}`, `--fsize=${L.fileSize}`, '--core=0', '--'];
    try { child = spawn(prlimit, [...pre, ...argv], { shell: false, stdio: ['ignore', stdoutCap ? 'pipe' : 'ignore', 'pipe'], env }); } catch { return finish({ code: 127, stderr: 'spawn', tail: '', stdout: '' }); }
    const timer = setTimeout(() => { stopped = true; try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    if (stdoutCap && child.stdout) child.stdout.on('data', (d) => { if (out.length + d.length > stdoutCap) { stopped = true; try { child.kill('SIGKILL'); } catch { /* gone */ } } else out += d; });
    if (child.stderr) child.stderr.on('data', (d) => { const s = String(d); if (head.length < 4096) head += s.slice(0, 4096 - head.length); tail = (tail + s).slice(-8192); });
    child.on('error', () => { clearTimeout(timer); finish({ code: 127, stderr: 'spawn', tail: '', stdout: '' }); });
    child.on('close', (code) => { clearTimeout(timer); finish({ code: stopped ? 124 : code, stderr: head, tail, stdout: out }); });
  });
}
const sandboxDenied = (res, isolation) => res.code === 127 || (isolation === 'bubblewrap' && /(?:bwrap:|prlimit:)/.test(res.stderr));

// Generic hardened inspection of ONE immutable private copy. Resolves { ok, stdout, tail } | { unavailable } | { invalid }. Never throws, never falls back to a host tool under bubblewrap.
async function inspectFileHardened({ file, innerName, command, isolation = 'bubblewrap', bwrap = '/usr/bin/bwrap', prlimit = '/usr/bin/prlimit', timeoutMs = PROBE_LIMITS.timeoutMs, stdoutCap = PROBE_LIMITS.stdoutBytes, spawn = nodeSpawn, cpuSeconds = PROBE_LIMITS.cpuSeconds }) {
  const inner = `/in/${innerName}`;
  const argv = isolation === 'bubblewrap' ? buildReadOnlySandboxArgs({ bwrap, files: [[file, inner]], command: command(inner) }) : command(file);
  const res = await runHardened(argv, { timeoutMs, prlimit, spawn, stdoutCap, limits: { addressSpace: PROBE_LIMITS.addressSpace, cpuSeconds, openFiles: PROBE_LIMITS.openFiles, fileSize: PROBE_LIMITS.fileSize } });
  if (sandboxDenied(res, isolation)) return { unavailable: true };
  if (res.code !== 0) return { invalid: true };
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
