// FD-08 trusted evaluator roster: mechanism, fail-closed loader, digest pin, tamper and untrusted-evaluator paths. Synthetic identities only; no real evaluator is approved.
const assert = require('node:assert/strict'); const { describe, it } = require('node:test'); const fs = require('node:fs'); const path = require('node:path');
const R = require('../src/evaluator-roster'); const Q = require('../src/quality/creativeAcceptance');
const { createQualityService } = require('../src/quality/service'); const { InMemoryQualityRepository } = require('../src/quality/repository');
const { rosterDoc, rosterFor, TTL_ENV, validity } = require('./support/qualityTrust');
const NOW = new Date('2026-12-04T10:00:00Z');
const H = { kind: 'human', id: 'r1', role: 'x' }; const D = { kind: 'deterministic', id: 'c', checker_version: '1' };
const pins = (doc) => ({ pinnedVersion: doc.version, pinnedSha256: R.rosterDigest(doc) });
const code = (fn) => { try { fn(); return 'NO_THROW'; } catch (e) { assert.ok(e instanceof R.RosterError, String(e)); return e.code; } };

describe('shipped production roster fails closed', () => {
  const file = path.join(__dirname, '..', 'config', 'evaluator-roster.json'); const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  it('is empty and unapproved, and names nobody', () => {
    assert.equal(doc.status, 'unapproved'); assert.deepEqual(doc.evaluators, []); assert.equal(doc.approved_by_ref, null); assert.deepEqual(R.validateRosterDocument(doc), []);
  });
  it('the loader refuses it with no pin, with the right pin (unapproved) and with a wrong pin', () => {
    assert.equal(code(() => R.loadRoster({ env: {} })), 'ROSTER_PIN_MISSING');
    assert.equal(code(() => R.loadRoster({ env: { EVALUATOR_ROSTER_VERSION: doc.version, EVALUATOR_ROSTER_SHA256: R.rosterDigest(doc) } })), 'ROSTER_UNAPPROVED');
    assert.equal(code(() => R.loadRoster({ env: { EVALUATOR_ROSTER_VERSION: doc.version, EVALUATOR_ROSTER_SHA256: 'a'.repeat(64) } })), 'ROSTER_DIGEST_MISMATCH');
  });
  it('an enabled quality service cannot be constructed from it (no roster injected): fail closed', () => {
    const p = Q.policyTemplate(); p.version = 'v1'; p.approved_by_ref = 'f'; for (const c of Q.CRITERIA) p.criteria[c].min_score = 5;
    const env = { CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: 'v1', CREATIVE_QUALITY_POLICY_SHA256: Q.policyDigest(p), ...TTL_ENV };
    assert.throws(() => createQualityService({ env, policy: p, repository: new InMemoryQualityRepository(), evidenceKey: 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs' }), (e) => e instanceof R.RosterError && e.code === 'ROSTER_PIN_MISSING');
  });
});

describe('loader and schema', () => {
  const load = (d, env, read) => R.loadRoster({ file: '/x/roster.json', env, readFile: read || (() => (typeof d === 'string' ? d : JSON.stringify(d))) });
  it('loads a valid approved roster only with a matching version and digest pin', () => {
    const d = rosterDoc(); const env = { EVALUATOR_ROSTER_VERSION: d.version, EVALUATOR_ROSTER_SHA256: R.rosterDigest(d) }; const r = load(d, env);
    assert.equal(r.sha256, R.rosterDigest(d)); assert.equal(r.size, 7); assert.ok(Object.isFrozen(r));
    assert.equal(code(() => load(d, { ...env, EVALUATOR_ROSTER_VERSION: 'other' })), 'ROSTER_VERSION_MISMATCH');
    assert.equal(code(() => load(d, { EVALUATOR_ROSTER_VERSION: d.version })), 'ROSTER_PIN_MISSING'); assert.equal(code(() => load(d, { EVALUATOR_ROSTER_SHA256: env.EVALUATOR_ROSTER_SHA256 })), 'ROSTER_PIN_MISSING');
    assert.equal(code(() => load(d, { ...env, EVALUATOR_ROSTER_SHA256: 'NOT-HEX' })), 'ROSTER_PIN_MISSING');
  });
  it('TAMPER: any edit after the digest was pinned is refused, including adding an evaluator or flipping status or approval', () => {
    const d = rosterDoc(); const env = { EVALUATOR_ROSTER_VERSION: d.version, EVALUATOR_ROSTER_SHA256: R.rosterDigest(d) };
    const edits = [(x) => x.evaluators.push({ ...x.evaluators[0], id: 'intruder' }), (x) => { x.evaluators[0].status = 'revoked'; }, (x) => { x.evaluators[0].valid_until = '2101-01-01T00:00:00Z'; }, (x) => { x.evaluators[0].allowed_criteria.pop(); }, (x) => { x.approved_by_ref = 'someone-else'; }, (x) => { x.evaluators.length = 1; }];
    for (const edit of edits) { const t = JSON.parse(JSON.stringify(d)); edit(t); assert.equal(code(() => load(t, env)), 'ROSTER_DIGEST_MISMATCH'); }
    const flipped = rosterDoc([], { status: 'unapproved', approved_by_ref: null, version: 'v-unapproved' }); const fenv = { EVALUATOR_ROSTER_VERSION: flipped.version, EVALUATOR_ROSTER_SHA256: R.rosterDigest(flipped) };
    const approvedCopy = { ...flipped, status: 'approved', approved_by_ref: 'forged-ref' }; assert.equal(code(() => load(approvedCopy, fenv)), 'ROSTER_DIGEST_MISMATCH', 'flipping an unapproved file to approved is a digest change');
  });
  it('unreadable, unparsable, empty, oversize and malformed files fail closed', () => {
    assert.equal(code(() => load(null, {}, () => { throw new Error('ENOENT'); })), 'ROSTER_UNREADABLE'); assert.equal(code(() => load('', {}, () => '')), 'ROSTER_UNREADABLE'); assert.equal(code(() => load('{', {}, () => '{')), 'ROSTER_PARSE');
    assert.equal(code(() => load('x', {}, () => 'x'.repeat(1024 * 1024 + 1))), 'ROSTER_UNREADABLE'); assert.equal(code(() => load(null, {}, () => 42)), 'ROSTER_UNREADABLE');
    for (const bad of [[], null, 'x', {}, { ...rosterDoc(), extra: 1 }, { ...rosterDoc(), schema: 'other' }]) assert.equal(code(() => R.createRoster(bad, { pinnedVersion: 'v', pinnedSha256: 'a'.repeat(64) })), 'ROSTER_INVALID');
  });
  it('approved but empty, or unapproved with evaluators, is refused', () => {
    const empty = rosterDoc([]); assert.equal(code(() => R.createRoster(empty, pins(empty))), 'ROSTER_EMPTY');
    const unapproved = rosterDoc(undefined, { status: 'unapproved' }); assert.equal(code(() => R.createRoster(unapproved, pins(unapproved))), 'ROSTER_UNAPPROVED');
    const noRef = rosterDoc(undefined, { approved_by_ref: null }); assert.equal(code(() => R.createRoster(noRef, pins(noRef))), 'ROSTER_UNAPPROVED');
  });
  it('schema: duplicate ids, unknown or ceiling-violating criteria, bad windows, extra keys and wrong discriminators are invalid', () => {
    const base = () => rosterDoc([H, D]); const bad = [];
    const dup = base(); dup.evaluators.push({ ...dup.evaluators[0] }); bad.push(dup);
    const crit = base(); crit.evaluators[0].allowed_criteria = ['not_a_criterion']; bad.push(crit);
    const ceil = base(); ceil.evaluators[1].allowed_criteria = ['originality']; bad.push(ceil); // a deterministic checker may never judge a human-only criterion
    const win = base(); win.evaluators[0].valid_until = win.evaluators[0].valid_from; bad.push(win);
    const win2 = base(); win2.evaluators[0].valid_from = '2026-02-31T00:00:00Z'; bad.push(win2);
    const extra = base(); extra.evaluators[0].extra = 1; bad.push(extra);
    const disc = base(); delete disc.evaluators[0].role; disc.evaluators[0].model_id = 'm'; bad.push(disc);
    const model = rosterDoc([H]); model.evaluators.push({ id: 'm1', kind: 'model', model_id: 'mm', allowed_criteria: ['originality'], valid_from: '2020-01-01T00:00:00Z', valid_until: '2100-01-01T00:00:00Z', status: 'active' }); bad.push(model); // a model is never allowed for any criterion
    const st = base(); st.evaluators[0].status = 'maybe'; bad.push(st);
    const empt = base(); empt.evaluators[0].allowed_criteria = []; bad.push(empt);
    const huge = base(); huge.evaluators = Array.from({ length: 501 }, (_, i) => ({ ...huge.evaluators[0], id: `e${i}` })); bad.push(huge);
    for (const d of bad) assert.ok(R.validateRosterDocument(d).length > 0, JSON.stringify(d).slice(0, 120));
    assert.deepEqual(R.validateRosterDocument(base()), []);
  });
  it('READ ONCE: the file is read a single time; a later swap of the file cannot change decisions', () => {
    const d = rosterDoc(); const env = { EVALUATOR_ROSTER_VERSION: d.version, EVALUATOR_ROSTER_SHA256: R.rosterDigest(d) }; let reads = 0; let text = JSON.stringify(d);
    const r = R.loadRoster({ file: '/x', env, readFile: () => { reads += 1; return text; } }); text = JSON.stringify(rosterDoc([], {}));
    assert.equal(reads, 1); assert.equal(r.trusts(H, 'originality', { now: NOW }).ok, true); assert.equal(reads, 1);
    const live = rosterDoc(); const handed = JSON.parse(JSON.stringify(live)); const r2 = R.createRoster(handed, pins(live)); handed.evaluators[0].status = 'revoked'; handed.evaluators.length = 0;
    assert.equal(r2.trusts(H, 'originality', { now: NOW }).ok, true, 'the roster is a detached copy of the loaded document');
  });
});

describe('trust decisions', () => {
  const T = (over = {}) => rosterFor([H, D]).trusts;
  it('listed, active, in-window evaluators are trusted for allowed criteria only', () => {
    const t = T(); assert.deepEqual(t(H, 'originality', { now: NOW }), { ok: true, reason: null }); assert.equal(t(D, 'technical_integrity', { now: NOW }).ok, true);
    assert.equal(t(D, 'originality', { now: NOW }).reason, 'EVALUATOR_CRITERION_NOT_ALLOWED');
  });
  it('outside the roster, wrong discriminator, bare string, junk identity and missing clock are untrusted', () => {
    const t = T(); for (const [id, reason] of [[{ ...H, id: 'stranger' }, 'EVALUATOR_NOT_IN_ROSTER'], [{ ...H, role: 'other-role' }, 'EVALUATOR_NOT_IN_ROSTER'], [{ kind: 'deterministic', id: 'r1', checker_version: '1' }, 'EVALUATOR_NOT_IN_ROSTER'], ['human', 'EVALUATOR_IDENTITY_INVALID'], [null, 'EVALUATOR_IDENTITY_INVALID'], [[], 'EVALUATOR_IDENTITY_INVALID'], [{ kind: 'robot', id: 'r1' }, 'EVALUATOR_IDENTITY_INVALID']]) assert.equal(t(id, 'originality', { now: NOW }).reason, reason, JSON.stringify(id));
    assert.equal(t(H, 'originality', {}).reason, 'CLOCK_INVALID'); assert.equal(t(H, 'originality', { now: 'x' }).reason, 'CLOCK_INVALID'); assert.equal(t(H, 'originality').reason, 'CLOCK_INVALID'); assert.equal(t(H, 'originality', { now: new Date('x') }).reason, 'CLOCK_INVALID');
  });
  it('revoked evaluators and evaluators outside valid_from..valid_until (exact instants) are untrusted', () => {
    const r = rosterFor([{ ...H, entry: { valid_from: '2026-12-01T00:00:00Z', valid_until: '2026-12-05T00:00:00Z' } }, { kind: 'human', id: 'gone', role: 'x', entry: { status: 'revoked' } }]);
    const at = (s, extra = {}) => r.trusts(H, 'originality', { now: new Date(s), ...extra });
    assert.equal(at('2026-12-01T00:00:00Z').ok, true, 'valid_from is inclusive'); assert.equal(at('2026-11-30T23:59:59.999Z').reason, 'EVALUATOR_OUTSIDE_VALIDITY');
    assert.equal(at('2026-12-04T23:59:59.999Z').ok, true); assert.equal(at('2026-12-05T00:00:00Z').reason, 'EVALUATOR_OUTSIDE_VALIDITY', 'valid_until is exclusive');
    assert.equal(r.trusts({ kind: 'human', id: 'gone', role: 'x' }, 'originality', { now: NOW }).reason, 'EVALUATOR_REVOKED');
    assert.equal(at('2026-12-04T00:00:00Z', { issuedAt: new Date('2026-11-30T00:00:00Z') }).reason, 'EVALUATOR_OUTSIDE_VALIDITY', 'evidence issued before the evaluator was valid');
    assert.equal(at('2026-12-04T00:00:00Z', { issuedAt: new Date('x') }).reason, 'EVALUATOR_OUTSIDE_VALIDITY');
  });
});

describe('roster inside the quality service: untrusted evaluators never attest', () => {
  const U = '11111111-1111-4111-8111-111111111111'; const SCOPE = { tenant_id: 't', project_id: 'p', brand_id: 'b', campaign_id: U, content_item_id: U, variant_id: U };
  const SUBJECT = { content_kind: 'image', asset_version_id: 'a1', asset_sha256: 'a'.repeat(64), campaign_brief_id: 'cb', brand_brain_version: 1, provider: 'x', model: 'm' };
  const KEY = 'Zk3-q9Lp-w7Xv-b2Nm-t8Rc-y5Hd-j4Fs'; const fp = Q.subjectFingerprint(SUBJECT); const BIND = Q.scopeBinding(SCOPE, U);
  const policy = () => { const p = Q.policyTemplate(); p.version = 'v1'; p.approved_by_ref = 'f'; for (const c of Q.CRITERIA) p.criteria[c].min_score = 5; return p; };
  const make = (roster) => { const p = policy(); const repo = new InMemoryQualityRepository(); const env = { CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: 'v1', CREATIVE_QUALITY_POLICY_SHA256: Q.policyDigest(p), ...TTL_ENV }; return { repo, svc: createQualityService({ env, policy: p, repository: repo, evidenceKey: KEY, roster, clock: () => NOW }) }; };
  const signed = (over = {}) => Object.fromEntries(Q.CRITERIA.map((c) => { const e = { subject_fingerprint: fp, verdict: 'pass', score: 9, basis_ref: `b-${c}`, evaluator: { ...H }, ...validity(NOW), ...(over[c] || {}) }; e.evidence_digest = Q.evidenceDigest(c, e, fp, KEY, BIND); return [c, e]; }));
  const assess = (svc, ev) => svc.assess({ scope: SCOPE, revision_id: U, subject: SUBJECT, evidence: ev });
  it('a rostered evaluator is eligible and recorded; a validly SIGNED but unrostered evaluator is untrusted and not recorded', async () => {
    const { svc, repo } = make(rosterFor([H])); const ok = await assess(svc, signed()); assert.equal(ok.eligible, true); assert.equal(ok.recorded, true); assert.equal(ok.blocks, false); assert.equal(repo.rows[0].roster_sha256, rosterFor([H]).sha256);
    const stranger = { kind: 'human', id: 'stranger', role: 'x' }; const r = await assess(svc, signed({ originality: { evaluator: stranger } })); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.ok(r.reasons.includes('EVALUATOR_UNTRUSTED:originality')); assert.equal(repo.rows.length, 1);
    assert.equal(r.criteria.find((c) => c.criterion === 'originality').evaluator, null, 'an untrusted identity is not echoed as attested');
  });
  it('a revoked evaluator and one not valid at the clock instant are untrusted', async () => {
    for (const entry of [{ status: 'revoked' }, { valid_until: '2026-12-04T09:00:00Z' }, { valid_from: '2026-12-04T10:00:01Z', valid_until: '2027-01-01T00:00:00Z' }]) { const { svc, repo } = make(rosterFor([{ ...H, entry }])); const r = await assess(svc, signed()); assert.equal(r.eligible, false); assert.equal(r.recorded, false); assert.ok(r.reasons.some((x) => x.startsWith('EVALUATOR_UNTRUSTED'))); assert.equal(repo.rows.length, 0); }
  });
  it('evaluate() without a roster, or with a roster that cannot decide, is ineligible (never trusts by default)', () => {
    const p = policy(); const base = { subject: SUBJECT, evidence: signed(), policy: p, trusted: { version: 'v1', policy_sha256: Q.policyDigest(p) }, evidenceKey: KEY, binding: BIND, expiry: { now: NOW, maxTtlSeconds: 900 } };
    assert.deepEqual(Q.evaluate(base).reasons, ['EVALUATOR_ROSTER_MISSING']); assert.equal(Q.evaluate({ ...base, roster: {} }).eligible, false); assert.equal(Q.evaluate({ ...base, roster: { trusts: () => { throw new Error('x'); } } }).eligible, false);
    assert.equal(Q.evaluate({ ...base, roster: { trusts: () => ({ ok: 'yes' }) } }).eligible, false, 'only ok === true counts'); assert.equal(Q.evaluate({ ...base, roster: rosterFor([H]) }).eligible, true);
  });
});
