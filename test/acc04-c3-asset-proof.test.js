// BG-ACC-04 C3: no customer debit against an invalid video artifact. Real createVideoAssetProof over an in-memory media repository and a fake object store. No provider is called.
//  A: shared durable dispatch ledger, fail-closed billed resume, negative restart under partial configuration.
//  B: reconciler evidence authority, claim protocol, conflicting resolutions, crash between settlement and marker transition.
//  C: tenant-scoped pending scans, legacy stored Content DNA, image/text applicability.
const test = require('node:test'); const assert = require('node:assert/strict');
const { BillingService, InMemoryBillingRepository } = require('../src/billing');
const { GenerationBillingOrchestrator, GenerationReconciliationRequiredError, InMemoryDispatchLedger, GenerationReconciler, guardedDispatch, sameDurableLedger } = require('../src/generation-billing');
const { createEvidenceVerifier, createVeoEvidenceAdapter, reconcileTenantBatch, composeReconciliation, PROVIDER_CAPABILITIES } = require('../src/generation-billing/evidence');
const { VideoProviderTimeoutError } = require('../src/video-generation/errors');
const { VideoGenerationService } = require('../src/video-generation/service');
const { createVideoGenerationRouter } = require('../src/video-generation/router');
const NOW = '2026-08-23T08:00:00.000Z'; const JOB_ID = '11111111-2222-4333-8444-555555555555'; const AUTH = '11111111-1111-4111-8111-111111111111';
const job = (o = {}) => ({ job_id: JOB_ID, tenant_id: 'tenant_a', project_id: 'project_a', execution_class: 'video.normal', actor_correlation: { kind: 'customer', auth_user_id: AUTH }, request_correlation_id: 'request_correlation_001', idempotency_key: 'customer_request_001', created_at: NOW, allowed_scopes: ['generation:execute'], ...o });
async function fixture() {
  const repository = new InMemoryBillingRepository({
    policies: [{ policy_id: 'p1', plan_code: 'test_plan', policy_version: 1, status: 'active', included_monthly_credits: 100, bolt_on_eligible: true, effective_from: '2026-01-01T00:00:00.000Z', execution_costs: { 'video.normal': 3, 'text.standard': 1 } }],
    entitlements: [{ entitlement_id: 'ent_a', tenant_id: 'tenant_a', policy_id: 'p1', plan_code: 'test_plan', status: 'active', starts_at: '2026-01-01T00:00:00.000Z', reference_period_start: '2026-08-01T00:00:00.000Z', reference_period_end: '2026-09-01T00:00:00.000Z', included_monthly_credit_grant: 100 }],
    accounts: [{ account_id: 'acc_a', tenant_id: 'tenant_a', status: 'active', created_at: '2026-01-01T00:00:00.000Z' }], projects: [{ project_id: 'project_a', tenant_id: 'tenant_a' }], now: () => new Date(NOW) });
  const billingService = new BillingService({ repository, now: () => new Date(NOW) });
  await billingService.adjustCredits({ tenantId: 'tenant_a', amount: 50, direction: 'credit', transactionCorrelationId: 'fund', idempotencyKey: 'fund' });
  const clock = { t: Date.parse(NOW) }; const ledger = new InMemoryDispatchLedger({ now: () => new Date(clock.t) });
  return { repository, billingService, clock, ledger, worker: (l = ledger) => new GenerationBillingOrchestrator({ billingService, dispatchLedger: l, logger: { error() {} } }), types: () => repository.listLedger('tenant_a').map((e) => e.entry_type).filter((t) => t !== 'admin_adjustment').sort() };
}
function videoService(provider, guard) {
  const records = new Map();
  const repository = { async create(r) { records.set(r.generation_id, { ...r, status: 'queued' }); return records.get(r.generation_id); }, async getByGenerationId(id) { return records.get(id) || null; }, async update(id, patch) { Object.assign(records.get(id), patch); return records.get(id); } };
  const service = new VideoGenerationService({ repository, provider, assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: guard });
  service.resolveContext = async () => ({}); service.resolveProviderInputs = async () => ({ inputImage: null, referenceAssets: [] }); return { service, records };
}
const videoRequest = { generation_id: 'gen-v1', execution_id: 'exec-1', transaction_correlation_id: 'corr-1', user_id: AUTH, project_id: 'project_a', topic: 'synthetic product', video_purpose: 'product teaser', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8 };
const expectCode = (code) => (e) => e && e.code === code;

const request = require('supertest'); const express = require('express'); const { proofFixture } = require('./helpers/video-asset-proof');
const OP = 'op-asset-001';
const begin = (h, w) => w.beginExecution({ job: job(), expectedExecutionClass: 'video.normal', operation: () => h.service.submit(videoRequest, { job: job() }), resumeIfNotDispatched: h.service.dispatchGuard.ledger, recover: () => h.service.recoverAccepted(videoRequest.generation_id, job()) });
const mkRec = (o = {}) => ({ tenant_id: 'tenant_a', project_id: 'project_a', generation_job_id: JOB_ID, generation_id: 'gen-v1', status: 'completed', provider_job_id: OP, ...o });
const bind = { tenantId: 'tenant_a', jobId: JOB_ID, projectId: 'project_a', providerOperationId: OP };
const reason = (p) => (e) => e.code === 'VIDEO_ASSET_UNAVAILABLE' && e.reason === p;

test('proof positive control, then each missing / deleted / stale / mismatched / inaccessible artifact is refused with a specific reason', async () => {
  const px = proofFixture(); const rec = mkRec(); rec.asset = await px.seed(rec); const ok = await px.verify(rec, bind); assert.equal(ok.size, 4096);
  const expectRefused = async (r, why, b = bind) => assert.rejects(px.verify(r, b), reason(why), why);
  await expectRefused({ ...rec, asset: undefined }, 'ASSET_POINTER_MISSING'); await expectRefused({ ...rec, asset: { ...rec.asset, asset_id: '' } }, 'ASSET_POINTER_MISSING'); await expectRefused({ ...rec, status: 'processing' }, 'RECORD_NOT_COMPLETED');
  // the independent #319 reproducer: completed row whose pointer is a stale/deleted object while the provider reports the same operation finished elsewhere
  await expectRefused({ ...rec, asset: { ...rec.asset, location: 'gs://b/deleted.mp4' } }, 'ASSET_LOCATION_MISMATCH');
  await expectRefused({ ...rec, asset: { asset_id: '99999999-9999-4999-8999-999999999999', location: 'gs://b/deleted.mp4', mime_type: 'video/mp4' } }, 'ASSET_ROW_MISSING_OR_INACTIVE');
  await expectRefused({ ...rec, asset: { ...rec.asset, mime_type: 'image/png' } }, 'ASSET_MIME_MISMATCH');
  await expectRefused({ ...rec, provider_job_id: 'another-operation' }, 'OPERATION_MISMATCH'); await expectRefused(rec, 'OPERATION_MISMATCH', { ...bind, providerOperationId: 'another-operation' });
  await expectRefused({ ...rec, tenant_id: 'tenant_b' }, 'RECORD_BINDING_MISMATCH'); await expectRefused({ ...rec, generation_job_id: '99999999-2222-4333-8444-555555555555' }, 'RECORD_BINDING_MISMATCH'); await expectRefused({ ...rec, project_id: 'project_b' }, 'RECORD_PROJECT_MISMATCH');
  await expectRefused(rec, 'RECORD_BINDING_MISMATCH', { ...bind, tenantId: 'tenant_b' }); await expectRefused(rec, 'RECORD_PROJECT_MISMATCH', { ...bind, projectId: 'project_b' });
  // deleted / revoked database row
  const d = proofFixture(); const dr = mkRec(); dr.asset = await d.seed(dr, { row: { status: 'deleted' } }); await assert.rejects(d.verify(dr, bind), reason('ASSET_ROW_MISSING_OR_INACTIVE'));
  // an asset persisted for ANOTHER generation / job / tenant / project / kind is never accepted for this one
  for (const [over, why] of [[{ generation_id: 'gen-other' }, 'ASSET_LINEAGE_MISMATCH'], [{ generation_job_id: '99999999-2222-4333-8444-555555555555' }, 'ASSET_LINEAGE_MISMATCH'], [{ media_kind: 'image', mime_type: 'image/png' }, 'ASSET_KIND_MISMATCH'], [{ source_kind: 'reference', brand_id: 'brand_a', generation_job_id: undefined, generation_id: undefined }, 'ASSET_KIND_MISMATCH']]) {
    const m = proofFixture(); const r = mkRec(); try { r.asset = await m.seed(r, { row: over }); } catch (_e) { continue; } await assert.rejects(m.verify(r, bind), reason(why), JSON.stringify(over)); }
  const other = proofFixture(); const o = mkRec({ tenant_id: 'tenant_b' }); o.asset = await other.seed(o); await assert.rejects(other.verify({ ...mkRec(), asset: o.asset }, bind), reason('ASSET_ROW_MISSING_OR_INACTIVE'));
  // storage: object deleted, empty, wrong size or type, denied, unreachable
  for (const [over, why] of [[{ noObject: true }, 'OBJECT_UNREADABLE'], [{ object: { size: 0 } }, 'OBJECT_EMPTY_OR_MISSING'], [{ object: { size: 7 } }, 'OBJECT_SIZE_MISMATCH'], [{ object: { mimeType: 'text/html' } }, 'OBJECT_MIME_MISMATCH'], [{ object: { denied: true } }, 'OBJECT_UNREADABLE']]) {
    const s = proofFixture(); const r = mkRec(); r.asset = await s.seed(r, over); await assert.rejects(s.verify(r, bind), reason(why), JSON.stringify(over)); }
  const gone = proofFixture(); const gr = mkRec(); gr.asset = await gone.seed(gr); await gone.verify(gr, bind); gone.objects.clear(); await assert.rejects(gone.verify(gr, bind), reason('OBJECT_UNREADABLE'), 'an object deleted after persistence is caught on the next boundary');
  assert.throws(() => require('../src/video-generation/assetProof').createVideoAssetProof({}), /REQUIRED/);
});

// ---- customer settlement boundary (router): GET and poll never debit on a bare pointer
async function routerHarness(seedOver) {
  const f = await fixture(); const provider = { submits: 0, async submit() { provider.submits++; return { provider: 'synthetic', provider_job_id: OP, provider_model: 'm' }; }, async poll(r) { return { status: 'completed', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'm', asset_source: { location: 'gs://p/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } }; } };
  const h = videoService(provider, { ledger: f.ledger }); const px = proofFixture(); h.service.assetProof = px.verify;
  h.service.persistCompletedAsset = async (rec) => px.seedNow({ tenant_id: rec.tenant_id, project_id: rec.project_id, generation_job_id: rec.generation_job_id, generation_id: rec.generation_id, provider_job_id: rec.provider_job_id }, seedOver || {});
  await begin(h, f.worker()); await h.service.poll('gen-v1'); assert.equal(h.records.get('gen-v1').status, 'completed'); const app = express(); app.use((_q, res, next) => { res.locals.generationJob = job(); next(); }); app.use('/v', createVideoGenerationRouter({ service: h.service, generationBillingOrchestrator: f.worker(), logger: { info() {}, warn() {}, error() {} } }));
  return { f, h, px, provider, app };
}
test('customer poll and GET refuse to debit when the persisted artifact is missing in storage, then settle exactly once when it is real', async () => {
  const { f, h, px, app, provider } = await routerHarness({ noObject: true });
  const poll = await request(app).post('/v/gen-v1/poll'); assert.equal(poll.status, 503); assert.equal(poll.body.error.code, 'VIDEO_ASSET_UNAVAILABLE'); assert.deepEqual(f.types(), ['reservation'], 'no debit, and no release either: the reservation is held');
  assert.equal(h.records.get('gen-v1').status, 'completed'); const get = await request(app).get('/v/gen-v1'); assert.equal(get.status, 503); assert.deepEqual(f.types(), ['reservation']);
  const key = [...px.objects.keys()][0]; assert.equal(key, undefined, 'the object never existed'); const row = [...px.mediaAssets.assets.values()][0]; px.objects.set(row.storage_key, { size: 4096, mimeType: 'video/mp4' });
  for (let i = 0; i < 3; i++) assert.equal((await request(app).get('/v/gen-v1')).status, 200); assert.deepEqual(f.types(), ['debit', 'reservation'], 'repair is a read; replay never debits twice'); assert.equal(provider.submits, 1);
});
test('customer settlement refuses a stale pointer, an object deleted after completion, another tenant\'s asset and an unconfigured proof; nothing is debited or released', async () => {
  const { f, h, px, app } = await routerHarness();
  h.records.get('gen-v1').asset = { ...h.records.get('gen-v1').asset, location: 'gs://b/deleted.mp4' }; assert.equal((await request(app).get('/v/gen-v1')).status, 503); assert.deepEqual(f.types(), ['reservation']);
  const t = await routerHarness(); [...t.px.mediaAssets.assets.values()][0].tenant_id = 'tenant_b'; assert.equal((await request(t.app).post('/v/gen-v1/poll')).status, 503); assert.deepEqual(t.f.types(), ['reservation'], 'asset owned by another tenant');
  const d = await routerHarness(); d.px.objects.clear(); assert.equal((await request(d.app).get('/v/gen-v1')).body.error.code, 'VIDEO_ASSET_UNAVAILABLE'); assert.deepEqual(d.f.types(), ['reservation'], 'object deleted after completion');
  const u = await routerHarness(); u.h.service.assetProof = null; assert.equal((await request(u.app).get('/v/gen-v1')).status, 503); assert.deepEqual(u.f.types(), ['reservation'], 'no proof dependency => fail closed');
  await assert.rejects(u.h.service.verifyCompletedAsset({}, bind), reason('PROOF_NOT_CONFIGURED'));
});

// ---- reconciler boundary: the independent #319 reproducer, with the same proof
test('reconciler: a completed row pointing at a deleted/stale object is held (no debit, marker stays accepted); the real asset resolves once', async () => {
  const f = await fixture(); const provider = { async poll(r) { return { status: 'completed', provider: 'google-vertex-ai', provider_job_id: r.provider_job_id, provider_model: 'm', asset_source: { location: 'gs://p/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } }; } }; const px = proofFixture();
  const OPN = 'projects/p/locations/us-central1/publishers/google/models/m/operations/op-1'; await f.worker().beginExecution({ job: job(), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: f.ledger, operation: async () => { await guardedDispatch({ guard: { ledger: f.ledger }, job: job(), generationId: 'gen-v1', call: async () => ({ provider_job_id: OPN }) }); throw new GenerationReconciliationRequiredError({ jobId: JOB_ID, generationId: 'gen-v1' }); } }).catch(() => {});
  f.clock.t += 61000; const rec = mkRec({ provider_job_id: OPN, asset: { asset_id: '99999999-9999-4999-8999-999999999999', location: 'gs://b/deleted.mp4', mime_type: 'video/mp4' } });
  const mk = (verifyAsset) => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, now: () => new Date(f.clock.t), evidenceVerifier: createEvidenceVerifier({ adapters: { 'google-vertex-ai-veo': createVeoEvidenceAdapter({ provider, loadRecord: async () => rec, verifyAsset, now: () => new Date(f.clock.t) }) }, resolveProviderKey: async () => 'google-vertex-ai-veo', now: () => new Date(f.clock.t) }) });
  for (const v of [px.verify, null]) { await assert.rejects(mk(v).resolveAccepted({ job: job() }), (e) => e.code === 'RECONCILE_OUTPUT_NOT_PERSISTED'); assert.deepEqual(f.types(), ['reservation']); assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'accepted'); }
  rec.asset = px.seedNow(rec); px.objects.clear(); await assert.rejects(mk(px.verify).resolveAccepted({ job: job() }), (e) => e.code === 'RECONCILE_OUTPUT_NOT_PERSISTED'); assert.deepEqual(f.types(), ['reservation'], 'row exists but the object is gone');
  rec.asset = px.seedNow(rec, { assetId: undefined }); assert.equal((await mk(px.verify).resolveAccepted({ job: job() })).state, 'resolved_generated'); assert.deepEqual(f.types(), ['debit', 'reservation']);
  assert.equal((await mk(px.verify).resolveAccepted({ job: job() }).catch((e) => e.code)) !== undefined, true); assert.deepEqual(f.types(), ['debit', 'reservation'], 'idempotent');
});

// ---- BG-ACC05: byte access at the pinned generation, and the proof-to-debit fence
test('metadata alone is not access: a store that stats fine but denies the generation-pinned read, or lacks a read path, is refused', async () => {
  for (const [over, why] of [[{ object: { bytesDenied: true } }, 'OBJECT_BYTES_UNREADABLE']]) { const px = proofFixture(); const r = mkRec(); r.asset = await px.seed(r, over); await assert.rejects(px.verify(r, bind), reason(why)); }
  const noRead = proofFixture(); const r2 = mkRec(); r2.asset = await noRead.seed(r2); delete noRead.storage.openPreview; await assert.rejects(noRead.verify(r2, bind), reason('BYTE_ACCESS_UNAVAILABLE'));
  const ok = proofFixture(); const r3 = mkRec(); r3.asset = await ok.seed(r3); assert.equal((await ok.verify(r3, bind)).storage_generation, '1'); assert.ok(ok.storage.reads >= 1);
});
test('fence: an object substituted (new generation) or removed between proof and debit never reaches the debit', async () => {
  for (const mutate of [(px, key) => px.objects.set(key, { size: 4096, mimeType: 'video/mp4', generation: 2 }), (px, key) => px.objects.delete(key)]) {
    const { f, h, px, app } = await routerHarness(); const row = [...px.mediaAssets.assets.values()][0]; let armed = true; const read = px.storage.openPreview.bind(px.storage);
    px.storage.openPreview = async (a) => { const res = await read(a); if (armed) { armed = false; mutate(px, row.storage_key); } return res; }; // mutation lands after the first proof, before the fenced re-proof
    const res = await request(app).get('/v/gen-v1'); assert.equal(res.status, 503); assert.equal(res.body.error.code, 'VIDEO_ASSET_UNAVAILABLE'); assert.deepEqual(f.types(), ['reservation'], 'no debit'); assert.equal(h.records.get('gen-v1').status, 'completed');
  }
  // the same boundary without a fence-capable repository fails closed
  const n = await routerHarness(); Object.defineProperty(n.px.mediaAssets, 'withSharedAssetLock', { value: undefined }); assert.equal((await request(n.app).get('/v/gen-v1')).status, 503); assert.deepEqual(n.f.types(), ['reservation']);
});
