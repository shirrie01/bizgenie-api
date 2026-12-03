'use strict';
// Pure, deterministic scoring. Missing/invalid evidence => criterion score null (never invented, never clamped, never imputed).
// Total is a point estimate ONLY when coverage is complete (or an explicit documented policy flag asks for an extrapolated estimate, which still never earns a band).
const { getRubric, bandFor, RUBRIC_VERSION, RUBRIC_CONFIG_DIGEST } = require('./rubrics');
const { evaluateGates } = require('./gates');
const REF = /^[A-Za-z0-9_.:\/-]{1,160}$/;
const round = (n) => Math.round(n * 1e6) / 1e6;
function scoreCriterion(def, entry) {
  const refs = entry && Array.isArray(entry.evidence_refs) ? entry.evidence_refs.filter((r) => typeof r === 'string' && REF.test(r)) : [];
  if (!entry || entry.score === null || entry.score === undefined) return { id: def.id, max: def.weight, score: null, evidence_refs: refs, reason: 'SCORE_MISSING' };
  if (typeof entry.score !== 'number' || !Number.isFinite(entry.score) || entry.score < 0 || entry.score > def.weight) return { id: def.id, max: def.weight, score: null, evidence_refs: refs, reason: 'SCORE_INVALID' };
  if (refs.length < def.min_evidence_refs) return { id: def.id, max: def.weight, score: null, evidence_refs: refs, reason: 'EVIDENCE_MISSING' };
  return { id: def.id, max: def.weight, score: entry.score, evidence_refs: refs, reason: null };
}
// input: { category, criteria: { [id]: { score, evidence_refs } }, gates: {...} }
// options: { allow_extrapolated_estimate: true } is the ONLY documented partial-estimate policy flag (explicit, recorded, band stays withheld).
function scoreAsset(input, options = {}) {
  const rubric = input && getRubric(input.category);
  if (!rubric) return { status: 'invalid', reason: 'UNKNOWN_CATEGORY', band: null, band_withheld_reason: 'UNKNOWN_CATEGORY' };
  const given = input.criteria && typeof input.criteria === 'object' ? input.criteria : {};
  const criteria = rubric.criteria.map((d) => scoreCriterion(d, Object.hasOwn(given, d.id) ? given[d.id] : null));
  const covered = criteria.filter((x) => x.score !== null);
  const earned = round(covered.reduce((a, x) => a + x.score, 0));
  const coveredWeight = covered.reduce((a, x) => a + x.max, 0); const total = rubric.criteria.reduce((a, x) => a + x.weight, 0);
  const complete = covered.length === criteria.length;
  const gates = evaluateGates(input);
  const out = {
    rubric_version: RUBRIC_VERSION, rubric_digest: RUBRIC_CONFIG_DIGEST, category: input.category, criteria,
    status: complete ? 'complete' : 'incomplete', covered_weight: coveredWeight, coverage_fraction: round(coveredWeight / total),
    score_range: { min: earned, max: round(earned + (total - coveredWeight)) },
    total: complete ? earned : null, estimate: null, gate_status: gates.gate_status, gates: gates.results,
    band: null, band_withheld_reason: null, advisory_only: true, enforcement: 'none',
  };
  if (!complete && options && options.allow_extrapolated_estimate === true && coveredWeight > 0) out.estimate = { value: round((earned / coveredWeight) * total), basis: 'extrapolated_from_covered_weight', policy_flag: 'allow_extrapolated_estimate' };
  if (!complete) out.band_withheld_reason = 'INCOMPLETE_EVIDENCE';
  else if (gates.gate_status !== 'pass') out.band_withheld_reason = gates.gate_status === 'fail' ? 'GATE_FAILED' : 'GATE_UNEVALUATED';
  else out.band = bandFor(earned);
  return out;
}
module.exports = { scoreAsset, scoreCriterion };
