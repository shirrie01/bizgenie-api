'use strict';
// Test support (lane H): wires the REAL advisory quality service (lane B) with a SYNTHETIC policy. The policy thresholds below are
// fixture values chosen for the harness; they are NOT approved thresholds (C3: thresholds UNRESOLVED) and must never be read as a product decision.
const Q = require('../../../src/quality/creativeAcceptance');
const { createQualityService } = require('../../../src/quality/service');
const { InMemoryQualityRepository } = require('../../../src/quality/repository');
const { rosterFor, TTL_ENV, validity } = require('../qualityTrust'); // synthetic roster and expiry window (FD-08 / FD-09); not approvals
const { CRITERIA, policyTemplate, policyDigest, subjectFingerprint, evidenceDigest, scopeBinding } = Q;

const syntheticPolicy = () => { const p = policyTemplate(); p.version = 'synthetic-harness-policy.v1'; p.approved_by_ref = 'synthetic-harness-not-a-founder-approval'; for (const c of CRITERIA) p.criteria[c].min_score = 8; return p; };
const HARNESS_KEY = 'sHx-evK3y-q8Zp-m2Wx-c7Lr-h5Bd-n9Fs-j4'; // test-only HMAC key; never a real secret
const identity = (kind) => (kind === 'human' ? { kind, id: 'synthetic-reviewer', role: 'brand_reviewer' } : kind === 'model' ? { kind, id: 'synthetic-judge', model_id: 'synthetic-judge-fixture' } : { kind, id: 'synthetic-checker', checker_version: '1.0.0' });

// Builds per-criterion evidence bound to a subject; `over` lets a test force a criterion to fail.
function buildEvidence(policy, subject, over = {}, scope = null, revisionId = null, now = () => new Date('2026-12-03T10:00:00.000Z')) {
  const binding = scopeBinding(scope, revisionId); // evidence is signed for ONE scope+revision (INFO-3)
  const fp = subjectFingerprint(subject);
  return Object.fromEntries(CRITERIA.map((c) => {
    const e = { verdict: 'pass', score: 9, evaluator: identity(policy.criteria[c].allowed_evaluators[0]), basis_ref: `synthetic-${c}`, subject_fingerprint: fp, ...validity(now()), ...(over[c] || {}) };
    e.evidence_digest = evidenceDigest(c, e, e.subject_fingerprint, HARNESS_KEY, binding); return [c, e];
  }));
}

function createQualityWorld({ now, newId, blockingAuthorisation, maxPerRevision }) {
  const policy = syntheticPolicy(); const repository = new InMemoryQualityRepository(maxPerRevision ? { maxPerRevision } : undefined);
  const env = { CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_POLICY_VERSION: policy.version, CREATIVE_QUALITY_POLICY_SHA256: policyDigest(policy), ...TTL_ENV, ...(blockingAuthorisation ? { CREATIVE_QUALITY_BLOCKING_AUTHORISED: blockingAuthorisation } : {}) };
  const service = createQualityService({ env, policy, repository, clock: now, newId, evidenceKey: HARNESS_KEY, roster: rosterFor([identity('human'), identity('deterministic')]) });
  return { service, repository, policy, buildEvidence: (subject, over, scope, revisionId) => buildEvidence(policy, subject, over, scope, revisionId), policyDigest: policyDigest(policy) };
}
module.exports = { createQualityWorld, buildEvidence, syntheticPolicy };
