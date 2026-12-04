// BG-ACC05: BG-COST-ALLOCATION-20261204 implementation. Synthetic; no provider is called.
const test = require('node:test'); const assert = require('node:assert/strict');
const { ExistingTextGenerationAdapter } = require('../src/generation-quotes/textAdapter');
const { LocalOutputRejectedError, allocationFor, POLICY } = require('../src/generation-quotes/localRejection');
const { QuoteError, digest } = require('../src/generation-quotes/service');
const { InMemoryDispatchLedger } = require('../src/generation-billing');
const record = { brand_id: 'brand_a', project_id: 'project_a', name: 'B', identity: { positioning: 'A planning partner.' }, metadata: { version: 1, status: 'approved', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' } };
const job = { job_id: 'job-s-1', tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', execution_class: 'text.standard' };
const request = { execution_mode: 'ai', supplied_assets: [], execution_brief: 'brief', strategy_stage: { stage: 'strategy', workflow_id: 'w1' } };
const profile = { provider_model: 'm', brand_snapshot: { record, hash: digest(record) }, creative_target: { platform: 'instagram', placement: 'feed', format: 'text' }, strategy_context: { previous: null } };
const jobs = { getById: async () => job, getExecutionContent: async () => ({ request, profile }) };
const mk = (generator, stageHandler, guard = null) => new ExistingTextGenerationAdapter({ jobs, generator, branding: {}, stageHandler, dispatchGuard: guard });
const submit = (a) => a.submit({ idempotency_key: job.job_id, profile, request });
const rejecting = (n = 1) => ({ run: async ({ generator }) => { for (let i = 0; i < n; i++) await generator('p', {}); throw new LocalOutputRejectedError('STRATEGY_OUTPUT_REQUIRES_REVIEW', 409, { stage: 'strategy' }); } });
const ok = async () => ({ text: 't', metadata: { model: 'm' } });

test('a returned strategy output rejected by deterministic local validation is a definitive non-charge with an internal cost allocation record', async () => {
  let calls = 0; const out = await submit(mk(async () => { calls++; return ok(); }, rejecting()));
  assert.equal(out.status, 'failed'); assert.equal(out.definitive, true); assert.equal(out.error_code, 'STRATEGY_OUTPUT_REQUIRES_REVIEW'); assert.equal(calls, 1, 'no redispatch');
  assert.deepEqual({ ...out.cost_allocation }, { policy: POLICY, kind: 'internal_absorbed_provider_cost', reason: 'strategy_output_rejected_locally', stage: 'strategy', rejection_code: 'STRATEGY_OUTPUT_REQUIRES_REVIEW', provider_calls_returned: 1, customer_debit: false, customer_release: true, automatic_retry: false, provider_model: 'm', job_id: job.job_id, tenant_id: 'tenant_a' });
  assert.ok(Object.isFrozen(out.cost_allocation));
});
test('with a ledger the marker is accepted (provider call returned) and a repeat never calls the provider again', async () => {
  const ledger = new InMemoryDispatchLedger(); let calls = 0; const gen = async () => { calls++; return ok(); };
  assert.equal((await submit(mk(gen, rejecting(), { ledger }))).status, 'failed'); assert.equal((await ledger.get({ tenantId: 'tenant_a', jobId: job.job_id })).state, 'accepted');
  await assert.rejects(submit(mk(gen, rejecting(), { ledger })), (e) => e.code === 'GENERATION_RECONCILIATION_REQUIRED'); assert.equal(calls, 1);
});
test('uncertain outcomes stay held: provider failure/timeout, a refusal after a returned call, a model mismatch, and any non-rejection error are never converted to a non-charge', async () => {
  const boom = async () => { throw new Error('deadline exceeded'); }; await assert.rejects(submit(mk(boom, rejecting())), /deadline/);
  let n = 0; const second = async () => { if (n++ === 0) return ok(); throw new Error('provider refused'); }; await assert.rejects(submit(mk(second, { run: async ({ generator }) => { await generator('a'); await generator('b'); throw new LocalOutputRejectedError('STRATEGY_OUTPUT_REQUIRES_REVIEW', 409, { stage: 'draft' }); } })), /provider refused/);
  await assert.rejects(submit(mk(async () => ({ text: 't', metadata: { model: 'other' } }), { run: async ({ generator }) => { const r = await generator('p'); if (r.metadata.model !== 'm') throw new QuoteError('PROVIDER_PROFILE_MISMATCH', 503); } })), (e) => e.code === 'PROVIDER_PROFILE_MISMATCH');
  await assert.rejects(submit(mk(ok, { run: async ({ generator }) => { await generator('p'); throw new QuoteError('STRATEGY_OUTPUT_REQUIRES_REVIEW', 409); } })), (e) => e.code === 'STRATEGY_OUTPUT_REQUIRES_REVIEW', 'an untyped (non-deterministic-local) error is not a confirmed rejection');
  const l = new InMemoryDispatchLedger(); await assert.rejects(submit(mk(boom, rejecting(), { ledger: l })), (e) => e.code === 'GENERATION_RECONCILIATION_REQUIRED'); assert.equal((await l.get({ tenantId: 'tenant_a', jobId: job.job_id })).state, 'ambiguous');
});
test('allocationFor refuses anything but a clean returned-call local rejection (no calls, a failed call, an outstanding call, wrong error type)', () => {
  const e = new LocalOutputRejectedError('X_REJECTED', 409, { stage: 'draft' });
  for (const calls of [null, { returned: 0, failed: 0, outstanding: 0 }, { returned: 1, failed: 1, outstanding: 0 }, { returned: 1, failed: 0, outstanding: 1 }]) assert.equal(allocationFor({ error: e, calls, job, profile }), null);
  assert.equal(allocationFor({ error: new Error('x'), calls: { returned: 1, failed: 0, outstanding: 0 }, job, profile }), null);
  assert.equal(allocationFor({ error: Object.assign(new QuoteError('X', 409), { deterministic: true }), calls: { returned: 1, failed: 0, outstanding: 0 }, job, profile }), null, 'only the typed error counts');
});
test('the real strategy stage handler raises the typed rejection for invalid strategy output and the typed error keeps the public 409 contract', async () => {
  const { StrategyStageHandler } = require('../src/strategy-workflows/stageHandler'); const h = new StrategyStageHandler();
  const p = { ...profile, content_dna: { customer_objective: 'sell' }, strategy_context: { previous: null }, provider_model: 'm' };
  await assert.rejects(h.run({ request, profile: p, context: { brand: {} }, generator: async () => ({ text: 'x', metadata: { model: 'm' } }), branding: {} }), (e) => e instanceof LocalOutputRejectedError && e.code === 'STRATEGY_OUTPUT_REQUIRES_REVIEW' && e.status === 409 && e.stage === 'strategy');
});
