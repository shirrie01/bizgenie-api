'use strict';
// A-01 diagnostic step (NOT executed by lane D; prepared for the approved diagnostic Cloud Run job only). No network, no secret, no database, synthetic names only.
// Verifies, under the CURRENT process umask (the job shell sets it with `umask NNN` before each run) and the real bubblewrap uid mapping:
//   1. fingerprint-style output dir: 0700, created by the service uid, bound writable into the sandbox where the process runs as uid 65534 -> the write must SUCCEED (the user-namespace maps the service uid to 65534);
//   2. compositor-style output dir: 0777 -> the write must SUCCEED;
//   3. negative control (only when running as root): a 0700 dir owned by another uid -> the write must be DENIED;
//   4. the creation helpers give the exact modes (0700 dir, 0777 dir, 0444 file) whatever the umask.
// Exit 0 = every applicable check passed; 2 = sandbox unavailable (fail closed, recorded as evidence); 1 = a check failed. Prints one JSON object.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sb = require('../../src/media/hardenedSandbox');
const { mkdirExact, mkdtempExact, writeFileExact } = require('../../src/media/exactFs');

const mode = (p) => (fs.lstatSync(p).mode & 0o7777).toString(8).padStart(4, '0');
async function sandboxWrite(dir) {
  const argv = sb.buildArgs({ tmpfsBytes: 1048576, writable: [{ host: dir, inner: '/out' }], command: ['/usr/bin/sh', '-c', 'echo uid=$(/usr/bin/id -u); if : > /out/probe.txt; then echo WRITE_OK; else echo WRITE_DENIED; fi'] });
  const res = await sb.run({ argv, timeoutMs: 20000, stdoutCap: 4096 });
  return { status: res.status, code: res.code, uid_inside: /uid=(\d+)/.exec(res.stdout || '')?.[1] ?? null, write: /WRITE_OK/.test(res.stdout || '') ? 'ok' : /WRITE_DENIED/.test(res.stdout || '') ? 'denied' : 'unknown', host_probe_file: fs.existsSync(path.join(dir, 'probe.txt')) };
}

(async () => {
  const report = { umask: process.umask().toString(8).padStart(4, '0'), host_uid: process.getuid(), checks: {} };
  const root = await mkdtempExact(path.join(os.tmpdir(), 'bg-diag-fs-'), 0o700);
  try {
    const fp = path.join(root, 'fingerprint-out'), comp = path.join(root, 'compositor-out'), file = path.join(root, 'copy.bin');
    await mkdirExact(fp, 0o700); await mkdirExact(comp, 0o777); await writeFileExact(file, Buffer.from('synthetic'), 0o444);
    report.checks.helper_modes = { fingerprint_dir: mode(fp), compositor_dir: mode(comp), immutable_file: mode(file), root_dir: mode(root), pass: mode(fp) === '0700' && mode(comp) === '0777' && mode(file) === '0444' && mode(root) === '0700' };
    const a = await sandboxWrite(fp), b = await sandboxWrite(comp);
    report.checks.fingerprint_0700_dir_write_as_uid_65534 = { ...a, pass: a.status === 'ok' && a.uid_inside === '65534' && a.write === 'ok' && a.host_probe_file };
    report.checks.compositor_0777_dir_write_as_uid_65534 = { ...b, pass: b.status === 'ok' && b.uid_inside === '65534' && b.write === 'ok' && b.host_probe_file };
    if (process.getuid() === 0) {
      const ctl = path.join(root, 'control-foreign-owner'); await mkdirExact(ctl, 0o700); fs.chownSync(ctl, 12345, 12345);
      const c = await sandboxWrite(ctl); report.checks.negative_control_0700_dir_owned_by_other_uid_is_denied = { ...c, pass: c.status === 'ok' && c.write === 'denied' && !c.host_probe_file };
    } else report.checks.negative_control_0700_dir_owned_by_other_uid_is_denied = { skipped: 'not running as root; cannot chown', pass: true };
    const unavailable = [a, b].some((x) => x.status === 'unavailable');
    report.sandbox_unavailable = unavailable; report.pass = !unavailable && Object.values(report.checks).every((c) => c.pass);
    console.log(JSON.stringify(report, null, 1));
    process.exitCode = unavailable ? 2 : report.pass ? 0 : 1;
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((e) => { console.log(JSON.stringify({ pass: false, error: String(e.message).slice(0, 200) })); process.exit(1); });
