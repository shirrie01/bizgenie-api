'use strict';
// BG-ACCELERATION-01 lane C-2 (security review finding M-C1, m-C2): reference_only / expired / consent-less intakes must not advertise or be
// served by any *.generate.reference path. Synthetic fakes only; no database or network. The real-SQL twin runs in the gated postgres test.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { CustomerMediaIntakeService } = require('../src/media-intake/service');
const { InMemoryMediaAssetRepository, RightsAwareMediaReferenceLoader, objectKey } = require('../src/media');
const { PostgresMediaAssetRepository } = require('../src/media/repository');
const { providerReleaseSql, decideRelease } = require('../src/reference-studio/referenceGuard');
const { PostgresGenerationQuoteService } = require('../src/generation-quotes/service');
const { harness, readyRow, actor, scope, png } = require('./helpers/acc01-intake-fake');

const NOW = new Date('2026-12-02T12:00:00Z');
const ID = readyRow().asset_id;
const POLICY_USES = ['campaign.preview', 'image.generate.reference', 'video.generate.reference'];
const sha = createHash('sha256').update(png).digest('hex');
const svc = (h, now = NOW) => new CustomerMediaIntakeService({
  billingRepository: h.billing, storage: h.storage, enabled: true, now: () => now,
  inspector: { inspect: async () => ({ sha256: sha, content_type: 'image/png', clean: true, engine: 'clamav', policy_version: 'p1', width: 1, height: 1 }) },
  rightsPolicy: { version: 'v1', statement: 'Synthetic statement.', allowed_uses: POLICY_USES },
});
const quarantined = (patch = {}) => readyRow({ state: 'quarantined', ...patch });
async function completeWith(patch, now = NOW) {
  const h = harness({ row: quarantined(patch) });
  const out = await svc(h, now).complete(actor, ID, scope);
  return { h, out, uses: h.log.assets[0]?.[12] };
}

test('M-C1 insert: the generate.reference rights are withheld for reference_only, expired and consent-less intakes', async () => {
  const withheld = [{ use_scope: 'reference_only' }, { rights_basis: 'reference_only' }, { rights_basis: 'reference_only', use_scope: 'reference_only', people_present: false },
    { rights_basis: 'owned', people_present: true, consent_ref: null }, { rights_basis: 'owned', expires_at: new Date(NOW.getTime() - 1) }, { rights_basis: 'owned', expires_at: new Date(NOW.getTime()) },
    { rights_basis: 'owned' } /* people undeclared */, { use_scope: 'mystery' }];
  for (const patch of withheld) { const { uses, out } = await completeWith(patch); assert.equal(out.state, 'ready'); assert.deepEqual(uses, ['campaign.preview'], JSON.stringify(patch)); }
});
test('M-C1 insert: legitimate and legacy intakes keep every right (identical to before)', async () => {
  for (const patch of [{}, { rights_basis: 'owned', people_present: false }, { rights_basis: 'licensed', licence_ref: 'L1', people_present: true, consent_ref: 'C1', expires_at: new Date(NOW.getTime() + 1) }]) {
    const { uses } = await completeWith(patch); assert.deepEqual(uses, POLICY_USES, JSON.stringify(patch));
  }
});

function loaderFor(allowed_uses, intake, now = NOW) {
  const repository = require('./helpers/acc02-stamp').autoStamp(new InMemoryMediaAssetRepository()); const reads = [];
  const storage = { bucket: 'media-bucket', download: async (x) => { reads.push(x); return png; } };
  return { reads, repository, intake, build: async () => {
    await repository.create({ asset_id: ID, tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id, source_kind: 'reference', media_kind: 'image', storage_bucket: 'media-bucket', storage_key: objectKey({ tenantId: scope.tenant_id, projectId: scope.project_id, mediaKind: 'image', assetId: ID, extension: 'png' }), mime_type: 'image/png', allowed_uses, status: 'active', ...(intake ? {} : { internal_release_path: 'platform_reference_ingest' }) /* no intake row: only an approved internal path is releasable (C-4) */, created_at: NOW.toISOString() });
    if (intake) repository.setIntake(ID, intake);
    return new RightsAwareMediaReferenceLoader({ repository, storage, delivery: 'bytes', now: () => now });
  } };
}
const req = { asset_id: ID, tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id, required_right: 'image.generate.reference' };

test('M-C1 loader: defence in depth - even if allowed_uses still advertises the right, the loader denies with the generic 404 code and reads no bytes', async () => {
  for (const patch of [{ use_scope: 'reference_only' }, { rights_basis: 'reference_only' }, { people_present: true }, { rights_basis: 'owned' }, { expires_at: NOW }, { state: 'revoked' }]) {
    const f = loaderFor(POLICY_USES, { ...scope, state: 'ready', ...patch }); const loader = await f.build();
    await assert.rejects(loader.load(req), (e) => e.code === 'MEDIA_ASSET_NOT_AVAILABLE', JSON.stringify(patch)); assert.equal(f.reads.length, 0);
  }
  const missing = loaderFor(POLICY_USES, null); await assert.rejects((await missing.build()).load({ ...req, asset_id: '33333333-3333-4333-8333-333333333333' }), { code: 'MEDIA_ASSET_NOT_AVAILABLE' }); // same code as a nonexistent asset: no existence oracle
  const ok = loaderFor(POLICY_USES, { ...scope, state: 'ready', rights_basis: 'owned', people_present: false }); assert.deepEqual((await (await ok.build()).load(req)).data, png);
  const legacy = loaderFor(POLICY_USES, null); assert.deepEqual((await (await legacy.build()).load(req)).data, png);
});
test('M-C1 loader: expiry boundary - one ms before expiry releases, the exact instant and after do not', async () => {
  const at = async (expiresMs) => { const f = loaderFor(POLICY_USES, { ...scope, state: 'ready', rights_basis: 'owned', people_present: false, expires_at: new Date(NOW.getTime() + expiresMs) }); return (await f.build()).load(req); };
  assert.ok((await at(1)).data); await assert.rejects(at(0), { code: 'MEDIA_ASSET_NOT_AVAILABLE' }); await assert.rejects(at(-1), { code: 'MEDIA_ASSET_NOT_AVAILABLE' });
});

test('end to end: a reference_only asset cannot be completed with a generate right, loaded, or released to the provider (production wiring, fakes)', async () => {
  const { ImageGenerationService, InMemoryImageGenerationRepository, OpenAIImageProvider } = require('../src/image-generation'); const { InMemoryBrandBrainRepository } = require('../src/brand-brain');
  const run = async (loader) => {
    let providerCalls = 0;
    const provider = new OpenAIImageProvider({ dispatchAdmission: async (_o, d) => d(), apiKey: 'fixture-only', outputFormat: 'png', assetStore: { async save() { throw new Error('stop after provider'); } }, referenceAssetLoader: loader, fetchImpl: async () => { providerCalls++; return new Response('{}'); } });
    const service = new ImageGenerationService({ repository: new InMemoryImageGenerationRepository(), provider, brandBrainRepository: new InMemoryBrandBrainRepository(), now: () => NOW });
    const job = Object.freeze({ job_id: 'j1', tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id, execution_class: 'image.normal', actor_correlation: { auth_user_id: actor.auth_user_id } });
    let error = null; try { await service.generate({ execution_id: 'e1', generation_id: 'g1', user_id: actor.auth_user_id, project_id: scope.project_id, brand_id: scope.brand_id, topic: 'Synthetic', image_purpose: 'Test', aspect_ratio: '1:1', reference_assets: [{ asset_id: ID }] }, { job }); } catch (e) { error = e; }
    return { providerCalls, error };
  };
  // negative control: a legitimately owned, declared asset reaches the provider through the same wiring
  const okF = loaderFor((await completeWith({ rights_basis: 'owned', people_present: false })).uses, { ...scope, state: 'ready', rights_basis: 'owned', people_present: false });
  assert.equal((await run(await okF.build())).providerCalls, 1);
  const { uses } = await completeWith({ rights_basis: 'reference_only' }); assert.ok(!uses.includes('image.generate.reference'));
  // (a) as completed (right withheld) and (b) even if the row somehow still advertised the right
  for (const advertised of [uses, POLICY_USES]) {
    const f = loaderFor(advertised, { ...scope, state: 'ready', rights_basis: 'reference_only', use_scope: 'reference_only' });
    await assert.rejects(f.build().then((l) => l.load(req)), { code: 'MEDIA_ASSET_NOT_AVAILABLE' });
    const r = await run(await loaderFor(advertised, { ...scope, state: 'ready', rights_basis: 'reference_only', use_scope: 'reference_only' }).build());
    assert.equal(r.providerCalls, 0); assert.ok(r.error); assert.notEqual(r.error.message, 'stop after provider'); assert.equal(f.reads.length, 0);
  }
});

test('M-C1 Postgres repository and quote rights(): the predicate is in the SQL, bound to the injected clock, and denials return the generic outcome', async () => {
  const seen = []; const pool = { query: async (sql, params) => { seen.push({ sql, params }); return { rows: [], rowCount: 0 }; } };
  const repo = new PostgresMediaAssetRepository({ pool });
  assert.equal(await repo.findAuthorizedReference({ assetId: ID, tenantId: 't', projectId: 'p', brandId: 'b', requiredRight: 'image.generate.reference', now: NOW }), null);
  assert.ok(seen[0].sql.includes(providerReleaseSql('i', '$7'))); assert.equal(seen[0].params[6], NOW);
  const q = new PostgresGenerationQuoteService({ billingRepository: {}, now: () => NOW });
  await assert.rejects(q.rights({ query: async (sql, params) => { seen.push({ sql, params }); return { rows: [], rowCount: 0 }; } }, { tenant_id: 't', project_id: 'p', execution_class: 'image.normal', supplied_assets: [{ asset_id: ID }] }, 'b'), { code: 'RESOURCE_NOT_AVAILABLE', status: 404 });
  const last = seen.at(-1); assert.ok(last.sql.includes(providerReleaseSql('i', '$7'))); assert.equal(last.params[6], NOW);
});

test('the SQL predicate is the allow-list twin of decideRelease (shape): no C5 column is referenced directly so it is valid before the migration', () => {
  const sql = providerReleaseSql('i', '$7'); assert.ok(!/\bi\.(use_scope|rights_basis|expires_at|people_present|consent_ref)\b/.test(sql)); assert.ok(sql.includes('i.asset_id is not null'));
  assert.equal(decideRelease({ asset: { tenant_id: 't', state: 'ready' }, destination: { kind: 'generation_provider', tenant_id: 't' }, now: NOW }).allowed, true);
});
