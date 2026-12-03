'use strict';
// FD-05 / FD-06: server-side approved release paths with verified provenance; no customer-controlled provenance anywhere. Synthetic fakes only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { APPROVED_RELEASE_PATHS, ReleasePathError, createInternalReleaseStamper, isServerStamped, assertNoCustomerProvenance, stripCustomerProvenance, findForbiddenProvenance } = require('../src/reference-lifecycle/releasePaths');
const { verifyGeneratedProvenance, decideNoIntakeProviderRelease } = require('../src/reference-lifecycle/provenance');
const { InMemoryMediaAssetRepository, objectKey } = require('../src/media');
const { PostgresMediaAssetRepository } = require('../src/media/repository');
const { CustomerMediaIntakeService } = require('../src/media-intake/service');
const { APPROVED_INTERNAL_PATHS } = require('../src/reference-studio/referenceGuard');
const { harness, actor, scope, png } = require('./helpers/acc01-intake-fake');

const NOW = new Date('2026-12-03T12:00:00.000Z'), GEN = 'image.generate.reference';
const ID = '33333333-3333-4333-8333-333333333333';
const key = (id, t = 'tenant_a') => objectKey({ tenantId: t, projectId: 'project_a', mediaKind: 'image', assetId: id, extension: 'png' });
const ref = (p = {}) => ({ asset_id: ID, tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', source_kind: 'reference', media_kind: 'image', storage_bucket: 'media-bucket', storage_key: key(ID), mime_type: 'image/png', allowed_uses: ['campaign.preview', GEN], status: 'active', created_at: NOW.toISOString(), ...p });
const gen = (p = {}) => { const { brand_id, ...a } = ref({ source_kind: 'generated', generation_job_id: 'job_1', generation_id: 'gen_1', ...p }); return a; };
const okStamper = () => createInternalReleaseStamper({ verifiers: { platform_reference_ingest: async () => true } });
const find = (repo, right = GEN, tenant = 'tenant_a') => repo.findAuthorizedReference({ assetId: ID, tenantId: tenant, projectId: 'project_a', brandId: 'brand_a', requiredRight: right, now: NOW });

test('the code allow-list and the schema/guard allow-list are the same single registry', () => {
  assert.deepEqual(Object.keys(APPROVED_RELEASE_PATHS), ['platform_reference_ingest']); assert.deepEqual([...APPROVED_INTERNAL_PATHS], ['platform_reference_ingest']);
  assert.ok(Object.isFrozen(APPROVED_RELEASE_PATHS)); assert.equal(APPROVED_RELEASE_PATHS.platform_reference_ingest.approved_by, 'FD-05');
});
test('only a stamper with a passing verifier yields an asset the repositories accept with internal_release_path', async () => {
  const stamped = await okStamper().stamp({ asset: ref(), path: 'platform_reference_ingest', evidence: { ingest_job: 'j1' } });
  assert.equal(stamped.internal_release_path, 'platform_reference_ingest'); assert.ok(isServerStamped(stamped));
  const mem = new InMemoryMediaAssetRepository(); await mem.create(stamped); assert.ok(await find(mem));
  // a plain object, a JSON round trip and a spread copy are NOT stamped
  for (const forged of [ref({ internal_release_path: 'platform_reference_ingest' }), JSON.parse(JSON.stringify(stamped)), { ...stamped }]) {
    await assert.rejects(new InMemoryMediaAssetRepository().create(forged), { code: 'RELEASE_PATH_DENIED' });
    let queried = false; await assert.rejects(new PostgresMediaAssetRepository({ pool: { query: async () => { queried = true; return { rows: [] }; } } }).create(forged), { code: 'RELEASE_PATH_DENIED' }); assert.equal(queried, false);
  }
});
test('stamper fails closed: unknown path, no verifier for the path, verifier false/throws/truthy-non-true, generated or non-reference asset', async () => {
  const s = okStamper();
  await assert.rejects(s.stamp({ asset: ref(), path: 'customer_says_so' }), { code: 'RELEASE_PATH_DENIED' });
  await assert.rejects(s.stamp({ asset: ref(), path: 'constructor' }), { code: 'RELEASE_PATH_DENIED' });
  await assert.rejects(s.stamp({ asset: ref(), path: '__proto__' }), { code: 'RELEASE_PATH_DENIED' });
  await assert.rejects(createInternalReleaseStamper({ verifiers: {} }).stamp({ asset: ref(), path: 'platform_reference_ingest' }), { code: 'PROVENANCE_UNVERIFIABLE' });
  for (const v of [async () => false, async () => { throw new Error('x'); }, async () => 1, async () => 'true', async () => undefined, () => { throw new Error('sync'); }]) {
    await assert.rejects(createInternalReleaseStamper({ verifiers: { platform_reference_ingest: v } }).stamp({ asset: ref(), path: 'platform_reference_ingest' }), { code: 'PROVENANCE_UNVERIFIABLE' });
  }
  await assert.rejects(s.stamp({ asset: gen(), path: 'platform_reference_ingest' }), { code: 'RELEASE_PATH_DENIED' });
  await assert.rejects(s.stamp({}), { code: 'RELEASE_PATH_DENIED' }); await assert.rejects(s.stamp(), { code: 'RELEASE_PATH_DENIED' });
  assert.throws(() => createInternalReleaseStamper({ verifiers: { evil: async () => true } }), TypeError); assert.throws(() => createInternalReleaseStamper(), TypeError);
});
test('the stamper does not mutate its input and a stamped record is a different object', async () => {
  const a = ref(); const out = await okStamper().stamp({ asset: a, path: 'platform_reference_ingest' }); assert.equal(a.internal_release_path, undefined); assert.notEqual(out, a); assert.equal(isServerStamped(a), false);
});
test('customer-controlled provenance is rejected in request bodies, metadata and nested structures; stripped from object metadata', () => {
  for (const bad of [{ internal_release_path: 'platform_reference_ingest' }, { source_kind: 'generated' }, { source_kind: 'GENERATED' }, { metadata: { internal_release: true } }, { a: { b: [{ provenance: 'x' }] } }, { Internal_Release_Path: 'x' }, { generation_job_id: 'job' }, { x: { release_path: 'p' } }]) {
    assert.ok(findForbiddenProvenance(bad), JSON.stringify(bad)); assert.throws(() => assertNoCustomerProvenance(bad), { code: 'CUSTOMER_PROVENANCE_REJECTED' });
  }
  for (const ok of [{ source_kind: 'upload' }, { filename: 'a.png' }, null, 'x', 5, {}]) assert.doesNotThrow(() => assertNoCustomerProvenance(ok));
  const s = stripCustomerProvenance({ 'x-goog-meta': { internal_release_path: 'platform_reference_ingest', source_kind: 'generated', keep: 1 }, source_kind: 'upload', list: [{ provenance: 1, k: 2 }] });
  assert.deepEqual(s, { 'x-goog-meta': { keep: 1 }, source_kind: 'upload', list: [{ k: 2 }] });
});
test('intake initiate rejects customer provenance / internal-release flags before any database work', async () => {
  const base = { ...scope, filename: 'a.png', content_type: 'image/png', bytes: png.length, rights_confirmed: true, idempotency_key: 'idem.1' };
  for (const extra of [{ internal_release_path: 'platform_reference_ingest' }, { source_kind: 'generated' }, { metadata: { internal_release: true } }, { generation_job_id: 'job_1' }, { provenance: 'platform' }]) {
    const h = harness(); let txs = 0; const svc = new CustomerMediaIntakeService({ billingRepository: { withTransaction: (fn) => { txs += 1; return fn(h.client); } }, storage: h.storage, enabled: true, now: () => NOW, inspector: { inspect: async () => ({}) }, rightsPolicy: { version: 'v1', statement: 's' } });
    await assert.rejects(svc.initiate(actor, { ...base, ...extra }), { code: 'VALIDATION_ERROR', status: 400 }); assert.equal(txs, 0); assert.equal(h.log.inserts.length, 0);
  }
  // the declared intake source_kind is a different, harmless vocabulary and cannot be 'generated'
  const h = harness(); const svc = new CustomerMediaIntakeService({ billingRepository: h.billing, storage: h.storage, enabled: true, now: () => NOW, inspector: { inspect: async () => ({}) }, rightsPolicy: { version: 'v1', statement: 's' } });
  await assert.rejects(svc.initiate(actor, { ...base, source_kind: 'generated', rights_basis: 'owned', people_present: false }), { code: 'VALIDATION_ERROR' });
  assert.ok((await svc.initiate(actor, { ...base, source_kind: 'upload', rights_basis: 'owned', people_present: false })).asset_id);
  // the media_assets row written at completion hard-codes source_kind 'reference' and never an internal_release_path column
  const src = require('node:fs').readFileSync(require.resolve('../src/media-intake/service.js'), 'utf8'); assert.doesNotMatch(src, /internal_release_path\s*[,)]/); assert.match(src, /values\(\$1,\$2,\$3,\$4,'reference'/);
});
test('FD-06 generated assets: verified against a generation-job record via an injected verifier; fail closed when absent, false, throwing or cross-tenant', async () => {
  const seen = []; const v = async (q) => { seen.push(q); return q.generation_job_id === 'job_1' && q.tenant_id === 'tenant_a'; };
  assert.deepEqual(await verifyGeneratedProvenance({ asset: gen(), verifier: v }), { verified: true, reason: null }); assert.deepEqual(Object.keys(seen[0]).sort(), ['asset_id', 'generation_id', 'generation_job_id', 'project_id', 'tenant_id']);
  assert.equal((await verifyGeneratedProvenance({ asset: gen(), verifier: null })).reason, 'PROVENANCE_VERIFIER_ABSENT');
  assert.equal((await verifyGeneratedProvenance({ asset: gen({ generation_job_id: 'job_2' }), verifier: v })).verified, false);
  for (const bad of [async () => false, async () => { throw new Error('x'); }, async () => 'yes', async () => ({})]) assert.equal((await verifyGeneratedProvenance({ asset: gen(), verifier: bad })).verified, false);
  assert.equal((await verifyGeneratedProvenance({ asset: ref(), verifier: v })).verified, false); assert.equal((await verifyGeneratedProvenance({ asset: gen({ generation_id: undefined }), verifier: v })).verified, false);
  assert.equal((await decideNoIntakeProviderRelease({ asset: gen(), requiredRight: GEN, tenantId: 'tenant_a', generationVerifier: v })).allowed, true);
  assert.equal((await decideNoIntakeProviderRelease({ asset: gen(), requiredRight: GEN, tenantId: 'tenant_a' })).allowed, false);
  assert.equal((await decideNoIntakeProviderRelease({ asset: gen(), requiredRight: GEN, tenantId: 'tenant_b', generationVerifier: async () => true })).reason, 'CROSS_TENANT');
  assert.equal((await decideNoIntakeProviderRelease({ asset: ref(), requiredRight: GEN, tenantId: 'tenant_a' })).reason, 'NO_INTAKE_ROW');
  assert.equal((await decideNoIntakeProviderRelease({ asset: ref({ internal_release_path: 'rogue' }), requiredRight: GEN, tenantId: 'tenant_a' })).allowed, false);
  assert.equal((await decideNoIntakeProviderRelease({ asset: ref(), requiredRight: 'campaign.preview', tenantId: 'tenant_a' })).allowed, true, 'not provider egress');
});
test('repositories: with a verifier or requireProvenance, a generated asset is released only when verified; default behaviour is preserved', async () => {
  const mk = async (opts) => { const r = new InMemoryMediaAssetRepository(opts); await r.create(gen()); return r; };
  assert.ok(await find(await mk({})), 'default: unchanged (mounted behaviour preserved)');
  assert.ok(await find(await mk({ generationVerifier: async () => true })));
  assert.equal(await find(await mk({ generationVerifier: async () => false })), null);
  assert.equal(await find(await mk({ generationVerifier: async () => { throw new Error('x'); } })), null);
  assert.equal(await find(await mk({ requireProvenance: true })), null, 'strict mode with no verifier fails closed');
  assert.ok(await find(await mk({ requireProvenance: true, generationVerifier: async () => true })));
  assert.ok(await find(await mk({ requireProvenance: true }), 'campaign.preview'), 'preview is not provider egress');
  assert.equal(await find(await mk({ generationVerifier: async () => true }), GEN, 'tenant_b'), null, 'cross-tenant release denied');
  const row = { ...gen(), created_at: new Date(NOW) };
  const pg = (opts) => new PostgresMediaAssetRepository({ pool: { query: async () => ({ rows: [row], rowCount: 1 }) }, ...opts });
  assert.ok(await find(pg({}))); assert.equal(await find(pg({ requireProvenance: true })), null); assert.ok(await find(pg({ generationVerifier: async () => true }))); assert.equal(await find(pg({ generationVerifier: async () => false })), null);
});
test('a flagged reference asset with a stored intake row that is reference_only is still denied (the flag never overrides rights)', async () => {
  const r = new InMemoryMediaAssetRepository(); await r.create(await okStamper().stamp({ asset: ref(), path: 'platform_reference_ingest' }));
  assert.ok(await find(r)); r.setIntake(ID, { ...scope, state: 'ready', use_scope: 'reference_only' }); assert.equal(await find(r), null);
});
