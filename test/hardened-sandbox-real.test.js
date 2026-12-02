'use strict';
// BG-ACC-01 lane A-2, review item M1: a REAL bubblewrap behavioural test. Everything else in the suite asserts argv strings or fake shell tools; this file executes the helper's argv under the real /usr/bin/bwrap
// and checks what the sandbox actually denies. Offline, no provider, no network.
//   Locally without a usable bwrap the tests are SKIPPED with a logged reason. A CI job on the designated runner sets REQUIRE_REAL_SANDBOX=1: then a missing or unusable bwrap is a FAILURE (test 0),
//   so the skip cannot silently become a green build. (CI wiring is a captain edit to .github/workflows/ci.yml; see the lane A-2 report.)
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const sb = require('../src/media/hardenedSandbox');
const REQUIRED = process.env.REQUIRE_REAL_SANDBOX === '1';
const probeArgs = sb.buildArgs({ tmpfsBytes: 1048576, command: ['/usr/bin/true'] });
const usable = fs.existsSync('/usr/bin/bwrap') && fs.existsSync('/usr/bin/prlimit') && spawnSync('/usr/bin/prlimit', ['--core=0', '--', ...probeArgs], { stdio: 'ignore' }).status === 0;
const skip = usable ? false : 'no usable /usr/bin/bwrap here (not installed, or user namespaces denied); set REQUIRE_REAL_SANDBOX=1 on the designated CI runner to make this a failure';
if (!usable && !REQUIRED) console.log(`# SKIPPED real-sandbox tests: ${skip}`);

test('REQUIRE_REAL_SANDBOX=1 makes an unusable real sandbox a failure, not a skip', () => {
  if (REQUIRED) assert.equal(usable, true, 'REQUIRE_REAL_SANDBOX=1 but bubblewrap cannot build the hardened sandbox on this runner');
});

// One in-sandbox shell script prints `name=exitcode` lines; the host asserts on them.
async function inSandbox(script, { writableDir, inputFile } = {}) {
  const argv = sb.buildArgs({ dirs: ['/in', '/out'], binds: inputFile ? [{ host: inputFile, inner: '/in/data.bin' }] : [], writable: writableDir ? [{ host: writableDir, inner: '/out' }] : [], tmpfsBytes: 1048576, chdir: '/tmp', command: ['/usr/bin/sh', '-c', script] });
  const r = await sb.run({ argv, timeoutMs: 20000, stdoutCap: 65536, limits: { addressSpace: 1024 * 1048576, cpuSeconds: 10, openFiles: 64, fileSize: 8 * 1048576 } });
  const out = {}; for (const l of r.stdout.split('\n')) { const m = /^([a-z_0-9]+)=(.*)$/.exec(l); if (m) out[m[1]] = m[2]; }
  return { r, out };
}

test('real bwrap: the hardened argv is accepted and runs as uid/gid 65534 with a cleared environment', { skip }, async () => {
  const { r, out } = await inSandbox('echo uid=$(id -u); echo gid=$(id -g); echo home=${HOME-unset}; echo secret=${SECRET-unset}; echo lang=$LANG');
  assert.equal(r.status, 'ok', r.stderr); assert.equal(out.uid, '65534'); assert.equal(out.gid, '65534'); assert.equal(out.home, 'unset'); assert.equal(out.secret, 'unset'); assert.equal(out.lang, 'C');
});

test('real bwrap: system paths and read-only inputs cannot be written; the output bind can; /tmp is capped at its tmpfs size; the host filesystem is not visible', { skip }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-real-sb-')); const outDir = path.join(d, 'out'); fs.mkdirSync(outDir, { mode: 0o777 }); fs.chmodSync(outDir, 0o777);
  const input = path.join(d, 'data.bin'); fs.writeFileSync(input, 'original', { mode: 0o444 });
  fs.writeFileSync(path.join(d, 'host-secret.txt'), 'host-only');
  try {
    const { r, out } = await inSandbox([
      'touch /usr/x 2>/dev/null; echo usr_write=$?',
      'touch /etc/alternatives/x 2>/dev/null; echo alternatives_write=$?',
      'echo changed > /in/data.bin 2>/dev/null; echo input_write=$?',
      'echo ok > /out/made-inside 2>/dev/null; echo out_write=$?',
      `ls ${d} >/dev/null 2>&1; echo host_dir_visible=$?`,
      'ls /home >/dev/null 2>&1; echo home_visible=$?',
      'dd if=/dev/zero of=/tmp/fill bs=65536 count=64 2>/dev/null; echo tmp_fill_exit=$?; echo tmp_size=$(wc -c < /tmp/fill)',
      'cat /proc/net/dev | tail -n +3 | cut -d: -f1 | tr -d " " | grep -v "^lo$" | wc -l | sed "s/^/non_lo_ifaces=/"',
      'cat /proc/sys/kernel/unprivileged_userns_clone >/dev/null 2>&1; unshare -U true >/dev/null 2>&1; echo nested_userns=$?',
    ].join('\n'), { writableDir: outDir, inputFile: input });
    assert.equal(r.status, 'ok', r.stderr);
    for (const k of ['usr_write', 'alternatives_write', 'input_write', 'host_dir_visible', 'home_visible']) assert.notEqual(out[k], '0', `${k} must fail inside the sandbox (got ${out[k]})`);
    assert.equal(out.out_write, '0', 'the single writable bind accepts writes'); assert.equal(fs.readFileSync(path.join(outDir, 'made-inside'), 'utf8').trim(), 'ok'); assert.equal(fs.readFileSync(input, 'utf8'), 'original', 'host input untouched');
    assert.ok(Number(out.tmp_size) <= 1048576, `/tmp is capped at 1 MiB (wrote ${out.tmp_size})`); assert.notEqual(out.tmp_fill_exit, '0', 'filling /tmp past its cap fails');
    assert.equal(out.non_lo_ifaces, '0', 'no network interface other than loopback exists'); assert.notEqual(out.nested_userns, '0', 'a nested user namespace cannot be created');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('real bwrap: stdout cap, timeout and kill map to limit statuses; a command that fails is invalid; the host process list is not visible', { skip }, async () => {
  const mk = (cmd) => sb.buildArgs({ tmpfsBytes: 1048576, command: ['/usr/bin/sh', '-c', cmd] });
  const lim = { addressSpace: 1024 * 1048576, cpuSeconds: 10, openFiles: 64, fileSize: 1048576 };
  assert.equal((await sb.run({ argv: mk('yes AAAAAAAAAAAAAAAA'), timeoutMs: 8000, stdoutCap: 4096, limits: lim })).status, 'limit');
  assert.equal((await sb.run({ argv: mk('sleep 30'), timeoutMs: 700, limits: lim })).status, 'limit');
  assert.equal((await sb.run({ argv: mk('exit 3'), timeoutMs: 8000, limits: lim })).status, 'invalid');
  const ps = await sb.run({ argv: mk('ls /proc | grep -c "^[0-9]"'), timeoutMs: 8000, stdoutCap: 1024, limits: lim }); assert.equal(ps.status, 'ok'); assert.ok(Number(ps.stdout.trim()) < 10, `only the sandbox's own processes are visible (${ps.stdout.trim()})`);
});
