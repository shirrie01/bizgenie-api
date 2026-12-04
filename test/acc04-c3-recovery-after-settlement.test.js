// BG-ACC-04 C3: recovery of an accepted video operation after settlement, and stable-identity claim restart. Synthetic fixtures; no provider is called.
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

const OP = 'op-after-settlement-001';
const mkProvider = () => { const p = { submits: 0, polls: 0, submit: async () => { p.submits++; return { provider: 'synthetic', provider_job_id: OP, provider_model: 'm' }; }, poll: async (r) => { p.polls++; return { status: 'processing', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'm' }; } }; return p; };
const begin = (h, w) => w.beginExecution({ job: job(), expectedExecutionClass: 'video.normal', operation: () => h.service.submit(videoRequest, { job: job() }), resumeIfNotDispatched: h.service.dispatchGuard.ledger, recover: () => h.service.recoverAccepted(videoRequest.generation_id, job()) });
// Reproduces the independent review's state: accepted marker, row write failed (row queued), then the accepted marker is settled and moved to resolved_generated (as the #318 resolver did) while the row is still queued.
async function settledButQueued() {
  const f = await fixture(); const provider = mkProvider(); const h = videoService(provider, { ledger: f.ledger }); const base = h.service.repository.update.bind(h.service.repository); let n = 0;
  h.service.repository.update = async (id, p) => { if (p.status === 'submitted' && n++ === 0) throw new Error('db write failed'); return base(id, p); };
  await assert.rejects(begin(h, f.worker()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  await f.worker().settleSuccessfulExecution({ job: job() }); await f.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['accepted'], to: 'resolved_generated', evidenceRef: 'google-vertex-ai-veo:' + 'a'.repeat(32) });
  assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'resolved_generated'); assert.equal(h.records.get('gen-v1').status, 'queued'); assert.deepEqual(f.types(), ['debit', 'reservation']);
  return { f, h, provider };
}
test('FAULT (pre-fix: recoverAccepted refused resolved_generated): settled marker + queued row is recovered by replay, same operation, no resubmission, one debit', async () => {
  const { f, h, provider } = await settledButQueued();
  for (let i = 0; i < 2; i++) { const rec = await begin(h, f.worker()); assert.equal(rec.provider_job_id, OP); assert.equal(rec.status, 'submitted'); }
  assert.equal(provider.submits, 1); assert.deepEqual(f.types(), ['debit', 'reservation'], 'replay never debits twice');
  provider.poll = async (r) => ({ status: 'completed', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'm', asset_source: { location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } }); h.service.persistCompletedAsset = async () => ({ location: 'gs://b/x.mp4' });
  assert.equal((await h.service.poll('gen-v1')).status, 'completed'); for (const w of [f.worker(), f.worker()]) await w.settleSuccessfulExecution({ job: job() }); assert.deepEqual(f.types(), ['debit', 'reservation']); assert.equal(provider.submits, 1);
});
test('recovery after settlement stays bound: wrong tenant/job/project, a resolved marker without evidence, and a forged operation are refused; resolved_not_generated is never recovered', async () => {
  const { f, h } = await settledButQueued();
  for (const j of [job({ tenant_id: 'tenant_b' }), job({ job_id: '99999999-2222-4333-8444-555555555555' }), job({ project_id: 'project_b' })]) await assert.rejects(h.service.recoverAccepted('gen-v1', j), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  h.records.get('gen-v1').provider_job_id = 'forged'; h.records.get('gen-v1').status = 'submitted'; await assert.rejects(h.service.recoverAccepted('gen-v1', job()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  const g = await fixture(); const hh = videoService(mkProvider(), { ledger: g.ledger }); await hh.records.set('gen-v1', { generation_id: 'gen-v1', generation_job_id: JOB_ID, tenant_id: 'tenant_a', project_id: 'project_a', status: 'queued' });
  await g.ledger.begin({ tenantId: 'tenant_a', jobId: JOB_ID, generationId: 'gen-v1' }); await g.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['dispatching'], to: 'resolving_not_generated', evidenceRef: 'p:' + 'b'.repeat(32) }); await g.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['resolving_not_generated'], to: 'resolved_not_generated', evidenceRef: 'p:' + 'b'.repeat(32) });
  await assert.rejects(hh.service.recoverAccepted('gen-v1', job()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
});
test('a stranded resolving_* claim is finished by a fresh observation under a stable evidence identity (reconciler claim restart, advancing clock, before and after debit)', async () => {
  for (const afterDebit of [false, true]) {
    const f = await fixture(); await f.ledger.begin({ tenantId: 'tenant_a', jobId: JOB_ID, generationId: 'gen-v1' }); await f.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['dispatching'], to: 'ambiguous' });
    const w = f.worker(); await w.reserve(w.stateFor(job())); f.clock.t += 61000; const t = { v: f.clock.t };
    const stable = async ({ tenantId, jobId }) => ({ verified: true, tenant_id: tenantId, job_id: jobId, outcome: 'generated', evidence_ref: 'synthetic:stable-proof-0001' }); // identity independent of observation time
    const rc = (orch) => new GenerationReconciler({ ledger: f.ledger, orchestrator: orch, minAgeMs: 60000, evidenceVerifier: stable, now: () => new Date(t.v) }); const real = f.worker();
    const crash = { settleSuccessfulExecution: async (a) => { if (afterDebit) await real.settleSuccessfulExecution(a); throw new Error('crash'); }, releaseFailedExecution: async () => {} };
    await assert.rejects(rc(crash).resolve({ job: job() })); assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'resolving_generated'); assert.deepEqual(f.types(), afterDebit ? ['debit', 'reservation'] : ['reservation']);
    t.v += 61000; assert.equal((await rc(f.worker()).resolve({ job: job() })).state, 'resolved_generated'); assert.deepEqual(f.types(), ['debit', 'reservation']);
  }
});
test('premium quoted-worker coverage fails closed: composition refuses a quoted text/image/video service that lacks the shared dispatch guard', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'activation', 'premiumComposition.js'), 'utf8');
  assert.match(src, /DISPATCH_GUARD_MISSING_ON_QUOTED_/); assert.match(src, /new ExistingTextGenerationAdapter\(\{[^}]*dispatchGuard \}\)/); assert.match(src, /new ImageGenerationService\(\{[^}]*dispatchGuard \}\)/); assert.match(src, /new VideoGenerationService\(\{[^}]*dispatchGuard, assetProof: [^\n]*now \}\)/);
  const { ExistingCreativeServicesAdapter } = require('../src/generation-quotes/creativeAdapter'); const guard = { ledger: new InMemoryDispatchLedger() };
  const vs = Object.assign(Object.create({ dispatchGuard: guard }), { provider: { submit() {}, poll() {} } }); const ad = new ExistingCreativeServicesAdapter({ jobs: {}, mediaAssets: {}, videoService: vs, imageService: null });
  assert.equal(ad.videoService.dispatchGuard, guard, 'the per-job view of the quoted video service inherits the shared guard');
});
