// Lane B-2 security regressions (R2 findings M-B1, M-B2, m-B3, plus schema strictness). Source-only; no network, no DB.
const assert = require('node:assert/strict'); const { describe, it } = require('node:test'); const { createHash } = require('node:crypto');
const Q = require('../src/quality/creativeAcceptance'); const { CRITERIA, policyTemplate, policyDigest, subjectFingerprint, evaluate, validEvidenceKey } = Q;
const { createQualityService, evidenceBounded } = require('../src/quality/service'); const { InMemoryQualityRepository } = require('../src/quality/repository');
const { validateTreatment } = require('../src/quality/creativeTreatment'); const synthetic = require('./helpers/synthetic-treatment');
const { DnaPlanRecord } = require('../src/creative-intelligence/schema');
const { syntheticRoster, TTL_ENV, validity } = require('./support/qualityTrust'); const ROSTER = syntheticRoster();
const KEY = 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs';
const SUBJECT = { content_kind: 'image', asset_version_id: 'a1', asset_sha256: 'a'.repeat(64), campaign_brief_id: 'cb', brand_brain_version: 1, provider: 'x', model: 'm' };
const U = '11111111-1111-4111-8111-111111111111'; const SCOPE = { tenant_id: 't', project_id: 'p', brand_id: 'b', campaign_id: U, content_item_id: U, variant_id: U };
const policy = () => { const p = policyTemplate(); p.version = 'v1'; p.approved_by_ref = 'founder-1'; for (const c of CRITERIA) p.criteria[c].min_score = 5; return p; };
const env = (p) => ({ CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: p.version, CREATIVE_QUALITY_POLICY_SHA256: policyDigest(p), ...TTL_ENV });
const mk = (extra = {}) => { const p = policy(); const repo = new InMemoryQualityRepository(extra.repo); return { p, repo, svc: createQualityService({ env: env(p), policy: p, repository: repo, evidenceKey: KEY, roster: ROSTER, ...extra.deps }) }; };
const fp = subjectFingerprint(SUBJECT); const BIND = Q.scopeBinding(SCOPE, U);
const evFor = (digest) => Object.fromEntries(CRITERIA.map((c) => { const e = { subject_fingerprint: fp, verdict: 'pass', score: 10, basis_ref: 'forged', evaluator: { kind: 'human', id: 'r1', role: 'x' }, ...validity() }; e.evidence_digest = digest(c, e); return [c, e]; }));
const unkeyed = (c, e) => createHash('sha256').update(Q.canonical({ c, v: e.verdict, s: e.score ?? null, e: e.evaluator, b: e.basis_ref, fp })).digest('hex');
const assess = (svc, evidence, over = {}) => svc.assess({ scope: SCOPE, revision_id: U, subject: SUBJECT, evidence, ...over });

describe('M-B1 evidence is attested under a server key', () => {
  it('forged all-human evidence with an unkeyed digest, or a wrong key, is never eligible (p2 scenario)', async () => {
    const { svc, repo } = mk(); for (const digest of [unkeyed, (c, e) => Q.evidenceDigest(c, e, fp, 'att-g7Qz-p3Lm-x9Wc-r2Vb-k8Hd-y5Nf')]) { const r = await assess(svc, evFor(digest)); assert.equal(r.eligible, false); assert.equal(r.blocks, false); assert.ok(r.reasons.some((x) => x.startsWith('EVIDENCE_INTEGRITY'))); }
  });
  it('evidence attested with the server key is eligible; tampering after attestation is not', async () => {
    const { svc } = mk(); assert.equal((await assess(svc, evFor((c, e) => Q.evidenceDigest(c, e, fp, KEY, BIND)))).eligible, true);
    const ev = evFor((c, e) => Q.evidenceDigest(c, e, fp, KEY, BIND)); ev.originality.score = 9; assert.equal((await assess(svc, ev)).eligible, false);
  });
  it('there is no default key: evidenceDigest and evaluate refuse a missing or weak key', () => {
    for (const k of [undefined, null, '', 'short', 'a'.repeat(64), Buffer.alloc(40), {}, 12345]) { assert.equal(validEvidenceKey(k), false); assert.throws(() => Q.evidenceDigest('originality', { verdict: 'pass' }, fp, k), /EVIDENCE_KEY_REQUIRED/); }
    const p = policy(); const ev = evFor((c, e) => Q.evidenceDigest(c, e, fp, KEY, BIND)); const base = { binding: BIND, subject: SUBJECT, evidence: ev, policy: p, trusted: { version: 'v1', policy_sha256: policyDigest(p) }, requireEvaluatorIdentity: true, roster: ROSTER, expiry: { now: new Date(), maxTtlSeconds: 900 } };
    assert.equal(evaluate(base).eligible, false); assert.deepEqual(evaluate(base).reasons, ['EVIDENCE_KEY_MISSING']); assert.equal(evaluate({ ...base, evidenceKey: 'weak' }).eligible, false); assert.equal(evaluate({ ...base, evidenceKey: KEY }).eligible, true);
  });
  it('enabled service fails closed at construction without a key; disabled service needs none; the key can come from host env', () => {
    const p = policy(); const repository = new InMemoryQualityRepository();
    for (const k of [undefined, '', 'weak']) assert.throws(() => createQualityService({ env: env(p), policy: p, repository, roster: ROSTER, evidenceKey: k }), /QUALITY_EVIDENCE_KEY_MISSING/);
    assert.equal(createQualityService({ env: {}, policy: p, repository }), null);
    assert.ok(createQualityService({ env: { ...env(p), CREATIVE_QUALITY_EVIDENCE_KEY: KEY }, policy: p, repository, roster: ROSTER }));
    assert.throws(() => createQualityService({ env: { ...env(p), CREATIVE_QUALITY_EVIDENCE_KEY: 'weak' }, policy: p, repository, roster: ROSTER }), /QUALITY_EVIDENCE_KEY_MISSING/);
  });
  it('the key is never exposed by describe() or stored records', async () => {
    const { svc, repo } = mk(); await assess(svc, evFor((c, e) => Q.evidenceDigest(c, e, fp, KEY, BIND))); assert.ok(!JSON.stringify(svc.describe()).includes(KEY)); assert.ok(!JSON.stringify(repo.rows).includes(KEY));
  });
});

describe('M-B2 bounded stored strings', () => {
  const good = () => evFor((c, e) => Q.evidenceDigest(c, e, fp, KEY, BIND));
  it('three 1 MB verdicts are refused before persistence (p2 scenario): no rows, blocks:false', async () => {
    const { svc, repo } = mk(); for (let i = 0; i < 3; i++) { const ev = good(); ev.originality.verdict = 'x'.repeat(1e6) + i; const r = await assess(svc, ev); assert.deepEqual(r.reasons, ['EVIDENCE_OVERSIZE']); assert.equal(r.recorded, false); assert.equal(r.blocks, false); }
    assert.equal(repo.rows.length, 0);
  });
  it('oversize basis_ref, digest, evaluator fields and subject are refused even when the evaluator would be rejected', async () => {
    const { svc, repo } = mk(); const cases = [(e) => { e.basis_ref = 'b'.repeat(5000); }, (e) => { e.evidence_digest = 'f'.repeat(5000); }, (e) => { e.evaluator = { kind: 'robot', id: 'z'.repeat(5000) }; }, (e) => { e.evaluator = 'q'.repeat(5000); }, (e) => { e.extra = 'z'.repeat(5000); }, (e) => { e.evaluator = { kind: 'human', id: 'r', role: 'x', ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 1])) }; }];
    for (const f of cases) { const ev = good(); f(ev.approved_claims); const r = await assess(svc, ev); assert.deepEqual(r.reasons, ['EVIDENCE_OVERSIZE']); }
    assert.equal(repo.rows.length, 0); assert.equal(evidenceBounded([]), false); assert.equal(evidenceBounded('s'), false);
  });
  it('within-limit junk is never persisted when unattested; attested-but-invalid values are stored only as closed or pattern-bounded values (null otherwise)', async () => {
    const { svc, repo } = mk(); const ev = good(); Object.assign(ev.originality, { verdict: 'whatever-free-text', basis_ref: 'has spaces and <b>html</b>', score: 99 });
    const r = await assess(svc, ev); assert.equal(r.recorded, false); assert.equal(repo.rows.length, 0);
    const ev2 = good(); ev2.originality.score = 99; ev2.originality.evidence_digest = Q.evidenceDigest('originality', ev2.originality, fp, KEY, BIND);
    const r2 = await assess(svc, ev2); assert.equal(r2.recorded, true); const c = repo.rows[0].criteria.find((x) => x.criterion === 'originality'); assert.equal(c.score, null); assert.equal(c.status, 'unverified');
    assert.ok(JSON.stringify(repo.rows[0]).length < 16384);
    const ok = repo.rows[0].criteria.find((x) => x.criterion === 'brand_fidelity'); assert.equal(ok.verdict, 'pass'); assert.equal(ok.basis_ref, 'forged');
  });
  it('per-revision record cap: variation beyond the cap is refused with QUALITY_RECORD_LIMIT, replays still succeed', async () => {
    const { svc, repo } = mk({ repo: { maxPerRevision: 3 } }); const variant = (i) => { const ev = good(); ev.originality.basis_ref = `v${i}`; ev.originality.evidence_digest = Q.evidenceDigest('originality', ev.originality, fp, KEY, BIND); return ev; };
    const first = [0, 1, 2].map(variant); for (const v of first) assert.equal((await assess(svc, v)).recorded, true);
    const over = await assess(svc, variant(9)); assert.equal(over.recorded, false); assert.ok(over.reasons.includes('QUALITY_RECORD_LIMIT')); assert.equal(over.eligible, false); assert.equal(repo.rows.length, 3);
    assert.equal((await assess(svc, first[1])).recorded, true); assert.equal(repo.rows.length, 3); // an identical replay (same signed evidence) is idempotent
  });
  it('blocking stays impossible: every outcome carries blocks:false', async () => {
    const { svc } = mk(); for (const ev of [good(), {}, null, 'x']) assert.equal((await assess(svc, ev)).blocks, false);
    assert.equal((await svc.assess({})).blocks, false);
  });
});

describe('m-B3 treatment bounds and schema strictness', () => {
  const t = (f) => { const x = synthetic(); f(x); return validateTreatment(x); };
  it('baseline synthetic treatment is valid', () => assert.equal(validateTreatment(synthetic()).valid, true));
  it('Infinity, NaN, huge and string durations are invalid (p3 scenario)', () => {
    for (const v of [Infinity, NaN, 2e9, 61, '8', -1, 0]) assert.equal(t((x) => { x.duration_s = v; }).valid, false, String(v));
    assert.equal(t((x) => { x.duration_s = Infinity; x.shots.forEach((s) => { s.duration_s = Infinity; }); }).valid, false);
    assert.equal(t((x) => { x.duration_s = 2e9; x.shots.forEach((s) => { s.duration_s = 1e9; }); }).valid, false);
    assert.equal(t((x) => { x.hook.duration_s = Infinity; }).valid, false); assert.equal(t((x) => { x.platform_variants[0].max_duration_s = Infinity; }).valid, false);
  });
  it('total duration must not exceed any platform variant max', () => { assert.ok(t((x) => { x.platform_variants[0].max_duration_s = 5; }).issues.includes('DURATION_EXCEEDS_PLATFORM_MAX')); });
  it('array or non-string aspect and non-string reference ids are invalid', () => {
    assert.equal(t((x) => { x.platform_variants[0].aspect = ['9:16']; }).valid, false); assert.equal(t((x) => { x.platform_variants[0].aspect = { toString: () => '9:16' }; }).valid, false);
    assert.equal(t((x) => { x.product_fidelity.reference_asset_ids = [['a']]; }).valid, false); assert.equal(t((x) => { x.claims_used = 'a'; }).valid, false);
  });
  it('DnaPlanRecord rejects unknown keys including __proto__ payloads and does not pollute', () => {
    const base = { schema_version: 'content-dna.v1', classification_version: 'x', hook_type: 'a', narrative_framework: 'a', engagement_trigger_type: 'a', cta_type: 'a', hook: null, context: null, value: null, engagement_trigger: null, closure_cta: null, provenance: 'customer_declared_plan', verified_against_output: false };
    assert.equal(DnaPlanRecord.safeParse({ ...base, extra_key: 1 }).success, false); assert.equal(DnaPlanRecord.safeParse({ ...base, ...JSON.parse('{"__proto__":{"polluted":1}}'), evil: {} }).success, false); assert.equal({}.polluted, undefined);
  });
});
