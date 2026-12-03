'use strict';
// Evaluator agreement and repeatability. Pure, deterministic. Uses sample (n-1) standard deviation.
const { getRubric } = require('./rubrics');
const MIN_RATERS = 2, RECOMMENDED_RATERS = 3; const DISAGREEMENT_FRACTION = 0.2; // flag when max pairwise gap > 20% of the criterion maximum
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const variance = (a) => (a.length < 2 ? null : a.reduce((s, x) => s + (x - mean(a)) ** 2, 0) / (a.length - 1));
const sd = (a) => { const v = variance(a); return v === null ? null : Math.sqrt(v); };
// two-sided 95% Student t critical values, df 1..30; beyond that the normal 1.96 is used
const T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];
const tCrit = (df) => (df >= 1 && df <= 30 ? T95[df - 1] : 1.96);
function pairwise(vals) { const d = []; for (let i = 0; i < vals.length; i++) for (let j = i + 1; j < vals.length; j++) d.push(Math.abs(vals[i] - vals[j])); return d; }
// Krippendorff's alpha, interval metric. units: array of arrays of numbers (missing values already removed). Units with <2 values are not pairable and are ignored.
// alpha = 1 - (n-1) * sum_u [ sum_{i!=j in u} d^2 / (m_u-1) ] / sum_{all ordered pairs i!=j} d^2 ; null when undefined (no pairable values or zero total variance).
function krippendorffAlphaInterval(units) {
  const us = units.filter((u) => u.length >= 2); const all = us.flat(); const n = all.length; if (n < 2) return null;
  let within = 0; for (const u of us) { let s = 0; for (let i = 0; i < u.length; i++) for (let j = 0; j < u.length; j++) if (i !== j) s += (u[i] - u[j]) ** 2; within += s / (u.length - 1); }
  let total = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) total += (all[i] - all[j]) ** 2;
  return total === 0 ? null : 1 - ((n - 1) * within) / total;
}
// ratings: [{ rater_id, scores: { criterionId: number|null } }]. Scores are normalised by criterion max for alpha so criteria are comparable.
function agreement(category, ratings, options = {}) {
  const rubric = getRubric(category); if (!rubric) return { status: 'invalid', reason: 'UNKNOWN_CATEGORY' };
  const minRaters = Number.isInteger(options.min_raters) && options.min_raters >= MIN_RATERS ? options.min_raters : MIN_RATERS;
  const tol = typeof options.disagreement_fraction === 'number' && options.disagreement_fraction > 0 ? options.disagreement_fraction : DISAGREEMENT_FRACTION;
  const rs = Array.isArray(ratings) ? ratings : []; const ids = rs.map((r) => r && r.rater_id);
  if (new Set(ids).size !== ids.length || ids.some((x) => typeof x !== 'string' || !x)) return { status: 'invalid', reason: 'RATER_IDS_INVALID' };
  const per = {}; const units = []; const flags = []; const se2 = []; let allEnough = true;
  for (const d of rubric.criteria) {
    const vals = rs.map((r) => (r.scores && Object.hasOwn(r.scores, d.id) ? r.scores[d.id] : null)).filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= d.weight);
    const pw = pairwise(vals); const enough = vals.length >= minRaters; if (!enough) allEnough = false;
    const flag = !enough ? 'INSUFFICIENT_RATERS' : Math.max(...pw) > tol * d.weight ? 'DISAGREEMENT' : null; if (flag) flags.push({ criterion: d.id, flag });
    per[d.id] = { n: vals.length, mean: vals.length ? mean(vals) : null, stdev: sd(vals), mean_abs_pairwise_diff: pw.length ? mean(pw) : null, max_abs_pairwise_diff: pw.length ? Math.max(...pw) : null, flag };
    units.push(vals.map((v) => v / d.weight)); if (enough) se2.push(variance(vals) / vals.length);
  }
  const complete = allEnough && rubric.criteria.every((d) => per[d.id].n > 0);
  let total_estimate = null;
  if (complete) { const m = rubric.criteria.reduce((a, d) => a + per[d.id].mean, 0); const nMin = Math.min(...rubric.criteria.map((d) => per[d.id].n)); const se = Math.sqrt(se2.reduce((a, b) => a + b, 0)); const h = tCrit(nMin - 1) * se; total_estimate = { mean_total: m, standard_error: se, interval: { low: Math.max(0, m - h), high: Math.min(100, m + h), level: 0.95 }, method: 'sum of per-criterion means; SE = sqrt(sum(var_c/n_c)) assuming independent criteria; Student t (df = min n - 1) two-sided 95% interval, clipped to 0..100; approximate for small n' }; }
  return { status: complete ? 'complete' : 'insufficient_raters', min_raters: minRaters, recommended_raters: RECOMMENDED_RATERS, rater_count: rs.length, per_criterion: per, krippendorff_alpha_interval: krippendorffAlphaInterval(units), disagreement_flags: flags, total_estimate };
}
// runs: [{ criterionId: number }] repeated evaluations of the SAME asset by the same evaluator. Reports per-criterion and total sample variance.
function repeatability(category, runs, options = {}) {
  const rubric = getRubric(category); if (!rubric) return { status: 'invalid', reason: 'UNKNOWN_CATEGORY' };
  const minRuns = Number.isInteger(options.min_runs) && options.min_runs >= 2 ? options.min_runs : 2; const rs = Array.isArray(runs) ? runs : []; const per = {};
  for (const d of rubric.criteria) { const v = rs.map((r) => r && r[d.id]).filter((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= d.weight); per[d.id] = { n: v.length, variance: v.length >= minRuns ? variance(v) : null, stdev: v.length >= minRuns ? sd(v) : null }; }
  const totals = rs.every((r) => rubric.criteria.every((d) => r && typeof r[d.id] === 'number' && r[d.id] >= 0 && r[d.id] <= d.weight)) ? rs.map((r) => rubric.criteria.reduce((a, d) => a + r[d.id], 0)) : [];
  return { status: rs.length >= minRuns ? 'ok' : 'insufficient_runs', min_runs: minRuns, run_count: rs.length, per_criterion: per, total: { n: totals.length, variance: totals.length >= minRuns ? variance(totals) : null, stdev: totals.length >= minRuns ? sd(totals) : null } };
}
module.exports = { MIN_RATERS, RECOMMENDED_RATERS, mean, variance, sd, pairwise, krippendorffAlphaInterval, agreement, repeatability, tCrit };
