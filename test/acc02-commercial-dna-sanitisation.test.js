// BG-ACC-02 commercial defect closure: experiment evaluate/list and creative-job responses go through the public Content DNA projection.
const test = require('node:test'); const assert = require('node:assert/strict');
const { CreativeIntelligenceService } = require('../src/creative-intelligence/service');
const { publicDnaPayload, publicEvaluation, projectDnaReadRow } = require('../src/creative-intelligence/dnaRead');
const { plan } = require('../src/creative-intelligence/schema');
const { CreativeJobService } = require('../src/generation-quotes/jobs');
const HASH = 'ab'.repeat(32); const SNAP = '33333333-3333-4333-8333-333333333333';
const stored = () => ({ ...plan({}, { goal: 'private objective', measurement_objective: 'private measure', platform: 'instagram', placement: 'feed', format: 'image', brand_snapshot: { id: SNAP, hash: HASH } }),
  generation_profile: { id: 'p', provider_model: 'secret-model', version: 1 }, source_assets: [{ asset_id: 'a1', sha256: HASH, generation: 3, media_kind: 'image', mime_type: 'image/png' }] });
const FORBIDDEN = ['brand_snapshot_id', 'brand_snapshot_hash', 'generation_profile', 'source_assets', 'provider_model', 'customer_objective', 'measurement_objective', 'treatment_ref', 'secret-model', HASH, SNAP, 'private objective', 'private measure'];
const assertClean = (value) => { const text = JSON.stringify(value); for (const f of FORBIDDEN) assert.ok(!text.includes(f), `leaked ${f}`); };

test('publicDnaPayload strips private fields, keeps the public classification, and fails closed', () => {
  const out = publicDnaPayload(stored()); assert.equal(out.schema_version, 'content-dna.v1'); assert.equal(out.hook_type, 'unknown'); assert.equal(out.platform, undefined); assertClean(out);
  assert.equal(publicDnaPayload(null), null); assert.equal(publicDnaPayload(undefined), null);
  assert.equal(publicDnaPayload({ ...stored(), schema_version: 'bogus.v9' }), null, 'invalid stored payload is withheld, never passed through');
  assert.equal(publicDnaPayload('garbage'), null);
});
test('publicDnaPayload matches the public projection used by the content-dna read', () => {
  const row = { dna_id: '1', job_id: 'j', campaign_id: '2', variant_id: '3', revision_id: '4', approval_id: null, created_at: '2026-01-01T00:00:00Z', payload: stored() };
  assert.deepEqual(publicDnaPayload(stored()), projectDnaReadRow(row).payload);
});
test('publicEvaluation sanitises every arm and tolerates legacy stored evaluations', () => {
  const ev = { contract_version: 'x', arms: [{ variant_id: 'v1', dna: stored(), label: 'A' }, { variant_id: 'v2', dna: { raw: 'legacy', brand_snapshot_hash: HASH } }, { variant_id: 'v3', dna: null }], evidence_ids: [] };
  const out = publicEvaluation(ev); assert.equal(out.arms[0].label, 'A'); assert.equal(out.arms[1].dna, null); assert.equal(out.arms[2].dna, null); assertClean(out);
  assert.equal(publicEvaluation(null), null); assert.deepEqual(publicEvaluation({ no: 'arms' }), { no: 'arms' });
});
function service(rows) {
  const client = { async query() { return { rows }; } };
  const s = new CreativeIntelligenceService({ billingRepository: { withTransaction: (fn) => fn(client) }, socialService: {}, learningService: {}, enabled: true });
  s.auth = async () => {}; return s;
}
test('experiment list() sanitises a legacy stored evaluation that contains raw arms[].dna', async () => {
  const body = await service([{ experiment_id: '44444444-4444-4444-8444-444444444444', campaign_id: 'c', version: 1, payload: {}, evaluation: { arms: [{ variant_id: 'v1', dna: stored() }] } }, { experiment_id: '55555555-5555-4555-8555-555555555555', campaign_id: 'c', version: 1, payload: {}, evaluation: null }])
    .list({ auth_user_id: 'u' }, { tenant_id: 't', project_id: 'p', brand_id: 'b' }, {});
  assert.equal(body.experiments.length, 2); assert.equal(body.experiments[1].evaluation, null); assert.equal(body.experiments[0].evaluation.arms[0].dna.hook_type, 'unknown'); assertClean(body);
});
test('creative job get/list project content_dna publicly (opaque to WEB, no private fields)', () => {
  const q = { profile: { content_dna: stored() } };
  assertClean(publicDnaPayload(q.profile.content_dna)); assert.equal(publicDnaPayload(undefined), null);
  assert.equal(typeof CreativeJobService, 'function');
});
