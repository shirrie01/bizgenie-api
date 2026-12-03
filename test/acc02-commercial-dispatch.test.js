// BG-ACC-02 commercial defect closure: provider outcome classification, durable dispatch-start evidence, safe resume, original-result recovery,
// bounded reconciliation, generation id in the 409 body, and the video service boundary. Synthetic fixtures; no provider is called.
const test = require('node:test'); const assert = require('node:assert/strict');
const { BillingService, InMemoryBillingRepository } = require('../src/billing');
const { GenerationBillingOrchestrator, GenerationReconciliationRequiredError, InMemoryDispatchLedger, GenerationReconciler, ReconciliationError, guardedDispatch, classifyProviderOutcome, sendGenerationBillingError } = require('../src/generation-billing');
const { freezeGenerationJob } = require('../src/generation-jobs');
const { VideoProviderTimeoutError, VideoProviderRejectedError, VideoProviderUnavailableError, VideoProviderResponseError } = require('../src/video-generation/errors');
const NOW = '2026-08-23T08:00:00.000Z'; const JOB_ID = '11111111-2222-4333-8444-555555555555';
const job = (o = {}) => freezeGenerationJob({ job_id: JOB_ID, tenant_id: 'tenant_a', project_id: 'project_a', execution_class: 'text.standard', actor_correlation: { kind: 'customer', auth_user_id: '11111111-1111-4111-8111-111111111111' }, request_correlation_id: 'request_correlation_001', idempotency_key: 'customer_request_001', created_at: NOW, allowed_scopes: ['generation:execute'], ...o });
async function fixture({ clock = { t: Date.parse(NOW) } } = {}) {
  const repository = new InMemoryBillingRepository({
    policies: [{ policy_id: 'p1', plan_code: 'test_plan', policy_version: 1, status: 'active', included_monthly_credits: 100, bolt_on_eligible: true, effective_from: '2026-01-01T00:00:00.000Z', execution_costs: { 'text.standard': 3, 'video.normal': 3 } }],
    entitlements: [{ entitlement_id: 'ent_a', tenant_id: 'tenant_a', policy_id: 'p1', plan_code: 'test_plan', status: 'active', starts_at: '2026-01-01T00:00:00.000Z', reference_period_start: '2026-08-01T00:00:00.000Z', reference_period_end: '2026-09-01T00:00:00.000Z', included_monthly_credit_grant: 100 }],
    accounts: [{ account_id: 'acc_a', tenant_id: 'tenant_a', status: 'active', created_at: '2026-01-01T00:00:00.000Z' }], projects: [{ project_id: 'project_a', tenant_id: 'tenant_a' }], now: () => new Date(NOW),
  });
  const billingService = new BillingService({ repository, now: () => new Date(NOW) });
  await billingService.adjustCredits({ tenantId: 'tenant_a', amount: 50, direction: 'credit', transactionCorrelationId: 'fund', idempotencyKey: 'fund' });
  const ledger = new InMemoryDispatchLedger({ now: () => new Date(clock.t) });
  const worker = () => new GenerationBillingOrchestrator({ billingService, dispatchLedger: ledger });
  const types = () => repository.listLedger('tenant_a').map((e) => e.entry_type);
  return { repository, billingService, ledger, worker, clock, types };
}
const run = (w, operation, extra = {}) => w.beginExecution({ job: job(), expectedExecutionClass: 'text.standard', operation, resumeIfNotDispatched: true, ...extra });

test('classification: only an explicit provider rejection is definitive; timeouts, 5xx and bad responses are ambiguous', () => {
  assert.equal(classifyProviderOutcome(new VideoProviderRejectedError()), 'definitive');
  for (const e of [new VideoProviderTimeoutError(), new VideoProviderUnavailableError(), new VideoProviderResponseError(), new Error('ECONNRESET'), null, undefined, { code: 'SOMETHING' }]) assert.equal(classifyProviderOutcome(e), 'ambiguous');
});
test('ambiguous post-dispatch error keeps the reservation, records an ambiguous marker and returns reconciliation with the generation id', async () => {
  const f = await fixture(); let calls = 0;
  const op = () => guardedDispatch({ guard: { ledger: f.ledger }, job: job(), generationId: 'gen-video-1', call: async () => { calls++; throw new VideoProviderTimeoutError(); } });
  await assert.rejects(run(f.worker(), op), (e) => e instanceof GenerationReconciliationRequiredError && e.generation_id === 'gen-video-1' && e.job_id === JOB_ID);
  assert.deepEqual(f.types().filter((t) => t !== 'admin_adjustment'), ['reservation'], 'credits are NOT released');
  assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'ambiguous');
  await assert.rejects(run(f.worker(), op), { code: 'GENERATION_RECONCILIATION_REQUIRED' }); assert.equal(calls, 1, 'a restarted worker never dispatches again');
});
test('definitive provider rejection releases the credits; a failure before dispatch (no marker) also releases', async () => {
  const a = await fixture();
  await assert.rejects(run(a.worker(), () => guardedDispatch({ guard: { ledger: a.ledger }, job: job(), call: async () => { throw new VideoProviderRejectedError(); } })), { code: 'VIDEO_PROVIDER_REJECTED' });
  assert.deepEqual(a.types().filter((t) => t !== 'admin_adjustment'), ['reservation', 'reservation_release']); assert.equal((await a.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'rejected');
  const b = await fixture();
  await assert.rejects(run(b.worker(), async () => { throw new Error('prompt compile failed before the provider'); }), /prompt compile/);
  assert.deepEqual(b.types().filter((t) => t !== 'admin_adjustment'), ['reservation', 'reservation_release']); assert.equal(await b.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID }), null);
});
test('restart after reserve but BEFORE any marker resumes safely (provider called exactly once)', async () => {
  const f = await fixture(); const first = f.worker(); await first.reserve(first.stateFor(job())); let calls = 0;
  const out = await run(f.worker(), () => guardedDispatch({ guard: { ledger: f.ledger }, job: job(), call: async () => { calls++; return { provider_job_id: 'op-1' }; } }));
  assert.deepEqual(out, { provider_job_id: 'op-1' }); assert.equal(calls, 1); assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).result_ref, 'op-1');
});
test('without opting in (operation not marker-guarded) a replay still needs reconciliation, even with a ledger', async () => {
  const f = await fixture(); const first = f.worker(); await first.reserve(first.stateFor(job())); let calls = 0;
  await assert.rejects(f.worker().beginExecution({ job: job(), expectedExecutionClass: 'text.standard', operation: async () => { calls++; } }), { code: 'GENERATION_RECONCILIATION_REQUIRED' }); assert.equal(calls, 0);
});
test('concurrent workers: exactly one provider dispatch, the other gets reconciliation with the generation id, one reservation', async () => {
  const f = await fixture(); let calls = 0; let release; const gate = new Promise((r) => { release = r; });
  const op = () => guardedDispatch({ guard: { ledger: f.ledger }, job: job(), generationId: 'gen-1', call: async () => { calls++; await gate; return { provider_job_id: 'op-9' }; } });
  const first = run(f.worker(), op); await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(run(f.worker(), op), (e) => e instanceof GenerationReconciliationRequiredError && e.generation_id === 'gen-1');
  release(); assert.deepEqual(await first, { provider_job_id: 'op-9' }); assert.equal(calls, 1); assert.equal(f.types().filter((t) => t === 'reservation').length, 1);
});
test('original-result recovery: an accepted dispatch returns the original result on replay, without dispatch, and settles once', async () => {
  const f = await fixture(); let calls = 0;
  const original = { generation_id: 'gen-1', status: 'submitted' };
  const op = () => guardedDispatch({ guard: { ledger: f.ledger }, job: job(), generationId: 'gen-1', call: async () => { calls++; return { provider_job_id: 'op-1' }; } }).then(() => original);
  const w1 = f.worker(); const v1 = await w1.execute({ job: job(), expectedExecutionClass: 'text.standard', operation: op, resumeIfNotDispatched: true, recover: async () => original });
  assert.deepEqual(v1, original);
  const w2 = f.worker(); const v2 = await w2.execute({ job: job(), expectedExecutionClass: 'text.standard', operation: op, resumeIfNotDispatched: true, recover: async () => original });
  assert.deepEqual(v2, original); assert.equal(calls, 1); assert.equal(f.types().filter((t) => t === 'debit').length, 1, 'exactly one debit across both');
  const w3 = f.worker(); await assert.rejects(w3.beginExecution({ job: job(), expectedExecutionClass: 'text.standard', operation: op, resumeIfNotDispatched: true }), { code: 'GENERATION_RECONCILIATION_REQUIRED' }); // accepted but caller offers no recover()
});
test('reconciliation response body carries the generation id (and the job id when different)', () => {
  let sent; const res = { status(c) { this.c = c; return this; }, json(b) { sent = b; return this; } };
  assert.equal(sendGenerationBillingError(new GenerationReconciliationRequiredError({ jobId: 'job-1', generationId: 'gen-1' }), res, { kind: 'video' }), true);
  assert.equal(res.c, 409); assert.deepEqual(sent.error, { code: 'GENERATION_RECONCILIATION_REQUIRED', message: 'Check the original generation before retrying', generation_id: 'gen-1', job_id: 'job-1' });
  sendGenerationBillingError(new GenerationReconciliationRequiredError({ jobId: 'job-1' }), res, { kind: 'script' }); assert.equal(sent.error.generation_id, 'job-1'); assert.ok(!('job_id' in sent.error));
});
test('reconciler is bounded: min age required (no default), batch cap, evidence required, one terminal resolution, release/debit are idempotent', async () => {
  const f = await fixture();
  assert.throws(() => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker() }), /RECONCILER_MIN_AGE_REQUIRED/);
  assert.throws(() => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 1000 }), /RECONCILER_MIN_AGE_REQUIRED/);
  assert.throws(() => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, maxBatch: 101 }), /RECONCILER_BATCH_INVALID/);
  const op = () => guardedDispatch({ guard: { ledger: f.ledger }, job: job(), call: async () => { throw new VideoProviderTimeoutError(); } });
  await assert.rejects(run(f.worker(), op), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
  const rec = new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, now: () => new Date(f.clock.t) });
  await assert.rejects(rec.resolve({ job: job(), outcome: 'not_generated', evidenceRef: 'ops:ticket-1' }), { code: 'RECONCILE_TOO_EARLY' });
  assert.deepEqual(await rec.listPending(), []); f.clock.t += 61000; assert.equal((await rec.listPending()).length, 1);
  await assert.rejects(rec.resolve({ job: job(), outcome: 'maybe', evidenceRef: 'ops:ticket-1' }), { code: 'RECONCILE_OUTCOME_INVALID' });
  for (const bad of [undefined, '', 'a', '../x', 'x'.repeat(200)]) await assert.rejects(rec.resolve({ job: job(), outcome: 'not_generated', evidenceRef: bad }), { code: 'RECONCILE_EVIDENCE_REQUIRED' });
  assert.deepEqual(await rec.resolve({ job: job(), outcome: 'not_generated', evidenceRef: 'ops:ticket-1' }), { job_id: JOB_ID, state: 'resolved_not_generated' });
  assert.deepEqual(f.types().filter((t) => t !== 'admin_adjustment'), ['reservation', 'reservation_release']);
  await assert.rejects(rec.resolve({ job: job(), outcome: 'generated', evidenceRef: 'ops:ticket-2' }), { code: 'RECONCILE_NOT_PENDING' });
  assert.deepEqual(await rec.listPending(), []);
});
test('reconciler: provider-confirmed generated debits once and makes the marker recoverable; a never-dispatched job is not reconcilable', async () => {
  const f = await fixture();
  const op = () => guardedDispatch({ guard: { ledger: f.ledger }, job: job(), call: async () => { throw new VideoProviderResponseError(); } });
  await assert.rejects(run(f.worker(), op), { code: 'GENERATION_RECONCILIATION_REQUIRED' }); f.clock.t += 61000;
  const rec = new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, now: () => new Date(f.clock.t) });
  await rec.resolve({ job: job(), outcome: 'generated', evidenceRef: 'provider:op-77' });
  assert.equal(f.types().filter((t) => t === 'debit').length, 1); assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'resolved_generated');
  const g = await fixture(); const r2 = new GenerationReconciler({ ledger: g.ledger, orchestrator: g.worker(), minAgeMs: 60000, now: () => new Date(g.clock.t) });
  await assert.rejects(r2.resolve({ job: job(), outcome: 'not_generated', evidenceRef: 'ops:t-3' }), { code: 'RECONCILE_NO_MARKER' });
});
test('tenant scoping: another tenant cannot see or reuse a marker', async () => {
  const f = await fixture(); await f.ledger.begin({ tenantId: 'tenant_a', jobId: JOB_ID });
  assert.equal(await f.ledger.get({ tenantId: 'tenant_b', jobId: JOB_ID }), null); assert.equal((await f.ledger.begin({ tenantId: 'tenant_b', jobId: JOB_ID })).created, true);
});

// ---- video service boundary ----
const { VideoGenerationService } = require('../src/video-generation/service');
function videoFixture(providerSubmit) {
  const records = new Map();
  const repository = { async create(r) { records.set(r.generation_id, { ...r, status: 'queued' }); return records.get(r.generation_id); }, async getByGenerationId(id) { return records.get(id) || null; }, async update(id, patch) { Object.assign(records.get(id), patch); return records.get(id); } };
  const service = new VideoGenerationService({ repository, provider: { submit: providerSubmit, poll: async () => ({}) }, assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: { ledger: new InMemoryDispatchLedger() } });
  service.resolveContext = async () => ({}); service.resolveProviderInputs = async () => ({ inputImage: null, referenceAssets: [] });
  return { service, records };
}
const videoRequest = { generation_id: 'gen-v1', execution_id: 'exec-1', transaction_correlation_id: 'corr-1', user_id: '11111111-1111-4111-8111-111111111111', project_id: 'project_a', topic: 'synthetic product', video_purpose: 'product teaser', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8 };
const vjob = () => job({ execution_class: 'video.normal' });
test('video service: provider TIMEOUT after dispatch is ambiguous: record is not failed, error is reconciliation with the generation id', async () => {
  const f = videoFixture(async () => { throw new VideoProviderTimeoutError(); });
  let thrown; try { await f.service.submit(videoRequest, { job: vjob() }); } catch (e) { thrown = e; }
  if (thrown && thrown.name === 'VideoGenerationValidationError') { assert.fail('fixture request invalid: ' + JSON.stringify(thrown.details)); }
  assert.ok(thrown instanceof GenerationReconciliationRequiredError, String(thrown && thrown.name)); assert.equal(thrown.generation_id, 'gen-v1');
  assert.notEqual(f.records.get('gen-v1').status, 'failed');
});
test('video service: explicit provider rejection is definitive: record failed, original error thrown (credits may be released)', async () => {
  const f = videoFixture(async () => { throw new VideoProviderRejectedError(); });
  await assert.rejects(f.service.submit(videoRequest, { job: vjob() }), { code: 'VIDEO_PROVIDER_REJECTED' }); assert.equal(f.records.get('gen-v1').status, 'failed');
});
test('video service: without a billed job the legacy behaviour is unchanged (failure recorded, no reconciliation)', async () => {
  const f = videoFixture(async () => { throw new VideoProviderTimeoutError(); });
  await assert.rejects(f.service.submit(videoRequest), { code: 'VIDEO_PROVIDER_TIMEOUT' }); assert.equal(f.records.get('gen-v1').status, 'failed');
});
