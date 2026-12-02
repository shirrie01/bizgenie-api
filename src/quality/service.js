'use strict';
// C3 advisory quality service (lane B). createQualityService(deps) returns null when CREATIVE_QUALITY_GATE_ENABLED is not exactly 'true'.
// ADVISORY ONLY in this sprint: every result carries blocks:false. Nothing here can stop a publication; the customer-facing output is the per-criterion results and reasons (no hidden score, no aggregate).
// Policy version and digest come from server configuration; the evidence cannot supply or alter the policy. Enabled with a missing, invalid or edited policy fails closed at construction.
const { randomUUID } = require('node:crypto');
const { CRITERIA, evaluate, subjectFingerprint, sha, validEvaluatorIdentity } = require('./creativeAcceptance');
const { loadQualityConfig, resolveTrustedPolicy } = require('./policyConfig');
const { SCOPE_KEYS } = require('./repository');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; const TEXT = /^[A-Za-z0-9_.:-]{1,120}$/;
const UUID_KEYS = ['campaign_id', 'content_item_id', 'variant_id'];
const validScope = (s) => !!s && typeof s === 'object' && SCOPE_KEYS.every((k) => (UUID_KEYS.includes(k) ? UUID.test(s[k]) : TEXT.test(s[k])));
const refused = (code) => ({ advisory: true, blocks: false, eligible: false, recorded: false, reasons: [code], criteria: [] });
function criteriaFrom(result, evidence) {
  const split = (r) => { const i = r.indexOf(':'); return i < 0 ? [r, null] : [r.slice(0, i), r.slice(i + 1)]; };
  return CRITERIA.map((c) => {
    const status = result.passed.includes(c) ? 'passed' : result.hard_fails.includes(c) ? 'hard_fail' : 'unverified';
    const e = evidence && evidence[c];
    return { criterion: c, status, reasons: result.reasons.map(split).filter(([, crit]) => crit === c).map(([code]) => code),
      evaluator: e && validEvaluatorIdentity(e.evaluator) ? { ...e.evaluator } : null, verdict: e && typeof e.verdict === 'string' ? e.verdict : null,
      score: e && typeof e.score === 'number' ? e.score : null, basis_ref: e && typeof e.basis_ref === 'string' ? e.basis_ref : null };
  });
}
function createQualityService({ env = process.env, policy, repository, clock = () => new Date(), newId = randomUUID } = {}) {
  const config = loadQualityConfig(env);
  if (!config.enabled) return null;
  if (!repository || typeof repository.insert !== 'function' || typeof repository.listByRevision !== 'function') throw new TypeError('QUALITY_REPOSITORY_REQUIRED');
  const trusted = resolveTrustedPolicy(config, policy); // throws QualityConfigError when missing, invalid or edited
  const frozen = JSON.parse(JSON.stringify(policy));
  return Object.freeze({
    // blocking_authorisation_ref only reports configuration; this lane implements no blocking path, so blocks is always false.
    describe: () => ({ policy_version: trusted.version, policy_sha256: trusted.policy_sha256, mode: 'advisory', blocking_authorisation_ref: config.blocking_authorisation_ref }),
    async assess({ scope, revision_id, subject, evidence } = {}) {
      if (!validScope(scope) || !UUID.test(revision_id || '')) return refused('SCOPE_INVALID');
      let fp; try { fp = subjectFingerprint(subject); } catch { return refused('QUALITY_SUBJECT_INVALID'); }
      const result = evaluate({ subject, evidence, policy: frozen, trusted, requireEvaluatorIdentity: true });
      const criteria = criteriaFrom(result, evidence);
      const out = { advisory: true, blocks: false, eligible: result.eligible, requires_customer_review: true, recorded: false, reasons: result.reasons, criteria, policy_version: trusted.version, subject_fingerprint: fp };
      if (!result.record_sha256) return out; // policy refused: nothing is recorded
      const body = { ...Object.fromEntries(SCOPE_KEYS.map((k) => [k, scope[k]])), revision_id, subject_fingerprint: fp, policy_version: trusted.version, policy_sha256: trusted.policy_sha256, criteria };
      const stored = await repository.insert({ record_id: newId(), ...body, record_sha256: sha(body), created_at: clock().toISOString() });
      return { ...out, recorded: true, record_id: stored.record_id, record_sha256: stored.record_sha256 };
    },
    list: ({ scope, revision_id } = {}) => (validScope(scope) && UUID.test(revision_id || '') ? repository.listByRevision(scope, revision_id) : Promise.resolve([])),
  });
}
module.exports = { createQualityService, criteriaFrom };
