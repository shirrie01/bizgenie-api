'use strict';
// BG-CREATIVE-QUALITY-GATE-01 (revision 2) — pure, provider-free acceptance record for ALL generated marketing content. It COMPLEMENTS the existing gates (Stage A/B strategy validation and originality/source-repetition rejection,
// approved-claims allowlists, E4 media inspection and rights, customer review/approval/preview acknowledgement) and adds ONE per-asset-version record that also judges creative ORIGINALITY and COMMERCIAL EFFECTIVENESS.
// FAIL-CLOSED by construction:
//  * The ten criteria, their mandatory status, the hard-fail set and the evaluator ceilings are CONSTANTS in code. A policy cannot switch a criterion off, narrow where it applies, or relax a hard fail.
//  * A policy may only supply, per criterion, a finite min_score in (0, 10] and a non-empty allowed_evaluators subset within the immutable ceiling. Anything else (unknown/missing keys, contradictions) invalidates the WHOLE policy.
//  * A policy is trusted only if it is approved (version + approved_by_ref) AND its canonical SHA-256 equals the digest the server pins (`trusted`). A policy supplied alongside the evidence cannot authorise itself.
//  * No numeric threshold is invented: policyTemplate() has min_score null, which is invalid until the founder approves values.
//  * Eligibility is a PRECONDITION; customer review and approval stay separate and required. evaluate() never throws for bad input: it returns eligible=false.
const { createHash, createHmac, timingSafeEqual } = require('node:crypto'); const { types } = require('node:util');
const KINDS = Object.freeze(['copy', 'recommendation', 'image', 'video', 'hybrid_ugc', 'audio_voiceover', 'caption_offer_cta', 'platform_variant']);
const CRITERIA = Object.freeze(['brand_fidelity', 'product_accuracy', 'audience_relevance', 'commercial_creative_quality', 'technical_integrity', 'originality', 'commercial_effectiveness', 'approved_claims', 'compliance_rights', 'platform_suitability']);
const CORE = Object.freeze(['brand_fidelity', 'product_accuracy', 'approved_claims', 'compliance_rights', 'technical_integrity']); // hard fail, never skippable, never not-applicable
const EVALUATORS = Object.freeze(['deterministic', 'model', 'human']);
const HUMAN_ONLY = Object.freeze(['brand_fidelity', 'product_accuracy', 'commercial_creative_quality', 'originality', 'commercial_effectiveness']); // judgement criteria: a model alone is never sufficient
const CEILING = Object.freeze(Object.fromEntries(CRITERIA.map((c) => [c, HUMAN_ONLY.includes(c) ? ['human'] : ['deterministic', 'human']])));
// C3 evaluator identity: a legacy bare kind string is still accepted unless requireEvaluatorIdentity is set; the object form is bound into the evidence digest, so identity cannot be swapped after the fact.
const IDENTITY_KEYS = Object.freeze({ human: ['kind', 'id', 'role'], model: ['kind', 'id', 'model_id'], deterministic: ['kind', 'id', 'checker_version'] });
const evaluatorKind = (v) => (typeof v === 'string' ? v : v && typeof v === 'object' && !Array.isArray(v) ? v.kind : undefined);
const validEvaluatorIdentity = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && EVALUATORS.includes(v.kind) && Object.keys(v).length === IDENTITY_KEYS[v.kind].length && IDENTITY_KEYS[v.kind].every((k) => Object.hasOwn(v, k) && id(v[k]));
const MAX_SCORE = 10, REGENERATION_ATTEMPT_CEILING = 3;
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));
const sha = (v) => createHash('sha256').update(canonical(v)).digest('hex');
const id = (v) => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(v); const idn = (v) => (typeof v === 'string' || typeof v === 'number') && id(String(v)); const hex = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const score = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_SCORE; const exact = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
function subjectFingerprint(s) { if (!s || !KINDS.includes(s.content_kind) || !id(s.asset_version_id) || !hex(s.asset_sha256) || !id(s.campaign_brief_id) || !idn(s.brand_brain_version) || !id(s.provider) || !id(s.model)) throw new TypeError('QUALITY_SUBJECT_INVALID'); return sha({ k: s.content_kind, a: s.asset_version_id, h: s.asset_sha256, b: s.campaign_brief_id, bb: String(s.brand_brain_version), p: s.provider, m: s.model }); }
// What a founder-approved policy looks like. min_score is null in the template: invalid until approved (nothing is invented).
const policyTemplate = () => ({ version: null, approved_by_ref: null, criteria: Object.fromEntries(CRITERIA.map((c) => [c, { min_score: null, allowed_evaluators: [...CEILING[c]] }])) });
function validatePolicy(policy) { // strict schema: exact key sets, finite bounded scores, evaluators within the immutable ceiling; returns the list of problems
  const p = []; if (!exact(policy, ['version', 'approved_by_ref', 'criteria'])) return ['POLICY_SHAPE']; if (!idn(policy.version)) p.push('POLICY_VERSION'); if (!idn(policy.approved_by_ref)) p.push('POLICY_APPROVAL_REF'); if (!exact(policy.criteria, CRITERIA)) return [...p, 'POLICY_CRITERIA_SET'];
  for (const c of CRITERIA) { const e = policy.criteria[c]; if (!exact(e, ['min_score', 'allowed_evaluators'])) { p.push(`POLICY_ENTRY_SHAPE:${c}`); continue; } if (!(typeof e.min_score === 'number' && Number.isFinite(e.min_score) && e.min_score > 0 && e.min_score <= MAX_SCORE)) p.push(`POLICY_MIN_SCORE:${c}`);
    if (!Array.isArray(e.allowed_evaluators) || e.allowed_evaluators.length === 0 || new Set(e.allowed_evaluators).size !== e.allowed_evaluators.length || e.allowed_evaluators.some((x) => !CEILING[c].includes(x))) p.push(`POLICY_EVALUATORS:${c}`); }
  return p;
}
const policyDigest = (policy) => sha(policy);
// M-B1: the evidence digest is an HMAC-SHA256 under a SERVER-held key supplied by the host (never defaulted, never derived from the request). Only a holder of the key (the trusted evaluator service) can attest evidence;
// an unkeyed or caller-computed digest can never verify. A key must be at least 32 bytes with at least 8 distinct bytes, so an empty, short or trivially repeated key is refused (fail closed).
// INFO-2: key policy is >=32 bytes, >=16 distinct bytes, not a repeating short pattern (any period <= length/2) and not an arithmetic byte sequence. This is a sanity floor, NOT a substitute for entropy:
// the host MUST supply a random 32-byte (or longer) secret from a CSPRNG (e.g. 64 hex chars of crypto.randomBytes(32)); never a human-chosen string.
const patterned = (b) => { const n = b.length; for (let p = 1; p <= n / 2; p++) { let same = true; for (let i = 0; i + p < n && same; i++) same = b[i] === b[i + p]; if (same) return true; } let run = 1; for (let i = 2; i < n; i++) { run = (b[i] - b[i - 1] + 256) % 256 === (b[i - 1] - b[i - 2] + 256) % 256 ? run + 1 : 1; if (run >= 7) return true; } return false; }; // 7 equal consecutive steps = 8+ byte arithmetic run (abcdefgh, 01234567)
// A hex string (64+ hex chars, the documented way to hand over 32 random bytes) is decoded to its bytes first, so the policy judges the real key bytes (hex text alone has only 16 distinct symbols). Every signer and verifier goes through this one normaliser.
const normalizeEvidenceKey = (k) => { const b = typeof k === 'string' ? (/^(?:[0-9a-fA-F]{2}){32,512}$/.test(k) ? Buffer.from(k, 'hex') : Buffer.from(k, 'utf8')) : Buffer.isBuffer(k) ? k : null; return b && b.length >= 32 && b.length <= 1024 && new Set(b).size >= 16 && !patterned(b) ? Buffer.from(b) : null; };
const validEvidenceKey = (k) => normalizeEvidenceKey(k) !== null;
// FD-09: `issued_at` and `expires_at` are INSIDE the HMAC payload (iat/exp), so they cannot be extended or moved after signing; the binding carries tenant/project/brand/campaign/item/variant/revision.
// INFO-3: `binding` (tenant/project/scope + revision, see scopeBinding) is inside the HMAC, so evidence signed for one scope or revision does not verify in another. Direct callers may omit it (bd:null); the service always supplies it.
const scopeBinding = (scope, revisionId) => ({ t: scope && scope.tenant_id, p: scope && scope.project_id, b: scope && scope.brand_id, ca: scope && scope.campaign_id, ci: scope && scope.content_item_id, v: scope && scope.variant_id, r: revisionId });
function evidenceDigest(c, e, fp, key, binding = null) { const k = normalizeEvidenceKey(key); if (!k) throw new TypeError('EVIDENCE_KEY_REQUIRED'); return createHmac('sha256', k).update('bg-quality-evidence.v1\n').update(canonical({ c, v: e.verdict, s: e.score ?? null, e: e.evaluator, b: e.basis_ref, fp, bd: binding, iat: e.issued_at ?? null, exp: e.expires_at ?? null })).digest('hex'); }
// MINOR-1: evidence is copied ONCE into a deep-frozen plain-data snapshot (synchronous, own data properties only). Accessors, proxies, non-plain prototypes, arrays, symbol/odd keys and non-primitive leaves are refused (returns null).
// Digest verification, the eligibility decision and storage all read this SAME frozen snapshot; the caller's object is never read again.
const SNAP_KEYS = /^[A-Za-z0-9_]{1,40}$/;
function snapshotEvidence(evidence) {
  try {
    if (evidence === undefined || evidence === null) return Object.freeze({});
    const plain = (o) => { if (!o || typeof o !== 'object' || Array.isArray(o) || types.isProxy(o)) return false; const pr = Object.getPrototypeOf(o); return (pr === Object.prototype || pr === null) && Reflect.ownKeys(o).every((k) => typeof k === 'string' && SNAP_KEYS.test(k) && !['__proto__', 'constructor', 'prototype'].includes(k)); };
    const BAD = Symbol('accessor'); const data = (o, k) => { const d = Object.getOwnPropertyDescriptor(o, k); return d && 'value' in d && d.enumerable ? d.value : BAD; }; // BAD = accessor or non-enumerable property
    const prim = (v) => v === null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string';
    if (!plain(evidence)) return null; const out = {};
    for (const c of CRITERIA) { if (!Object.hasOwn(evidence, c)) continue; const e = data(evidence, c); if (e === BAD) return null; if (e === undefined || e === null) continue; if (!plain(e)) return null; const ne = {};
      for (const k of Reflect.ownKeys(e)) { const v = data(e, k); if (v === BAD) return null; if (v === undefined) continue; if (k === 'evaluator' && Array.isArray(v)) { if (types.isProxy(v) || Object.getPrototypeOf(v) !== Array.prototype || v.length > 6) return null; const nv = []; for (let i = 0; i < v.length; i++) { const x = data(v, String(i)); if (x === BAD || !prim(x)) return null; nv.push(x); } ne[k] = Object.freeze(nv); } else if (k === 'evaluator' && v !== null && typeof v === 'object') { if (!plain(v)) return null; const nv = {}; for (const kk of Reflect.ownKeys(v)) { const x = data(v, kk); if (x === BAD || x === undefined || !prim(x)) return null; nv[kk] = x; } ne[k] = Object.freeze(nv); } else if (prim(v)) ne[k] = v; else return null; }
      out[c] = Object.freeze(ne); }
    return Object.freeze(out);
  } catch { return null; }
}
// FD-09 mandatory evidence expiry. Durations are NOT approved: the maximum lifetime is configuration (QUALITY_EVIDENCE_TTL_SECONDS via policyConfig) bounded by these engineering guardrails, with NO default.
const TTL_MIN_SECONDS = 60, TTL_MAX_SECONDS = 7 * 24 * 3600;
const validTtl = (v) => Number.isSafeInteger(v) && v >= TTL_MIN_SECONDS && v <= TTL_MAX_SECONDS;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
// Strict UTC instant (round-trips through Date, so 2026-02-31 and 24:00:00 are refused); returns epoch ms or null.
const instant = (v) => { if (typeof v !== 'string' || !INSTANT.test(v)) return null; const d = new Date(v); const t = d.getTime(); if (!Number.isFinite(t)) return null; const norm = (x) => x.replace(/\.000Z$/, 'Z'); return norm(d.toISOString()) === norm(v) ? t : null; };
// Optional per-evaluator-kind lifetimes can only TIGHTEN the single ceiling (never extend it): each value must itself be valid and <= maxTtlSeconds, keys must be known evaluator kinds.
const validTtlByKind = (m, max) => m === undefined || m === null || (typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length > 0 && Object.keys(m).every((k) => EVALUATORS.includes(k) && validTtl(m[k]) && m[k] <= max));
const validExpiryConfig = (x) => !!x && typeof x === 'object' && x.now instanceof Date && Number.isFinite(x.now.getTime()) && validTtl(x.maxTtlSeconds) && validTtlByKind(x.maxTtlByKind, x.maxTtlSeconds);
// Returns null when the evidence validity window is acceptable at expiry.now, else a reason code. Valid only while issued_at <= now < expires_at (the exact expires_at instant is already expired).
function validityProblem(e, expiry) {
  if (e.issued_at === undefined || e.issued_at === null || e.expires_at === undefined || e.expires_at === null) return 'EVIDENCE_VALIDITY_MISSING';
  const iat = instant(e.issued_at), exp = instant(e.expires_at); if (iat === null || exp === null || exp <= iat) return 'EVIDENCE_VALIDITY_INVALID';
  const kind = evaluatorKind(e.evaluator); const perKind = expiry.maxTtlByKind && Object.prototype.hasOwnProperty.call(expiry.maxTtlByKind, kind) ? expiry.maxTtlByKind[kind] : null;
  if (expiry.maxTtlByKind && !validTtlByKind(expiry.maxTtlByKind, expiry.maxTtlSeconds)) return 'EVIDENCE_TTL_CONFIG_INVALID';
  if (exp - iat > (perKind !== null ? Math.min(perKind, expiry.maxTtlSeconds) : expiry.maxTtlSeconds) * 1000) return 'EVIDENCE_TTL_EXCEEDED';
  const now = expiry.now.getTime(); if (iat > now) return 'EVIDENCE_NOT_YET_VALID'; if (now >= exp) return 'EVIDENCE_EXPIRED'; return null;
}
const bindingComplete = (b) => !!b && typeof b === 'object' && ['t', 'p', 'b', 'ca', 'ci', 'v', 'r'].every((k) => typeof b[k] === 'string' && b[k].length > 0);
const digestMatches = (given, expected) => typeof given === 'string' && hex(given) && timingSafeEqual(Buffer.from(given, 'utf8'), Buffer.from(expected, 'utf8'));
function ineligible(reason, extra = {}) { return { eligible: false, requires_customer_review: true, hard_fails: [], unverified: [], passed: [], attested: [], reasons: [reason], aggregate_informational_only: null, subject_fingerprint: null, policy_version: null, record_sha256: null, ...extra }; }
function evaluate(input) {
  try {
    const { subject, evidence: rawEvidence, policy, trusted, requireEvaluatorIdentity, evidenceKey, binding = null, roster, expiry } = input && typeof input === 'object' ? input : {};
    const fp = subjectFingerprint(subject); const evidence = snapshotEvidence(rawEvidence); if (!evidence) return ineligible('EVIDENCE_INVALID', { subject_fingerprint: fp }); if (!validEvidenceKey(evidenceKey)) return ineligible('EVIDENCE_KEY_MISSING', { subject_fingerprint: fp }); if (!validExpiryConfig(expiry)) return ineligible('EVIDENCE_EXPIRY_UNCONFIGURED', { subject_fingerprint: fp }); if (!roster || typeof roster.trusts !== 'function') return ineligible('EVALUATOR_ROSTER_MISSING', { subject_fingerprint: fp }); if (!bindingComplete(binding)) return ineligible('EVIDENCE_BINDING_REQUIRED', { subject_fingerprint: fp });
    const problems = validatePolicy(policy); if (problems.length) return ineligible('POLICY_INVALID', { subject_fingerprint: fp, policy_problems: problems });
    if (!exact(trusted, ['version', 'policy_sha256']) || String(trusted.version) !== String(policy.version) || trusted.policy_sha256 !== policyDigest(policy)) return ineligible('POLICY_NOT_TRUSTED', { subject_fingerprint: fp });
    const reasons = [], hardFails = [], unverified = [], passed = [], attested = [];
    for (const c of CRITERIA) { const pol = policy.criteria[c]; const e = evidence && evidence[c]; const bad = (r) => { (CORE.includes(c) ? hardFails : unverified).push(c); reasons.push(`${r}:${c}`); };
      if (!e || typeof e !== 'object') { unverified.push(c); reasons.push(`EVIDENCE_MISSING:${c}`); continue; }
      if (e.subject_fingerprint !== fp) { bad('STALE_OR_MISBOUND_EVIDENCE'); continue; }
      const kind = evaluatorKind(e.evaluator); if (!EVALUATORS.includes(kind) || !pol.allowed_evaluators.includes(kind) || !id(e.basis_ref) || (typeof e.evaluator !== 'string' && !validEvaluatorIdentity(e.evaluator)) || (requireEvaluatorIdentity === true && typeof e.evaluator === 'string')) { bad('EVALUATOR_NOT_ALLOWED'); continue; }
      if (typeof e.verdict !== 'string' || e.verdict.length > 32) { unverified.push(c); reasons.push(`VERDICT_INVALID:${c}`); continue; }
      { const vp = validityProblem(e, expiry); if (vp) { bad(vp); continue; } }
      { let t; try { t = roster.trusts(e.evaluator, c, { now: expiry.now, issuedAt: new Date(instant(e.issued_at)) }); } catch { t = null; } if (!t || t.ok !== true) { bad('EVALUATOR_UNTRUSTED'); continue; } }
      if (!digestMatches(e.evidence_digest, evidenceDigest(c, e, fp, evidenceKey, binding))) { bad('EVIDENCE_INTEGRITY'); continue; } attested.push(c);
      if (e.verdict === 'fail') { (CORE.includes(c) ? hardFails : unverified).push(c); reasons.push(`CRITERION_FAILED:${c}`); continue; }
      if (e.verdict === 'not_applicable') { if (CORE.includes(c) || kind !== 'human') { bad('NOT_APPLICABLE_REFUSED'); continue; } passed.push(c); continue; }
      if (e.verdict !== 'pass') { unverified.push(c); reasons.push(`VERDICT_INVALID:${c}`); continue; }
      if (!score(e.score)) { bad('SCORE_INVALID'); continue; } if (e.score < pol.min_score) { bad('BELOW_THRESHOLD'); continue; } passed.push(c); }
    const scored = passed.filter((c) => evidence[c].verdict === 'pass').map((c) => evidence[c].score); const aggregate = scored.length ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 100) / 100 : null;
    const eligible = hardFails.length === 0 && unverified.length === 0 && passed.length === CRITERIA.length;
    return { eligible, requires_customer_review: true, hard_fails: hardFails, unverified, passed, attested, reasons, aggregate_informational_only: aggregate, subject_fingerprint: fp, policy_version: String(policy.version), record_sha256: sha({ fp, passed, hardFails, unverified, pv: String(policy.version), pd: policyDigest(policy) }) };
  } catch { return ineligible('EVALUATION_ERROR'); }
}
const isPublicationEligible = (input) => { try { return evaluate(input).eligible === true; } catch { return false; } }; // never throws; false on any doubt
// Regeneration is never automatic: consent, credits, remaining approved spend, a NEW idempotency key and an attempt ceiling are ALL required (finite integers only).
function authoriseRegeneration({ customer_consent_ref, credits_available, credits_cost, approved_spend_remaining_minor, estimated_cost_minor, idempotency_key, used_idempotency_keys = [], attempts_so_far, max_attempts = 1 } = {}) {
  const r = []; const pos = (v) => Number.isSafeInteger(v) && v > 0; const non = (v) => Number.isSafeInteger(v) && v >= 0;
  if (!id(customer_consent_ref)) r.push('CONSENT_REQUIRED'); if (!(pos(credits_cost) && non(credits_available) && credits_available >= credits_cost)) r.push('INSUFFICIENT_CREDITS'); if (!(pos(estimated_cost_minor) && non(approved_spend_remaining_minor) && approved_spend_remaining_minor >= estimated_cost_minor)) r.push('APPROVED_SPEND_EXCEEDED');
  if (!id(idempotency_key) || !Array.isArray(used_idempotency_keys) || used_idempotency_keys.includes(idempotency_key)) r.push('IDEMPOTENCY_KEY_REQUIRED_AND_NEW'); if (!(pos(max_attempts) && max_attempts <= REGENERATION_ATTEMPT_CEILING && non(attempts_so_far) && attempts_so_far < max_attempts)) r.push('ATTEMPT_LIMIT_REACHED');
  return { allowed: r.length === 0, reasons: r };
}
module.exports = { TTL_MIN_SECONDS, TTL_MAX_SECONDS, validTtl, instant, validityProblem, normalizeEvidenceKey, canonical, sha, evaluatorKind, validEvaluatorIdentity, KINDS, CRITERIA, CORE, EVALUATORS, CEILING, MAX_SCORE, REGENERATION_ATTEMPT_CEILING, subjectFingerprint, policyTemplate, validatePolicy, policyDigest, evidenceDigest, scopeBinding, snapshotEvidence, validEvidenceKey, evaluate, isPublicationEligible, authoriseRegeneration };
