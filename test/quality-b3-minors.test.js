// Lane B-3 regressions (R3 MINOR-1, MINOR-2, INFO-2, INFO-3, INFO-4). Source-only; no network, no DB. Advisory only: blocks:false everywhere.
const assert = require('node:assert/strict'); const { describe, it } = require('node:test'); const { randomBytes } = require('node:crypto');
const Q = require('../src/quality/creativeAcceptance'); const { CRITERIA, policyTemplate, policyDigest, subjectFingerprint, evaluate, validEvidenceKey, snapshotEvidence } = Q;
const { createQualityService } = require('../src/quality/service'); const { InMemoryQualityRepository } = require('../src/quality/repository');
const { syntheticRoster, TTL_ENV, validity } = require('./support/qualityTrust'); const ROSTER = syntheticRoster();
const KEY = randomBytes(32).toString('hex');
const SUBJECT = { content_kind: 'image', asset_version_id: 'a1', asset_sha256: 'a'.repeat(64), campaign_brief_id: 'cb', brand_brain_version: 1, provider: 'x', model: 'm' };
const U = '11111111-1111-4111-8111-111111111111'; const U2 = '22222222-2222-4222-8222-222222222222';
const SCOPE = { tenant_id: 'tenant_a', project_id: 'p', brand_id: 'b', campaign_id: U, content_item_id: U, variant_id: U };
const policy = () => { const p = policyTemplate(); p.version = 'v1'; p.approved_by_ref = 'founder-1'; for (const c of CRITERIA) p.criteria[c].min_score = 5; return p; };
const env = (p) => ({ CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: p.version, CREATIVE_QUALITY_POLICY_SHA256: policyDigest(p), ...TTL_ENV });
const mk = (repoOpts) => { const p = policy(); const repo = new InMemoryQualityRepository(repoOpts); return { p, repo, svc: createQualityService({ env: env(p), policy: p, repository: repo, evidenceKey: KEY, roster: ROSTER }) }; };
const fp = subjectFingerprint(SUBJECT);
const signed = (scope = SCOPE, rev = U, over = {}) => Object.fromEntries(CRITERIA.map((c) => { const e = { subject_fingerprint: fp, verdict: 'pass', score: 9, basis_ref: `b-${c}`, evaluator: { kind: 'human', id: 'r1', role: 'x' }, ...validity(), ...(over[c] || {}) }; e.evidence_digest = Q.evidenceDigest(c, e, fp, KEY, Q.scopeBinding(scope, rev)); return [c, e]; }));
const assess = (svc, evidence, over = {}) => svc.assess({ scope: SCOPE, revision_id: U, subject: SUBJECT, evidence, ...over });

describe('MINOR-1 evidence is snapshotted once and verification reads the same frozen snapshot', () => {
  it('getter that flips score after signing (r3-b "getter thr") is refused, never eligible, nothing persisted', async () => {
    const { svc, repo } = mk(); const ev = signed(SCOPE, U, { originality: { score: 3 } }); const e = ev.originality; const { score } = e; let reads = 0;
    Object.defineProperty(e, 'score', { enumerable: true, get() { reads++; return reads <= 2 ? score : 10; } });
    const r = await assess(svc, ev); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.deepEqual(r.reasons, ['EVIDENCE_INVALID']); assert.equal(r.blocks, false); assert.equal(reads, 0, 'accessor never invoked'); assert.equal(repo.rows.length, 0);
    assert.equal(evaluate({ subject: SUBJECT, evidence: ev, policy: policy(), trusted: { version: 'v1', policy_sha256: policyDigest(policy()) }, evidenceKey: KEY, binding: Q.scopeBinding(SCOPE, U) }).eligible, false);
  });
  it('Proxy, class instance, odd prototype, accessor on evaluator, non-enumerable and symbol keys are all refused', () => {
    const base = () => signed(); const bad = [];
    bad.push(new Proxy(base(), {})); const p2 = base(); p2.originality = new Proxy(p2.originality, {}); bad.push(p2);
    class E { constructor() { Object.assign(this, base().originality); } } const p3 = base(); p3.originality = new E(); bad.push(p3);
    const p4 = base(); Object.setPrototypeOf(p4.originality, { inherited: 1 }); bad.push(p4);
    const p5 = base(); Object.defineProperty(p5.originality.evaluator, 'id', { enumerable: true, get: () => 'r1' }); bad.push(p5);
    const p6 = base(); Object.defineProperty(p6.originality, 'hidden', { enumerable: false, value: 1 }); bad.push(p6);
    const p7 = base(); p7.originality[Symbol('x')] = 1; bad.push(p7); bad.push(Object.setPrototypeOf(base(), { x: 1 })); bad.push(JSON.parse('{"__proto__":{"x":1},"originality":{}}')); bad.push([]); bad.push('x');
    for (const b of bad) assert.equal(snapshotEvidence(b), null);
    assert.ok(snapshotEvidence(base())); assert.ok(snapshotEvidence(null)); assert.ok(snapshotEvidence(undefined));
  });
  it('the snapshot is deep-frozen and detached: mutating the caller object afterwards changes neither decision nor stored record', async () => {
    const { svc, repo } = mk(); const ev = signed(); const s = snapshotEvidence(ev); assert.ok(Object.isFrozen(s) && Object.isFrozen(s.originality) && Object.isFrozen(s.originality.evaluator));
    ev.originality.score = 0; assert.equal(s.originality.score, 9);
    const ev2 = signed(); const r = await assess(svc, ev2); ev2.originality.score = 1; ev2.originality.evaluator.id = 'z'; assert.equal(r.eligible, true); const c = repo.rows[0].criteria.find((x) => x.criterion === 'originality'); assert.equal(c.score, 9); assert.equal(c.evaluator.id, 'r1');
  });
});

describe('MINOR-2 unattested evidence never consumes the per-revision cap', () => {
  it('105 garbage variants (r3-b scenario) are not persisted; a real attested assessment is still recordable and eligible', async () => {
    const { svc, repo } = mk(); for (let i = 0; i < 105; i++) { const ev = signed(); ev.originality.basis_ref = `junk${i}`; const r = await assess(svc, ev); assert.equal(r.recorded, false); assert.equal(r.eligible, false); assert.equal(r.blocks, false); assert.ok(r.reasons.includes('EVIDENCE_NOT_ATTESTED_NOT_RECORDED')); }
    assert.equal(repo.rows.length, 0); const real = await assess(svc, signed()); assert.equal(real.eligible, true); assert.equal(real.recorded, true); assert.equal(repo.rows.length, 1);
  });
  it('forged digests, wrong key and unsigned evidence are not recorded either, even with a tiny cap', async () => {
    const { svc, repo } = mk({ maxPerRevision: 2 }); for (let i = 0; i < 10; i++) { const ev = signed(); for (const c of CRITERIA) { ev[c].basis_ref = `f${i}`; ev[c].evidence_digest = Q.evidenceDigest(c, ev[c], fp, randomBytes(32).toString('hex'), Q.scopeBinding(SCOPE, U)); } assert.equal((await assess(svc, ev)).recorded, false); }
    assert.equal((await assess(svc, {})).recorded, true, 'empty evidence is a single replayable record'); assert.equal(repo.rows.length, 1);
    assert.equal((await assess(svc, signed())).recorded, true);
  });
});

describe('INFO-2 key entropy policy', () => {
  it('patterned or low-entropy keys are rejected; random keys accepted', () => {
    const bad = ['abcdefgh'.repeat(4), 'abcdefghijklmnop'.repeat(2), '0123456789abcdef'.repeat(4), 'abcdefghijklmnopqrstuvwxyz012345', 'a'.repeat(64), Buffer.alloc(40), Buffer.from(Array.from({ length: 40 }, (_, i) => i)), 'abcdefghijklmno'.repeat(3), 'short', 'ab'.repeat(32)];
    for (const k of bad) assert.equal(validEvidenceKey(k), false, String(k).slice(0, 20));
    for (let i = 0; i < 20; i++) { assert.equal(validEvidenceKey(randomBytes(32)), true); assert.equal(validEvidenceKey(randomBytes(32).toString('hex')), true); }
    const p = policy(); assert.throws(() => createQualityService({ env: env(p), policy: p, repository: new InMemoryQualityRepository(), evidenceKey: 'abcdefgh'.repeat(4) }), /QUALITY_EVIDENCE_KEY_MISSING/);
  });
});

describe('INFO-3 evidence is bound to tenant/project/scope/revision inside the HMAC', () => {
  it('evidence signed for tenant A does not verify for tenant B, another project/variant, or another revision (cross-tenant replay)', async () => {
    const { svc, repo } = mk(); const forA = signed(SCOPE, U); assert.equal((await assess(svc, forA)).eligible, true);
    for (const [scope, rev] of [[{ ...SCOPE, tenant_id: 'tenant_b' }, U], [{ ...SCOPE, project_id: 'other' }, U], [{ ...SCOPE, variant_id: U2 }, U], [SCOPE, U2]]) { const r = await assess(svc, forA, { scope, revision_id: rev }); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.ok(r.reasons.some((x) => x.startsWith('EVIDENCE_INTEGRITY'))); }
    assert.equal(repo.rows.length, 1);
  });
  it('unbound (binding-less) signatures do not verify through the service', async () => {
    const { svc } = mk(); const ev = signed(); for (const c of CRITERIA) ev[c].evidence_digest = Q.evidenceDigest(c, ev[c], fp, KEY); assert.equal((await assess(svc, ev)).eligible, false);
  });
});

describe('INFO-4 claimed evaluator identity is reported only for attested criteria', () => {
  it('a criterion that failed integrity shows evaluator null in the result; attested criteria keep theirs', async () => {
    const { svc, repo } = mk(); const ev = signed(); ev.originality.score = 7; const r = await assess(svc, ev);
    assert.equal(r.criteria.find((c) => c.criterion === 'originality').evaluator, null); assert.equal(r.criteria.find((c) => c.criterion === 'originality').verdict, null);
    assert.deepEqual(r.criteria.find((c) => c.criterion === 'brand_fidelity').evaluator, { kind: 'human', id: 'r1', role: 'x' }); assert.equal(repo.rows.length, 0);
    const partial = signed(); delete partial.originality; const r2 = await assess(svc, partial); assert.equal(r2.recorded, true); assert.equal(repo.rows[0].criteria.find((c) => c.criterion === 'originality').evaluator, null);
  });
});
