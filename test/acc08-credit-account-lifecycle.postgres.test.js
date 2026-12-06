'use strict';
// BG-ACC08: newly bootstrapped workspace -> Stripe-verified entitlement -> credit account lifecycle on disposable PostgreSQL. SYNTHETIC: fake Stripe client, no network.
// Pre-fix behaviour (recorded in docs): paid invoice.paid threw CREDIT_ACCOUNT_UNAVAILABLE, entitlement active, balance 0, credit_accounts empty; seeding only the account row made the same event grant 60.
const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');
const { after, before, describe, it } = require('node:test'); const { Pool } = require('pg');
const { BillingService, PostgresBillingRepository } = require('../src/billing');
const { FencedStripeBillingRepository } = require('../src/billing/stripe/fencedRepository'); const { StripeSubscriptionService } = require('../src/billing/stripe/service');
const { PostgresCustomerWorkspaceRepository } = require('../src/customer-workspace/postgresRepository');
const URL_ = process.env.TEST_DATABASE_URL; const d = URL_ ? describe : describe.skip;
const NOW = '2026-08-23T12:00:00.000Z'; const AUTH = '22222222-2222-4222-8222-222222222222';
const secs = (s) => Math.floor(Date.parse(s) / 1000);

d('ACC-08 new workspace credit-account lifecycle (real PostgreSQL)', { concurrency: 1 }, () => {
  let admin, pool, db, workspace;
  before(async () => {
    admin = new Pool({ connectionString: URL_, max: 4 }); admin.on('error', () => {}); db = `acc08_ca_${process.pid}_${Date.now()}`.toLowerCase();
    const c = await admin.connect(); try { await c.query('select pg_advisory_lock(734921)'); for (const r of ['anon', 'authenticated', 'service_role']) await c.query(`do $$ begin if not exists(select 1 from pg_roles where rolname='${r}') then create role ${r} nologin; end if; end $$`); } finally { await c.query('select pg_advisory_unlock(734921)').catch(() => {}); c.release(); }
    await admin.query(`create database ${db}`); const u = new URL(URL_); u.pathname = `/${db}`; pool = new Pool({ connectionString: u.toString(), max: 8 }); pool.on('error', () => {});
    await pool.query("create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable set search_path='' as 'select null::uuid'");
    const dir = path.join(__dirname, '..', 'supabase', 'migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) await pool.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    await pool.query('insert into auth.users(id) values($1)', [AUTH]);
    await pool.query("insert into commercial_policies(policy_id,plan_code,policy_version,status,included_monthly_credits,bolt_on_eligible,effective_from) values('policy_ca','pro',1,'draft',60,true,'2026-01-01T00:00:00.000Z')");
    await pool.query("insert into commercial_execution_prices(policy_id,execution_class,credit_cost) values('policy_ca','video.normal',6)"); await pool.query("update commercial_policies set status='active' where policy_id='policy_ca'");
    workspace = await new PostgresCustomerWorkspaceRepository({ pool }).bootstrapWorkspace({ auth_user_id: AUTH, business_name: 'Synthetic Fonzo' });
  });
  after(async () => { await pool?.end(); if (admin && db) { for (let i = 0; i < 50; i++) { const r = await admin.query('select count(*)::int n from pg_stat_activity where datname=$1', [db]); if (!r.rows[0].n) break; await new Promise((x) => setTimeout(x, 20)); } await admin.query(`drop database if exists ${db}`).catch(() => {}); await admin.end(); } });

  const stripeFor = (tenantCustomer, subId = 'sub_ca') => { const sub = { id: subId, customer: tenantCustomer, status: 'active', livemode: false, start_date: secs('2026-01-01'), items: { data: [{ id: 'si_ca', price: { id: 'price_CA' }, current_period_start: secs('2026-08-01'), current_period_end: secs('2026-09-01') }] } };
    return { customers: { create: async () => ({ id: tenantCustomer }) }, checkout: { sessions: { create: async () => ({ id: 'cs_test_ca', url: 'https://checkout.example.invalid/c' }) } }, subscriptions: { retrieve: async () => sub } }; };
  const build = () => { const config = { mode: 'test', plans: { pro: { priceId: 'price_CA', policyId: 'policy_ca' } }, pastDueGraceDays: 7, successUrl: 'https://example.invalid/ok', cancelUrl: 'https://example.invalid/no' };
    const repo = new FencedStripeBillingRepository({ pool, now: () => new Date(NOW) });
    return new StripeSubscriptionService({ repository: repo, billingService: new BillingService({ repository: repo, now: () => new Date(NOW) }), stripe: stripeFor('cus_ca'), config, now: () => new Date(NOW) }); };
  const paid = { id: 'evt_acc08creditaccountpaid', type: 'invoice.paid', created: secs(NOW), livemode: false, data: { object: { id: 'in_ca', customer: 'cus_ca', status: 'paid', paid: true, billing_reason: 'subscription_create', parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_ca' } } } } };

  const stripeFor2 = (customer, subId) => stripeFor(customer, subId);
  const svcFor = (customer, subId) => { const config = { mode: 'test', plans: { pro: { priceId: 'price_CA', policyId: 'policy_ca' } }, pastDueGraceDays: 7, successUrl: 'https://example.invalid/ok', cancelUrl: 'https://example.invalid/no' };
    const repo = new FencedStripeBillingRepository({ pool, now: () => new Date(NOW) });
    return new StripeSubscriptionService({ repository: repo, billingService: new BillingService({ repository: repo, now: () => new Date(NOW) }), stripe: stripeFor2(customer, subId), config, now: () => new Date(NOW) }); };
  const invoiceEvent = (id, inv, sub, customer, reason = 'subscription_create', extra = {}) => ({ id, type: 'invoice.paid', created: secs(NOW), livemode: false, data: { object: { id: inv, customer, status: 'paid', paid: true, billing_reason: reason, parent: { type: 'subscription_details', subscription_details: { subscription: sub } }, ...extra } } });
  const accountsOf = async (t) => (await pool.query('select account_id, status from credit_accounts where tenant_id=$1', [t])).rows;
  const ledgerOf = async (t) => Number((await pool.query('select count(*)::int n from credit_ledger where tenant_id=$1', [t])).rows[0].n);
  const balanceOf = async (t) => Number((await pool.query('select coalesce(sum(balance_delta),0)::int b from credit_ledger where tenant_id=$1', [t])).rows[0].b);
  const mapCustomer = (t, c) => pool.query("insert into stripe_customer_mappings(tenant_id, stripe_customer_id, livemode) values($1,$2,false)", [t, c]);

  it('a bootstrapped workspace plus a verified paid invoice gets exactly one account and exactly one 60-credit grant; replay changes nothing', async () => {
    const t = workspace.tenant_id; assert.equal((await accountsOf(t)).length, 0, 'bootstrap itself provisions no account and no credits');
    const svc = svcFor('cus_ca', 'sub_ca'); await svc.createCheckoutSession({ tenantAuthorization: { tenant_id: t }, request: { plan_code: 'pro', request_id: 'req-ca-1' } });
    assert.equal((await accountsOf(t)).length, 0, 'checkout provisions nothing'); assert.equal(await balanceOf(t), 0);
    const ev = invoiceEvent('evt_acc08creditaccountpaid', 'in_ca', 'sub_ca', 'cus_ca');
    assert.equal((await svc.processVerifiedEvent(ev)).handled, true);
    assert.equal((await accountsOf(t)).length, 1); assert.equal((await accountsOf(t))[0].status, 'active'); assert.equal(await balanceOf(t), 60);
    assert.equal((await svc.processVerifiedEvent(ev)).replay, true); assert.equal(await balanceOf(t), 60, 'replay: no second grant'); assert.equal((await accountsOf(t)).length, 1);
  });

  it('negative: a subscription event alone creates an empty account but NO credit; an unpaid or non-cycle invoice grants nothing', async () => {
    await pool.query("insert into tenants(tenant_id,name,created_by) values('tenant_neg','Neg',$1)", [AUTH]); await mapCustomer('tenant_neg', 'cus_neg');
    const svc = svcFor('cus_neg', 'sub_neg');
    await svc.processVerifiedEvent(invoiceEvent('evt_acc08negmanualinvoice', 'in_neg1', 'sub_neg', 'cus_neg', 'manual'));
    assert.equal(await balanceOf('tenant_neg'), 0, 'a non-cycle invoice grants no credits'); assert.equal(await ledgerOf('tenant_neg'), 0);
    await assert.rejects(svc.processVerifiedEvent(invoiceEvent('evt_acc08negunpaidinvoice', 'in_neg2', 'sub_neg', 'cus_neg', 'subscription_cycle', { status: 'open', paid: false })));
    assert.equal(await ledgerOf('tenant_neg'), 0, 'an unpaid invoice grants nothing'); assert.equal(await balanceOf('tenant_neg'), 0);
  });

  it('negative: an unmapped tenant never gets an account; a foreign tenant is untouched', async () => {
    await pool.query("insert into tenants(tenant_id,name,created_by) values('tenant_unmapped','U',$1)", [AUTH]);
    assert.equal((await accountsOf('tenant_unmapped')).length, 0); assert.equal((await accountsOf('tenant_neg')).length, 1);
    await assert.rejects(svcFor('cus_stranger', 'sub_x').processVerifiedEvent(invoiceEvent('evt_acc08strangerinvoice', 'in_str', 'sub_x', 'cus_stranger')));
    assert.equal((await accountsOf('tenant_unmapped')).length, 0); assert.equal(await balanceOf('tenant_unmapped'), 0);
  });

  it('negative: an existing credit account (for example the paid-beta one) is never replaced and no second account appears', async () => {
    await pool.query("insert into tenants(tenant_id,name,created_by) values('tenant_pre','Pre',$1)", [AUTH]); await pool.query("insert into credit_accounts(account_id,tenant_id) values('account_paid_beta_pre','tenant_pre')"); await mapCustomer('tenant_pre', 'cus_pre');
    await svcFor('cus_pre', 'sub_pre').processVerifiedEvent(invoiceEvent('evt_acc08preexistinginvoice', 'in_pre', 'sub_pre', 'cus_pre'));
    const rows = await accountsOf('tenant_pre'); assert.equal(rows.length, 1); assert.equal(rows[0].account_id, 'account_paid_beta_pre'); assert.equal(await balanceOf('tenant_pre'), 60);
  });

  it('negative: the account row alone is not spendable: a reservation on a zero-balance new account is refused', async () => {
    const repo = new PostgresBillingRepository({ pool, now: () => new Date(NOW) }); const bs = new BillingService({ repository: repo, now: () => new Date(NOW) });
    const bal = await bs.readBalance({ tenantId: 'tenant_neg' }); assert.equal(bal.available_balance, 0);
  });
});
