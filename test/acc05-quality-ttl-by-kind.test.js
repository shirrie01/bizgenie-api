// BG-ACC05 C5: optional per-evaluator-kind evidence lifetimes (can only tighten the single FD-09 ceiling; no values approved or defaulted). Fixtures reused from the FD-09 suite.
// (original header) FD-09 mandatory scope-bound evidence expiry (durations NOT approved: configurable bounded TTL, no default). Negative tests: missing/invalid TTL config, missing/forged/extended/expired validity,
// exact-instant boundary, tenant/scope replay, forged evidence, not-stored-as-attested, TOCTOU read-once. Advisory only: blocks:false everywhere.
const assert = require('node:assert/strict'); const { describe, it } = require('node:test');
const Q = require('../src/quality/creativeAcceptance'); const { createQualityService } = require('../src/quality/service'); const { InMemoryQualityRepository } = require('../src/quality/repository');
const { loadQualityConfig, resolveEvidenceTtl, QualityConfigError } = require('../src/quality/policyConfig');
const { rosterFor, syntheticRoster, validity } = require('./support/qualityTrust');
const NOW = new Date('2026-12-04T10:00:00Z'); const iso = (ms) => new Date(ms).toISOString(); const T = NOW.getTime();
const KEY = 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs'; const U = '11111111-1111-4111-8111-111111111111'; const U2 = '22222222-2222-4222-8222-222222222222';
const SCOPE = { tenant_id: 'tenant_a', project_id: 'p', brand_id: 'b', campaign_id: U, content_item_id: U, variant_id: U };
const SUBJECT = { content_kind: 'image', asset_version_id: 'a1', asset_sha256: 'a'.repeat(64), campaign_brief_id: 'cb', brand_brain_version: 1, provider: 'x', model: 'm' };
const fp = Q.subjectFingerprint(SUBJECT); const ROSTER = syntheticRoster();
const policy = () => { const p = Q.policyTemplate(); p.version = 'v1'; p.approved_by_ref = 'f'; for (const c of Q.CRITERIA) p.criteria[c].min_score = 5; return p; };
const envFor = (over = {}) => ({ CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: 'v1', CREATIVE_QUALITY_POLICY_SHA256: Q.policyDigest(policy()), CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: '900', ...over });
const make = (over = {}, clock = () => NOW) => { const repo = new InMemoryQualityRepository(); return { repo, svc: createQualityService({ env: envFor(over), policy: policy(), repository: repo, evidenceKey: KEY, roster: ROSTER, clock }) }; };
const sign = (scope = SCOPE, rev = U, over = {}, win = validity(NOW)) => Object.fromEntries(Q.CRITERIA.map((c) => { const e = { subject_fingerprint: fp, verdict: 'pass', score: 9, basis_ref: `b-${c}`, evaluator: { kind: 'human', id: 'r1', role: 'x' }, ...win, ...(over[c] || {}) }; e.evidence_digest = Q.evidenceDigest(c, e, fp, KEY, Q.scopeBinding(scope, rev)); return [c, e]; }));
const assess = (svc, ev, o = {}) => svc.assess({ scope: SCOPE, revision_id: U, subject: SUBJECT, evidence: ev, ...o });
const win = (issuedOffsetMs, ttlMs) => ({ issued_at: iso(T + issuedOffsetMs), expires_at: iso(T + issuedOffsetMs + ttlMs) });


const MAP = (m) => JSON.stringify(m);
describe('per-kind TTL map: optional, closed, can only tighten the ceiling', () => {
  it('absent map changes nothing; present map is exposed by describe(); the single ceiling is still required', () => {
    const a = make(); assert.equal(a.svc.describe().evidence_ttl_by_kind, null);
    const b = make({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS_BY_KIND: MAP({ human: 600, deterministic: 120 }) }); assert.deepEqual({ ...b.svc.describe().evidence_ttl_by_kind }, { human: 600, deterministic: 120 });
    assert.throws(() => make({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: undefined, CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS_BY_KIND: MAP({ human: 600 }) }), (e) => e.code === 'QUALITY_EVIDENCE_TTL_INVALID');
  });
  it('malformed, unknown-kind, out-of-bounds, array/empty and above-ceiling maps fail closed at construction (never silently ignored)', () => {
    for (const bad of ['not json', '[]', '{}', '"human"', MAP({ robot: 600 }), MAP({ human: 59 }), MAP({ human: 604801 }), MAP({ human: 1.5 }), MAP({ human: '600' }), MAP({ human: null }), MAP({ human: 901 })]) assert.throws(() => make({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS_BY_KIND: bad }), (e) => e instanceof QualityConfigError && /QUALITY_EVIDENCE_TTL_BY_KIND_(INVALID|EXCEEDS_CEILING)/.test(e.code), bad);
    assert.ok(make({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS_BY_KIND: '' }).svc, 'empty string = not set');
  });
  it('human evidence longer than its per-kind lifetime is refused even though it is inside the ceiling; at or under it is accepted', async () => {
    const { svc } = make({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS_BY_KIND: MAP({ human: 600 }) });
    const long = await assess(svc, sign(SCOPE, U, {}, { issued_at: iso(T - 1000), expires_at: iso(T - 1000 + 700000) })); assert.equal(long.eligible, false); assert.ok(long.reasons.includes('EVIDENCE_TTL_EXCEEDED:originality')); assert.equal(long.recorded, false);
    const ok = await assess(svc, sign(SCOPE, U, {}, { issued_at: iso(T - 1000), expires_at: iso(T - 1000 + 600000) })); assert.equal(ok.eligible, true); assert.equal(ok.recorded, true);
  });
  it('validityProblem applies the kind-specific bound, falls back to the ceiling for unmapped kinds, and refuses an invalid or ceiling-exceeding map', () => {
    const base = { issued_at: iso(T), expires_at: iso(T + 300000) }; const ex = (m, max = 900) => ({ now: new Date(T + 1), maxTtlSeconds: max, ...(m ? { maxTtlByKind: m } : {}) });
    assert.equal(Q.validityProblem({ ...base, evaluator: { kind: 'deterministic' } }, ex({ deterministic: 120 })), 'EVIDENCE_TTL_EXCEEDED');
    assert.equal(Q.validityProblem({ ...base, evaluator: { kind: 'deterministic' } }, ex({ deterministic: 300 })), null);
    assert.equal(Q.validityProblem({ ...base, evaluator: { kind: 'human' } }, ex({ deterministic: 120 })), null, 'unmapped kind uses the single ceiling');
    assert.equal(Q.validityProblem({ ...base, evaluator: { kind: 'deterministic' } }, ex({ deterministic: 901 })), 'EVIDENCE_TTL_CONFIG_INVALID', 'a map can never extend the ceiling');
    assert.equal(Q.validityProblem({ ...base, evaluator: { kind: 'model' } }, ex({ robot: 100 })), 'EVIDENCE_TTL_CONFIG_INVALID');
    assert.equal(Q.validityProblem({ ...base, evaluator: 'deterministic' }, ex({ deterministic: 120 })), 'EVIDENCE_TTL_EXCEEDED', 'string-form evaluator kind is mapped too');
  });
  it('the map is loaded only from the host environment: a request cannot supply it', () => {
    assert.equal(loadQualityConfig({}).evidence_ttl_by_kind, null); assert.equal(loadQualityConfig({}).evidence_ttl_by_kind_invalid, false);
    assert.equal(loadQualityConfig({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS_BY_KIND: 'x' }).evidence_ttl_by_kind_invalid, true);
  });
});
