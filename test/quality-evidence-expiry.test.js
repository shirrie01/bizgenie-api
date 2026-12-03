// FD-09 mandatory scope-bound evidence expiry (durations NOT approved: configurable bounded TTL, no default). Negative tests: missing/invalid TTL config, missing/forged/extended/expired validity,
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

describe('TTL configuration has no default and fails closed when the gate is enabled', () => {
  it('missing, malformed or out-of-bounds TTL throws QUALITY_EVIDENCE_TTL_INVALID at construction', () => {
    const bad = [undefined, '', '0', '-1', '59', '604801', '1.5', '1e3', ' 900', '900 ', '0x384', 'abc', '900\n', '9'.repeat(12)];
    for (const v of bad) assert.throws(() => make({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: v }), (e) => e instanceof QualityConfigError && e.code === 'QUALITY_EVIDENCE_TTL_INVALID', String(v));
    for (const v of ['60', '900', '604800']) assert.ok(make({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: v }).svc);
    assert.equal(loadQualityConfig({}).evidence_ttl_seconds, null); assert.throws(() => resolveEvidenceTtl(loadQualityConfig({})), /QUALITY_EVIDENCE_TTL_INVALID/); assert.throws(() => resolveEvidenceTtl(null), /QUALITY_EVIDENCE_TTL_INVALID/);
  });
  it('the gate stays default-off: no TTL is needed when disabled', () => { assert.equal(createQualityService({ env: {} }), null); assert.equal(createQualityService({ env: { CREATIVE_QUALITY_GATE_ENABLED: 'false', CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: 'x' } }), null); });
  it('the service reports the configured TTL and roster digest (advisory, blocks:false)', async () => {
    const { svc } = make(); const d = svc.describe(); assert.equal(d.evidence_ttl_seconds, 900); assert.equal(d.roster_sha256, ROSTER.sha256); assert.equal(d.mode, 'advisory');
    assert.equal((await assess(svc, sign())).blocks, false);
  });
});

describe('validity window: exact instants', () => {
  const at = (nowMs, w) => { const { svc, repo } = make({}, () => new Date(nowMs)); return assess(svc, sign(SCOPE, U, {}, w)).then((r) => ({ r, repo })); };
  const W = { issued_at: iso(T - 60000), expires_at: iso(T + 540000) }; // 10 minute lifetime
  it('valid one millisecond before expires_at; EXPIRED at the exact expires_at instant and after', async () => {
    const exp = T + 540000;
    const before = await at(exp - 1, W); assert.equal(before.r.eligible, true); assert.equal(before.r.recorded, true);
    for (const t of [exp, exp + 1, exp + 3600000]) { const { r, repo } = await at(t, W); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.equal(r.blocks, false); assert.ok(r.reasons.includes('EVIDENCE_EXPIRED:originality')); assert.equal(repo.rows.length, 0, 'expired evidence is never stored as attested'); }
  });
  it('issued_at in the future is refused; issued_at equal to now is valid', async () => {
    const future = await at(T, { issued_at: iso(T + 1), expires_at: iso(T + 600000) }); assert.equal(future.r.eligible, false); assert.ok(future.r.reasons.includes('EVIDENCE_NOT_YET_VALID:originality')); assert.equal(future.repo.rows.length, 0);
    assert.equal((await at(T, { issued_at: iso(T), expires_at: iso(T + 600000) })).r.eligible, true);
  });
  it('lifetime above the configured TTL is refused (exactly TTL is fine, TTL + 1 ms is not); zero or negative lifetime is invalid', async () => {
    assert.equal((await at(T, win(-1000, 900000))).r.eligible, true);
    const over = await at(T, win(-1000, 900001)); assert.equal(over.r.eligible, false); assert.ok(over.r.reasons.includes('EVIDENCE_TTL_EXCEEDED:originality'));
    for (const w of [{ issued_at: iso(T - 1000), expires_at: iso(T - 1000) }, { issued_at: iso(T - 1000), expires_at: iso(T - 2000) }]) { const r = (await at(T, w)).r; assert.equal(r.eligible, false); assert.ok(r.reasons.includes('EVIDENCE_VALIDITY_INVALID:originality')); }
  });
  it('a never-expiring or far-future claim cannot be made: bounded by the TTL even when properly signed', async () => {
    const r = (await at(T, { issued_at: iso(T - 1000), expires_at: '2099-12-31T23:59:59Z' })).r; assert.equal(r.eligible, false); assert.ok(r.reasons.includes('EVIDENCE_TTL_EXCEEDED:originality'));
  });
  it('missing, null, non-string, malformed and impossible instants are refused with stable codes', async () => {
    const cases = [[{}, 'EVIDENCE_VALIDITY_MISSING'], [{ issued_at: iso(T - 1000) }, 'EVIDENCE_VALIDITY_MISSING'], [{ expires_at: iso(T + 1000) }, 'EVIDENCE_VALIDITY_MISSING'], [{ issued_at: null, expires_at: null }, 'EVIDENCE_VALIDITY_MISSING'],
      [{ issued_at: T - 1000, expires_at: T + 1000 }, 'EVIDENCE_VALIDITY_INVALID'], [{ issued_at: '2026-12-04', expires_at: '2026-12-05' }, 'EVIDENCE_VALIDITY_INVALID'], [{ issued_at: '2026-02-31T00:00:00Z', expires_at: '2026-12-04T11:00:00Z' }, 'EVIDENCE_VALIDITY_INVALID'],
      [{ issued_at: '2026-12-04T09:59:00+00:00', expires_at: '2026-12-04T10:05:00Z' }, 'EVIDENCE_VALIDITY_INVALID'], [{ issued_at: '2026-12-04T09:59:00.5Z', expires_at: '2026-12-04T10:05:00Z' }, 'EVIDENCE_VALIDITY_INVALID'], [{ issued_at: '2026-12-04T24:00:00Z', expires_at: '2026-12-05T01:00:00Z' }, 'EVIDENCE_VALIDITY_INVALID']];
    for (const [w, code] of cases) { const r = (await at(T, w)).r; assert.equal(r.eligible, false, JSON.stringify(w)); assert.equal(r.recorded, false); assert.ok(r.reasons.includes(`${code}:originality`), `${JSON.stringify(w)} -> ${r.reasons}`); }
  });
  it('an invalid or missing service clock refuses the assessment', async () => {
    for (const clock of [() => 'now', () => new Date('x'), () => undefined]) { const { svc, repo } = make({}, clock); const r = await assess(svc, sign()); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.deepEqual(r.reasons, ['CLOCK_INVALID']); assert.equal(repo.rows.length, 0); }
  });
});

describe('validity is inside the HMAC: forged, extended or moved evidence never attests', () => {
  it('extending expires_at or moving issued_at after signing breaks integrity (not eligible, not stored)', async () => {
    for (const patch of [{ expires_at: iso(T + 540000 + 1000) }, { issued_at: iso(T - 61000) }, { expires_at: iso(T + 100000) }]) {
      const { svc, repo } = make(); const ev = sign(); ev.originality = { ...ev.originality, ...patch }; const r = await assess(svc, ev);
      assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.ok(r.reasons.includes('EVIDENCE_INTEGRITY:originality'), JSON.stringify(patch) + r.reasons); assert.equal(repo.rows.length, 0);
    }
  });
  it('evidence signed WITHOUT a validity window (the pre-FD-09 format) is refused even though its HMAC is valid under the key', async () => {
    const { svc, repo } = make(); const ev = Object.fromEntries(Q.CRITERIA.map((c) => { const e = { subject_fingerprint: fp, verdict: 'pass', score: 9, basis_ref: `b-${c}`, evaluator: { kind: 'human', id: 'r1', role: 'x' } }; e.evidence_digest = Q.evidenceDigest(c, e, fp, KEY, Q.scopeBinding(SCOPE, U)); return [c, e]; }));
    const r = await assess(svc, ev); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.ok(r.reasons.includes('EVIDENCE_VALIDITY_MISSING:originality')); assert.equal(repo.rows.length, 0);
  });
  it('forged evidence: unkeyed digest, wrong key and caller-computed digests with a perfect window are refused', async () => {
    const { svc, repo } = make(); const wrong = Object.fromEntries(Q.CRITERIA.map((c) => { const e = { subject_fingerprint: fp, verdict: 'pass', score: 10, basis_ref: 'x', evaluator: { kind: 'human', id: 'r1', role: 'x' }, ...validity(NOW) }; e.evidence_digest = Q.evidenceDigest(c, e, fp, 'att-g7Qz-p3Lm-x9Wc-r2Vb-k8Hd-y5Nf', Q.scopeBinding(SCOPE, U)); return [c, e]; }));
    const r = await assess(svc, wrong); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.ok(r.reasons.some((x) => x.startsWith('EVIDENCE_INTEGRITY'))); assert.equal(repo.rows.length, 0);
  });
  it('one expired criterion makes the whole assessment ineligible and unrecorded; the other criteria are still attested only individually', async () => {
    const { svc, repo } = make(); const ev = sign(SCOPE, U, { originality: win(-3600000, 600000) }); const r = await assess(svc, ev);
    assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.ok(r.reasons.includes('EVIDENCE_EXPIRED:originality')); assert.ok(r.reasons.includes('EVIDENCE_NOT_ATTESTED_NOT_RECORDED')); assert.equal(repo.rows.length, 0);
    const o = r.criteria.find((c) => c.criterion === 'originality'); assert.equal(o.evaluator, null); assert.equal(o.verdict, null); assert.equal(o.score, null); assert.equal(o.status, 'unverified');
  });
  it('an expired CORE criterion is a hard fail, not just unverified', async () => {
    const { svc } = make(); const r = await assess(svc, sign(SCOPE, U, { compliance_rights: win(-3600000, 600000) })); assert.equal(r.eligible, false); assert.equal(r.criteria.find((c) => c.criterion === 'compliance_rights').status, 'hard_fail');
  });
});

describe('scope binding: replay across tenant, project, brand, campaign, item, variant or revision is refused', () => {
  const REPLAYS = [['tenant', { tenant_id: 'tenant_b' }, U], ['project', { project_id: 'p2' }, U], ['brand', { brand_id: 'b2' }, U], ['campaign', { campaign_id: U2 }, U], ['content item', { content_item_id: U2 }, U], ['variant', { variant_id: U2 }, U], ['revision', {}, U2]];
  for (const [label, scopePatch, rev] of REPLAYS) {
    it(`evidence signed for one ${label} does not verify (or record) in another`, async () => {
      const { svc, repo } = make(); const ev = sign(SCOPE, U); const r = await svc.assess({ scope: { ...SCOPE, ...scopePatch }, revision_id: rev, subject: SUBJECT, evidence: ev });
      assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.ok(r.reasons.some((x) => x.startsWith('EVIDENCE_INTEGRITY')), r.reasons.join()); assert.equal(repo.rows.length, 0);
      assert.equal((await assess(svc, ev)).eligible, true, 'control: the original scope still verifies');
    });
  }
  it('evaluate() without a complete binding is ineligible (fail closed); a partial binding too', () => {
    const p = policy(); const base = { subject: SUBJECT, evidence: sign(), policy: p, trusted: { version: 'v1', policy_sha256: Q.policyDigest(p) }, evidenceKey: KEY, roster: ROSTER, expiry: { now: NOW, maxTtlSeconds: 900 } };
    assert.deepEqual(Q.evaluate(base).reasons, ['EVIDENCE_BINDING_REQUIRED']); assert.equal(Q.evaluate({ ...base, binding: { ...Q.scopeBinding(SCOPE, U), v: '' } }).eligible, false); assert.equal(Q.evaluate({ ...base, binding: { ...Q.scopeBinding(SCOPE, U), r: undefined } }).eligible, false);
    assert.equal(Q.evaluate({ ...base, binding: Q.scopeBinding(SCOPE, U) }).eligible, true);
  });
  it('evaluate() without expiry configuration is ineligible; an out-of-bounds TTL or unusable clock too', () => {
    const p = policy(); const base = { subject: SUBJECT, evidence: sign(), policy: p, trusted: { version: 'v1', policy_sha256: Q.policyDigest(p) }, evidenceKey: KEY, roster: ROSTER, binding: Q.scopeBinding(SCOPE, U) };
    assert.deepEqual(Q.evaluate(base).reasons, ['EVIDENCE_EXPIRY_UNCONFIGURED']);
    for (const expiry of [{}, { now: NOW }, { maxTtlSeconds: 900 }, { now: NOW, maxTtlSeconds: 0 }, { now: NOW, maxTtlSeconds: 59 }, { now: NOW, maxTtlSeconds: 604801 }, { now: NOW, maxTtlSeconds: '900' }, { now: NOW, maxTtlSeconds: 1.5 }, { now: new Date('x'), maxTtlSeconds: 900 }, { now: NOW.toISOString(), maxTtlSeconds: 900 }]) assert.deepEqual(Q.evaluate({ ...base, expiry }).reasons, ['EVIDENCE_EXPIRY_UNCONFIGURED'], JSON.stringify(expiry));
    assert.equal(Q.evaluate({ ...base, expiry: { now: NOW, maxTtlSeconds: 900 } }).eligible, true);
  });
});

describe('TOCTOU read-once for the validity window', () => {
  it('a getter on expires_at / issued_at is never invoked: the evidence is refused as invalid and nothing is stored', async () => {
    for (const field of ['expires_at', 'issued_at']) {
      const { svc, repo } = make(); const ev = sign(); let reads = 0; const value = ev.originality[field]; Object.defineProperty(ev.originality, field, { enumerable: true, get() { reads += 1; return reads <= 1 ? value : '2099-01-01T00:00:00Z'; } });
      const r = await assess(svc, ev); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.deepEqual(r.reasons, ['EVIDENCE_INVALID']); assert.equal(reads, 0); assert.equal(repo.rows.length, 0);
    }
  });
  it('mutating the caller object after the call cannot extend an already-decided window or change the stored record', async () => {
    const { svc, repo } = make(); const ev = sign(); const r = await assess(svc, ev); ev.originality.expires_at = '2099-01-01T00:00:00Z'; ev.originality.issued_at = '2000-01-01T00:00:00Z';
    assert.equal(r.eligible, true); assert.equal(repo.rows.length, 1); assert.equal(repo.rows[0].evidence_expires_at, iso(T - 60000 + 600000)); assert.equal(repo.rows[0].roster_sha256, ROSTER.sha256);
  });
  it('the stored record carries the EARLIEST criterion expiry and replays are idempotent', async () => {
    const { svc, repo } = make(); const ev = sign(SCOPE, U, { technical_integrity: win(-1000, 120000) }); const a = await assess(svc, ev); const b = await assess(svc, ev);
    assert.equal(a.recorded, true); assert.equal(repo.rows.length, 1); assert.equal(repo.rows[0].evidence_expires_at, iso(T - 1000 + 120000)); assert.equal(a.record_id, b.record_id);
  });
});
