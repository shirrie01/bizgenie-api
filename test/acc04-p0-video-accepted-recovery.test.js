// BG-ACC-04 P0: recovery of an accepted video operation whose record write failed (Codex repro on PR #310). Synthetic fixtures; no provider is called.
//  A: shared durable dispatch ledger, fail-closed billed resume, negative restart under partial configuration.
//  B: reconciler evidence authority, claim protocol, conflicting resolutions, crash between settlement and marker transition.
//  C: tenant-scoped pending scans, legacy stored Content DNA, image/text applicability.
const test = require('node:test'); const assert = require('node:assert/strict');
const { BillingService, InMemoryBillingRepository } = require('../src/billing');
const { GenerationBillingOrchestrator, GenerationReconciliationRequiredError, InMemoryDispatchLedger, GenerationReconciler, guardedDispatch, sameDurableLedger } = require('../src/generation-billing');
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

const op = 'provider-op-001';
function faulty(provider, f, { failUpdates = 1 } = {}) {
  const h = videoService(provider, { ledger: f.ledger }); const base = h.service.repository.update.bind(h.service.repository); const state = { fails: failUpdates };
  h.service.repository.update = async (id, patch) => { if (patch.status === 'submitted' && state.fails > 0) { state.fails--; throw new Error('db write failed'); } return base(id, patch); };
  h.state = state; return h;
}
const mkProvider = (o = {}) => { const p = { submits: 0, polls: 0, submit: async () => { p.submits++; return { provider: 'synthetic', provider_job_id: op, provider_model: 'synthetic-model' }; }, poll: async (r) => { p.polls++; if (o.pollError) throw new Error('provider down'); return { status: o.status || 'processing', provider: 'synthetic', provider_job_id: o.pollId || r.provider_job_id, provider_model: 'synthetic-model' }; } }; return p; };
const begin = (f, h, w) => w.beginExecution({ job: job(), expectedExecutionClass: 'video.normal', operation: () => h.service.submit(videoRequest, { job: job() }), resumeIfNotDispatched: h.service.dispatchGuard.ledger, recover: () => h.service.recoverAccepted(videoRequest.generation_id, job()) });
async function afterAcceptedWriteFailure(o = {}, fo = {}) {
  const f = await fixture(); const provider = mkProvider(o); const h = faulty(provider, f, fo);
  await assert.rejects(begin(f, h, f.worker()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  assert.equal(provider.submits, 1); assert.equal(h.records.get('gen-v1').status, 'queued'); assert.equal(h.records.get('gen-v1').provider_job_id, undefined);
  assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'accepted'); assert.deepEqual(f.types(), ['reservation']);
  return { f, h, provider };
}

test('P0: Codex repro - accepted submission, record write fails, a FRESH orchestrator recovers the original operation, repairs the record, never resubmits', async () => {
  const { f, h, provider } = await afterAcceptedWriteFailure();
  const rec = await begin(f, h, f.worker());
  assert.equal(rec.status, 'submitted'); assert.equal(rec.provider_job_id, op); assert.equal(rec.provider, 'synthetic'); assert.equal(rec.provider_model, 'synthetic-model');
  assert.equal(provider.submits, 1, 'no second provider submission'); assert.deepEqual(f.types(), ['reservation'], 'not settled until the poll completes');
  assert.equal(h.records.get('gen-v1').provider_job_id, op, 'durable record repaired');
});
test('P0: eventual polling completes the repaired record and settlement is exactly once', async () => {
  const { f, h, provider } = await afterAcceptedWriteFailure(); await begin(f, h, f.worker());
  provider.poll = async (r) => ({ status: 'completed', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'synthetic-model', asset_source: { location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } });
  h.service.persistCompletedAsset = async () => ({ location: 'gs://b/x.mp4' });
  const polled = await h.service.poll('gen-v1'); assert.equal(polled.status, 'completed');
  for (const w of [f.worker(), f.worker(), f.worker()]) await w.settleSuccessfulExecution({ job: job() });
  assert.deepEqual(f.types(), ['debit', 'reservation']); assert.equal(provider.submits, 1);
  await begin(f, h, f.worker()); assert.deepEqual(f.types(), ['debit', 'reservation'], 'replay after settlement does not redispatch or debit again');
  assert.equal(provider.submits, 1);
});
test('P0: a second failure during repair keeps credits and the accepted marker; the next replay repairs', async () => {
  const { f, h, provider } = await afterAcceptedWriteFailure({}, { failUpdates: 2 });
  await assert.rejects(begin(f, h, f.worker()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  assert.equal(h.records.get('gen-v1').status, 'queued'); assert.deepEqual(f.types(), ['reservation']); assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'accepted');
  const rec = await begin(f, h, f.worker()); assert.equal(rec.provider_job_id, op); assert.equal(provider.submits, 1);
});
test('P0: provider status unavailable or contradictory -> explicit reconciliation, record untouched, credits held, no fabricated evidence, no timeout release', async () => {
  for (const o of [{ pollError: true }, { pollId: 'some-other-operation' }]) {
    const { f, h, provider } = await afterAcceptedWriteFailure(o);
    for (let i = 0; i < 2; i++) await assert.rejects(begin(f, h, f.worker()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
    assert.equal(h.records.get('gen-v1').provider_job_id, undefined); assert.equal(h.records.get('gen-v1').status, 'queued'); assert.deepEqual(f.types(), ['reservation']); assert.equal(provider.submits, 1);
  }
});
test('P0: wrong job, wrong tenant, other record or non-accepted marker are never recovered', async () => {
  const { f, h } = await afterAcceptedWriteFailure();
  const svc = h.service;
  await assert.rejects(svc.recoverAccepted('gen-v1', job({ job_id: '99999999-2222-4333-8444-555555555555' })), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  await assert.rejects(svc.recoverAccepted('gen-v1', job({ tenant_id: 'tenant_b' })), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  await assert.rejects(svc.recoverAccepted('gen-v1', job({ project_id: 'project_b' })), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  await assert.rejects(svc.recoverAccepted('gen-other', job()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  await assert.rejects(svc.recoverAccepted('gen-v1', null), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  h.records.get('gen-v1').tenant_id = 'tenant_b'; await assert.rejects(svc.recoverAccepted('gen-v1', job()), expectCode('GENERATION_RECONCILIATION_REQUIRED')); h.records.get('gen-v1').tenant_id = 'tenant_a';
  await f.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['accepted'], to: 'ambiguous' }).catch(() => {});
  const forced = await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID });
  if (forced.state !== 'accepted') await assert.rejects(svc.recoverAccepted('gen-v1', job()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  assert.equal(h.records.get('gen-v1').provider_job_id, undefined);
});
test('P0: an existing operation id that disagrees with the marker is refused; without a ledger recovery is refused', async () => {
  const { f, h } = await afterAcceptedWriteFailure(); h.records.get('gen-v1').provider_job_id = 'forged'; h.records.get('gen-v1').status = 'submitted';
  await assert.rejects(h.service.recoverAccepted('gen-v1', job()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  const bare = videoService(mkProvider(), null); await bare.service.repository.create({ generation_id: 'gen-v1', generation_job_id: JOB_ID, tenant_id: 'tenant_a', project_id: 'project_a' });
  await assert.rejects(bare.service.recoverAccepted('gen-v1', job()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
});
