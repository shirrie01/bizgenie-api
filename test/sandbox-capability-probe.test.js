'use strict';
const assert = require('node:assert/strict'); const { describe, it } = require('node:test');
const { probe, STEPS, TOOL_STEPS, safeLine } = require('../scripts/staging/sandbox-capability-probe');
describe('sandbox capability probe (read-only, no fallback)', () => {
  it('the ladder ends with the exact production option set used by the media inspector', () => {
    const last = STEPS[STEPS.length - 1][1]; for (const o of ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534']) assert.ok(last.includes(o), o);
    for (let i = 1; i < STEPS.length; i += 1) assert.ok(STEPS[i][1].length >= STEPS[i - 1][1].length, 'each step adds options');
  });
  it('reports the first failing step and only fixed bubblewrap messages; never claims a fallback', () => {
    const fake = (cmd, args) => (args.includes('--disable-userns') ? { status: 1, stderr: 'bwrap: Creating new namespace failed: Operation not permitted /secret/path\nmore' } : { status: 0, stderr: '' });
    const r = probe({ runner: fake }); if (!r.facts.bwrap_present) return; assert.equal(r.first_failing_step, 's7_disable_userns'); assert.equal(r.production_set_works, false); assert.equal(r.fallback_enabled, false); assert.ok(!JSON.stringify(r).includes('/secret/path'));
    assert.equal(r.results.filter((x) => x.ok).length, 7); assert.deepEqual(r.tools, [], 'tool steps run only when the production set works');
  });
  it('redacts paths, bounds length and suppresses non-printable output', () => { assert.equal(safeLine(''), ''); assert.match(safeLine('bwrap: No permissions to create new namespace'), /^bwrap: No permissions/); assert.equal(safeLine('error while loading /usr/lib/x/libfoo.so: not found'), 'error while loading <path>: not found'); assert.equal(safeLine('bad \u0001 byte'), '(non-printable output suppressed)'); assert.ok(safeLine('x'.repeat(290)).length <= 160); });
  it('tool steps run the same production option set and then the real tools, with and without prlimit', () => { const names = TOOL_STEPS.map((s) => s[0]); assert.deepEqual(names, ['t1_prlimit_outside_bwrap_true', 't2_ffprobe_version_inside', 't3_ffmpeg_version_inside', 't4_prlimit_ffprobe_version_inside', 'c1_ffprobe_with_etc_alternatives', 'c2_ffmpeg_with_etc_alternatives', 'c3_prlimit_ffprobe_with_etc_alternatives']); for (const [, a] of TOOL_STEPS) assert.ok(a.includes('--assert-userns-disabled') && a.includes('--clearenv')); });
});
