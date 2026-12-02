'use strict';
const assert = require('node:assert/strict'); const { describe, it } = require('node:test');
const { probe, STEPS, safeLine } = require('../scripts/staging/sandbox-capability-probe');
describe('sandbox capability probe (read-only, no fallback)', () => {
  it('the ladder ends with the exact production option set used by the media inspector', () => {
    const last = STEPS[STEPS.length - 1][1]; for (const o of ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534']) assert.ok(last.includes(o), o);
    for (let i = 1; i < STEPS.length; i += 1) assert.ok(STEPS[i][1].length >= STEPS[i - 1][1].length, 'each step adds options');
  });
  it('reports the first failing step and only fixed bubblewrap messages; never claims a fallback', () => {
    const fake = (cmd, args) => (args.includes('--disable-userns') ? { status: 1, stderr: 'bwrap: Creating new namespace failed: Operation not permitted /secret/path\nmore' } : { status: 0, stderr: '' });
    const r = probe({ runner: fake }); if (!r.facts.bwrap_present) return; assert.equal(r.first_failing_step, 's7_disable_userns'); assert.equal(r.production_set_works, false); assert.equal(r.fallback_enabled, false); assert.ok(!JSON.stringify(r).includes('/secret/path'));
    assert.equal(r.results.filter((x) => x.ok).length, 7);
  });
  it('suppresses anything that is not a bubblewrap message', () => { assert.equal(safeLine('Segmentation fault token=abc'), '(non-bwrap output suppressed)'); assert.equal(safeLine(''), ''); assert.match(safeLine('bwrap: No permissions to create new namespace'), /^bwrap: No permissions/); });
});
