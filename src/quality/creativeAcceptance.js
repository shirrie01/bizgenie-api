'use strict';
// BG-CREATIVE-QUALITY-GATE-01 — pure, provider-free acceptance record for ALL generated marketing content. It COMPLEMENTS (does not replace) the existing gates: Stage A/B strategy validation and originality/source-repetition
// rejection (campaigns/generation.js), approved-claims allowlists, E4 media inspection and rights checks, customer review/approval/preview-acknowledgement. It adds what was missing: one per-asset-version record that also
// judges creative ORIGINALITY and COMMERCIAL EFFECTIVENESS, binds the verdict to the exact asset/brief/Brand Brain/provider-model, and makes hard fails and unverified mandatory criteria block publication eligibility.
// NO numeric threshold is invented here: thresholds come from a founder-approved policy; a criterion without one is UNVERIFIED and blocks. Eligibility is a PRECONDITION only: customer review and approval remain separate and required.
const { createHash } = require('node:crypto');
const KINDS = Object.freeze(['copy', 'recommendation', 'image', 'video', 'hybrid_ugc', 'audio_voiceover', 'caption_offer_cta', 'platform_variant']);
const CRITERIA = Object.freeze(['brand_fidelity', 'product_accuracy', 'audience_relevance', 'commercial_creative_quality', 'technical_integrity', 'originality', 'commercial_effectiveness', 'approved_claims', 'compliance_rights', 'platform_suitability']);
const EVALUATORS = Object.freeze(['deterministic', 'model', 'human']);
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));
const sha = (v) => createHash('sha256').update(canonical(v)).digest('hex');
const id = (v) => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(v); const idn = (v) => (typeof v === 'string' || typeof v === 'number') && id(String(v)); const hex = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
function subjectFingerprint(s) { if (!s || !KINDS.includes(s.content_kind) || !id(s.asset_version_id) || !hex(s.asset_sha256) || !id(s.campaign_brief_id) || !idn(s.brand_brain_version) || !id(s.provider) || !id(s.model)) throw new TypeError('QUALITY_SUBJECT_INVALID'); return sha({ k: s.content_kind, a: s.asset_version_id, h: s.asset_sha256, b: s.campaign_brief_id, bb: String(s.brand_brain_version), p: s.provider, m: s.model }); }
// Policy template: criteria and the evaluators a verdict may rest on, with min_score = null until the founder approves thresholds. Mandatory by default for every criterion; hard-fail criteria never accept a score override.
const policyTemplate = () => ({ version: null, approved_by_ref: null, criteria: Object.fromEntries(CRITERIA.map((c) => [c, { mandatory: true, hard_fail: ['brand_fidelity', 'product_accuracy', 'approved_claims', 'compliance_rights', 'technical_integrity'].includes(c), min_score: null, allowed_evaluators: ['originality', 'commercial_effectiveness', 'commercial_creative_quality', 'brand_fidelity', 'product_accuracy'].includes(c) ? ['human'] : ['deterministic', 'human'], applies_to: [...KINDS] }])) });
function evaluate({ subject, evidence, policy }) {
  const fp = subjectFingerprint(subject); const reasons = [], hardFails = [], unverified = [], passed = []; if (!policy || !idn(policy.version) || !idn(policy.approved_by_ref) || !policy.criteria) reasons.push('POLICY_NOT_APPROVED');
  for (const c of CRITERIA) { const p = policy?.criteria?.[c]; if (!p) { unverified.push(c); reasons.push(`CRITERION_NOT_IN_POLICY:${c}`); continue; } if (p.mandatory === false || !p.applies_to?.includes(subject.content_kind)) continue;
    const e = evidence?.[c];
    if (!e) { unverified.push(c); continue; }
    if (e.subject_fingerprint !== fp) { unverified.push(c); reasons.push(`STALE_OR_MISBOUND_EVIDENCE:${c}`); continue; }
    if (!EVALUATORS.includes(e.evaluator) || !p.allowed_evaluators.includes(e.evaluator) || !id(e.basis_ref)) { unverified.push(c); reasons.push(`EVALUATOR_NOT_ALLOWED:${c}`); continue; }
    if (e.verdict === 'fail') { (p.hard_fail ? hardFails : unverified).push(c); if (!p.hard_fail) reasons.push(`CRITERION_FAILED:${c}`); continue; }
    if (e.verdict !== 'pass') { unverified.push(c); continue; }
    if (typeof p.min_score !== 'number' || typeof e.score !== 'number' || e.score < p.min_score) { unverified.push(c); reasons.push(typeof p.min_score !== 'number' ? `THRESHOLD_NOT_APPROVED:${c}` : `BELOW_THRESHOLD:${c}`); continue; }
    passed.push(c); }
  const scores = passed.map((c) => evidence[c].score); const aggregate = scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100 : null;
  const eligible = reasons.filter((r) => r === 'POLICY_NOT_APPROVED').length === 0 && hardFails.length === 0 && unverified.length === 0;
  return { eligible, requires_customer_review: true, hard_fails: hardFails, unverified, passed, reasons, aggregate_informational_only: aggregate, subject_fingerprint: fp, policy_version: policy?.version ?? null, record_sha256: sha({ fp, passed, hardFails, unverified, pv: policy?.version ?? null }) };
}
// Regeneration is never automatic: consent, remaining approved budget, credits, an idempotency key not yet used and an attempt ceiling are ALL required.
function authoriseRegeneration({ customer_consent_ref, credits_available, credits_cost, approved_spend_remaining_minor, estimated_cost_minor, idempotency_key, used_idempotency_keys = [], attempts_so_far, max_attempts = 1 } = {}) {
  const r = []; if (!id(customer_consent_ref)) r.push('CONSENT_REQUIRED'); if (!(Number.isInteger(credits_cost) && credits_cost > 0 && Number.isInteger(credits_available) && credits_available >= credits_cost)) r.push('INSUFFICIENT_CREDITS');
  if (!(Number.isInteger(estimated_cost_minor) && estimated_cost_minor > 0 && Number.isInteger(approved_spend_remaining_minor) && approved_spend_remaining_minor >= estimated_cost_minor)) r.push('APPROVED_SPEND_EXCEEDED'); if (!id(idempotency_key) || used_idempotency_keys.includes(idempotency_key)) r.push('IDEMPOTENCY_KEY_REQUIRED_AND_NEW');
  if (!(Number.isInteger(attempts_so_far) && attempts_so_far >= 0 && attempts_so_far < max_attempts)) r.push('ATTEMPT_LIMIT_REACHED'); return { allowed: r.length === 0, reasons: r };
}
module.exports = { KINDS, CRITERIA, EVALUATORS, subjectFingerprint, policyTemplate, evaluate, authoriseRegeneration };
