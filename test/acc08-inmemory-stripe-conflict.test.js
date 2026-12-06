"use strict";
// BG-ACC08 regression: a rejected conflicting Stripe subscription must leave the in-memory repository completely unchanged (no new credit account, mapping, entitlement or ledger).
const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { InMemoryBillingRepository, StripeBillingConflictError } = require("../src/billing");

const NOW = "2026-08-20T12:00:00.000Z";
const policy = { policy_id: "policy_standard_v1", plan_code: "standard", policy_version: 1, status: "active", included_monthly_credits: 10, bolt_on_eligible: true, effective_from: "2026-01-01T00:00:00.000Z", execution_costs: { "text.standard": 1 } };
const ent = (o = {}) => ({ entitlement_id: "entitlement_tenant_a", tenant_id: "tenant_a", policy_id: "policy_standard_v1", plan_code: "standard", status: "active", starts_at: "2026-01-01T00:00:00.000Z", reference_period_start: "2026-08-01T00:00:00.000Z", reference_period_end: "2026-09-01T00:00:00.000Z", included_monthly_credit_grant: 10, ...o });
const input = (o = {}) => ({ tenant_id: "tenant_a", stripe_subscription_id: "sub_new", stripe_customer_id: "cus_a", stripe_price_id: "price_a", stripe_status: "active", entitlement_status: "active", policy_id: "policy_standard_v1", plan_code: "standard", livemode: false, event_id: "evt_acc08conflict1", event_created: 1787227200, starts_at: "2026-01-01T00:00:00.000Z", ends_at: null, reference_period_start: "2026-08-01T00:00:00.000Z", reference_period_end: "2026-09-01T00:00:00.000Z", included_monthly_credit_grant: 10, cancellation_effective_at: null, grace_ends_at: null, ...o });
async function repo(entitlements) {
  const r = new InMemoryBillingRepository({ policies: [policy, { ...policy, policy_id: "policy_other_v1", plan_code: "other" }], entitlements, now: () => new Date(NOW), entitlementIdFactory: () => "entitlement_new" });
  await r.createStripeCustomerMapping({ tenant_id: "tenant_a", stripe_customer_id: "cus_a", livemode: false });
  return r;
}
const snapshot = (r) => JSON.stringify({ accounts: [...r.accountsByTenant.entries()], byId: [...r.accountsById.entries()], subs: [...r.stripeSubscriptions.entries()], ents: r.entitlements, ledger: r.listLedger("tenant_a") });

describe("ACC08 in-memory Stripe conflict leaves no partial mutation", () => {
  it("a second serving entitlement conflict (STRIPE_BILLING_CONFLICT) creates no account, mapping or entitlement change", async () => {
    const r = await repo([ent({ policy_id: "policy_other_v1", plan_code: "other" })]);
    assert.equal(r.accountsByTenant.has("tenant_a"), false);
    const before = snapshot(r);
    assert.throws(() => r.applyStripeSubscriptionState(input()), (e) => e instanceof StripeBillingConflictError && e.code === "STRIPE_BILLING_CONFLICT");
    assert.equal(snapshot(r), before, "state unchanged after the rejected conflict");
    assert.equal(r.accountsByTenant.has("tenant_a"), false);
  });

  it("a subscription already bound to another tenant's entitlement conflicts and creates no account for the caller", async () => {
    const r = await repo([ent({ entitlement_id: "entitlement_tenant_b", tenant_id: "tenant_b", stripe_subscription_ref: "sub_new" })]);
    const before = snapshot(r);
    assert.throws(() => r.applyStripeSubscriptionState(input()), StripeBillingConflictError);
    assert.equal(snapshot(r), before); assert.equal(r.accountsByTenant.has("tenant_a"), false);
  });

  it("control: a valid first subscription still creates exactly one zero-balance account and no ledger entry", async () => {
    const r = await repo([]);
    const out = r.applyStripeSubscriptionState(input());
    assert.equal(out.stale, false); assert.equal(r.accountsByTenant.size, 1);
    assert.equal(r.listLedger("tenant_a").length, 0);
    r.applyStripeSubscriptionState(input({ event_id: "evt_acc08conflict2", event_created: 1787227300 }));
    assert.equal(r.accountsByTenant.size, 1, "idempotent: no second account");
  });
});
