'use strict';

// ACC-01 Lane Y: review conditions G1 and G2 for Codex PR #291. Additive only.
//
// G1: GenerationBillingOrchestrator keeps per-process state (this.states), so a
// second execute of the same job on ONE orchestrator is deduped by that state,
// not by the ledger. These tests drive a FRESH orchestrator (state lost, as after
// a restart or a second worker) over the same repository and prove the ledger
// idempotency key is deterministic, so a replay cannot double-reserve or double-debit.
// G2: the monthly-grant idempotency key built in src/billing/stripe/service.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const Stripe = require('stripe');
const { BillingService, InMemoryBillingRepository, StripeSubscriptionService } = require('../src/billing');
const { GenerationBillingOrchestrator } = require('../src/generation-billing');
const { financialIdempotencyKey } = require('../src/generation-billing/service');
const { freezeGenerationJob } = require('../src/generation-jobs');

const NOW = '2026-08-23T08:00:00.000Z';
const JOB_ID = '11111111-2222-4333-8444-555555555555';

function job(overrides = {}) {
  return freezeGenerationJob({
    job_id: JOB_ID,
    tenant_id: 'tenant_a',
    project_id: 'project_a',
    execution_class: 'text.standard',
    actor_correlation: { kind: 'customer', auth_user_id: '11111111-1111-4111-8111-111111111111' },
    request_correlation_id: 'request_correlation_001',
    idempotency_key: 'customer_request_001',
    created_at: NOW,
    allowed_scopes: ['generation:execute'],
    ...overrides,
  });
}

async function fixture() {
  const repository = new InMemoryBillingRepository({
    policies: [{ policy_id: 'p1', plan_code: 'test_plan', policy_version: 1, status: 'active', included_monthly_credits: 100, bolt_on_eligible: true, effective_from: '2026-01-01T00:00:00.000Z', execution_costs: { 'text.standard': 3 } }],
    entitlements: [{ entitlement_id: 'ent_a', tenant_id: 'tenant_a', policy_id: 'p1', plan_code: 'test_plan', status: 'active', starts_at: '2026-01-01T00:00:00.000Z', reference_period_start: '2026-08-01T00:00:00.000Z', reference_period_end: '2026-09-01T00:00:00.000Z', included_monthly_credit_grant: 100 }],
    accounts: [{ account_id: 'acc_a', tenant_id: 'tenant_a', status: 'active', created_at: '2026-01-01T00:00:00.000Z' }],
    projects: [{ project_id: 'project_a', tenant_id: 'tenant_a' }],
    now: () => new Date(NOW),
  });
  const billingService = new BillingService({ repository, now: () => new Date(NOW) });
  await billingService.adjustCredits({ tenantId: 'tenant_a', amount: 100, direction: 'credit', transactionCorrelationId: 'fund', idempotencyKey: 'fund' });
  // Records the idempotency key of every financial call without changing behaviour.
  const keys = [];
  for (const method of ['createReservation', 'finalizeDebit', 'releaseReservation']) {
    const original = billingService[method].bind(billingService);
    billingService[method] = (input, ...options) => { keys.push([method, input.idempotencyKey]); return original(input, ...options); };
  }
  return { repository, billingService, keys };
}

const types = (repository) => repository.listLedger('tenant_a').map((e) => e.entry_type);

test('G1: financialIdempotencyKey is a pure, deterministic function of (operation, job id)', () => {
  const a = financialIdempotencyKey('debit', JOB_ID);
  assert.equal(financialIdempotencyKey('debit', JOB_ID), a);
  assert.match(a, /^generation:debit:[a-f0-9]{64}$/);
  const all = new Set(['reserve', 'debit', 'release', 'refund'].map((op) => financialIdempotencyKey(op, JOB_ID)));
  assert.equal(all.size, 4, 'each operation has a distinct key');
  assert.notEqual(financialIdempotencyKey('debit', '99999999-2222-4333-8444-555555555555'), a);
});

test('G1: a fresh orchestrator replaying a settled job (state lost) does not double reserve or double debit', async () => {
  const f = await fixture();
  const first = new GenerationBillingOrchestrator({ billingService: f.billingService });
  let providerCalls = 0;
  const operation = async () => { providerCalls += 1; return { ok: true }; };
  await first.execute({ job: job(), expectedExecutionClass: 'text.standard', operation });
  const before = f.repository.listLedger('tenant_a');
  const balanceBefore = await f.billingService.readBalance({ tenantId: 'tenant_a' });
  assert.equal(before.filter((e) => e.entry_type === 'debit').length, 1);

  // Replay bypassing the first orchestrator's own state dedupe.
  const second = new GenerationBillingOrchestrator({ billingService: f.billingService });
  await assert.rejects(second.execute({ job: job(), expectedExecutionClass: 'text.standard', operation }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });

  assert.deepEqual(f.repository.listLedger('tenant_a'), before, 'ledger unchanged by the replay');
  assert.deepEqual(await f.billingService.readBalance({ tenantId: 'tenant_a' }), balanceBefore);
  assert.equal(types(f.repository).filter((t) => t === 'reservation').length, 1);
  assert.equal(types(f.repository).filter((t) => t === 'debit').length, 1);
  // The same deterministic keys were presented by both orchestrators.
  const byMethod = (m) => f.keys.filter(([n]) => n === m).map(([, k]) => k);
  assert.equal(byMethod('createReservation').length, 2);
  assert.equal(new Set(byMethod('createReservation')).size, 1);
  assert.equal(byMethod('createReservation')[0], financialIdempotencyKey('reserve', JOB_ID));
  assert.equal(new Set(byMethod('finalizeDebit')).size, 1);
  assert.equal(byMethod('finalizeDebit')[0], financialIdempotencyKey('debit', JOB_ID));
  assert.equal(providerCalls, 1, 'the restarted process cannot invoke the provider');
});

test('G1: a fresh orchestrator replaying a released (failed) job does not double release', async () => {
  const f = await fixture();
  const failing = async () => { throw new Error('provider failed'); };
  const first = new GenerationBillingOrchestrator({ billingService: f.billingService, logger: { error() {} } });
  await assert.rejects(first.execute({ job: job(), expectedExecutionClass: 'text.standard', operation: failing }));
  const before = f.repository.listLedger('tenant_a');
  assert.equal(before.filter((e) => e.entry_type === 'reservation_release').length, 1);
  const second = new GenerationBillingOrchestrator({ billingService: f.billingService, logger: { error() {} } });
  await assert.rejects(second.execute({ job: job(), expectedExecutionClass: 'text.standard', operation: failing }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
  assert.deepEqual(f.repository.listLedger('tenant_a'), before);
  const releaseKeys = f.keys.filter(([n]) => n === 'releaseReservation').map(([, k]) => k);
  assert.ok(releaseKeys.length >= 1);
  assert.deepEqual([...new Set(releaseKeys)], [financialIdempotencyKey('release', JOB_ID)]);
});

test('FD-01: concurrent workers cannot dispatch again while the original response is pending', async () => {
  const f = await fixture();
  const submitters = Array.from({ length: 2 }, () => new GenerationBillingOrchestrator({ billingService: f.billingService }));
  let calls = 0;
  let accepted;
  let complete;
  const acceptance = new Promise(resolve => { accepted = resolve; });
  const response = new Promise(resolve => { complete = resolve; });
  const input = { job: job(), expectedExecutionClass: 'text.standard', operation: async () => {
    calls++;
    accepted();
    return response;
  } };
  const first = submitters[0].execute(input);
  await acceptance;
  await assert.rejects(submitters[1].execute(input), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
  assert.equal(calls, 1);
  assert.equal(types(f.repository).filter(type => type === 'debit').length, 0);
  complete({ status: 'completed' });
  await first;
  const callbacks = Array.from({ length: 2 }, () => new GenerationBillingOrchestrator({ billingService: f.billingService }));
  await Promise.all(callbacks.map(worker => worker.settleSuccessfulExecution({ job: job() })));
  assert.equal(calls, 1);
  assert.equal(types(f.repository).filter(type => type === 'debit').length, 1);
});

test('FD-01: a durable pre-dispatch reservation alone cannot prove the provider was never called', async () => {
  const f = await fixture();
  const stopped = new GenerationBillingOrchestrator({ billingService: f.billingService });
  await stopped.reserve(stopped.stateFor(job()));
  let calls = 0;
  const restarted = new GenerationBillingOrchestrator({ billingService: f.billingService });
  await assert.rejects(restarted.beginExecution({
    job: job(), expectedExecutionClass: 'text.standard', operation: async () => { calls++; },
  }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
  assert.equal(calls, 0);
  assert.deepEqual(types(f.repository), ['admin_adjustment', 'reservation']);
});

test('FD-01: a lost provider response marked ambiguous keeps credits reserved and blocks a second submission', async () => {
  const { GenerationReconciliationRequiredError } = require('../src/generation-billing/errors');
  const f = await fixture();
  let calls = 0;
  const input = { job: job(), expectedExecutionClass: 'text.standard', operation: async () => {
    calls++;
    throw new GenerationReconciliationRequiredError();
  } };
  for (let attempt = 0; attempt < 2; attempt++) {
    const worker = new GenerationBillingOrchestrator({ billingService: f.billingService });
    await assert.rejects(worker.execute(input), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
  }
  assert.equal(calls, 1);
  assert.deepEqual(types(f.repository), ['admin_adjustment', 'reservation']);
});

// ---- G2 -------------------------------------------------------------------
const PERIOD_START = 1785542400;
function stripeFixture() {
  const repository = new InMemoryBillingRepository({
    policies: [{ policy_id: 'policy_standard_v1', plan_code: 'standard', policy_version: 1, status: 'active', included_monthly_credits: 10, bolt_on_eligible: true, effective_from: '2026-01-01T00:00:00.000Z', execution_costs: { 'text.standard': 1 } }],
    entitlements: [{ entitlement_id: 'ent_t', tenant_id: 'tenant_a', policy_id: 'policy_standard_v1', plan_code: 'standard', status: 'active', starts_at: '2026-01-01T00:00:00.000Z', reference_period_start: '2026-08-01T00:00:00.000Z', reference_period_end: '2026-09-01T00:00:00.000Z', included_monthly_credit_grant: 10 }],
    accounts: [{ account_id: 'acc_t', tenant_id: 'tenant_a', status: 'active', created_at: '2026-01-01T00:00:00.000Z' }],
    now: () => new Date('2026-08-20T12:00:00.000Z'),
  });
  const billingService = new BillingService({ repository, now: () => new Date('2026-08-20T12:00:00.000Z') });
  const sub = {
    id: 'sub_launch_001', object: 'subscription', customer: 'cus_tenant_a', status: 'active', created: 1767225600, start_date: 1767225600,
    cancel_at: null, cancel_at_period_end: false, ended_at: null, canceled_at: null,
    items: { data: [{ id: 'si_1', current_period_start: PERIOD_START, current_period_end: 1788220800, price: { id: 'price_StandardTest' } }] },
  };
  const service = new StripeSubscriptionService({
    stripe: { webhooks: new Stripe('sk_test_offline_only', { apiVersion: Stripe.API_VERSION }).webhooks, subscriptions: { retrieve: async () => sub } },
    repository,
    billingService,
    config: { mode: 'test', secretKey: 'sk_test_offline_only', webhookSecret: 'whsec_test_secret_123', successUrl: 'https://app.bizgenie.test/s', cancelUrl: 'https://app.bizgenie.test/c', pastDueGraceDays: 7, plans: { standard: { priceId: 'price_StandardTest', policyId: 'policy_standard_v1' } } },
    now: () => new Date('2026-08-20T12:00:00.000Z'),
  });
  return { repository, service, billingService };
}

test('G2: the monthly grant idempotency key is deterministic across deliveries and distinct events', async () => {
  const f = stripeFixture();
  await f.repository.createStripeCustomerMapping({ tenant_id: 'tenant_a', stripe_customer_id: 'cus_tenant_a', livemode: false });
  const presented = [];
  const original = f.billingService.grantMonthlyCredits.bind(f.billingService);
  f.billingService.grantMonthlyCredits = (input) => { presented.push(input.idempotencyKey); return original(input); };
  const invoice = { id: 'in_launch_001', object: 'invoice', customer: 'cus_tenant_a', paid: true, status: 'paid', billing_reason: 'subscription_cycle', parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_launch_001' } } };
  const ev = (id) => ({ id, object: 'event', type: 'invoice.paid', created: 1787227260, livemode: false, data: { object: invoice } });
  await f.service.processVerifiedEvent(ev('evt_a'));
  await f.service.processVerifiedEvent(ev('evt_b'));
  await f.service.processVerifiedEvent(ev('evt_c'));
  assert.ok(presented.length >= 2);
  assert.deepEqual([...new Set(presented)], [`monthly:sub_launch_001:${PERIOD_START}`]);
  assert.equal(f.repository.listLedger('tenant_a').filter((e) => e.entry_type === 'monthly_grant').length, 1);
});
