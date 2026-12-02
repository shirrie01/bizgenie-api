'use strict';
// Test support (lane H): MOCKED payment and entitlement leg. Stripe is never imported, constructed or called.
// REAL: BillingService, InMemoryBillingRepository (event-based credit ledger, idempotency keys, reservation/debit/release), and
//   activatePaidBetaStandardV1 (the production activation helper). MOCKED (fixtures defined here only): the checkout session and the
//   payment-completed event. The policy id/credit costs below are synthetic fixtures, NOT approved prices or credit prices (C6/Section 10).
const { BillingService, InMemoryBillingRepository } = require('../../../src/billing');
const { activatePaidBetaStandardV1 } = require('../../../src/billing/paidBetaProvisioning');

const POLICY = Object.freeze({
  policy_id: 'paid-beta-standard-v1', plan_code: 'standard', policy_version: 1, status: 'active', included_monthly_credits: 60, bolt_on_eligible: false,
  effective_from: '2026-01-01T00:00:00.000Z',
  execution_costs: { 'text.standard': 1, 'image.normal': 2, 'image.premium': 4, 'video.normal': 6, 'video.premium': 9 },
});
const PERIOD = Object.freeze({ start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' });

class MockCheckout {
  constructor({ repository, billingService }) { Object.assign(this, { repository, billingService, sessions: new Map(), events: new Map(), stripeNetworkCalls: 0 }); }
  createSession({ tenantId, planCode = 'standard' }) {
    const id = `cs_mock_${String(this.sessions.size + 1).padStart(4, '0')}`;
    this.sessions.set(id, { id, tenantId, planCode, status: 'open' }); return { session_id: id, mode: 'mock', livemode: false };
  }
  // A mocked, already-"verified" payment-completed event. A replayed event id is acknowledged and changes nothing.
  async deliverCompleted({ eventId, sessionId }) {
    if (this.events.has(eventId)) return { ...this.events.get(eventId), replayed: true };
    const session = this.sessions.get(sessionId); if (!session) throw Object.assign(new Error('MOCK_CHECKOUT_SESSION_UNKNOWN'), { code: 'MOCK_CHECKOUT_SESSION_UNKNOWN' });
    const entitlementId = `entitlement_${session.tenantId}`;
    const grant = await activatePaidBetaStandardV1({ repository: this.repository, billingService: this.billingService, tenantId: session.tenantId, entitlementId, accountId: `account_${session.tenantId}`, periodStart: PERIOD.start, periodEnd: PERIOD.end });
    session.status = 'complete'; const out = { replayed: false, event_id: eventId, entitlement_id: entitlementId, grant_entry_id: grant.ledger_entry_id }; this.events.set(eventId, out); return out;
  }
}

function createBillingWorld({ now }) {
  let n = 0;
  const repository = new InMemoryBillingRepository({ policies: [POLICY], now, idFactory: () => `ledger_${String(++n).padStart(5, '0')}` });
  const billingService = new BillingService({ repository, now });
  const checkout = new MockCheckout({ repository, billingService });
  const registerProject = (tenantId, projectId) => repository.projects.set(projectId, { project_id: projectId, tenant_id: tenantId });
  // Entitled-but-unfunded tenant (account + active entitlement, no grant): used to prove insufficient credits block generation.
  const provisionUnfunded = async (tenantId) => repository.provisionPaidBetaStandardV1({ tenant_id: tenantId, entitlement_id: `entitlement_${tenantId}`, account_id: `account_${tenantId}`, reference_period_start: PERIOD.start, reference_period_end: PERIOD.end });
  // Server-side gate: reserve credits BEFORE producing anything, debit on success, release on failure. No entitlement or funds => nothing is produced.
  async function paidRun({ tenantId, projectId, executionClass, generationId, idempotencyKey, produce }) {
    const reservation = await billingService.createReservation({ tenantId, projectId, generationId, executionId: `${generationId}_exec`, transactionCorrelationId: `${generationId}_txn`, executionClass, idempotencyKey: `${idempotencyKey}_reserve` });
    let output;
    try { output = await produce(); } catch (error) { await billingService.releaseReservation({ tenantId, reservationEntryId: reservation.ledger_entry_id, idempotencyKey: `${idempotencyKey}_release` }); throw error; }
    const debit = await billingService.finalizeDebit({ tenantId, reservationEntryId: reservation.ledger_entry_id, idempotencyKey: `${idempotencyKey}_debit` });
    return { output, reservation, debit };
  }
  return { repository, billingService, checkout, registerProject, provisionUnfunded, paidRun, POLICY, PERIOD };
}
module.exports = { createBillingWorld, MockCheckout, POLICY };
