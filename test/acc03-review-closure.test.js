// BG-ACC-03 closure of the independent review of #308 (head a71d056e). Synthetic fixtures; no provider is called.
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

// ---------- A. shared durable ledger ----------
test('A: sameDurableLedger requires the same ledger (object or explicit bindingId); absence and `true` never match', () => {
  const a = new InMemoryDispatchLedger(); const b = new InMemoryDispatchLedger();
  assert.equal(sameDurableLedger(a, a), true); assert.equal(sameDurableLedger(a, b), false);
  assert.equal(sameDurableLedger(new InMemoryDispatchLedger({ bindingId: 'x' }), new InMemoryDispatchLedger({ bindingId: 'x' })), true);
  for (const bad of [null, undefined, true, 'x', {}]) { assert.equal(sameDurableLedger(a, bad), false); assert.equal(sameDurableLedger(bad, a), false); }
});
test('A: the video router refuses to start when the orchestrator and the video guard do not share one ledger', async () => {
  const f = await fixture(); const provider = { submit: async () => ({}), poll: async () => ({}) };
  const mk = (guard, orch) => () => createVideoGenerationRouter({ service: videoService(provider, guard).service, generationBillingOrchestrator: orch, logger: {} });
  assert.throws(mk(null, f.worker()), /VIDEO_DISPATCH_LEDGER_MISMATCH/, 'orchestrator ledger, video guard absent');
  assert.throws(mk({ ledger: f.ledger }, f.worker(null)), /VIDEO_DISPATCH_LEDGER_MISMATCH/, 'video guard ledger, orchestrator without one');
  assert.throws(mk({ ledger: new InMemoryDispatchLedger() }, f.worker()), /VIDEO_DISPATCH_LEDGER_MISMATCH/, 'two different ledgers');
  assert.doesNotThrow(mk({ ledger: f.ledger }, f.worker())); assert.doesNotThrow(mk(null, f.worker(null)), 'legacy: neither configured'); assert.doesNotThrow(mk(null, undefined), 'no billing at all');
});
test('A (negative restart): partial configuration cannot produce a second provider call; unmarked reservation is NOT resumed', async () => {
  const f = await fixture(); let calls = 0; const provider = { submit: async () => { calls++; throw new VideoProviderTimeoutError(); }, poll: async () => ({}) };
  const { service } = videoService(provider, null); // video guard ABSENT, orchestrator has a ledger (what the review described), router check bypassed on purpose
  const op = () => service.submit(videoRequest, { job: job() });
  const begin = (w, resume) => w.beginExecution({ job: job(), expectedExecutionClass: 'video.normal', operation: op, resumeIfNotDispatched: resume });
  await assert.rejects(begin(f.worker(), service.dispatchGuard && service.dispatchGuard.ledger), expectCode('GENERATION_RECONCILIATION_REQUIRED')); assert.equal(calls, 1);
  assert.equal(await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID }), null, 'no marker exists although the provider WAS called');
  for (const resume of [undefined, null, true, f.ledger, new InMemoryDispatchLedger()]) { // fresh worker after restart, every flavour of claim
    await assert.rejects(begin(f.worker(), resume), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  }
  assert.equal(calls, 1, 'the provider was called exactly once across every restart'); assert.deepEqual(f.types(), ['reservation']);
});
test('A: with the shared ledger the same restart resumes safely only when nothing was dispatched, and never after a marker', async () => {
  const f = await fixture(); let calls = 0; const provider = { submit: async () => { calls++; return { provider: 'synthetic', provider_job_id: 'op-1', provider_model: 'synthetic-model' }; }, poll: async () => ({}) };
  const { service } = videoService(provider, { ledger: f.ledger });
  const w0 = f.worker(); await w0.reserve(w0.stateFor(job())); // reserved, crashed before any dispatch
  const begin = (w) => w.beginExecution({ job: job(), expectedExecutionClass: 'video.normal', operation: () => service.submit(videoRequest, { job: job() }), resumeIfNotDispatched: service.dispatchGuard.ledger, recover: async () => ({ generation_id: 'gen-v1' }) });
  const first = await begin(f.worker()); assert.equal(calls, 1); assert.ok(first);
  await begin(f.worker()); assert.equal(calls, 1, 'accepted marker: original result recovered, no second call');
});
test('A: a billed provider call with a guard but a failing ledger write is not dispatched (marker first)', async () => {
  const f = await fixture(); let calls = 0; const bad = { begin: async () => { throw new Error('db down'); }, get: async () => null, transition: async () => null, bindingId: 'b' };
  await assert.rejects(guardedDispatch({ guard: { ledger: bad }, job: job(), call: async () => { calls++; } })); assert.equal(calls, 0);
});

// ---------- B. reconciler authority and concurrency ----------
const verifierFor = (outcome, o = {}) => async ({ tenantId, jobId }) => ({ verified: true, tenant_id: tenantId, job_id: jobId, outcome, evidence_ref: `provider:op-${outcome}`, ...o });
async function ambiguous() {
  const f = await fixture();
  await assert.rejects(f.worker().beginExecution({ job: job(), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: f.ledger, operation: () => guardedDispatch({ guard: { ledger: f.ledger }, job: job(), call: async () => { throw new VideoProviderTimeoutError(); } }) }), expectCode('GENERATION_RECONCILIATION_REQUIRED'));
  f.clock.t += 61000; f.rec = (verifier, extra = {}) => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: verifier, now: () => new Date(f.clock.t), ...extra }); return f;
}
test('B: no verifier configured: resolve is unavailable, inspect is read-only, nothing is written or settled', async () => {
  const f = await ambiguous(); const rec = f.rec(null); const before = { ...(await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })) };
  await assert.rejects(rec.resolve({ job: job(), outcome: 'not_generated', evidenceRef: 'ops:ticket-1' }), expectCode('RECONCILE_UNAVAILABLE'));
  const seen = await rec.inspect({ job: job() }); assert.equal(seen.resolvable, true); assert.equal(seen.marker.state, 'ambiguous');
  assert.deepEqual(await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID }), before); assert.deepEqual(f.types(), ['reservation']);
  assert.throws(() => f.rec('not a function'), /RECONCILER_VERIFIER_INVALID/);
});
test('B: missing or unverified evidence never reaches the ledger or the marker', async () => {
  const f = await ambiguous(); const before = { ...(await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })) };
  const bad = [async () => null, async () => ({}), async () => { throw new Error('verifier down'); }, verifierFor('generated', { verified: false }), verifierFor('generated', { verified: 'true' }), verifierFor('generated', { tenant_id: 'tenant_b' }),
    verifierFor('generated', { job_id: 'other' }), verifierFor('maybe'), verifierFor('generated', { evidence_ref: '../x' }), verifierFor('generated', { evidence_ref: 'a' }), verifierFor('generated', { evidence_ref: undefined })];
  for (const v of bad) await assert.rejects(f.rec(v).resolve({ job: job() }), expectCode('RECONCILE_EVIDENCE_UNVERIFIED'));
  await assert.rejects(f.rec(verifierFor('generated')).resolve({ job: job(), outcome: 'not_generated' }), expectCode('RECONCILE_EVIDENCE_UNVERIFIED'), 'a caller assertion cannot override the verified outcome');
  await assert.rejects(f.rec(verifierFor('generated')).resolve({ job: job(), outcome: 'bogus' }), expectCode('RECONCILE_OUTCOME_INVALID'));
  assert.deepEqual(await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID }), before); assert.deepEqual(f.types(), ['reservation']);
});
test('B: bounds retained: min age (no default), batch cap, aged marker required, no marker, terminal markers', async () => {
  const f = await ambiguous();
  assert.throws(() => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 1000 }), /RECONCILER_MIN_AGE_REQUIRED/);
  assert.throws(() => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, maxBatch: 101 }), /RECONCILER_BATCH_INVALID/);
  f.clock.t -= 61000; await assert.rejects(f.rec(verifierFor('not_generated')).resolve({ job: job() }), expectCode('RECONCILE_TOO_EARLY')); f.clock.t += 61000;
  const g = await fixture(); await assert.rejects(new GenerationReconciler({ ledger: g.ledger, orchestrator: g.worker(), minAgeMs: 60000, evidenceVerifier: verifierFor('generated') }).resolve({ job: job() }), expectCode('RECONCILE_NO_MARKER'));
  assert.deepEqual(await f.rec(verifierFor('not_generated')).resolve({ job: job() }), { job_id: JOB_ID, state: 'resolved_not_generated' }); assert.deepEqual(f.types(), ['reservation', 'reservation_release']);
  await assert.rejects(f.rec(verifierFor('generated')).resolve({ job: job() }), expectCode('RECONCILE_NOT_PENDING')); assert.deepEqual(f.types(), ['reservation', 'reservation_release']);
  assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).evidence_ref, 'provider:op-not_generated');
});
test('B: conflicting concurrent resolutions: exactly one outcome and one financial effect; the loser is refused', async () => {
  for (let round = 0; round < 20; round++) {
    const f = await ambiguous(); const settled = await Promise.allSettled([f.rec(verifierFor('generated')).resolve({ job: job() }), f.rec(verifierFor('not_generated')).resolve({ job: job() })]);
    const won = settled.filter((s) => s.status === 'fulfilled'); assert.equal(won.length, 1); const lost = settled.find((s) => s.status === 'rejected'); assert.match(lost.reason.code, /^RECONCILE_(CONFLICT|IN_PROGRESS)$/);
    const types = f.types(); assert.ok(JSON.stringify(types) === JSON.stringify(['debit', 'reservation']) || JSON.stringify(types) === JSON.stringify(['reservation', 'reservation_release']), `one effect only: ${types}`);
    assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, won[0].value.state);
  }
});
test('B: same-outcome concurrent resolvers settle once', async () => {
  const f = await ambiguous(); const settled = await Promise.allSettled(Array.from({ length: 6 }, () => f.rec(verifierFor('generated')).resolve({ job: job() })));
  assert.equal(settled.filter((s) => s.status === 'fulfilled').length >= 1, true); assert.equal(f.types().filter((t) => t === 'debit').length, 1); assert.equal(f.types().includes('reservation_release'), false);
});
test('B: crash between settlement and the terminal marker transition: the claim survives, the same proof finishes it, the other outcome is refused', async () => {
  const f = await ambiguous(); const real = f.ledger.transition.bind(f.ledger); let crash = true;
  f.ledger.transition = async (a) => { if (crash && /^resolved_/.test(a.to)) { crash = false; throw new Error('process died after settlement'); } return real(a); };
  await assert.rejects(f.rec(verifierFor('generated')).resolve({ job: job() }), /process died/);
  assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'resolving_generated'); assert.deepEqual(f.types(), ['debit', 'reservation']);
  await assert.rejects(f.rec(verifierFor('not_generated')).resolve({ job: job() }), expectCode('RECONCILE_CONFLICT')); assert.deepEqual(f.types(), ['debit', 'reservation'], 'no release after a debit');
  await assert.rejects(f.rec(verifierFor('generated', { evidence_ref: 'provider:other-proof' })).resolve({ job: job() }), expectCode('RECONCILE_CONFLICT'), 'evidence is write-once');
  assert.deepEqual(await f.rec(verifierFor('generated')).resolve({ job: job() }), { job_id: JOB_ID, state: 'resolved_generated' }); assert.deepEqual(f.types(), ['debit', 'reservation']);
  const pending = await f.rec(verifierFor('generated')).listPending({ tenantId: 'tenant_a' }); assert.equal(pending.length, 0);
});
test('B: crash after the claim but before any financial effect is also finished by the same proof only', async () => {
  const f = await ambiguous(); const orch = f.worker(); const real = orch.releaseFailedExecution.bind(orch); let crash = true; orch.releaseFailedExecution = async (a) => { if (crash) { crash = false; throw new Error('died before release'); } return real(a); };
  const rec = new GenerationReconciler({ ledger: f.ledger, orchestrator: orch, minAgeMs: 60000, evidenceVerifier: verifierFor('not_generated'), now: () => new Date(f.clock.t) });
  await assert.rejects(rec.resolve({ job: job() }), expectCode('GENERATION_BILLING_UNAVAILABLE')); assert.equal((await f.ledger.get({ tenantId: 'tenant_a', jobId: JOB_ID })).state, 'resolving_not_generated');
  await assert.rejects(f.rec(verifierFor('generated')).resolve({ job: job() }), expectCode('RECONCILE_CONFLICT'));
  assert.equal((await rec.resolve({ job: job() })).state, 'resolved_not_generated'); assert.deepEqual(f.types(), ['reservation', 'reservation_release']);
});

// ---------- C. tenant-scoped scans ----------
test('C: pending scans are tenant-scoped; there is no all-tenant scan', async () => {
  const f = await fixture(); for (const t of ['tenant_a', 'tenant_b']) await f.ledger.begin({ tenantId: t, jobId: `job-${t}`, generationId: 'g' }); f.clock.t += 61000;
  const rec = new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, now: () => new Date(f.clock.t) });
  assert.deepEqual((await rec.listPending({ tenantId: 'tenant_a' })).map((r) => r.tenant_id), ['tenant_a']); assert.deepEqual((await rec.listPending({ tenantId: 'tenant_b' })).map((r) => r.tenant_id), ['tenant_b']);
  for (const bad of [undefined, null, '', 5, {}]) { await assert.rejects(rec.listPending({ tenantId: bad }), expectCode('RECONCILE_TENANT_REQUIRED')); await assert.rejects(f.ledger.listPending({ tenantId: bad, olderThanMs: 0, limit: 10 }), expectCode('DISPATCH_TENANT_REQUIRED')); }
  await assert.rejects(rec.listPending(), expectCode('RECONCILE_TENANT_REQUIRED'));
});

// ---------- C. legacy stored Content DNA ----------
const { plan } = require('../src/creative-intelligence/schema'); const { publicRecommendationPayload } = require('../src/creative-intelligence/dnaRead'); const { DurableLearningService } = require('../src/learning-persistence/service');
const HASH = 'cd'.repeat(32); const SNAP = '33333333-3333-4333-8333-333333333333';
const legacyDna = () => ({ ...plan({}, { goal: 'private objective', platform: 'instagram', placement: 'feed', format: 'image', brand_snapshot: { id: SNAP, hash: HASH } }), generation_profile: { provider_model: 'secret-model' }, source_assets: [{ sha256: HASH }] });
const leaks = (v) => ['brand_snapshot_id', 'brand_snapshot_hash', 'generation_profile', 'source_assets', 'secret-model', 'private objective', HASH, SNAP].filter((f) => JSON.stringify(v).includes(f));
test('C: legacy recommendation payloads are sanitised on read (list) and unusable DNA is withheld', async () => {
  assert.deepEqual(leaks(publicRecommendationPayload({ metric: 'views', arms: [{ dna: legacyDna() }, { dna: { junk: HASH } }] })), []);
  assert.equal(publicRecommendationPayload({ metric: 'views' }).metric, 'views'); assert.equal(publicRecommendationPayload(null), null);
  const rows = [{ recommendation_id: 'r1', payload: { metric: 'views', previous_value: 1, current_value: 2, arms: [{ variant_id: 'v', dna: legacyDna() }] }, evidence_ids: [], experiment_evaluation_id: null, created_at: NOW, decision: null, feedback_version: 0 }];
  const svc = new DurableLearningService({ billingRepository: { withTransaction: (fn) => fn({ query: async () => ({ rows }) }) }, socialService: {}, maxAgeMs: 1000, enabled: true });
  svc.auth = async () => {}; svc.validRecommendation = async () => true;
  const out = await svc.recommendations({ auth_user_id: AUTH }, { tenant_id: 't', project_id: 'p', brand_id: 'b' }, {}); assert.deepEqual(leaks(out), []); assert.equal(JSON.stringify(out).includes('hook_type'), true);
});

// ---------- C. image and text applicability ----------
test('C: image/text paths are not marker-guarded: with or without a ledger a replay needs reconciliation and never re-dispatches', async () => {
  for (const withLedger of [true, false]) {
    const f = await fixture(); let calls = 0; const j = job({ execution_class: 'text.standard' }); const op = async () => { calls++; return { text: 'x' }; };
    const w1 = f.worker(withLedger ? f.ledger : null); await w1.reserve(w1.stateFor(j)); // reserved, crashed
    await assert.rejects(f.worker(withLedger ? f.ledger : null).execute({ job: j, expectedExecutionClass: 'text.standard', operation: op }), expectCode('GENERATION_RECONCILIATION_REQUIRED')); assert.equal(calls, 0);
  }
});
