'use strict';
// ACC-02 lane C: FD-11 calibration library tests (offline, deterministic, advisory only).
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');
const cal = require('../src/quality-calibration');
const ref = ['ev:1'];
const fullVideo = (frac = 1) => Object.fromEntries(cal.getRubric('short_form_video').criteria.map((d) => [d.id, { score: d.weight * frac, evidence_refs: ref }]));
const gatesPass = () => Object.fromEntries(cal.GATES.map((g) => [g, { status: 'pass', evidence_refs: ref }]));
const input = (over = {}) => ({ category: 'short_form_video', criteria: fullVideo(0.85), gates: gatesPass(), ...over });

test('weights sum to 100 for every category and video matches the framework', () => {
  for (const [k, v] of Object.entries(cal.CONFIG.categories)) assert.equal(v.criteria.reduce((a, x) => a + x.weight, 0), 100, k);
  assert.deepEqual(cal.getRubric('short_form_video').criteria.map((x) => x.weight), [15, 15, 15, 10, 10, 10, 10, 5, 5, 5]);
  assert.deepEqual(Object.keys(cal.CONFIG.categories), ['text', 'image', 'carousel', 'ugc', 'short_form_video', 'long_form_advertising']);
  assert.deepEqual(cal.validateConfig(cal.CONFIG), []);
  for (const cat of Object.values(cal.CONFIG.categories)) for (const x of cat.criteria) { assert.ok(x.evidence_required.length > 0); assert.equal(Object.keys(x.anchors).length, 5); }
});
test('band boundaries', () => {
  const b = cal.bandFor; assert.equal(b(0), 'unacceptable'); assert.equal(b(69), 'unacceptable'); assert.equal(b(70), 'draft'); assert.equal(b(79), 'draft'); assert.equal(b(80), 'professional');
  assert.equal(b(89), 'professional'); assert.equal(b(90), 'premium'); assert.equal(b(94), 'premium'); assert.equal(b(95), 'exceptional'); assert.equal(b(100), 'exceptional');
  assert.equal(b(89.9), 'professional'); assert.equal(b(-1), null); assert.equal(b(101), null); assert.equal(b(NaN), null);
});
test('complete scoring yields a total, a band and no enforcement', () => {
  const r = cal.scoreAsset(input()); assert.equal(r.status, 'complete'); assert.equal(r.total, 85); assert.equal(r.band, 'professional'); assert.equal(r.enforcement, 'none'); assert.equal(r.advisory_only, true); assert.equal(r.coverage_fraction, 1);
});
test('missing evidence is null/incomplete, never invented', () => {
  const c = fullVideo(1); delete c.audio_voice_lipsync; c.originality_creativity = { score: 8, evidence_refs: [] }; c.editing_pacing_transitions = { score: 99, evidence_refs: ref }; c.technical_delivery_quality = { evidence_refs: ref };
  const r = cal.scoreAsset(input({ criteria: c }));
  const by = Object.fromEntries(r.criteria.map((x) => [x.id, x]));
  assert.equal(by.audio_voice_lipsync.score, null); assert.equal(by.originality_creativity.score, null); assert.equal(by.originality_creativity.reason, 'EVIDENCE_MISSING'); assert.equal(by.editing_pacing_transitions.reason, 'SCORE_INVALID'); assert.equal(by.technical_delivery_quality.score, null);
  assert.equal(r.status, 'incomplete'); assert.equal(r.total, null); assert.equal(r.band, null); assert.equal(r.band_withheld_reason, 'INCOMPLETE_EVIDENCE'); assert.equal(r.estimate, null);
  assert.equal(r.covered_weight, 100 - 10 - 10 - 5 - 5); assert.equal(r.coverage_fraction, 0.7); assert.deepEqual(r.score_range, { min: 70, max: 100 });
});
test('zero evidence gives range 0..100 and no estimate; explicit flag gives a labelled estimate but never a band', () => {
  const r = cal.scoreAsset({ category: 'text', criteria: {}, gates: gatesPass() }); assert.deepEqual(r.score_range, { min: 0, max: 100 }); assert.equal(r.total, null); assert.equal(r.coverage_fraction, 0);
  assert.equal(cal.scoreAsset({ category: 'text', criteria: {}, gates: {} }, { allow_extrapolated_estimate: true }).estimate, null);
  const c = fullVideo(0.9); delete c.visual_quality_realism; const e = cal.scoreAsset(input({ criteria: c }), { allow_extrapolated_estimate: true });
  assert.equal(e.total, null); assert.equal(e.estimate.basis, 'extrapolated_from_covered_weight'); assert.equal(e.band, null);
  assert.equal(Math.round(e.estimate.value * 1e6) / 1e6, 90); // 0.9 of every covered criterion extrapolates to 90
  assert.equal(cal.scoreAsset({ category: 'nope' }).status, 'invalid');
});
test('gates cannot be overridden by score or options', () => {
  const g = gatesPass(); g.rights = { status: 'fail', evidence_refs: ref };
  const r = cal.scoreAsset({ ...input({ gates: g }), override: true, gate_override: 'rights', waive_gates: ['rights'] }, { override_gates: true, waive: ['rights'], ignore_gates: true });
  assert.equal(r.gate_status, 'fail'); assert.equal(r.band, null); assert.equal(r.band_withheld_reason, 'GATE_FAILED'); assert.equal(r.total, 85); // perfect score cannot offset
  assert.equal(cal.scoreAsset(input({ criteria: fullVideo(1), gates: g })).band, null);
  const u = cal.scoreAsset(input({ gates: {} })); assert.equal(u.gate_status, 'unknown'); assert.equal(u.band, null); assert.equal(u.band_withheld_reason, 'GATE_UNEVALUATED');
  const noEv = gatesPass(); noEv.security = { status: 'pass', evidence_refs: [] }; assert.equal(cal.evaluateGates({ gates: noEv }).gate_status, 'unknown'); // pass without evidence is not a pass
  assert.deepEqual([...cal.GATES], ['rights', 'consent', 'factual_accuracy', 'approved_product_claims', 'security']); assert.throws(() => { 'use strict'; cal.GATES.push('x'); }); assert.ok(Object.isFrozen(cal.CONFIG));
  assert.equal(cal.evaluateGates({ gates: { ...gatesPass(), consent: { status: 'fail' } } }).failed[0], 'consent');
});
test('agreement statistics match hand-computed values', () => {
  // units (1,2), (3,3), (5,4): n=6, within=4, pooled ordered d2=120 => alpha = 1 - 5*4/120
  assert.ok(Math.abs(cal.krippendorffAlphaInterval([[1, 2], [3, 3], [5, 4]]) - (1 - 1 / 6)) < 1e-12);
  assert.equal(cal.krippendorffAlphaInterval([[1, 1], [2, 2], [3, 3]]), 1); assert.equal(cal.krippendorffAlphaInterval([[2, 2], [2, 2]]), null); assert.equal(cal.krippendorffAlphaInterval([[1], [2]]), null);
  assert.equal(cal.mean([10, 12]), 11); assert.ok(Math.abs(cal.sd([10, 12]) - Math.SQRT2) < 1e-12); assert.deepEqual(cal.pairwise([1, 4, 6]), [3, 5, 2]); assert.equal(cal.variance([5]), null);
  const mk = (id, f) => ({ rater_id: id, scores: Object.fromEntries(cal.getRubric('short_form_video').criteria.map((d) => [d.id, d.weight * f])) });
  const a = cal.agreement('short_form_video', [mk('r1', 0.8), mk('r2', 0.9)]);
  assert.equal(a.status, 'complete'); const v = a.per_criterion.visual_quality_realism; assert.ok(Math.abs(v.mean - 12.75) < 1e-9); assert.ok(Math.abs(v.stdev - 1.5 / Math.SQRT2) < 1e-9); assert.ok(Math.abs(v.max_abs_pairwise_diff - 1.5) < 1e-9);
  assert.ok(Math.abs(a.total_estimate.mean_total - 85) < 1e-9); assert.ok(a.total_estimate.interval.low < 85 && a.total_estimate.interval.high > 85); assert.ok(a.total_estimate.method.includes('Student t'));
  // SE hand check: var_c = 2*(0.05 w)^2 = 0.005 w^2; /2 => 0.0025 w^2; sum over w^2 (225*3+100*4+25*3=1150) => 2.875; se=1.6956; half-width = 12.706*se
  assert.ok(Math.abs(a.total_estimate.standard_error - Math.sqrt(2.875)) < 1e-9); assert.ok(Math.abs(a.total_estimate.interval.high - Math.min(100, 85 + 12.706 * Math.sqrt(2.875))) < 1e-9);
});
test('disagreement flags, minimum raters, invalid rater ids', () => {
  const mk = (id, f) => ({ rater_id: id, scores: Object.fromEntries(cal.getRubric('short_form_video').criteria.map((d) => [d.id, d.weight * f])) });
  const a = cal.agreement('short_form_video', [mk('r1', 0.4), mk('r2', 0.9)]); assert.equal(a.disagreement_flags.length, 10);
  const one = cal.agreement('short_form_video', [mk('r1', 0.4)]); assert.equal(one.status, 'insufficient_raters'); assert.equal(one.total_estimate, null); assert.equal(one.disagreement_flags[0].flag, 'INSUFFICIENT_RATERS');
  assert.equal(cal.agreement('short_form_video', [mk('r1', 1), mk('r1', 1)]).reason, 'RATER_IDS_INVALID'); assert.equal(cal.agreement('x', []).reason, 'UNKNOWN_CATEGORY');
  assert.equal(cal.agreement('short_form_video', [mk('r1', 1), mk('r2', 1)], { min_raters: 3 }).status, 'insufficient_raters');
});
test('repeat-run variance', () => {
  const run = (f) => Object.fromEntries(cal.getRubric('text').criteria.map((d) => [d.id, d.weight * f]));
  const r = cal.repeatability('text', [run(0.8), run(0.9), run(0.85)]); assert.equal(r.status, 'ok'); // totals 80,90,85 => sample variance 25
  assert.ok(Math.abs(r.total.variance - 25) < 1e-9); assert.ok(Math.abs(r.total.stdev - 5) < 1e-9); assert.equal(cal.repeatability('text', [run(1)]).status, 'insufficient_runs'); assert.equal(cal.repeatability('text', [run(1)]).total.variance, null);
});
const scenes = [{ scene_id: 's3', start_s: 6, end_s: 9 }, { scene_id: 's1', start_s: 0, end_s: 3 }, { scene_id: 's2', start_s: 3, end_s: 6 }];
const d = (scene, severity, criterion = 'visual_quality_realism') => ({ scene_id: scene, start_s: 0, end_s: 1, criterion, severity, evidence_ref: 'ev:d' });
test('selective repair plan is deterministic, preserves passing scenes and respects max attempts', () => {
  const args = { category: 'short_form_video', scenes, defects: [d('s2', 'major'), d('s3', 'minor'), d('s2', 'critical', 'audio_voice_lipsync')] };
  const p = cal.planRepair(args); const q = cal.planRepair({ ...args, scenes: [...scenes].reverse(), defects: [...args.defects].reverse() });
  assert.deepEqual(p, q); assert.deepEqual(p.regenerate_scenes.map((x) => x.scene_id), ['s2']); assert.deepEqual(p.preserve_scenes, ['s1', 's3']); assert.deepEqual(p.watch_minor_scenes, ['s3']);
  assert.deepEqual(p.re_evaluate_criteria, ['audio_voice_lipsync', 'character_scene_continuity', 'visual_quality_realism']); assert.equal(p.max_attempts, 2); assert.match(p.plan_sha256, /^[0-9a-f]{64}$/); assert.ok(!JSON.stringify(p).includes('cost'));
  const ex = cal.planRepair({ ...args, attempts_by_scene: { s2: 2 } }); assert.deepEqual(ex.regenerate_scenes, []); assert.equal(ex.escalate_manual[0].reason, 'MAX_REPAIR_ATTEMPTS_REACHED'); assert.ok(!ex.preserve_scenes.includes('s2'));
  assert.equal(cal.planRepair({ ...args, attempts_by_scene: { s2: 1 } }).regenerate_scenes[0].attempt_number, 2); assert.equal(cal.planRepair(args, { max_attempts: 99 }).max_attempts, 2);
  const bad = cal.planRepair({ category: 'short_form_video', scenes, defects: [{ scene_id: 'zz', start_s: 5, end_s: 1, criterion: 'nope', severity: 'huge', evidence_ref: '' }, d('ghost', 'major')] }); assert.equal(bad.invalid_defects.length, 2); assert.equal(bad.regenerate_scenes.length, 0);
});
test('re-evaluation supersedes without deleting history; tamper detected', () => {
  let h = cal.appendEvaluation([], { record_id: 'r1', subject_id: 'a1', result: { total: 70 } });
  const h1 = h; h = cal.appendEvaluation(h, { record_id: 'r2', subject_id: 'a1', supersedes: 'r1', result: { total: 82 } });
  assert.equal(h.length, 2); assert.equal(h1.length, 1); assert.equal(h[0].result.total, 70); assert.equal(cal.currentRecord(h, 'a1').record_id, 'r2'); assert.ok(cal.verifyHistory(h));
  assert.throws(() => cal.appendEvaluation(h, { record_id: 'r3', subject_id: 'a1', supersedes: 'r1', result: {} }), /ALREADY_SUPERSEDED/); assert.throws(() => cal.appendEvaluation(h, { record_id: 'r3', subject_id: 'a1', supersedes: 'zz', result: {} }), /UNKNOWN/); assert.throws(() => cal.appendEvaluation(h, { record_id: 'r2', subject_id: 'a1', result: {} }), /DUPLICATE/);
  assert.throws(() => { h.pop(); }); assert.throws(() => { h[0].result = {}; });
  const forged = JSON.parse(JSON.stringify(h)); forged[0].result.total = 99; assert.equal(cal.verifyHistory(forged), false);
});
test('digest pin: config tamper is detected', () => {
  assert.ok(cal.verifyConfig(cal.CONFIG, cal.RUBRIC_CONFIG_DIGEST)); const t = JSON.parse(JSON.stringify(cal.CONFIG)); t.categories.short_form_video.criteria[0].weight = 16; assert.equal(cal.verifyConfig(t, cal.RUBRIC_CONFIG_DIGEST), false);
  const t2 = JSON.parse(JSON.stringify(cal.CONFIG)); t2.bands[1].min = 71; assert.equal(cal.verifyConfig(t2, cal.RUBRIC_CONFIG_DIGEST), false); assert.ok(cal.validateConfig(t2).length > 0); assert.equal(cal.verifyConfig(cal.CONFIG, 'bad'), false);
  const t3 = JSON.parse(JSON.stringify(cal.CONFIG)); t3.categories.text.criteria[0].weight = 25; assert.ok(cal.validateConfig(t3).some((x) => x.startsWith('WEIGHT_SUM')));
});
test('mapping to src/quality is read-only and consistent; traceability stub invents nothing', () => {
  assert.deepEqual(cal.validateMapping(), []); assert.ok(cal.validateMapping(['x']).length > 0); assert.ok(cal.validateMapping(null)[0] === 'QUALITY_CRITERIA_UNAVAILABLE');
  for (const x of cal.getRubric('short_form_video').criteria) assert.ok(cal.VIDEO_TO_QUALITY[x.id].length > 0, x.id);
  assert.equal(cal.TRACEABILITY.length, 18); assert.equal(cal.TRACEABILITY[0].id, 'BG-CI-01'); assert.equal(cal.TRACEABILITY[17].id, 'BG-CI-18'); assert.ok(cal.TRACEABILITY.every((r) => r.requirement_text === 'to be confirmed by register owner'));
});
test('benchmark schema is abstract: opaque refs only, no free-form fields', () => {
  const ok = { entry_ref: 'pvt:abc123', category: 'short_form_video', rubric_version: cal.RUBRIC_VERSION, status: 'provisional_manual', score_status: 'unscored', rater_count: 0, rule_ack: cal.RULE };
  assert.deepEqual(cal.validateBenchmarkEntry(ok), []); assert.ok(cal.validateBenchmarkEntry({ ...ok, file_name: 'a.mp4' }).includes('UNEXPECTED_KEYS')); assert.ok(cal.validateBenchmarkEntry({ ...ok, score: 91 }).includes('UNEXPECTED_KEYS'));
  assert.ok(cal.validateBenchmarkEntry({ ...ok, entry_ref: 'client-name.mp4' }).includes('ENTRY_REF_OPAQUE_PVT_REQUIRED')); assert.ok(cal.validateBenchmarkEntry({ ...ok, rule_ack: 'x' }).includes('RULE_ACK')); assert.equal(cal.RULE, 'rescore only where authorised media and sufficient evidence are available');
});
test('no network and no wiring: library has no network/child_process imports and no route references it', () => {
  const dir = path.join(__dirname, '../src/quality-calibration');
  for (const f of fs.readdirSync(dir)) { const s = fs.readFileSync(path.join(dir, f), 'utf8'); assert.ok(!/require\(['"](node:)?(http|https|net|dns|tls|dgram|child_process|fs|worker_threads)['"]\)|\bfetch\(|XMLHttpRequest|process\.env/.test(s), f); }
  const walk = (p) => fs.readdirSync(p, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'quality-calibration' ? [] : walk(path.join(p, e.name))) : [path.join(p, e.name)]));
  for (const f of walk(path.join(__dirname, '../src')).concat(path.join(__dirname, '../index.js'), path.join(__dirname, '../worker.js'))) assert.ok(!fs.readFileSync(f, 'utf8').includes('quality-calibration'), f);
});
test('leak check: no private benchmark data in calibration source or docs', () => {
  const roots = [path.join(__dirname, '../src/quality-calibration'), path.join(__dirname, '../docs/engineering/calibration')]; const allowedHex = new Set([cal.RUBRIC_CONFIG_DIGEST]);
  for (const r of roots) for (const f of fs.readdirSync(r)) { const s = fs.readFileSync(path.join(r, f), 'utf8');
    assert.ok(!/\.(mp4|mov|webm|mp3|wav|png|jpe?g|gif|webp|pdf|zip)\b/i.test(s.replace(/e\.g\. `[^`]*`/g, '')), `media filename in ${f}`);
    for (const h of s.match(/\b[0-9a-f]{64}\b/g) || []) assert.ok(allowedHex.has(h), `hash in ${f}`);
    assert.ok(!/benchmark[_ ]?(score|rating)s?\s*[:=]\s*\d/i.test(s), `benchmark score in ${f}`); assert.ok(!/https?:\/\//.test(s), `url in ${f}`); }
});
