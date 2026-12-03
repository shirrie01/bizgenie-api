// FD-10 C5 compatibility acceptance tool. Dry-run only: reports how many existing rows would be denied under MEDIA_RELEASE_REQUIRE_C5=true. It must never change the flag, read it from the
// environment, or connect to anything. Synthetic fixture only.
const assert = require('node:assert/strict'); const { test } = require('node:test'); const fs = require('node:fs'); const path = require('node:path'); const { spawnSync } = require('node:child_process');
const R = require('../scripts/c5-compat-report'); const { decideRelease } = require('../src/reference-studio/referenceGuard');
const FIXTURE = path.join(__dirname, 'fixtures', 'c5-compat-synthetic.json'); const rows = () => JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

test('counts newly denied rows by reason against the real release guard, and separates already-denied and invalid rows', () => {
  const r = R.buildCompatReport(rows());
  assert.deepEqual(r.counts, { total: 13, allowed_now_and_after: 3, newly_denied: 2, already_denied: 7, invalid_rows: 1 });
  assert.deepEqual(r.newly_denied_by_reason, { LEGACY_NO_RIGHTS_FIELDS: 2 }, 'only legacy rows with no C5 field at all are newly denied by the flag');
  assert.deepEqual(r.already_denied_by_reason, { ASSET_EXPIRED: 1, ASSET_NOT_READY: 1, CONSENT_MISSING: 1, 'NO_INTAKE:NO_INTAKE_ROW': 1, PEOPLE_UNDECLARED: 1, REFERENCE_ONLY: 1, USE_SCOPE_UNKNOWN: 1 });
  assert.deepEqual(r.invalid_by_reason, { ASSET_INVALID: 1 }); assert.equal(r.ready_for_founder_review, false, 'an invalid row must be fixed or explained first');
  assert.equal(r.setting_changed, false); assert.equal(r.acceptance, 'NOT_GRANTED_BY_THIS_TOOL'); assert.equal(r.setting_evaluated, 'MEDIA_RELEASE_REQUIRE_C5=true');
});
test('exact expiry instant is expired; one millisecond earlier is not', () => {
  const mk = (expires_at) => R.buildCompatReport({ now: '2026-12-04T10:00:00Z', intakes: [{ intake_id: 'x', tenant_id: 't', state: 'ready', rights_basis: 'owned', use_scope: 'brand_asset', people_present: false, expires_at }] });
  assert.equal(mk('2026-12-04T10:00:00Z').already_denied_by_reason.ASSET_EXPIRED, 1); assert.equal(mk('2026-12-04T10:00:00.001Z').counts.allowed_now_and_after, 1);
  assert.equal(mk('garbage').already_denied_by_reason.ASSET_EXPIRED, 1, 'an unparseable expiry fails closed as expired');
});
test('is the production guard: every non-legacy row is decided exactly as decideRelease decides it with requireC5 true', () => {
  const now = new Date('2026-12-04T10:00:00Z'); const r = rows(); const rep = R.buildCompatReport(r);
  let denied = 0, allowed = 0; for (const row of r.intakes) { const d = decideRelease({ asset: row, destination: { kind: 'generation_provider', tenant_id: row.tenant_id }, now, requireC5: true }); d.allowed ? allowed++ : denied++; }
  assert.equal(allowed, 1, 'only the fully declared row stays releasable'); assert.equal(denied, rep.counts.newly_denied + (rep.counts.already_denied - 1) + rep.counts.invalid_rows, 'the report partitions exactly the guard denials (1 of the already-denied rows is a non-intake asset)');
  assert.equal(allowed + denied, r.intakes.length);
});
test('the report is deterministic and independent of the process environment: MEDIA_RELEASE_REQUIRE_C5 is never read or written', () => {
  const prev = process.env.MEDIA_RELEASE_REQUIRE_C5; const outs = [];
  try { for (const v of [undefined, 'true', 'false', '1']) { if (v === undefined) delete process.env.MEDIA_RELEASE_REQUIRE_C5; else process.env.MEDIA_RELEASE_REQUIRE_C5 = v; outs.push(JSON.stringify(R.buildCompatReport(rows()))); assert.equal(process.env.MEDIA_RELEASE_REQUIRE_C5, v); } } finally { if (prev === undefined) delete process.env.MEDIA_RELEASE_REQUIRE_C5; else process.env.MEDIA_RELEASE_REQUIRE_C5 = prev; }
  assert.equal(new Set(outs).size, 1);
});
test('fails closed on a bad envelope, clock, row set or right; bad rows are counted as invalid, never allowed', () => {
  for (const bad of [undefined, null, [], 'x', {}, { now: 'yesterday' }, { now: '2026-12-04' }, { now: 5 }, { now: new Date('x') }, { now: '2026-12-04T10:00:00Z', intakes: {} }, { now: '2026-12-04T10:00:00Z', intakes: 'x' }, { now: '2026-12-04T10:00:00Z', assets_without_intake: 5 }, { now: '2026-12-04T10:00:00Z', requiredRight: 'campaign.preview' }]) assert.throws(() => R.buildCompatReport(bad), TypeError, JSON.stringify(bad));
  const r = R.buildCompatReport({ now: '2026-12-04T10:00:00Z', intakes: [null, 5, 'x', [], {}, { tenant_id: '' }, { tenant_id: 't' }], assets_without_intake: [null, {}, { tenant_id: '' }] });
  assert.equal(r.counts.allowed_now_and_after, 0); assert.equal(r.counts.newly_denied, 0); assert.equal(r.ready_for_founder_review, false);
  assert.equal(r.counts.invalid_rows + r.counts.already_denied, r.counts.total);
});
test('an empty data set is reported, not approved: nothing to deny and still no acceptance granted', () => {
  const r = R.buildCompatReport({ now: '2026-12-04T10:00:00Z' }); assert.equal(r.counts.total, 0); assert.equal(r.ready_for_founder_review, true); assert.equal(r.acceptance, 'NOT_GRANTED_BY_THIS_TOOL');
});
test('samples carry row identifiers and reasons only, are capped, and do not leak tenant or media fields', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ intake_id: `i${i}`, tenant_id: 'tenant_secret_name', state: 'ready', storage_path: 'gs://private/x.png' }));
  const r = R.buildCompatReport({ now: '2026-12-04T10:00:00Z', intakes: many }); assert.equal(r.counts.newly_denied, 50); assert.equal(r.samples.newly_denied.length, 20);
  const text = JSON.stringify(r); assert.ok(!text.includes('tenant_secret_name') && !text.includes('gs://')); assert.deepEqual(Object.keys(r.samples.newly_denied[0]), ['ref', 'reason']);
});
test('evaluateCompat reads rows from an injected source; a missing or failing source fails closed', async () => {
  const r = await R.evaluateCompat({ source: { fetchRows: async () => rows() } }); assert.equal(r.counts.total, 13);
  await assert.rejects(R.evaluateCompat({}), /C5_COMPAT_SOURCE_REQUIRED/); await assert.rejects(R.evaluateCompat({ source: {} }), /C5_COMPAT_SOURCE_REQUIRED/); await assert.rejects(R.evaluateCompat({ source: { fetchRows: async () => { throw new Error('db down'); } } }), /C5_COMPAT_SOURCE_UNAVAILABLE/);
  await assert.rejects(R.evaluateCompat({ source: { fetchRows: async () => ({ intakes: [] }) } }), /C5_COMPAT_CLOCK_INVALID/);
  assert.equal((await R.evaluateCompat({ source: R.fixtureSource('/x', () => JSON.stringify(rows())) })).counts.total, 13);
});
test('CLI: json and text output from a fixture; refuses URLs, connection strings, unknown flags and bad fixtures (exit 2); never touches the network or a database', () => {
  const run = (argv, readFile) => { let out = '', err = ''; const code = R.runCli(argv, { readFile, stdout: (s) => { out += s; }, stderr: (s) => { err += s; } }); return { code, out, err }; };
  const ok = run(['--fixture', FIXTURE]); assert.equal(ok.code, 0); assert.equal(JSON.parse(ok.out).counts.newly_denied, 2); const txt = run(['--fixture', FIXTURE, '--format', 'text']); assert.equal(txt.code, 0); assert.match(txt.out, /NEWLY DENIED: 2/); assert.match(txt.out, /NOT changed by this tool/);
  for (const argv of [[], ['--fixture'], ['--fixture', FIXTURE, '--format', 'xml'], ['--fixture', FIXTURE, '--db', 'x'], ['--fixture', 'postgres://user:pw@host/db'], ['--fixture', 'postgresql://h/d'], ['--fixture', 'https://example.com/rows.json'], ['--fixture', 'file:///etc/passwd'], ['--fixture', 'redis://h']]) { const r = run(argv); assert.equal(r.code, 2, argv.join(' ')); assert.equal(r.out, ''); }
  assert.equal(run(['--fixture', '/nope.json']).code, 2); assert.equal(run(['--fixture', 'x'], () => '{').code, 2); assert.equal(run(['--fixture', 'x'], () => '{"now":"bad"}').code, 2); assert.match(run(['--fixture', 'x'], () => '[]').err, /C5_COMPAT_INPUT_INVALID/);
});
test('CLI as a real process: exit 0 with a report, never prints a secret-looking value, and the module has no database, network or cloud import', () => {
  const p = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'c5-compat-report.js'), '--fixture', FIXTURE], { encoding: 'utf8', env: { PATH: process.env.PATH, MEDIA_RELEASE_REQUIRE_C5: 'true', DATABASE_URL: 'postgres://must-not-be-used' } });
  assert.equal(p.status, 0, p.stderr); assert.equal(JSON.parse(p.stdout).setting_changed, false); assert.ok(!p.stdout.includes('must-not-be-used'));
  const bad = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'c5-compat-report.js'), '--fixture', 'postgres://x/y'], { encoding: 'utf8' }); assert.equal(bad.status, 2);
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'c5-compat-report.js'), 'utf8'); const requires = [...src.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(requires.sort(), ['../src/reference-studio/referenceGuard', 'node:fs', 'node:path']); assert.ok(!/process\.env/.test(src.replace(/^\/\/.*$/gm, '')), 'the environment is never read');
});
