// BG-ACC-04 P0 follow-up: operation references longer than 200 chars (real Veo adapter, synthetic transport). Synthetic fixtures; no provider is called.
//  A: shared durable dispatch ledger, fail-closed billed resume, negative restart under partial configuration.
//  B: reconciler evidence authority, claim protocol, conflicting resolutions, crash between settlement and marker transition.
//  C: tenant-scoped pending scans, legacy stored Content DNA, image/text applicability.
const test = require('node:test'); const assert = require('node:assert/strict');
const { BillingService, InMemoryBillingRepository } = require('../src/billing');
const { GenerationBillingOrchestrator, GenerationReconciliationRequiredError, InMemoryDispatchLedger, GenerationReconciler, guardedDispatch, sameDurableLedger } = require('../src/generation-billing');
const { VideoProviderTimeoutError } = require('../src/video-generation/errors');
const { VideoGenerationService } = require('../src/video-generation/service');
const { GoogleVertexVeoProvider, GOOGLE_VEO_NORMAL_MODEL } = require('../src/video-generation/googleVeoProvider');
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

const PROJECT = 'p' + 'a'.repeat(62), PREFIX = 'gs://bizgenie-test/video-output/run-1/';
const opName = (len) => { const head = `projects/${PROJECT}/locations/us-central1/publishers/google/models/${GOOGLE_VEO_NORMAL_MODEL}/operations/`; return head + 'x'.repeat(len - head.length); };
function veo(name) { const t = { submits: 0, status: 0, async post(url, body) { if (url.endsWith(':predictLongRunning')) { t.submits++; return { payload: { name } }; } t.status++; return { payload: { name: body.operationName, done: false } }; } }; return { t, provider: new GoogleVertexVeoProvider({ projectId: PROJECT, outputStorageUri: PREFIX, transport: t }) }; }
const begin = (h, w) => w.beginExecution({ job: job(), expectedExecutionClass: 'video.normal', operation: () => h.service.submit(videoRequest, { job: job() }), resumeIfNotDispatched: h.service.dispatchGuard.ledger, recover: () => h.service.recoverAccepted(videoRequest.generation_id, job()) });
function failFirstUpdate(h) { const base = h.service.repository.update.bind(h.service.repository); let n = 0; h.service.repository.update = async (id, p) => { if (p.status === 'submitted' && n++ === 0) throw new Error('db write failed'); return base(id, p); }; }

test('sanity: the 205-character name is what the real adapter accepts (63-char project, 48-char suffix)', () => { assert.equal(opName(205).length, 205); assert.equal(opName(205).split('/operations/')[1].length, 48); });
test('Veo operation names of 205 and exactly 1000 characters survive the marker intact and recover after an injected record-write failure', async () => {
  for (const len of [193, 205, 1000]) {
    const f = await fixture(); const { t, provider } = veo(opName(len)); const h = videoService(provider, { ledger: f.ledger }); failFirstUpdate(h);
    await assert.rejects(begin(h, f.worker()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
    const m = await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID }); assert.equal(m.state, 'accepted'); assert.equal(m.result_ref, opName(len), `not truncated at ${len}`); assert.equal(h.records.get('gen-v1').status, 'queued');
    const rec = await begin(h, f.worker()); assert.equal(rec.provider_job_id, opName(len)); assert.equal(rec.status, 'submitted'); assert.equal(t.submits, 1, 'no second submission'); assert.deepEqual(f.types(), ['reservation']);
    await assert.rejects(h.service.recoverAccepted('gen-v1', job({ tenant_id: 'tenant_b' })), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  }
});
test('an over-limit (1001) operation name is rejected by the schema after acceptance: ambiguous, credits held, no reference invented, no resubmission', async () => {
  const f = await fixture(); const { t, provider } = veo(opName(1001)); const h = videoService(provider, { ledger: f.ledger });
  await assert.rejects(begin(h, f.worker()), expectCode('GENERATION_RECONCILIATION_REQUIRED')); for (let i = 0; i < 2; i++) await assert.rejects(begin(h, f.worker()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  const m = await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID }); assert.equal(m.state, 'ambiguous'); assert.equal(m.result_ref, null); assert.equal(t.submits, 1); assert.deepEqual(f.types(), ['reservation']);
});
test('malformed or over-limit references are never stored or truncated: accepted marker keeps result_ref null and recovery is refused', async () => {
  for (const bad of ['has space', 'x'.repeat(1001), 'a/../b\n']) {
    const f = await fixture(); await guardedDispatch({ guard: { ledger: f.ledger }, job: job(), generationId: 'gen-v1', call: async () => ({ provider_job_id: bad }) });
    const m = await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID }); assert.equal(m.state, 'accepted'); assert.equal(m.result_ref, null);
    const h = videoService(veo(opName(205)).provider, { ledger: f.ledger }); await h.records.set('gen-v1', { generation_id: 'gen-v1', generation_job_id: JOB_ID, tenant_id: 'tenant_a', project_id: 'project_a', status: 'queued' });
    await assert.rejects(h.service.recoverAccepted('gen-v1', job()), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  }
});
test('unrelated limits unchanged: job and generation ids longer than 200 are still refused by the SQL draft constraint text', () => {
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'supabase', 'migrations', '20261210090000_create_generation_dispatch_markers.sql'), 'utf8');
  assert.match(sql, /length\(job_id\) between 1 and 200/); assert.match(sql, /length\(generation_id\) between 1 and 200/); assert.match(sql, /length\(result_ref\) between 1 and 1000/);
});
