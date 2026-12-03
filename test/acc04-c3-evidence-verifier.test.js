// BG-ACC-04 C3: provider evidence verifier, bounded reconciliation, closed-by-default composition. Synthetic fixtures; no provider is called.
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

const OPN = 'projects/p/locations/us-central1/publishers/google/models/m/operations/op-9';
async function ambiguousWithRef(ref = OPN) { // provider accepted (marker has the operation id) but nothing settled: reservation held
  const f = await fixture();
  await f.worker().beginExecution({ job: job(), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: f.ledger, operation: async () => { await guardedDispatch({ guard: { ledger: f.ledger }, job: job(), generationId: 'gen-v1', call: async () => ({ provider_job_id: ref }) }); throw new GenerationReconciliationRequiredError({ jobId: JOB_ID, generationId: 'gen-v1' }); } }).catch(() => {});
  await f.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['accepted'], to: 'ambiguous' }).catch(() => {}); // an accepted-but-unsettled operation awaiting evidence
  f.clock.t += 61000; return f;
}
const rec = { tenant_id: 'tenant_a', generation_job_id: JOB_ID, generation_id: 'gen-v1', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8, transaction_correlation_id: 'c' };
const poller = (status, o = {}) => ({ calls: 0, async poll(r) { this.calls++; return { status, provider: 'google-vertex-ai', provider_job_id: o.id || r.provider_job_id, provider_model: 'm', ...(status === 'completed' ? { asset_source: { location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } } : {}), ...(status === 'failed' ? { error_code: 'VIDEO_PROVIDER_FAILED' } : {}) }; } });
const verifierFor2 = (provider, o = {}) => createEvidenceVerifier({ adapters: { 'google-vertex-ai-veo': createVeoEvidenceAdapter({ provider, loadRecord: async () => o.record || rec, now: () => o.now || new Date(Date.parse(NOW) + 61000) }) }, resolveProviderKey: async () => o.key || 'google-vertex-ai-veo', now: () => o.now || new Date(Date.parse(NOW) + 61000), audit: o.audit });
const marker = (f) => f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID });

test('C3 capability matrix is honest: only Veo can prove anything, and never "not generated"', () => {
  assert.equal(PROVIDER_CAPABILITIES['google-vertex-ai-veo'].can_prove_generated, true);
  for (const k of Object.keys(PROVIDER_CAPABILITIES)) assert.equal(PROVIDER_CAPABILITIES[k].can_prove_not_generated, false, k);
  assert.equal(PROVIDER_CAPABILITIES['openai-image'].can_prove_generated, false); assert.equal(PROVIDER_CAPABILITIES['google-vertex-text'].can_prove_generated, false);
});
test('C3 verified Veo completion resolves exactly once through the real reconciler, bound evidence ref, audit trail, restart-safe', async () => {
  const f = await ambiguousWithRef(); const events = []; const p = poller('completed'); const v = verifierFor2(p, { audit: (e) => events.push(e) });
  const r = (verifier) => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: verifier, now: () => new Date(f.clock.t) });
  const out = await r(v).resolve({ job: job() }); assert.equal(out.state, 'resolved_generated');
  const m = await marker(f); assert.match(m.evidence_ref, /^google-vertex-ai-veo:[0-9a-f]{32}$/); assert.deepEqual(f.types(), ['debit', 'reservation']);
  await assert.rejects(r(v).resolve({ job: job() }), (e) => e.code === 'RECONCILE_NOT_PENDING'); assert.deepEqual(f.types(), ['debit', 'reservation']);
  assert.equal(events.filter((e) => e.decision === 'verified').length, 1); assert.equal(events[0].provenance, 'veo.fetch_predict_operation');
});
test('C3 anything short of proof stays unresolved with the reservation held (running, failed, no operation id, provider down, wrong operation, wrong provider key)', async () => {
  const cases = [['processing', {}], ['failed', {}], ['completed', { id: 'other-op' }]];
  for (const [status, o] of cases) { const f = await ambiguousWithRef(); const rc = new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller(status, o)), now: () => new Date(f.clock.t) });
    await assert.rejects(rc.resolve({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.deepEqual(f.types(), ['reservation'], status); assert.equal((await marker(f)).state, 'ambiguous'); }
  const down = { poll: async () => { throw new Error('timeout'); } }; const g = await ambiguousWithRef();
  await assert.rejects(new GenerationReconciler({ ledger: g.ledger, orchestrator: g.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(down), now: () => new Date(g.clock.t) }).resolve({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.deepEqual(g.types(), ['reservation']);
  const noRef = await fixture(); await noRef.worker().beginExecution({ job: job(), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: noRef.ledger, operation: () => guardedDispatch({ guard: { ledger: noRef.ledger }, job: job(), generationId: 'gen-v1', call: async () => { throw new VideoProviderTimeoutError(); } }) }).catch(() => {}); noRef.clock.t += 61000;
  await assert.rejects(new GenerationReconciler({ ledger: noRef.ledger, orchestrator: noRef.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed')), now: () => new Date(noRef.clock.t) }).resolve({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.deepEqual(noRef.types(), ['reservation']);
  for (const key of ['openai-image', 'unknown-provider']) { const h = await ambiguousWithRef(); await assert.rejects(new GenerationReconciler({ ledger: h.ledger, orchestrator: h.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed'), { key }), now: () => new Date(h.clock.t) }).resolve({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.deepEqual(h.types(), ['reservation']); }
});
test('C3 tampering: evidence for another tenant/job/operation, stale or future, missing provenance, over-claiming not_generated, bad adapter output are all rejected', async () => {
  const f = await ambiguousWithRef(); const m = await marker(f); const now = new Date(f.clock.t); const base = { provider: 'google-vertex-ai', provider_operation_id: OPN, outcome: 'generated', observed_at: now.toISOString(), provenance: 'veo.fetch_predict_operation' };
  const mkv = (raw, markerOver = {}) => { const v = createEvidenceVerifier({ adapters: { 'google-vertex-ai-veo': async () => raw }, resolveProviderKey: async () => 'google-vertex-ai-veo', now: () => now }); return () => v({ tenantId: 'tenant_a', jobId: JOB_ID, generationId: m.generation_id, marker: { ...m, ...markerOver } }); };
  await assert.doesNotReject(mkv(base)());
  const bad = { tenant_id: { ...base, tenant_id: 'tenant_b' }, job_id: { ...base, job_id: 'other' }, op: { ...base, provider_operation_id: 'x' }, stale: { ...base, observed_at: new Date(now - 2 * 86400000).toISOString() }, future: { ...base, observed_at: new Date(+now + 3600000).toISOString() }, noProv: { ...base, provenance: '' }, notGen: { ...base, outcome: 'not_generated' }, unknown: { ...base, outcome: 'unknown' }, provider: { ...base, provider: 'openai' }, nul: null, str: 'generated' };
  for (const [k, raw] of Object.entries(bad)) await assert.rejects(mkv(raw)(), (e) => /^EVIDENCE_/.test(e.code), k);
  await assert.rejects(mkv(base, { tenant_id: 'tenant_b' })(), (e) => e.code === 'EVIDENCE_MARKER_MISMATCH'); await assert.rejects(mkv(base, { generation_id: 'g-other' })(), (e) => e.code === 'EVIDENCE_MARKER_MISMATCH');
  const a = await mkv(base)(), b = await mkv({ ...base, observed_at: new Date(+now - 1000).toISOString() })(); assert.notEqual(a.evidence_ref, b.evidence_ref, 'ref is bound to the observation');
  assert.throws(() => createEvidenceVerifier({ adapters: { 'made-up': async () => ({}) }, resolveProviderKey: async () => 'x' }), /EVIDENCE_ADAPTER_INVALID/); assert.throws(() => createEvidenceVerifier({ adapters: {}, resolveProviderKey: async () => 'x' }), /ADAPTERS_REQUIRED/);
});
test('C3 bounded tenant scan: limited, per-job isolation, restart finishes interrupted claims, audit recorded, no cross-tenant job', async () => {
  const f = await ambiguousWithRef(); const audit = []; const rc = () => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed')), now: () => new Date(f.clock.t) });
  const wrong = await reconcileTenantBatch({ reconciler: rc(), jobLoader: async () => job({ tenant_id: 'tenant_b' }), tenantId: 'tenant_a', audit: (e) => audit.push(e) }); assert.equal(wrong.results[0].code, 'JOB_UNAVAILABLE'); assert.deepEqual(f.types(), ['reservation']);
  // crash after claim, before settlement: a fresh scan completes it exactly once
  const crashing = { ...f.worker(), settleSuccessfulExecution: async () => { throw new Error('crash'); }, releaseFailedExecution: async () => {} };
  const rc1 = new GenerationReconciler({ ledger: f.ledger, orchestrator: crashing, minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed')), now: () => new Date(f.clock.t) });
  const first = await reconcileTenantBatch({ reconciler: rc1, jobLoader: async () => job(), tenantId: 'tenant_a', audit: (e) => audit.push(e) }); assert.equal(first.unresolved, 1); assert.equal((await marker(f)).state, 'resolving_generated'); assert.deepEqual(f.types(), ['reservation']);
  f.clock.t += 61000; // a later scan after restart
  const second = await reconcileTenantBatch({ reconciler: rc(), jobLoader: async () => job(), tenantId: 'tenant_a', audit: (e) => audit.push(e) }); assert.equal(second.resolved, 1); assert.deepEqual(f.types(), ['debit', 'reservation']);
  const third = await reconcileTenantBatch({ reconciler: rc(), jobLoader: async () => job(), tenantId: 'tenant_a' }); assert.equal(third.scanned, 0); assert.ok(audit.length >= 3);
  await assert.rejects(reconcileTenantBatch({ reconciler: rc(), jobLoader: async () => job(), tenantId: '' }), (e) => e.code === 'RECONCILE_TENANT_REQUIRED');
});
test('C3 composition is closed by default; enabled-but-incomplete or misconfigured throws; nothing is auto-mounted', async () => {
  const f = await fixture(); const v = async () => ({}); const args = { ledger: f.ledger, orchestrator: f.worker(), evidenceVerifier: v, GenerationReconciler };
  assert.equal(composeReconciliation({ env: {}, ...args }), null); assert.equal(composeReconciliation({ env: { BIZGENIE_RECONCILIATION_ENABLED: 'yes' }, ...args }), null);
  assert.throws(() => composeReconciliation({ env: { BIZGENIE_RECONCILIATION_ENABLED: 'true', BIZGENIE_RECONCILIATION_MIN_AGE_MS: '300000' }, ...args, evidenceVerifier: null }), /INCOMPLETE/);
  assert.throws(() => composeReconciliation({ env: { BIZGENIE_RECONCILIATION_ENABLED: 'true' }, ...args }), /MIN_AGE_INVALID/);
  assert.throws(() => composeReconciliation({ env: { BIZGENIE_RECONCILIATION_ENABLED: 'true', BIZGENIE_RECONCILIATION_MIN_AGE_MS: '1000' }, ...args }), /RECONCILER_MIN_AGE_REQUIRED/);
  assert.ok(composeReconciliation({ env: { BIZGENIE_RECONCILIATION_ENABLED: 'true', BIZGENIE_RECONCILIATION_MIN_AGE_MS: '300000' }, ...args }) instanceof GenerationReconciler);
  const idx = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8'); assert.doesNotMatch(idx, /composeReconciliation|createEvidenceVerifier/, 'not mounted in production composition');
});
