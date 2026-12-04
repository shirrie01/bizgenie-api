'use strict';
// C3 advisory quality service (lane B). createQualityService(deps) returns null when CREATIVE_QUALITY_GATE_ENABLED is not exactly 'true'.
// ADVISORY ONLY in this sprint: every result carries blocks:false. Nothing here can stop a publication; the customer-facing output is the per-criterion results and reasons (no hidden score, no aggregate).
// Policy version and digest come from server configuration; the evidence cannot supply or alter the policy. Enabled with a missing, invalid or edited policy fails closed at construction.
const { randomUUID } = require('node:crypto');
const { CRITERIA, evaluate, subjectFingerprint, sha, validEvaluatorIdentity, snapshotEvidence, scopeBinding, instant } = require('./creativeAcceptance');
const { loadQualityConfig, resolveTrustedPolicy, resolveEvidenceKey, resolveEvidenceTtl, resolveEvidenceTtlByKind } = require('./policyConfig');
const { loadRoster } = require('../evaluator-roster');
const { SCOPE_KEYS } = require('./repository');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; const TEXT = /^[A-Za-z0-9_.:-]{1,120}$/;
const UUID_KEYS = ['campaign_id', 'content_item_id', 'variant_id'];
const validScope = (s) => !!s && typeof s === 'object' && SCOPE_KEYS.every((k) => (UUID_KEYS.includes(k) ? UUID.test(s[k]) : TEXT.test(s[k])));
const VERDICTS = ['pass', 'fail', 'not_applicable']; const ID_MAX = 200;
const validScore = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10;
// M-B2: bound every caller string BEFORE evaluation or persistence (also for evidence whose evaluator is later rejected). Returns false when anything is oversize or unreadable.
function evidenceBounded(evidence) {
  try {
    if (evidence === undefined || evidence === null) return true; if (typeof evidence !== 'object' || Array.isArray(evidence)) return false;
    const small = (v) => v === undefined || v === null || typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= ID_MAX);
    for (const c of CRITERIA) { const e = evidence[c]; if (e === undefined || e === null) continue; if (typeof e !== 'object' || Array.isArray(e) || Object.keys(e).length > 12) return false;
      for (const k of Object.keys(e)) { const v = e[k]; if (k === 'evaluator' && v && typeof v === 'object') { if (Object.keys(v).length > 6 || !Object.values(v).every(small)) return false; } else if (!small(v)) return false; } }
    return true;
  } catch { return false; }
}
const refused = (code) => ({ advisory: true, blocks: false, eligible: false, recorded: false, reasons: [code], criteria: [] });
// M-B2: only closed or pattern-bounded values are stored; anything else becomes null, so the immutable table never holds caller-sized text.
// INFO-4: the claimed evaluator identity (and verdict/score/basis_ref) is reported only for criteria whose evidence passed the integrity check.
function criteriaFrom(result, evidence) {
  const split = (r) => { const i = r.indexOf(':'); return i < 0 ? [r, null] : [r.slice(0, i), r.slice(i + 1)]; };
  return CRITERIA.map((c) => {
    const status = result.passed.includes(c) ? 'passed' : result.hard_fails.includes(c) ? 'hard_fail' : 'unverified';
    const e = evidence && result.attested.includes(c) ? evidence[c] : null;
    return { criterion: c, status, reasons: result.reasons.map(split).filter(([, crit]) => crit === c).map(([code]) => code),
      evaluator: e && validEvaluatorIdentity(e.evaluator) ? { ...e.evaluator } : null, verdict: e && VERDICTS.includes(e.verdict) ? e.verdict : null,
      score: e && validScore(e.score) ? e.score : null, basis_ref: e && typeof e.basis_ref === 'string' && TEXT.test(e.basis_ref) ? e.basis_ref : null };
  });
}
function createQualityService({ env = process.env, policy, repository, evidenceKey, roster, clock = () => new Date(), newId = randomUUID } = {}) {
  const config = loadQualityConfig(env);
  if (!config.enabled) return null;
  if (!repository || typeof repository.insert !== 'function' || typeof repository.listByRevision !== 'function') throw new TypeError('QUALITY_REPOSITORY_REQUIRED');
  const trusted = resolveTrustedPolicy(config, policy); // throws QualityConfigError when missing, invalid or edited
  const key = resolveEvidenceKey(config, evidenceKey); // throws QUALITY_EVIDENCE_KEY_MISSING: no default key exists
  const ttlByKind = resolveEvidenceTtlByKind(config); // optional per-evaluator-kind tightening; throws if malformed or above the ceiling
  const ttl = resolveEvidenceTtl(config); // FD-09: throws QUALITY_EVIDENCE_TTL_INVALID; there is no default lifetime
  const trustedRoster = roster || loadRoster({ env }); // FD-08: throws RosterError (fail closed) for an unapproved, empty, unpinned, tampered or unreadable roster
  if (!trustedRoster || typeof trustedRoster.trusts !== 'function') throw new TypeError('QUALITY_ROSTER_REQUIRED');
  const frozen = JSON.parse(JSON.stringify(policy));
  return Object.freeze({
    // blocking_authorisation_ref only reports configuration; this lane implements no blocking path, so blocks is always false.
    describe: () => ({ policy_version: trusted.version, policy_sha256: trusted.policy_sha256, evidence_ttl_seconds: ttl, evidence_ttl_by_kind: ttlByKind, roster_sha256: trustedRoster.sha256 || null, mode: 'advisory', blocking_authorisation_ref: config.blocking_authorisation_ref }),
    async assess({ scope, revision_id, subject, evidence } = {}) {
      if (!validScope(scope) || !UUID.test(revision_id || '')) return refused('SCOPE_INVALID');
      const snap = snapshotEvidence(evidence); // read the caller's object exactly once; everything below uses this frozen copy
      if (!snap) return refused('EVIDENCE_INVALID');
      if (!evidenceBounded(snap)) return refused('EVIDENCE_OVERSIZE');
      let fp; try { fp = subjectFingerprint(subject); } catch { return refused('QUALITY_SUBJECT_INVALID'); }
      const now = clock(); if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return refused('CLOCK_INVALID');
      const result = evaluate({ subject, evidence: snap, policy: frozen, trusted, requireEvaluatorIdentity: true, evidenceKey: key, binding: scopeBinding(scope, revision_id), roster: trustedRoster, expiry: { now, maxTtlSeconds: ttl, ...(ttlByKind ? { maxTtlByKind: ttlByKind } : {}) } });
      const criteria = criteriaFrom(result, snap);
      const out = { advisory: true, blocks: false, eligible: result.eligible, requires_customer_review: true, recorded: false, reasons: result.reasons, criteria, policy_version: trusted.version, subject_fingerprint: fp };
      if (!result.record_sha256) return out; // policy refused: nothing is recorded
      // MINOR-2: only fully attested evidence is persisted (every supplied criterion passed the HMAC check). Unattested or failed-integrity attempts never consume the per-revision cap, so a flood of garbage cannot make a real assessment unrecordable.
      if (CRITERIA.some((c) => snap[c] && !result.attested.includes(c))) return { ...out, eligible: false, reasons: [...out.reasons, 'EVIDENCE_NOT_ATTESTED_NOT_RECORDED'] };
      // FD-09: the record carries the EARLIEST expiry of the evidence it rests on and the roster digest that vouched for the evaluators (both only reachable for fully attested, unexpired evidence).
      const exps = CRITERIA.filter((c) => snap[c] && result.attested.includes(c)).map((c) => instant(snap[c].expires_at)); const evidence_expires_at = exps.length ? new Date(Math.min(...exps)).toISOString() : null;
      const body = { ...Object.fromEntries(SCOPE_KEYS.map((k) => [k, scope[k]])), revision_id, subject_fingerprint: fp, policy_version: trusted.version, policy_sha256: trusted.policy_sha256, criteria, evidence_expires_at, roster_sha256: trustedRoster.sha256 || null };
      let stored; try { stored = await repository.insert({ record_id: newId(), ...body, record_sha256: sha(body), created_at: now.toISOString() }); } catch (e) { if (e && e.message === 'QUALITY_RECORD_LIMIT') return { ...out, eligible: false, reasons: [...out.reasons, 'QUALITY_RECORD_LIMIT'] }; throw e; }
      return { ...out, recorded: true, record_id: stored.record_id, record_sha256: stored.record_sha256 };
    },
    list: ({ scope, revision_id } = {}) => (validScope(scope) && UUID.test(revision_id || '') ? repository.listByRevision(scope, revision_id) : Promise.resolve([])),
  });
}
module.exports = { createQualityService, criteriaFrom, evidenceBounded };
