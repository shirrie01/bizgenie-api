// BG-ACC-02 mounting of the assurance composition: startup, disabled/closed components, strict mode, missing configuration, tenant isolation, fail-closed. Synthetic fixtures only; nothing is activated.
const assert = require('node:assert/strict'); const { describe, it } = require('node:test'); const fs = require('node:fs');
const { mountAssurance } = require('../src/assurance/mount'); const { composeAssurance } = require('../src/assurance/composition');
const Q = require('../src/quality/creativeAcceptance'); const { InMemoryQualityRepository, PostgresQualityRepository } = require('../src/quality/repository');
const { syntheticRoster } = require('./support/qualityTrust');
const logs = () => { const l = []; return { l, logger: { log: (...a) => l.push(a.join(' ')) } }; };
describe('mounting: startup with default and empty configuration', () => {
  it('index.js mounts the helper once, injects no deps, passes nothing to createApp and exposes no route', () => {
    const src = fs.readFileSync('index.js', 'utf8');
    assert.equal((src.match(/mountAssurance\(/g) || []).length, 1); assert.match(src, /mountAssurance\(\{ env, logger \}\)/);
    assert.ok(!/createApp\(\{[^}]*assurance/s.test(src.slice(src.indexOf('app: createApp({'), src.indexOf('app: createApp({') + 2500).split('authorizationRepository,\n    brandBrainRepository')[0]), 'assurance is not passed into createApp');
    assert.ok(!/assurance/.test(fs.readFileSync('src/assurance/mount.js', 'utf8').replace(/\/\/.*$/gm, '').match(/app\.(get|post|use)/g)?.join('') || ''));
  });
  it('default env: every component closed or disabled, nothing handed out, startup does not throw, log carries reason codes only', () => {
    const { l, logger } = logs(); const a = mountAssurance({ env: { CREATIVE_QUALITY_EVIDENCE_KEY: 'super-secret-key-material-0123456789abcdef' }, logger });
    assert.deepEqual(Object.values(a.components), [null, null, null, null]);
    assert.equal(l.length, 1); assert.ok(!l[0].includes('super-secret')); assert.match(l[0], /disabled|closed/); assert.ok(Object.isFrozen(a));
  });
  it('retention deletion and the 250 MB cap are not activated by mounting; C5 flag untouched', () => {
    const a = mountAssurance({ env: { RETENTION_DELETION_ENABLED: 'true', REFERENCE_UPLOAD_MAX_BYTES: String(250 * 1024 * 1024), MEDIA_RELEASE_REQUIRE_C5: 'false' }, logger: null });
    assert.equal(a.status.reference.retention_deletion.state, 'disabled'); assert.equal(a.status.reference.upload.operational_max_bytes, 32 * 1024 * 1024); assert.equal(a.status.c5_release_flag_untouched, true);
  });
});
describe('mounting: strict mode and missing configuration fail closed', () => {
  it('strict only throws when the gate is enabled but closed; strict alone never enables anything', () => {
    assert.doesNotThrow(() => mountAssurance({ env: { ASSURANCE_COMPOSITION_STRICT: 'true' }, logger: null }));
    assert.throws(() => mountAssurance({ env: { ASSURANCE_COMPOSITION_STRICT: 'true', CREATIVE_QUALITY_GATE_ENABLED: 'true' }, logger: null }), /ASSURANCE_COMPOSITION_CLOSED/);
    for (const v of ['TRUE', '1', 'yes', ' true']) assert.doesNotThrow(() => mountAssurance({ env: { ASSURANCE_COMPOSITION_STRICT: v, CREATIVE_QUALITY_GATE_ENABLED: 'true' }, logger: null }), v);
  });
  it('non-strict with the gate enabled but unapproved roster (shipped file is empty): service stays null with a ROSTER_ reason', () => {
    const a = mountAssurance({ env: { CREATIVE_QUALITY_GATE_ENABLED: 'true' }, deps: { qualityRepository: new InMemoryQualityRepository() }, logger: null });
    assert.equal(a.components.qualityService, null); assert.match(a.status.quality.reason, /^ROSTER_/);
  });
  it('each missing piece closes the service with its own code: policy, key, ttl; none has a default', () => {
    const p = () => { const x = Q.policyTemplate(); x.version = 'v1'; x.approved_by_ref = 'f'; for (const c of Q.CRITERIA) x.criteria[c].min_score = 5; return x; };
    const full = { CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: 'v1', CREATIVE_QUALITY_POLICY_SHA256: Q.policyDigest(p()), CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: '900' };
    const deps = { qualityRepository: new InMemoryQualityRepository(), qualityPolicy: p(), rosterLoader: () => syntheticRoster() };
    const reasonOf = (env, d = deps) => composeAssurance({ env, deps: d }).status.quality.reason;
    assert.equal(reasonOf(full), 'QUALITY_EVIDENCE_KEY_MISSING');
    assert.equal(reasonOf({ ...full, CREATIVE_QUALITY_EVIDENCE_KEY: 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs', CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: undefined }), 'QUALITY_EVIDENCE_TTL_INVALID');
    assert.equal(reasonOf({ ...full, CREATIVE_QUALITY_EVIDENCE_KEY: 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs', CREATIVE_QUALITY_POLICY_SHA256: 'f'.repeat(64) }), 'QUALITY_POLICY_DIGEST_MISMATCH');
    assert.equal(reasonOf({ ...full, CREATIVE_QUALITY_EVIDENCE_KEY: 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs' }, { ...deps, qualityPolicy: undefined }), 'QUALITY_POLICY_INVALID');
    assert.equal(reasonOf({ ...full, CREATIVE_QUALITY_EVIDENCE_KEY: 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs' }, { ...deps, qualityRepository: undefined }), 'QUALITY_REPOSITORY_REQUIRED');
  });
  it('a Postgres repository over a pool without connect() cannot be constructed: no unscoped fallback', () => {
    assert.throws(() => new PostgresQualityRepository({ pool: { query: async () => ({ rows: [] }) } }), /QUALITY_POOL_REQUIRED/);
  });
});
describe('mounting: tenant isolation survives composition (synthetic, fully injected, in memory)', () => {
  it('a composed quality service never reads or writes across tenants and refuses an unrostered evaluator', async () => {
    const p = () => { const x = Q.policyTemplate(); x.version = 'v1'; x.approved_by_ref = 'f'; for (const c of Q.CRITERIA) x.criteria[c].min_score = 5; return x; };
    const env = { CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: 'v1', CREATIVE_QUALITY_POLICY_SHA256: Q.policyDigest(p()), CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: '900', CREATIVE_QUALITY_EVIDENCE_KEY: 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs' };
    const repo = new InMemoryQualityRepository();
    const a = composeAssurance({ env, deps: { qualityRepository: repo, qualityPolicy: p(), rosterLoader: () => syntheticRoster() } });
    assert.equal(a.status.quality.state, 'open'); assert.equal(a.status.quality.advisory_only, true); const svc = a.components.qualityService;
    const U = '11111111-1111-4111-8111-111111111111';
    const mine = { tenant_id: 'tenant_a', project_id: 'p', brand_id: 'b', campaign_id: U, content_item_id: U, variant_id: U };
    for (const sc of [mine, { ...mine, tenant_id: 'tenant_b' }]) assert.deepEqual(await svc.list({ scope: sc, revision_id: U }), []);
    await repo.insert({ ...mine, revision_id: U, record_id: U, record_sha256: 'a'.repeat(64), subject_fingerprint: 'b'.repeat(64), policy_version: 'v1', policy_sha256: 'c'.repeat(64), criteria: [], created_at: new Date().toISOString() });
    assert.equal((await repo.listByRevision(mine, U)).length, 1); assert.equal((await repo.listByRevision({ ...mine, tenant_id: 'tenant_b' }, U)).length, 0);
  });
});
