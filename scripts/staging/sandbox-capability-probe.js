'use strict';
// BG-SANDBOX-PROBE-01: READ-ONLY capability probe for the hardened (bubblewrap) isolation the media inspector and the hybrid compositor require. It never enables a fallback and changes nothing:
// it runs `true` inside a LADDER of bubblewrap configurations (one added option per step, ending with the exact production argument set) and reports which step first fails and bubblewrap's own fixed error line,
// plus kernel/process facts (user namespaces, seccomp mode, no-new-privs, capabilities). Output is JSON of booleans, numbers and fixed bubblewrap messages only: no paths, ids, environment or secrets.
// Use: `node scripts/staging/sandbox-capability-probe.js` (informational, exit 0) or `--require` (exit 2 unless the production set works). Intended to run inside the production image under each runtime profile.
const fs = require('node:fs'); const os = require('node:os'); const { spawnSync } = require('node:child_process');
const BWRAP = '/usr/bin/bwrap';
const FS = ['--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--proc', '/proc', '--dev', '/dev', '--size', '1048576', '--tmpfs', '/tmp'];
const STEPS = [
  ['s0_plain', []],
  ['s1_unshare_user', ['--unshare-user']],
  ['s2_unshare_all', ['--unshare-all']],
  ['s3_unshare_net', ['--unshare-all', '--unshare-net', '--unshare-user']],
  ['s4_die_with_parent_new_session', ['--unshare-all', '--unshare-net', '--unshare-user', '--die-with-parent', '--new-session']],
  ['s5_cap_drop_all', ['--unshare-all', '--unshare-net', '--unshare-user', '--die-with-parent', '--new-session', '--cap-drop', 'ALL']],
  ['s6_uid_gid_65534', ['--unshare-all', '--unshare-net', '--unshare-user', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534']],
  ['s7_disable_userns', ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534']],
  ['s8_production_set', ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534']],
];
const first = (t) => String(t || '').split('\n').map((l) => l.trim()).filter(Boolean)[0] || '';
const safeLine = (t) => { const l = first(t); return /^[\x20-\x7e]{1,300}$/.test(l) ? l.replace(/\/[^\s:,]+/g, '<path>').slice(0, 160) : l ? '(non-printable output suppressed)' : ''; };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const PROD = STEPS[STEPS.length - 1][1]; const TAIL = ['--clearenv', '--setenv', 'LANG', 'C', '--setenv', 'LC_ALL', 'C'];
const PRLIMIT = ['/usr/bin/prlimit', '--as=1073741824', '--cpu=5', '--nofile=64', '--fsize=1048576', '--core=0', '--'];
// Tool steps: the same production option set, then the tools the inspector and compositor really execute inside it (these separate "namespace works" from "tool works").
const TOOL_STEPS = [
  ['t1_prlimit_outside_bwrap_true', [...PRLIMIT, BWRAP, ...PROD, ...FS, ...TAIL, '/usr/bin/true']],
  ['t2_ffprobe_version_inside', [BWRAP, ...PROD, ...FS, ...TAIL, '/usr/bin/ffprobe', '-version']],
  ['t3_ffmpeg_version_inside', [BWRAP, ...PROD, ...FS, ...TAIL, '/usr/bin/ffmpeg', '-version']],
  ['t4_prlimit_ffprobe_version_inside', [...PRLIMIT, BWRAP, ...PROD, ...FS, ...TAIL, '/usr/bin/ffprobe', '-version']],
  // Candidate remedy (read-only bind of the alternatives symlink directory that Debian shared libraries such as libblas resolve through): measured, not applied anywhere.
  ['c1_ffprobe_with_etc_alternatives', [BWRAP, ...PROD, ...FS, '--ro-bind', '/etc/alternatives', '/etc/alternatives', ...TAIL, '/usr/bin/ffprobe', '-version']],
  ['c2_ffmpeg_with_etc_alternatives', [BWRAP, ...PROD, ...FS, '--ro-bind', '/etc/alternatives', '/etc/alternatives', ...TAIL, '/usr/bin/ffmpeg', '-version']],
  ['c3_prlimit_ffprobe_with_etc_alternatives', [...PRLIMIT, BWRAP, ...PROD, ...FS, '--ro-bind', '/etc/alternatives', '/etc/alternatives', ...TAIL, '/usr/bin/ffprobe', '-version']],
];
function facts() {
  const st = read('/proc/self/status') || ''; const field = (k) => ((st.match(new RegExp(`^${k}:\\s*(.*)$`, 'm')) || [])[1] || '').trim();
  const num = (f) => { const v = read(f); return v === null ? null : Number(String(v).trim()); };
  return { uid: typeof process.getuid === 'function' ? process.getuid() : null, kernel: os.release().split('-')[0], no_new_privs: field('NoNewPrivs'), seccomp_mode: field('Seccomp'), cap_eff: field('CapEff'), max_user_namespaces: num('/proc/sys/user/max_user_namespaces'), unprivileged_userns_clone: num('/proc/sys/kernel/unprivileged_userns_clone'), apparmor_restrict_userns: num('/proc/sys/kernel/apparmor_restrict_unprivileged_userns'), bwrap_present: fs.existsSync(BWRAP), prlimit_present: fs.existsSync('/usr/bin/prlimit') };
}
function run(step, run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, env: { PATH: '/usr/bin:/bin' } })) {
  const [name, opts] = step; const r = run(BWRAP, [...opts, ...FS, '/usr/bin/true']);
  return { step: name, ok: r.status === 0, exit: r.status, message: r.status === 0 ? '' : safeLine(r.stderr || (r.error && r.error.code)) };
}
function probe({ runner } = {}) {
  const f = facts(); const results = []; let firstFailure = null;
  if (f.bwrap_present) for (const s of STEPS) { const x = run(s, runner); results.push(x); if (!x.ok && !firstFailure) firstFailure = x.step; }
  const production = results.find((x) => x.step === 's8_production_set');
  const tools = []; if (f.bwrap_present && production && production.ok) for (const [name, args] of TOOL_STEPS) { const rr = (runner || ((c, a) => spawnSync(c, a, { encoding: 'utf8', timeout: 30000, env: { PATH: '/usr/bin:/bin' } })))(args[0], args.slice(1)); tools.push({ step: name, ok: rr.status === 0, exit: rr.status, message: rr.status === 0 ? '' : safeLine(rr.stderr || (rr.error && rr.error.code)) }); }
  return { tools, first_failing_tool_step: (tools.find((x) => !x.ok) || {}).step || null, probe: 'bubblewrap-capability.v1', facts: f, results, first_failing_step: firstFailure, production_set_works: !!(production && production.ok), fallback_enabled: false };
}
module.exports = { probe, STEPS, TOOL_STEPS, FS, safeLine };
if (require.main === module) { const r = probe(); console.log(JSON.stringify(r, null, 1)); process.exitCode = process.argv.includes('--require') && !r.production_set_works ? 2 : 0; }
