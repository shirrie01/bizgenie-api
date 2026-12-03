'use strict';
// Scene-level defect model, deterministic selective repair plan, append-only re-evaluation ledger. Cost-agnostic: no cost field exists anywhere here.
const { createHash } = require('node:crypto');
const { canonical, getRubric } = require('./rubrics');
const SEVERITIES = Object.freeze(['minor', 'major', 'critical']); const REGEN_SEVERITIES = Object.freeze(['major', 'critical']);
const ID = /^[A-Za-z0-9_.:\/-]{1,160}$/; const sha = (v) => createHash('sha256').update(canonical(v)).digest('hex');
const DEFAULT_MAX_ATTEMPTS = 2; const MAX_ATTEMPTS_CEILING = 3;
function validateDefect(d, category) {
  const p = []; if (!d || typeof d !== 'object') return ['DEFECT_SHAPE'];
  if (!ID.test(d.scene_id || '')) p.push('SCENE_ID'); if (!Number.isFinite(d.start_s) || !Number.isFinite(d.end_s) || d.start_s < 0 || d.end_s <= d.start_s) p.push('TIME_RANGE');
  const r = category ? getRubric(category) : null; if (typeof d.criterion !== 'string' || (r && !r.criteria.some((x) => x.id === d.criterion))) p.push('CRITERION');
  if (!SEVERITIES.includes(d.severity)) p.push('SEVERITY'); if (!ID.test(d.evidence_ref || '')) p.push('EVIDENCE_REF'); return p;
}
// scenes: [{scene_id,start_s,end_s}], defects: [defect], options: { max_attempts, attempts_by_scene, repair_minor }
function planRepair({ category, scenes, defects, attempts_by_scene = {} }, options = {}) {
  const max = Number.isInteger(options.max_attempts) && options.max_attempts >= 1 && options.max_attempts <= MAX_ATTEMPTS_CEILING ? options.max_attempts : DEFAULT_MAX_ATTEMPTS;
  const sc = (Array.isArray(scenes) ? scenes : []).slice().sort((a, b) => a.start_s - b.start_s || (a.scene_id < b.scene_id ? -1 : 1)); const known = new Set(sc.map((s) => s.scene_id));
  const invalid = []; const valid = [];
  (Array.isArray(defects) ? defects : []).forEach((d, i) => { const pr = validateDefect(d, category); if (!pr.length && !known.has(d.scene_id)) pr.push('UNKNOWN_SCENE'); if (pr.length) invalid.push({ index: i, problems: pr }); else valid.push(d); });
  const regen = []; const manual = []; const watch = []; const criteria = new Set();
  for (const s of sc) {
    const ds = valid.filter((d) => d.scene_id === s.scene_id); if (!ds.length) continue;
    const needs = ds.some((d) => REGEN_SEVERITIES.includes(d.severity) || options.repair_minor === true);
    if (!needs) { watch.push(s.scene_id); continue; }
    const attempts = Number.isInteger(attempts_by_scene[s.scene_id]) ? attempts_by_scene[s.scene_id] : 0;
    if (attempts >= max) { manual.push({ scene_id: s.scene_id, reason: 'MAX_REPAIR_ATTEMPTS_REACHED', attempts }); continue; }
    regen.push({ scene_id: s.scene_id, start_s: s.start_s, end_s: s.end_s, attempt_number: attempts + 1, defect_criteria: [...new Set(ds.map((d) => d.criterion))].sort() }); ds.forEach((d) => criteria.add(d.criterion));
  }
  const touched = new Set([...regen.map((r) => r.scene_id), ...manual.map((m) => m.scene_id)]);
  const preserve = sc.map((s) => s.scene_id).filter((id) => !touched.has(id)); // passing scenes (and minor-only scenes) are preserved untouched
  if (regen.length && preserve.length) criteria.add('character_scene_continuity'); // regenerated shots must still match preserved neighbours (only where the rubric has it)
  const rub = category ? getRubric(category) : null; const reeval = [...criteria].filter((x) => !rub || rub.criteria.some((c) => c.id === x)).sort();
  const plan = { max_attempts: max, regenerate_scenes: regen, escalate_manual: manual, preserve_scenes: preserve, watch_minor_scenes: watch, re_evaluate_criteria: reeval, re_evaluate_gates: regen.length ? 'all' : 'none', invalid_defects: invalid };
  return { ...plan, plan_sha256: sha(plan) };
}
// Append-only ledger. History is never mutated or deleted; a newer record SUPERSEDES an earlier one by reference. Each record chains the previous digest for tamper evidence.
function appendEvaluation(history, record) {
  const h = Array.isArray(history) ? history : [];
  if (!record || !ID.test(record.record_id || '') || !ID.test(record.subject_id || '') || typeof record.result !== 'object' || record.result === null) throw new TypeError('EVALUATION_RECORD_INVALID');
  if (h.some((x) => x.record_id === record.record_id)) throw new TypeError('RECORD_ID_DUPLICATE');
  const sup = record.supersedes === undefined ? null : record.supersedes;
  if (sup !== null) { const prev = h.find((x) => x.record_id === sup); if (!prev || prev.subject_id !== record.subject_id) throw new TypeError('SUPERSEDES_UNKNOWN'); if (h.some((x) => x.supersedes === sup)) throw new TypeError('SUPERSEDES_ALREADY_SUPERSEDED'); }
  const body = { record_id: record.record_id, subject_id: record.subject_id, supersedes: sup, result: JSON.parse(JSON.stringify(record.result)), prev_digest: h.length ? h[h.length - 1].digest : null };
  return Object.freeze([...h, Object.freeze({ ...body, digest: sha(body) })]);
}
function verifyHistory(history) { let prev = null; for (const r of history) { const { digest, ...body } = r; if (body.prev_digest !== prev || sha(body) !== digest) return false; prev = digest; } return true; }
const currentRecord = (history, subject_id) => { const sups = new Set(history.map((x) => x.supersedes).filter(Boolean)); return history.filter((x) => x.subject_id === subject_id && !sups.has(x.record_id)).pop() || null; };
module.exports = { SEVERITIES, DEFAULT_MAX_ATTEMPTS, MAX_ATTEMPTS_CEILING, validateDefect, planRepair, appendEvaluation, verifyHistory, currentRecord };
