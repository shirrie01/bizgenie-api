'use strict';
// BG-ACC-01-FD lane D. DB-backed cases are gated on TEST_DATABASE_URL (loopback, disposable; SKIPPED otherwise). Source cases always run.
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { guardUrl, migrationFiles, fileInfo, serverVersion } = require('../scripts/pg17/lib');
const url = process.env.TEST_DATABASE_URL;

describe('acc02-d rehearsal guards and generic ordering (source)', () => {
  it('refuses non-loopback and hosted-looking database URLs', () => {
    for (const bad of ['postgres://u:p@db.example.com:5432/x', 'postgres://u:p@aws-0-eu.pooler.supabase.com:5432/postgres', 'postgres://u:p@10.0.0.5/x']) assert.equal(guardUrl(bad).ok, false, bad);
    assert.equal(guardUrl(undefined).ok, false);
    for (const good of ['postgres://u:p@127.0.0.1:5432/x', 'postgres://u:p@localhost/x', 'postgres://u:p@[::1]:5432/x']) assert.equal(guardUrl(good).ok, true, good);
  });
  it('the rehearsal script refuses a non-loopback URL before connecting', () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '../scripts/rehearse-migrations.js')], { env: { ...process.env, TEST_DATABASE_URL: 'postgres://u:p@db.example.com:5432/x' }, encoding: 'utf8' });
    assert.equal(r.status, 2); assert.match(r.stderr, /loopback/);
  });
  it('applies every migration file in strictly ascending, unique timestamp order, including the acceleration drafts', () => {
    const files = migrationFiles(), ts = files.map((f) => f.split('_')[0]);
    assert.ok(ts.every((t, i) => /^\d{14}$/.test(t) && (i === 0 || t > ts[i - 1])));
    for (const d of ['20261204090000', '20261205090000', '20261206090000']) assert.ok(ts.includes(d), d);
    assert.equal(fileInfo(files).length, files.length); assert.ok(fileInfo(files).every((x) => /^[0-9a-f]{64}$/.test(x.sha256)));
  });
  it('the rehearsal is wired to a package script and a CI job on the postgres:17 service container', () => {
    const pkg = require('../package.json'); assert.equal(pkg.scripts['migrations:rehearse:pg17'], 'node scripts/pg17/run-local.js');
    const ci = require('node:fs').readFileSync(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8');
    assert.match(ci, /pg17-migration-rehearsal:[\s\S]*image: postgres:17[\s\S]*scripts\/rehearse-migrations\.js/);
    assert.match(ci, /127\.0\.0\.1:5432:5432/);
  });
});

(url ? describe : describe.skip)('acc02-d draft behaviour, tenant isolation and rollback on disposable PostgreSQL', { concurrency: 1 }, () => {
  it('runs every check (results are reported per check; a PG<17 server is allowed here, the CI rehearsal job requires 17)', async () => {
    const v = await serverVersion(url); assert.ok(v.num >= 160000, v.string);
    const { runDraftChecks } = require('../scripts/pg17/draft-checks'); const res = await runDraftChecks({ url });
    const failed = Object.entries(res).filter(([k, x]) => !k.startsWith('_') && !x.ok).map(([k, x]) => `${k}: ${x.error || JSON.stringify(x.detail)}`);
    assert.deepEqual(failed, []);
    assert.ok(Object.keys(res).filter((k) => !k.startsWith('_')).length >= 40);
    for (const k of ['quality_DOCUMENTED_RISK_runtime_select_policy_using_true_sees_all_tenants', 'quality_tenant_fk_denies_cross_tenant_insert', 'intake_tenant_isolation_no_policy_no_grants_deny_all', 'rollback_all_three_committed_reverse_order_then_reapply_identical_state']) assert.ok(res[k] && res[k].ok, k);
  });
});
