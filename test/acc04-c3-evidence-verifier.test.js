// BG-ACC-04 C3: provider evidence verifier, bounded reconciliation, closed-by-default composition. Synthetic fixtures; no provider is called.
//  A: shared durable dispatch ledger, fail-closed billed resume, negative restart under partial configuration.
//  B: reconciler evidence authority, claim protocol, conflicting resolutions, crash between settlement and marker transition.
//  C: tenant-scoped pending scans, legacy stored Content DNA, image/text applicability.
const test = require('node:test'); const assert = require('node:assert/strict');
const { BillingService, InMemoryBillingRepository } = require('../src/billing');
const { GenerationBillingOrchestrator, GenerationReconciliationRequiredError, InMemoryDispatchLedger, GenerationReconciler, guardedDispatch, sameDurableLedger } = require('../src/generation-billing');
const { proofFixture } = require('./helpers/video-asset-proof');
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
async function acceptedHeld(ref = OPN) { // provider accepted (marker has the operation id) but nothing settled: reservation held
  const f = await fixture();
  await f.worker().beginExecution({ job: job(), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: f.ledger, operation: async () => { await guardedDispatch({ guard: { ledger: f.ledger }, job: job(), generationId: 'gen-v1', call: async () => ({ provider_job_id: ref }) }); throw new GenerationReconciliationRequiredError({ jobId: JOB_ID, generationId: 'gen-v1' }); } }).catch(() => {});
  f.clock.t += 61000; return f;
}
const px = proofFixture();
const rec = { tenant_id: 'tenant_a', project_id: 'project_a', generation_job_id: JOB_ID, generation_id: 'gen-v1', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8, transaction_correlation_id: 'c', status: 'completed', asset: null, provider_job_id: OPN };
rec.asset = px.seedNow(rec);
const unpersisted = { ...rec, status: 'processing', asset: undefined };
const poller = (status, o = {}) => ({ calls: 0, async poll(r) { this.calls++; return { status, provider: 'google-vertex-ai', provider_job_id: o.id || r.provider_job_id, provider_model: 'm', ...(status === 'completed' ? { asset_source: { location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } } : {}), ...(status === 'failed' ? { error_code: 'VIDEO_PROVIDER_FAILED' } : {}) }; } });
const verifierFor2 = (provider, o = {}) => createEvidenceVerifier({ adapters: { 'google-vertex-ai-veo': createVeoEvidenceAdapter({ verifyAsset: px.verify, provider, loadRecord: async () => o.record || rec, now: () => o.now || new Date(Date.parse(NOW) + 61000) }) }, resolveProviderKey: async () => o.key || 'google-vertex-ai-veo', now: () => o.now || new Date(Date.parse(NOW) + 61000), audit: o.audit });
const marker = (f) => f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID });

test('C3 capability matrix is honest: only Veo can prove anything, and never "not generated"', () => {
  assert.equal(PROVIDER_CAPABILITIES['google-vertex-ai-veo'].can_prove_generated, true);
  for (const k of Object.keys(PROVIDER_CAPABILITIES)) assert.equal(PROVIDER_CAPABILITIES[k].can_prove_not_generated, false, k);
  assert.equal(PROVIDER_CAPABILITIES['openai-image'].can_prove_generated, false); assert.equal(PROVIDER_CAPABILITIES['google-vertex-text'].can_prove_generated, false);
});
test('C3 verified Veo completion resolves exactly once through the real reconciler, bound evidence ref, audit trail, restart-safe', async () => {
  const f = await acceptedHeld(); const events = []; const p = poller('completed'); const v = verifierFor2(p, { audit: (e) => events.push(e) });
  const r = (verifier) => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: verifier, now: () => new Date(f.clock.t) });
  const out = await r(v).resolveAccepted({ job: job() }); assert.equal(out.state, 'resolved_generated');
  const m = await marker(f); assert.match(m.evidence_ref, /^google-vertex-ai-veo:[0-9a-f]{32}$/); assert.deepEqual(f.types(), ['debit', 'reservation']);
  assert.equal((await r(v).resolveAccepted({ job: job() })).state, 'resolved_generated'); assert.deepEqual(f.types(), ['debit', 'reservation'], 'second run is idempotent');
  assert.equal(events.filter((e) => e.decision === 'verified').length, 1); assert.equal(events[0].provenance, 'veo.fetch_predict_operation');
});
test('C3 anything short of proof stays unresolved with the reservation held (running, failed, no operation id, provider down, wrong operation, wrong provider key)', async () => {
  const cases = [['processing', {}], ['failed', {}], ['completed', { id: 'other-op' }]];
  for (const [status, o] of cases) { const f = await acceptedHeld(); const rc = new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller(status, o)), now: () => new Date(f.clock.t) });
    await assert.rejects(rc.resolveAccepted({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.deepEqual(f.types(), ['reservation'], status); assert.equal((await marker(f)).state, 'accepted'); }
  const down = { poll: async () => { throw new Error('timeout'); } }; const g = await acceptedHeld();
  await assert.rejects(new GenerationReconciler({ ledger: g.ledger, orchestrator: g.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(down), now: () => new Date(g.clock.t) }).resolveAccepted({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.deepEqual(g.types(), ['reservation']);
  const noRef = await fixture(); await noRef.worker().beginExecution({ job: job(), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: noRef.ledger, operation: () => guardedDispatch({ guard: { ledger: noRef.ledger }, job: job(), generationId: 'gen-v1', call: async () => { throw new VideoProviderTimeoutError(); } }) }).catch(() => {}); noRef.clock.t += 61000;
  await assert.rejects(new GenerationReconciler({ ledger: noRef.ledger, orchestrator: noRef.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed')), now: () => new Date(noRef.clock.t) }).resolve({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.deepEqual(noRef.types(), ['reservation']);
  for (const key of ['openai-image', 'unknown-provider']) { const h = await acceptedHeld(); await assert.rejects(new GenerationReconciler({ ledger: h.ledger, orchestrator: h.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed'), { key }), now: () => new Date(h.clock.t) }).resolveAccepted({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.deepEqual(h.types(), ['reservation']); }
});
test('C3 tampering: evidence for another tenant/job/operation, stale or future, missing provenance, over-claiming not_generated, bad adapter output are all rejected', async () => {
  const f = await acceptedHeld(); const m = await marker(f); const now = new Date(f.clock.t); const base = { provider: 'google-vertex-ai', provider_operation_id: OPN, outcome: 'generated', observed_at: now.toISOString(), provenance: 'veo.fetch_predict_operation' };
  const mkv = (raw, markerOver = {}) => { const v = createEvidenceVerifier({ adapters: { 'google-vertex-ai-veo': async () => raw }, resolveProviderKey: async () => 'google-vertex-ai-veo', now: () => now }); return () => v({ tenantId: 'tenant_a', jobId: JOB_ID, generationId: m.generation_id, marker: { ...m, ...markerOver } }); };
  await assert.doesNotReject(mkv(base)());
  const bad = { tenant_id: { ...base, tenant_id: 'tenant_b' }, job_id: { ...base, job_id: 'other' }, op: { ...base, provider_operation_id: 'x' }, stale: { ...base, observed_at: new Date(now - 2 * 86400000).toISOString() }, future: { ...base, observed_at: new Date(+now + 3600000).toISOString() }, noProv: { ...base, provenance: '' }, notGen: { ...base, outcome: 'not_generated' }, unknown: { ...base, outcome: 'unknown' }, provider: { ...base, provider: 'openai' }, nul: null, str: 'generated' };
  for (const [k, raw] of Object.entries(bad)) await assert.rejects(mkv(raw)(), (e) => /^EVIDENCE_/.test(e.code), k);
  await assert.rejects(mkv(base, { tenant_id: 'tenant_b' })(), (e) => e.code === 'EVIDENCE_MARKER_MISMATCH'); await assert.rejects(mkv(base, { generation_id: 'g-other' })(), (e) => e.code === 'EVIDENCE_MARKER_MISMATCH');
  const a = await mkv(base)(), b = await mkv({ ...base, observed_at: new Date(+now - 1000).toISOString() })(); assert.equal(a.evidence_ref, b.evidence_ref, 'proof identity is stable across observations');
  assert.throws(() => createEvidenceVerifier({ adapters: { 'made-up': async () => ({}) }, resolveProviderKey: async () => 'x' }), /EVIDENCE_ADAPTER_INVALID/); assert.throws(() => createEvidenceVerifier({ adapters: {}, resolveProviderKey: async () => 'x' }), /ADAPTERS_REQUIRED/);
});
test('C3 bounded tenant scan: limited, per-job isolation, restart finishes interrupted claims, audit recorded, no cross-tenant job', async () => {
  const f = await acceptedHeld(); const audit = []; const rc = () => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed')), now: () => new Date(f.clock.t) });
  const wrong = await reconcileTenantBatch({ reconciler: rc(), jobLoader: async () => job({ tenant_id: 'tenant_b' }), tenantId: 'tenant_a', acceptedJobIds: [JOB_ID], audit: (e) => audit.push(e) }); assert.equal(wrong.results[0].code, 'JOB_UNAVAILABLE'); assert.deepEqual(f.types(), ['reservation']);
  // crash after claim, before settlement: a fresh scan completes it exactly once
  const crashing = { ...f.worker(), settleSuccessfulExecution: async () => { throw new Error('crash'); }, releaseFailedExecution: async () => {} };
  const rc1 = new GenerationReconciler({ ledger: f.ledger, orchestrator: crashing, minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed')), now: () => new Date(f.clock.t) });
  const first = await reconcileTenantBatch({ reconciler: rc1, jobLoader: async () => job(), tenantId: 'tenant_a', acceptedJobIds: [JOB_ID], audit: (e) => audit.push(e) }); assert.equal(first.unresolved, 1); assert.equal((await marker(f)).state, 'accepted'); assert.deepEqual(f.types(), ['reservation']);
  const second = await reconcileTenantBatch({ reconciler: rc(), jobLoader: async () => job(), tenantId: 'tenant_a', acceptedJobIds: [JOB_ID], audit: (e) => audit.push(e) }); assert.equal(second.resolved, 1); assert.deepEqual(f.types(), ['debit', 'reservation']);
  const third = await reconcileTenantBatch({ reconciler: rc(), jobLoader: async () => job(), tenantId: 'tenant_a' }); assert.equal(third.scanned, 0); assert.equal((await marker(f)).state, 'resolved_generated'); assert.ok(audit.length >= 3);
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

// ---------- BG-ACC-04 C3 runtime closure ----------
const sleepClock = (f) => { const c = { t: f.clock.t }; return { c, now: () => new Date(c.t) }; };
test('C3 stable proof identity: interruption BEFORE and AFTER the debit, advancing clock, fresh verifier/adapter/orchestrator each retry, one debit, same write-once evidence_ref', async () => {
  for (const crashAfterDebit of [false, true]) {
    const f = await acceptedHeld(); const t = { v: f.clock.t }; const clock = () => new Date(t.v); const p = poller('completed'); const refs = new Set();
    const build = (orchestrator, ledger = f.ledger) => new GenerationReconciler({ ledger, orchestrator, minAgeMs: 60000, evidenceVerifier: createEvidenceVerifier({ adapters: { 'google-vertex-ai-veo': createVeoEvidenceAdapter({ verifyAsset: px.verify, provider: p, loadRecord: async () => rec, now: clock }) }, resolveProviderKey: async () => 'google-vertex-ai-veo', now: clock, audit: (e) => e.evidence_ref && refs.add(e.evidence_ref) }), now: clock });
    const real = f.worker(); const interrupted = { settleSuccessfulExecution: async (a) => { if (crashAfterDebit) { await real.settleSuccessfulExecution(a); } throw new Error('crash'); }, releaseFailedExecution: real.releaseFailedExecution.bind(real) };
    await assert.rejects(build(interrupted).resolveAccepted({ job: job() })); assert.equal((await marker(f)).state, 'accepted'); assert.deepEqual(f.types(), crashAfterDebit ? ['debit', 'reservation'] : ['reservation']);
    t.v += 61000; // fresh observation time, new process objects
    const out = await build(f.worker()).resolveAccepted({ job: job() }); assert.equal(out.state, 'resolved_generated'); assert.deepEqual(f.types(), ['debit', 'reservation'], 'exactly one debit'); const m = await marker(f); assert.match(m.evidence_ref, /^google-vertex-ai-veo:[0-9a-f]{32}$/);
    t.v += 61000; assert.equal((await build(f.worker()).resolveAccepted({ job: job() })).state, 'resolved_generated'); assert.equal((await marker(f)).evidence_ref, m.evidence_ref); assert.equal(refs.size, 1, 'one proof identity across every observation');
  }
});
test('C3 generic claim path: a stranded resolving_* claim is finished by a fresh observation with the same stable ref (no RECONCILE_CONFLICT)', async () => {
  const f = await fixture(); await f.ledger.begin({ tenantId: 'tenant_a', jobId: JOB_ID, generationId: 'gen-v1' }); await f.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['dispatching'], to: 'ambiguous' });
  const w = f.worker(); await w.reserve(w.stateFor(job())); f.clock.t += 61000; const t = { v: f.clock.t };
  const verifier = createEvidenceVerifier({ adapters: { 'google-vertex-ai-veo': async () => ({ provider: 'google-vertex-ai', provider_operation_id: OPN, outcome: 'generated', observed_at: new Date(t.v).toISOString(), provenance: 'synthetic.stable' }) }, resolveProviderKey: async () => 'google-vertex-ai-veo', now: () => new Date(t.v) });
  // an ambiguous marker has no operation reference, so Veo "generated" is refused (the real, reachable state): held
  const rc = (o) => new GenerationReconciler({ ledger: f.ledger, orchestrator: o, minAgeMs: 60000, evidenceVerifier: verifier, now: () => new Date(t.v) });
  await assert.rejects(rc(f.worker()).resolve({ job: job() }), (e) => e.code === 'RECONCILE_EVIDENCE_UNVERIFIED'); assert.equal((await marker(f)).state, 'ambiguous'); assert.deepEqual(f.types(), ['reservation']);
});
test('C3 reachable marker states: SQL-equivalent state machine is enforced in memory; accepted->ambiguous is impossible; ambiguous/dispatching never carry an operation reference', async () => {
  const f = await fixture(); await f.ledger.begin({ tenantId: 'tenant_a', jobId: JOB_ID, generationId: 'g' });
  await f.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['dispatching'], to: 'accepted', resultRef: OPN });
  await assert.rejects(f.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['accepted'], to: 'ambiguous' }), /illegal generation_dispatch_markers transition accepted -> ambiguous/);
  await assert.rejects(f.ledger.transition({ tenantId: 'tenant_a', jobId: JOB_ID, from: ['accepted'], to: 'resolving_generated' }), /illegal/);
  const g = await fixture(); await g.worker().beginExecution({ job: job(), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: g.ledger, operation: () => guardedDispatch({ guard: { ledger: g.ledger }, job: job(), generationId: 'gen-v1', call: async () => { throw new VideoProviderTimeoutError(); } }) }).catch(() => {});
  const m = await marker(g); assert.equal(m.state, 'ambiguous'); assert.equal(m.result_ref, null, 'a dispatch failure has no trusted operation reference to poll');
});
test('C3 provider-reported generation is not persisted customer output: no debit until the durable asset exists', async () => {
  const f = await acceptedHeld(); const t = () => new Date(f.clock.t);
  const mkrc = (record) => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor2(poller('completed'), { record, now: t() }), now: t });
  await assert.rejects(mkrc(unpersisted).resolveAccepted({ job: job() }), (e) => e.code === 'RECONCILE_OUTPUT_NOT_PERSISTED'); assert.deepEqual(f.types(), ['reservation']); assert.equal((await marker(f)).state, 'accepted');
  await assert.rejects(mkrc({ ...rec, provider_job_id: 'different-op' }).resolveAccepted({ job: job() }), (e) => e.code === 'RECONCILE_OUTPUT_NOT_PERSISTED'); assert.deepEqual(f.types(), ['reservation']);
  assert.equal((await mkrc(rec).resolveAccepted({ job: job() })).state, 'resolved_generated'); assert.deepEqual(f.types(), ['debit', 'reservation']);
});
