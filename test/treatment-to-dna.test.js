const assert = require('node:assert/strict'); const { describe, it } = require('node:test');
const { treatmentToDna, TREATMENT_VERSION } = require('../src/treatment/treatmentToDna');
const { sha } = require('../src/quality/creativeAcceptance');
const { DnaInput, DnaPlanRecord, TAXONOMY_VERSION, unknownDna, plan } = require('../src/creative-intelligence/schema');
const T = require('./helpers/synthetic-treatment');
const full = (over = {}) => ({ ...unknownDna(), classification_version: TAXONOMY_VERSION, ...over });
describe('treatment to content-dna adapter (C2)', () => {
  it('maps a valid treatment to a treatment_plan DNA with a treatment_ref digest and no verification claim', () => {
    const t = T(); const d = treatmentToDna(t);
    assert.equal(d.provenance, 'treatment_plan'); assert.equal(d.verified_against_output, false); assert.equal(d.classification_version, TAXONOMY_VERSION);
    assert.deepEqual(d.treatment_ref, { sha256: sha(t), version: TREATMENT_VERSION }); assert.match(d.treatment_ref.sha256, /^[0-9a-f]{64}$/);
    assert.equal(d.hook, t.hook.first_three_seconds); assert.equal(d.context, t.concept.audience_tension); assert.equal(d.value, t.concept.single_minded_proposition); assert.equal(d.engagement_trigger, null); assert.match(d.closure_cta, /Find us near you/);
    for (const k of ['hook_type', 'narrative_framework', 'engagement_trigger_type', 'cta_type']) assert.equal(d[k], 'unknown', 'labels are not invented');
    assert.equal(DnaPlanRecord.safeParse(d).success, true); assert.deepEqual(treatmentToDna(T()), d, 'deterministic');
  });
  it('accepts an explicit taxonomy-valid classification and refuses an invalid one', () => {
    assert.equal(treatmentToDna(T(), { classification: { hook_type: 'curiosity', cta_type: 'link_click' } }).hook_type, 'curiosity');
    assert.equal(treatmentToDna(T(), { classification: { hook_type: 'clickbait' } }), null);
  });
  it('yields nothing for an invalid treatment, garbage or an unapproved claim', () => {
    const bad = T(); bad.hook.duration_s = 9; assert.equal(treatmentToDna(bad), null);
    for (const x of [null, undefined, {}, [], 'x', 7]) assert.equal(treatmentToDna(x), null);
    const claim = T(); claim.claims_used = ['best in the world']; assert.equal(treatmentToDna(claim, { brandBrain: { commercial: { approved_claims: [] } } }), null);
  });
  it('is pure: never mutates the treatment and has no write surface', () => {
    const t = T(); const snapshot = JSON.stringify(t); treatmentToDna(t); assert.equal(JSON.stringify(t), snapshot);
    const src = require('node:fs').readFileSync(require.resolve('../src/treatment/treatmentToDna'), 'utf8'); assert.doesNotMatch(src, /require\(['"](?:node:)?(?:fs|http|https|net|child_process|pg)['"]\)|\.query\(|fetch\(/);
  });
});
describe('bg-dna-taxonomy.v1 classification (C2)', () => {
  it('accepts every enumerated value and rejects anything else', () => {
    assert.equal(DnaInput.safeParse(full({ hook_type: 'authority', narrative_framework: 'breakdown', engagement_trigger_type: 'save', cta_type: 'product_exploration' })).success, true);
    for (const [k, v] of [['hook_type', 'clickbait'], ['narrative_framework', 'Story'], ['engagement_trigger_type', 'giveaway'], ['cta_type', 'buy_now_or_else']]) assert.equal(DnaInput.safeParse(full({ [k]: v })).success, false, `${k}=${v}`);
  });
  it('provenance enumeration, verified_against_output only with human_confirmed, treatment_plan needs treatment_ref', () => {
    const rec = (o) => DnaPlanRecord.safeParse({ ...full(), provenance: 'unclassified', verified_against_output: false, ...o }).success;
    for (const p of ['customer_declared_plan', 'model_estimated', 'human_confirmed', 'unclassified']) assert.equal(rec({ provenance: p }), true, p);
    assert.equal(rec({ provenance: 'guess' }), false);
    assert.equal(rec({ provenance: 'human_confirmed', verified_against_output: true }), true);
    for (const p of ['customer_declared_plan', 'model_estimated', 'unclassified']) assert.equal(rec({ provenance: p, verified_against_output: true }), false, `${p} cannot be verified`);
    assert.equal(rec({ provenance: 'treatment_plan' }), false); assert.equal(rec({ provenance: 'treatment_plan', treatment_ref: { sha256: 'a'.repeat(64), version: 'v1' } }), true);
    assert.equal(rec({ provenance: 'treatment_plan', verified_against_output: true, treatment_ref: { sha256: 'a'.repeat(64), version: 'v1' } }), false);
    assert.equal(rec({ provenance: 'human_confirmed', treatment_ref: { sha256: 'NOTHEX', version: 'v1' } }), false); assert.equal(rec({ treatment_ref: { sha256: 'a'.repeat(64), version: 'v1', extra: 1 } }), false);
  });
  it('back-compat: other classification versions keep free-text labels and plan() still stamps customer provenance', () => {
    const free = { ...unknownDna(), classification_version: 'customer.v9', hook_type: 'Something I made up', cta_type: 'buy now' };
    assert.equal(DnaInput.safeParse(free).success, true);
    assert.equal(DnaInput.safeParse({ ...free, provenance: 'human_confirmed' }).success, false, 'customers cannot set provenance on input (strict)');
    const binding = { goal: 'g', platform: 'p', placement: 'pl', format: 'f', brand_snapshot: { id: 'b', hash: 'h' } };
    const p1 = plan({ content_dna: free }, binding); assert.equal(p1.provenance, 'customer_declared_plan'); assert.equal(p1.verified_against_output, false); assert.equal(p1.hook_type, 'Something I made up');
    const p2 = plan({}, binding); assert.equal(p2.provenance, 'unclassified'); assert.equal(p2.classification_version, 'unclassified.v1');
    assert.throws(() => plan({ content_dna: full({ hook_type: 'nope' }) }, binding));
  });
});
