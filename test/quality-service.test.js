const assert = require('node:assert/strict'); const { describe, it } = require('node:test');
const Q = require('../src/quality/creativeAcceptance');
const { createQualityService } = require('../src/quality/service');
const { loadQualityConfig, resolveTrustedPolicy, QualityConfigError } = require('../src/quality/policyConfig');
const { InMemoryQualityRepository } = require('../src/quality/repository');
const { CRITERIA, policyTemplate, policyDigest, subjectFingerprint, evidenceDigest: rawDigest, evaluate: rawEvaluate, isPublicationEligible: rawEligible } = Q;
const TEST_KEY = 'uT-evK3y-q8Zp-m2Wx-c7Lr-h5Bd-n9Fs-j4'; // test-only HMAC key
const evaluate = (i) => rawEvaluate(i && typeof i === 'object' && !Array.isArray(i) ? { evidenceKey: TEST_KEY, binding: BINDING, roster: ROSTER, expiry: { now: NOW, maxTtlSeconds: 900 }, ...i } : i); const isPublicationEligible = (i) => rawEligible(i && typeof i === 'object' && !Array.isArray(i) ? { evidenceKey: TEST_KEY, binding: BINDING, roster: ROSTER, expiry: { now: NOW, maxTtlSeconds: 900 }, ...i } : i); const evidenceDigest = (c, e, fp) => rawDigest(c, e, fp, TEST_KEY, BINDING);
const SUBJECT = { content_kind: 'video', asset_version_id: 'asset-v1', asset_sha256: 'a'.repeat(64), campaign_brief_id: 'brief-1', brand_brain_version: '7', provider: 'fixture-provider', model: 'fixture-model' };
const SCOPE = { tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', campaign_id: '11111111-1111-4111-8111-111111111111', content_item_id: '22222222-2222-4222-8222-222222222222', variant_id: '33333333-3333-4333-8333-333333333333' };
const { syntheticRoster, TTL_ENV, validity } = require('./support/qualityTrust'); const NOW = new Date('2026-12-04T10:00:00Z'); const ROSTER = syntheticRoster();
const REVISION = '44444444-4444-4444-8444-444444444444'; const BINDING = Q.scopeBinding(SCOPE, REVISION); // evidence is signed for this scope + revision
const policy = () => { const p = policyTemplate(); p.version = 'policy-v1'; p.approved_by_ref = 'founder-approval-1'; for (const c of CRITERIA) p.criteria[c].min_score = 8; return p; };
const identity = (kind) => (kind === 'human' ? { kind, id: 'reviewer-1', role: 'brand_reviewer' } : kind === 'model' ? { kind, id: 'judge-1', model_id: 'fixture-judge-1' } : { kind, id: 'checker-1', checker_version: '1.0.0' });
const evidence = (pol, over = {}) => Object.fromEntries(CRITERIA.map((c) => { const e = { verdict: 'pass', score: 9, evaluator: identity(pol.criteria[c].allowed_evaluators[0]), basis_ref: `ev-${c}`, subject_fingerprint: subjectFingerprint(SUBJECT), ...validity(NOW), ...(over[c] || {}) }; e.evidence_digest = evidenceDigest(c, e, e.subject_fingerprint); return [c, e]; }));
const envFor = (p, over = {}) => ({ CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: p.version, CREATIVE_QUALITY_POLICY_SHA256: policyDigest(p), ...TTL_ENV, ...over });
const make = (over = {}) => { const p = over.policy || policy(); const repository = new InMemoryQualityRepository(); return { p, repository, svc: createQualityService({ env: envFor(p, over.env), evidenceKey: TEST_KEY, roster: ROSTER, policy: p, repository, clock: () => new Date('2026-12-04T10:00:00Z'), newId: () => '55555555-5555-4555-8555-555555555555' }) }; };

describe('quality service flags and server-owned policy (C3)', () => {
  it('returns null when the gate is off (default), for any non-exact value, and never reads a policy then', () => {
    const p = policy();
    for (const flag of [undefined, '', 'false', 'TRUE', '1', 'yes', 'true ']) assert.equal(createQualityService({ env: envFor(p, { CREATIVE_QUALITY_GATE_ENABLED: flag }), policy: undefined, repository: new InMemoryQualityRepository() }), null, String(flag));
    assert.equal(createQualityService({ env: {}, repository: null }), null); assert.equal(createQualityService(), null);
  });
  it('fails closed at construction when enabled with a missing, malformed, mismatched or edited policy pin', () => {
    const p = policy(); const repository = new InMemoryQualityRepository(); const code = (env, pol = p) => { try { createQualityService({ env, evidenceKey: TEST_KEY, roster: ROSTER, policy: pol, repository }); } catch (e) { assert.ok(e instanceof QualityConfigError); return e.code; } return 'NO_THROW'; };
    assert.equal(code({ CREATIVE_QUALITY_GATE_ENABLED: 'true' }), 'QUALITY_POLICY_PIN_MISSING');
    assert.equal(code(envFor(p, { CREATIVE_QUALITY_POLICY_SHA256: undefined })), 'QUALITY_POLICY_PIN_MISSING');
    assert.equal(code(envFor(p, { CREATIVE_QUALITY_POLICY_SHA256: 'NOT-A-DIGEST' })), 'QUALITY_POLICY_PIN_MISSING');
    assert.equal(code(envFor(p), null), 'QUALITY_POLICY_INVALID');
    assert.equal(code(envFor(p), policyTemplate()), 'QUALITY_POLICY_INVALID');
    assert.equal(code(envFor(p, { CREATIVE_QUALITY_POLICY_VERSION: 'policy-v2' })), 'QUALITY_POLICY_VERSION_MISMATCH');
    const edited = policy(); edited.criteria.originality.min_score = 1; assert.equal(code(envFor(p), edited), 'QUALITY_POLICY_DIGEST_MISMATCH');
    assert.equal(code(envFor(p, { CREATIVE_QUALITY_POLICY_SHA256: 'f'.repeat(64) })), 'QUALITY_POLICY_DIGEST_MISMATCH');
    assert.equal(code(envFor(p)), 'NO_THROW');
    assert.throws(() => createQualityService({ env: envFor(p), policy: p }), /QUALITY_REPOSITORY_REQUIRED/);
  });
  it('policy version and digest are read only from server configuration; a policy or pin inside the evidence or the request is ignored', async () => {
    const { p, svc } = make(); const ev = evidence(p); const loose = policy(); loose.criteria.originality.min_score = 1;
    const r = await svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: ev, policy: loose, trusted: { version: 'policy-v1', policy_sha256: policyDigest(loose) } });
    assert.equal(r.eligible, true); assert.equal(r.policy_version, 'policy-v1');
    const weak = evidence(p, { originality: { score: 5 } }); const r2 = await svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: weak, policy: loose, trusted: { version: 'policy-v1', policy_sha256: policyDigest(loose) } });
    assert.equal(r2.eligible, false, 'a customer-supplied weaker policy cannot lower the server threshold'); assert.ok(r2.reasons.includes('BELOW_THRESHOLD:originality'));
    assert.deepEqual(loadQualityConfig({ CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: 'v1', CREATIVE_QUALITY_POLICY_SHA256: 'b'.repeat(64) }).trusted, { version: 'v1', policy_sha256: 'b'.repeat(64) });
    assert.throws(() => resolveTrustedPolicy({ trusted: null }, p), QualityConfigError);
  });
  it('a policy edited after construction by the caller cannot change evaluation (the service holds its own copy)', async () => {
    const { p, svc } = make(); p.criteria.originality.min_score = 1; const r = await svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: evidence(policy(), { originality: { score: 5 } }) });
    assert.equal(r.eligible, false);
  });
});

describe('advisory output (C3)', () => {
  it('returns every criterion with status, reasons and evaluator identity, and no aggregate or hidden score', async () => {
    const { p, svc } = make(); const r = await svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: evidence(p, { technical_integrity: { score: 7 } }) });
    assert.equal(r.advisory, true); assert.equal(r.blocks, false); assert.equal(r.requires_customer_review, true); assert.equal(r.eligible, false);
    assert.deepEqual(r.criteria.map((c) => c.criterion), CRITERIA);
    const t = r.criteria.find((c) => c.criterion === 'technical_integrity'); assert.equal(t.status, 'hard_fail'); assert.deepEqual(t.reasons, ['BELOW_THRESHOLD']);
    assert.deepEqual(r.criteria.find((c) => c.criterion === 'originality').evaluator, identity('human'));
    assert.equal(JSON.stringify(r).includes('aggregate'), false); assert.equal('score' in r, false);
  });
  it('with blocking unauthorised (default) and even when a reference is configured, an ineligible result never blocks: advisory result only', async () => {
    for (const auth of [undefined, 'amendment-b-ref-1']) {
      const { p, svc } = make({ env: { CREATIVE_QUALITY_BLOCKING_AUTHORISED: auth } });
      const bad = evidence(p, { brand_fidelity: { verdict: 'fail' } }); const input = { subject: SUBJECT, evidence: bad, policy: p, trusted: { version: p.version, policy_sha256: policyDigest(p) } };
      assert.equal(isPublicationEligible(input), false);
      const r = await svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: bad });
      assert.equal(r.eligible, false); assert.equal(r.blocks, false); assert.equal(r.advisory, true); assert.equal(r.recorded, true);
      assert.equal(svc.describe().mode, 'advisory'); assert.equal(svc.describe().blocking_authorisation_ref, auth || null);
      assert.equal(Object.hasOwn(svc, 'block'), false); assert.equal(Object.hasOwn(svc, 'enforce'), false);
    }
    assert.equal(loadQualityConfig({}).blocking_authorisation_ref, null); assert.equal(loadQualityConfig({ CREATIVE_QUALITY_BLOCKING_AUTHORISED: 'bad value!' }).blocking_authorisation_ref, null);
  });
  it('still refuses a missing or edited policy digest at evaluation level (POLICY_NOT_TRUSTED) and records nothing', async () => {
    const p = policy(); const ev = evidence(p);
    for (const trusted of [undefined, null, {}, { version: 'policy-v1' }, { version: 'policy-v1', policy_sha256: 'e'.repeat(64) }]) { const r = evaluate({ subject: SUBJECT, evidence: ev, policy: p, trusted }); assert.equal(r.eligible, false); assert.equal(r.reasons[0], 'POLICY_NOT_TRUSTED'); assert.equal(r.record_sha256, null); }
    const edited = policy(); edited.criteria.approved_claims.min_score = 1; assert.equal(evaluate({ subject: SUBJECT, evidence: ev, policy: edited, trusted: { version: 'policy-v1', policy_sha256: policyDigest(p) } }).reasons[0], 'POLICY_NOT_TRUSTED');
  });
});

describe('evaluator identity bound into evidence (C3)', () => {
  it('rejects a bare string evaluator, incomplete or extra identity fields, and an identity swapped after the digest', async () => {
    const { p, svc } = make(); const run = (over) => svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: evidence(p, over) });
    assert.ok((await run({ originality: { evaluator: 'human' } })).reasons.includes('EVALUATOR_NOT_ALLOWED:originality'), 'legacy string not accepted by the service');
    for (const bad of [{ kind: 'human', id: 'r' }, { kind: 'human', id: 'r', role: 'x', extra: 1 }, { kind: 'human', id: '', role: 'x' }, { kind: 'human', id: 'r', model_id: 'm' }, { kind: 'robot', id: 'r' }, [], null]) assert.ok((await run({ originality: { evaluator: bad } })).reasons.includes('EVALUATOR_NOT_ALLOWED:originality'), JSON.stringify(bad));
    const good = evidence(p); good.originality.evaluator = { ...good.originality.evaluator, id: 'someone-else' };
    assert.ok((await svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: good })).reasons.includes('EVALUATOR_UNTRUSTED:originality'), 'not on the roster');
    const swapped = evidence(p); swapped.originality.evaluator = { kind: 'human', id: 'r1', role: 'x' }; // a rostered identity, but the digest was signed for another one
    assert.ok((await svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: swapped })).reasons.includes('EVIDENCE_INTEGRITY:originality'));
  });
  it('requires the kind-specific identity field and enforces the kind ceilings (a model alone never judges originality)', async () => {
    const { p, svc } = make(); const run = (over) => svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: evidence(p, over) });
    assert.equal((await run({ technical_integrity: { evaluator: identity('deterministic') } })).eligible, true);
    assert.ok((await run({ technical_integrity: { evaluator: { kind: 'deterministic', id: 'c' } } })).reasons.includes('EVALUATOR_NOT_ALLOWED:technical_integrity'));
    assert.ok((await run({ originality: { evaluator: identity('model') } })).reasons.includes('EVALUATOR_NOT_ALLOWED:originality'));
    assert.ok((await run({ technical_integrity: { evaluator: identity('model') } })).reasons.includes('EVALUATOR_NOT_ALLOWED:technical_integrity'));
  });
  it('legacy string evaluators are no longer trusted by the pure evaluate(): a bare kind cannot be on a roster (FD-08)', () => {
    const p = policy(); const ev = Object.fromEntries(CRITERIA.map((c) => { const e = { verdict: 'pass', score: 9, evaluator: p.criteria[c].allowed_evaluators[0], basis_ref: `b-${c}`, subject_fingerprint: subjectFingerprint(SUBJECT), ...validity(NOW) }; e.evidence_digest = evidenceDigest(c, e, e.subject_fingerprint); return [c, e]; }));
    const input = { subject: SUBJECT, evidence: ev, policy: p, trusted: { version: p.version, policy_sha256: policyDigest(p) } };
    assert.equal(evaluate(input).eligible, false); assert.ok(evaluate(input).reasons.includes('EVALUATOR_UNTRUSTED:originality')); assert.equal(evaluate({ ...input, requireEvaluatorIdentity: true }).eligible, false);
  });
});

describe('quality records and repository (C3)', () => {
  it('stores an immutable record per assessment, idempotent on replay, scoped by the full tuple', async () => {
    const { p, svc, repository } = make(); const args = { scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: evidence(p) };
    const a = await svc.assess(args); const b = await svc.assess(args);
    assert.equal(a.recorded, true); assert.match(a.record_sha256, /^[0-9a-f]{64}$/); assert.equal(b.record_sha256, a.record_sha256); assert.equal(repository.rows.length, 1);
    const row = repository.rows[0]; assert.equal(row.policy_sha256, policyDigest(p)); assert.equal(row.policy_version, 'policy-v1'); assert.equal(row.created_at, '2026-12-04T10:00:00.000Z'); assert.equal(row.criteria.length, 10);
    assert.equal((await svc.list({ scope: SCOPE, revision_id: REVISION })).length, 1);
    assert.equal((await svc.list({ scope: { ...SCOPE, tenant_id: 'tenant_b' }, revision_id: REVISION })).length, 0, 'cross-tenant read returns nothing');
    assert.equal((await svc.list({ scope: SCOPE, revision_id: '66666666-6666-4666-8666-666666666666' })).length, 0);
    const c = await svc.assess({ ...args, evidence: evidence(p, { originality: { score: 9.5 } }) }); assert.notEqual(c.record_sha256, a.record_sha256); assert.equal(repository.rows.length, 2, 'many records per revision');
  });
  it('refuses invalid scope, revision or subject without recording or throwing', async () => {
    const { p, svc, repository } = make(); const ev = evidence(p);
    for (const args of [{}, { scope: { ...SCOPE, campaign_id: 'x' }, revision_id: REVISION, subject: SUBJECT, evidence: ev }, { scope: SCOPE, revision_id: 'x', subject: SUBJECT, evidence: ev }, { scope: SCOPE, revision_id: REVISION, subject: { ...SUBJECT, content_kind: 'nope' }, evidence: ev }, undefined]) { const r = await svc.assess(args); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.equal(r.blocks, false); }
    assert.equal(repository.rows.length, 0);
    const garbage = await svc.assess({ scope: SCOPE, revision_id: REVISION, subject: SUBJECT, evidence: null }); assert.equal(garbage.eligible, false); assert.equal(garbage.criteria.length, 10);
  });
});
