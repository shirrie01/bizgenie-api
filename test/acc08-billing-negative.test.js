const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const request = require("supertest");
const Stripe = require("stripe");
const { createApp } = require("../index");
const { GenerationBillingOrchestrator } = require("../src/generation-billing");
const { freezeGenerationJob } = require("../src/generation-jobs");
const { requestSchema: quoteRequestSchema } = require("../src/generation-quotes/service");
const { MonthlyProviderSpend } = require("../src/provider-spend");
const { admitProviderDispatch, withProviderJob } = require("../src/provider-spend/dispatch");
const {
  AuthenticationRequiredError,
  InMemoryAuthorizationRepository,
} = require("../src/authorization");
const {
  BillingService,
  InMemoryBillingRepository,
  STRIPE_API_VERSION,
  STRIPE_SDK_VERSION,
  StripeBillingConflictError,
  StripeBillingResourceUnavailableError,
  StripeEnvironmentMismatchError,
  StripeSubscriptionService,
  loadStripeBillingConfig,
  mapStripeStatus,
} = require("../src/billing");

const NOW = "2026-08-20T12:00:00.000Z";
const EVENT_CREATED = 1787227200;
const PERIOD_START = 1785542400;
const PERIOD_END = 1788220800;
const WEBHOOK_SECRET = "whsec_test_secret_123";
const USER_A = "11111111-1111-4111-8111-111111111111";

function policy(overrides = {}) {
  return {
    policy_id: "policy_standard_v1",
    plan_code: "standard",
    policy_version: 1,
    status: "active",
    included_monthly_credits: 10,
    bolt_on_eligible: true,
    effective_from: "2026-01-01T00:00:00.000Z",
    execution_costs: { "text.standard": 1 },
    ...overrides,
  };
}

function entitlement(overrides = {}) {
  return {
    entitlement_id: "entitlement_tenant_a",
    tenant_id: "tenant_a",
    policy_id: "policy_standard_v1",
    plan_code: "standard",
    status: "active",
    starts_at: "2026-01-01T00:00:00.000Z",
    reference_period_start: "2026-08-01T00:00:00.000Z",
    reference_period_end: "2026-09-01T00:00:00.000Z",
    included_monthly_credit_grant: 10,
    ...overrides,
  };
}

function subscription(overrides = {}) {
  return {
    id: "sub_launch_001",
    object: "subscription",
    customer: "cus_tenant_a",
    status: "active",
    created: 1767225600,
    start_date: 1767225600,
    cancel_at: null,
    cancel_at_period_end: false,
    ended_at: null,
    canceled_at: null,
    items: {
      data: [{
        id: "si_launch_001",
        current_period_start: PERIOD_START,
        current_period_end: PERIOD_END,
        price: { id: "price_StandardTest" },
      }],
    },
    ...overrides,
  };
}

function event(type, object, overrides = {}) {
  return {
    id: `evt_${type.replaceAll(".", "_")}_001`,
    object: "event",
    type,
    created: EVENT_CREATED,
    livemode: false,
    data: { object },
    ...overrides,
  };
}

function invoice(overrides = {}) {
  return {
    id: "in_launch_001",
    object: "invoice",
    customer: "cus_tenant_a",
    paid: true,
    status: "paid",
    billing_reason: "subscription_cycle",
    parent: {
      type: "subscription_details",
      subscription_details: { subscription: "sub_launch_001" },
    },
    ...overrides,
  };
}

function setup({ policies, entitlements, projects, config: configOverrides } = {}) {
  let ledgerId = 1;
  const repository = new InMemoryBillingRepository({
    policies: policies || [policy()],
    entitlements: entitlements || [entitlement()],
    projects,
    accounts: [{
      account_id: "account_tenant_a",
      tenant_id: "tenant_a",
      status: "active",
      created_at: "2026-01-01T00:00:00.000Z",
    }],
    now: () => new Date(NOW),
    idFactory: () => `ledger_stripe_${ledgerId++}`,
    entitlementIdFactory: () => "entitlement_from_stripe",
  });
  const billingService = new BillingService({ repository, now: () => new Date(NOW) });
  const verifier = new Stripe("sk_test_offline_only", { apiVersion: Stripe.API_VERSION });
  const calls = { customers: [], sessions: [], retrieves: [] };
  const sessionsByIdempotencyKey = new Map();
  let retrievedSubscription = subscription();
  const stripe = {
    webhooks: verifier.webhooks,
    customers: {
      create: async (...args) => {
        calls.customers.push(args);
        return { id: "cus_tenant_a" };
      },
    },
    checkout: {
      sessions: {
        create: async (...args) => {
          calls.sessions.push(args);
          const key = args[1]?.idempotencyKey;
          if (!key) throw new Error("Checkout requires an idempotency key");
          if (!sessionsByIdempotencyKey.has(key)) {
            const number = String(sessionsByIdempotencyKey.size + 1).padStart(3, "0");
            sessionsByIdempotencyKey.set(key, {
              id: `cs_test_launch_${number}`,
              url: "https://checkout.stripe.test/session",
            });
          }
          return sessionsByIdempotencyKey.get(key);
        },
      },
    },
    subscriptions: {
      retrieve: async (id) => {
        calls.retrieves.push(id);
        return retrievedSubscription;
      },
    },
  };
  const config = {
    mode: "test",
    secretKey: "sk_test_offline_only",
    webhookSecret: WEBHOOK_SECRET,
    successUrl: "https://app.bizgenie.test/billing/checkout/success",
    cancelUrl: "https://app.bizgenie.test/billing/checkout/cancel",
    pastDueGraceDays: 7,
    plans: {
      standard: {
        priceId: "price_StandardTest",
        policyId: "policy_standard_v1",
      },
    },
    ...configOverrides,
  };
  const service = new StripeSubscriptionService({
    stripe,
    repository,
    billingService,
    config,
    now: () => new Date(NOW),
  });
  return {
    billingService,
    calls,
    config,
    repository,
    service,
    setRetrievedSubscription(value) { retrievedSubscription = value; },
    verifier,
  };
}

async function mapCustomer(repository, tenantId = "tenant_a", customerId = "cus_tenant_a") {
  return repository.createStripeCustomerMapping({
    tenant_id: tenantId,
    stripe_customer_id: customerId,
    livemode: false,
  });
}

describe("ACC08 negative billing: paid-invoice events after cancellation", () => {
  it("does not grant monthly credits for a later-period invoice.paid once the subscription is cancelled", async () => {
    const { repository, service, setRetrievedSubscription } = setup();
    await mapCustomer(repository);
    await service.processVerifiedEvent(event("customer.subscription.created", subscription()));
    const first = await service.processVerifiedEvent(event("invoice.paid", invoice(), { id: "evt_acc08_paid_1", created: EVENT_CREATED + 60 }));
    assert.equal(first.monthly_grant_applied, true);
    const cancelled = subscription({ status: "canceled", ended_at: EVENT_CREATED + 120, canceled_at: EVENT_CREATED + 120 });
    setRetrievedSubscription(cancelled);
    await service.processVerifiedEvent(event("customer.subscription.deleted", cancelled, { id: "evt_acc08_deleted", created: EVENT_CREATED + 120 }));
    const nextPeriod = subscription({
      status: "canceled", ended_at: EVENT_CREATED + 120, canceled_at: EVENT_CREATED + 120,
      items: { data: [{ id: "si_launch_001", current_period_start: PERIOD_END, current_period_end: PERIOD_END + 2678400, price: { id: "price_StandardTest" } }] },
    });
    setRetrievedSubscription(nextPeriod);
    let outcome;
    try { outcome = await service.processVerifiedEvent(event("invoice.paid", invoice(), { id: "evt_acc08_paid_late", created: EVENT_CREATED + 300 })); } catch (error) { outcome = { rejected: error.name }; }
    assert.notEqual(outcome.monthly_grant_applied, true, JSON.stringify(outcome));
    assert.equal(repository.listLedger("tenant_a").length, 1, "no second monthly grant after cancellation");
  });

  it("does not let an invoice for another customer's subscription grant credits to this tenant", async () => {
    const { repository, service, setRetrievedSubscription } = setup();
    await mapCustomer(repository);
    await service.processVerifiedEvent(event("customer.subscription.created", subscription()));
    setRetrievedSubscription(subscription({ customer: "cus_other" }));
    await assert.rejects(service.processVerifiedEvent(event("invoice.paid", invoice(), { id: "evt_acc08_mismatch", created: EVENT_CREATED + 90 })));
    assert.equal(repository.listLedger("tenant_a").length, 0);
  });
});
