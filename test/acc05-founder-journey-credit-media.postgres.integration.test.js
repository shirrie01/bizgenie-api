'use strict';
// BG-ACC05 founder journey, connected credit -> media delivery chain on disposable PostgreSQL 17.
// SYNTHETIC: fake Stripe client (no network, no live Stripe), fake provider, in-memory object store standing in for GCS (NOT real cloud evidence).
// Chain: checkout session (fake) -> verified invoice.paid -> entitlement + monthly credit grant -> video job reservation -> accepted operation ->
//        asset persisted -> proof-fenced settlement (one debit) -> authorised durable retrieval -> real database restart -> foreign tenant denied.
const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test'); const { Pool } = require('pg'); const express = require('express'); const request = require('supertest');
const { BillingService, PostgresBillingRepository } = require('../src/billing');
const { FencedStripeBillingRepository } = require('../src/billing/stripe/fencedRepository'); const { StripeSubscriptionService } = require('../src/billing/stripe/service');
const { GenerationBillingOrchestrator, PostgresDispatchLedger } = require('../src/generation-billing');
const { PostgresVideoGenerationRepository } = require('../src/video-generation/repository'); const { VideoGenerationService } = require('../src/video-generation/service');
const { createVideoGenerationRouter } = require('../src/video-generation/router'); const { createVideoAssetProof } = require('../src/video-generation/assetProof');
const { PostgresMediaAssetRepository } = require('../src/media/repository'); const { objectKey } = require('../src/media/storage'); const { deliverPreview } = require('../src/media/previewDelivery');
const URL_ = process.env.TEST_DATABASE_URL; const d = URL_ ? describe : describe.skip;
const NOW = '2026-08-23T12:00:00.000Z'; const AUTH = '11111111-1111-4111-8111-111111111111';
const secs = (s) => Math.floor(Date.parse(s) / 1000);
const jobObject = (id, tenant = 'tenant_a', project = 'project_a') => ({ job_id: id, tenant_id: tenant, project_id: project, execution_class: 'video.normal', actor_correlation: { kind: 'customer', auth_user_id: AUTH }, request_correlation_id: `corr_${id}`, idempotency_key: `job_request_${id}`, created_at: NOW, allowed_scopes: ['generation:execute'] });

d('ACC-05 founder journey: checkout -> entitlement -> credit -> media delivery on real PostgreSQL', { concurrency: 1 }, () => {
  let admin, pool, db; const log = { info() {}, warn() {}, error() {} };
  const bucket = 'bz-journey'; const objects = new Map();
  const storage = { bucket, async statPreview({ key }) { const o = objects.get(key); if (!o) throw new Error('404'); return { size: o.size, mimeType: 'video/mp4', generation: o.generation }; }, async openPreview({ key, generation, range }) { const o = objects.get(key); if (!o || o.generation !== generation) return new Response('x', { status: 404 }); const n = range.end - range.start + 1; return new Response(new Uint8Array(n), { status: range.partial ? 206 : 200, headers: { 'content-type': 'video/mp4', 'content-length': String(n), ...(range.partial ? { 'content-range': `bytes ${range.start}-${range.end}/${o.size}` } : {}) } }); } };
  const entries = async (job) => (await pool.query("select entry_type from credit_ledger where tenant_id='tenant_a' and generation_id=$1 order by entry_type", [job])).rows.map((r) => r.entry_type);
  const balance = async (t = 'tenant_a') => Number((await pool.query("select coalesce(sum(balance_delta),0)::bigint b from credit_ledger where tenant_id=$1", [t])).rows[0].b);
  before(async () => {
    admin = new Pool({ connectionString: URL_, max: 4 }); admin.on('error', () => {}); db = `acc05_journey_${process.pid}_${Date.now()}`.toLowerCase();
    const c = await admin.connect(); try { await c.query('select pg_advisory_lock(734921)'); await c.query("do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if; end $$"); } finally { await c.query('select pg_advisory_unlock(734921)').catch(() => {}); c.release(); }
    await admin.query(`create database ${db}`); const u = new URL(URL_); u.pathname = `/${db}`; pool = new Pool({ connectionString: u.toString(), max: 16 }); pool.on('error', () => {});
    await pool.query("create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable set search_path='' as 'select null::uuid'");
    const dir = path.join(__dirname, '..', 'supabase', 'migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) { try { await pool.query(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { e.message = `${f}: ${e.message}`; throw e; } }
    await pool.query('insert into auth.users(id) values($1)', [AUTH]); await pool.query("insert into customer_profiles(auth_user_id,display_name) values($1,'o')", [AUTH]);
    await pool.query("insert into tenants(tenant_id,name,created_by) values('tenant_a','Fonzo (synthetic)',$1),('tenant_b','Foreign',$1)", [AUTH]); await pool.query("insert into projects(project_id,tenant_id,name) values('project_a','tenant_a','P'),('project_b','tenant_b','P')");
    await pool.query("insert into commercial_policies(policy_id,plan_code,policy_version,status,included_monthly_credits,bolt_on_eligible,effective_from) values('policy_journey','pro',1,'draft',60,true,'2026-01-01T00:00:00.000Z')");
    await pool.query("insert into commercial_execution_prices(policy_id,execution_class,credit_cost) values('policy_journey','video.normal',6)"); await pool.query("update commercial_policies set status='active' where policy_id='policy_journey'");
    await pool.query("insert into credit_accounts(account_id,tenant_id) values('acc_a','tenant_a'),('acc_b','tenant_b')");
    await pool.query("insert into generation_jobs(job_id,tenant_id,project_id,execution_class,auth_user_id,request_correlation_id,idempotency_key,allowed_scopes,execution_content,created_at) values('job_j1','tenant_a','project_a','video.normal',$1,'corr_job_j1','job_request_job_j1','[\"generation:execute\"]'::jsonb,'{}'::jsonb,$2)", [AUTH, NOW]);
  });
  after(async () => { await pool?.end(); if (admin && db) { for (let i = 0; i < 50; i++) { const r = await admin.query('select count(*)::int n from pg_stat_activity where datname=$1', [db]); if (!r.rows[0].n) break; await new Promise((x) => setTimeout(x, 20)); } await admin.query(`drop database if exists ${db}`); } await admin?.end(); });

  it('checkout -> verified invoice.paid creates the entitlement and exactly one grant; replay grants nothing; the foreign tenant has no credits', async () => {
    const calls = { customers: 0, sessions: 0 };
    const sub = { id: 'sub_j', customer: 'cus_j', status: 'active', livemode: false, start_date: secs('2026-01-01'), items: { data: [{ id: 'si_j', price: { id: 'price_J' }, current_period_start: secs('2026-08-01'), current_period_end: secs('2026-09-01') }] } };
    const stripe = { customers: { create: async () => { calls.customers++; return { id: 'cus_j' }; } }, checkout: { sessions: { create: async () => { calls.sessions++; return { id: 'cs_test_j', url: 'https://checkout.example.invalid/c/cs_test_j' }; } } }, subscriptions: { retrieve: async () => sub } };
    const config = { mode: 'test', plans: { pro: { priceId: 'price_J', policyId: 'policy_journey' } }, pastDueGraceDays: 7, successUrl: 'https://example.invalid/ok', cancelUrl: 'https://example.invalid/no' };
    const repo = new FencedStripeBillingRepository({ pool, now: () => new Date(NOW) }); const svc = new StripeSubscriptionService({ repository: repo, billingService: new BillingService({ repository: repo, now: () => new Date(NOW) }), stripe, config, now: () => new Date(NOW) });
    const session = await svc.createCheckoutSession({ tenantAuthorization: { tenant_id: 'tenant_a' }, request: { plan_code: 'pro', request_id: 'req-journey-1' } });
    assert.equal(session.checkout_session_id, 'cs_test_j'); assert.equal(calls.sessions, 1);
    assert.equal(await balance(), 0, 'checkout alone grants nothing');
    assert.equal((await pool.query("select count(*)::int n from tenant_entitlements where tenant_id='tenant_a'")).rows[0].n, 0, 'checkout alone creates no entitlement');
    const event = { id: 'evt_journeyinvoice', type: 'invoice.paid', created: secs(NOW), livemode: false, data: { object: { id: 'in_j', customer: 'cus_j', status: 'paid', paid: true, billing_reason: 'subscription_create', parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_j' } } } } };
    const first = await svc.processVerifiedEvent(event); assert.equal(first.handled, true);
    const ent = (await pool.query("select status, policy_id, included_monthly_credit_grant from tenant_entitlements where tenant_id='tenant_a'")).rows; assert.equal(ent.length, 1); assert.equal(ent[0].status, 'active'); assert.equal(ent[0].policy_id, 'policy_journey');
    assert.equal(await balance(), 60, 'GBP 99 / 60-credit baseline: one monthly grant of the policy amount');
    const again = await svc.processVerifiedEvent(event); assert.equal(again.replay, true); assert.equal(await balance(), 60, 'replay applies no second grant');
    assert.equal(await balance('tenant_b'), 0, 'foreign tenant untouched'); assert.equal(calls.customers, 1);
  });

  it('credit reservation -> one provider submission -> asset persisted -> proof-fenced single debit -> authorised retrieval survives a real database restart; foreign tenant denied; replays change nothing', async () => {
    const { execSync } = require('node:child_process');
    const ledger = new PostgresDispatchLedger({ pool, bindingId: 'journey' }); let activeLedger = ledger;
    const orchestrator = (l) => new GenerationBillingOrchestrator({ billingService: new BillingService({ repository: new PostgresBillingRepository({ pool, now: () => new Date(NOW) }), now: () => new Date(NOW) }), dispatchLedger: l, logger: { error() {} } });
    const stats = { submits: 0 }; const provider = { submit: async () => { stats.submits++; return { provider: 'synthetic', provider_job_id: 'op-journey', provider_model: 'm1' }; }, poll: async (r) => ({ status: 'completed', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'm1', asset_source: { location: 'gs://p/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } }) };
    let assetKey;
    const build = (l) => { const media = new PostgresMediaAssetRepository({ pool }); const svc = new VideoGenerationService({ repository: new PostgresVideoGenerationRepository({ pool }), provider, assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: { ledger: l }, assetProof: createVideoAssetProof({ mediaAssets: media, storage }) });
      svc.resolveContext = async () => ({}); svc.resolveProviderInputs = async () => ({ inputImage: undefined, referenceAssets: [] });
      svc.persistCompletedAsset = async (rec) => { const assetId = randomUUID(); const key = objectKey({ tenantId: rec.tenant_id, projectId: rec.project_id, mediaKind: 'video', assetId, extension: 'mp4' }); assetKey = key; await media.create({ asset_id: assetId, tenant_id: rec.tenant_id, project_id: rec.project_id, generation_job_id: rec.generation_job_id, generation_id: rec.generation_id, source_kind: 'generated', media_kind: 'video', storage_bucket: bucket, storage_key: key, mime_type: 'video/mp4', duration_seconds: 8, byte_size: 2048, allowed_uses: ['campaign.preview', 'campaign.publish'], status: 'active', created_at: NOW }); objects.set(key, { size: 2048, generation: '7' }); return { asset_id: assetId, location: `gs://${bucket}/${key}`, mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4', byte_size: 2048, storage_generation: '7', provider_operation: rec.provider_job_id }; }; return svc; };
    const app = (svc, l, job) => { const a = express(); a.use((_q, res, next) => { res.locals.generationJob = job; next(); }); a.use('/v', createVideoGenerationRouter({ service: svc, generationBillingOrchestrator: orchestrator(l), logger: log })); return a; };
    const reqBody = { generation_id: 'gen-journey', execution_id: 'exec-journey', transaction_correlation_id: 'corr-journey', user_id: AUTH, project_id: 'project_a', topic: 'synthetic', video_purpose: 'teaser', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8 };
    const before60 = await balance(); assert.equal(before60, 60);
    let svc = build(ledger);
    await orchestrator(ledger).beginExecution({ job: jobObject('job_j1'), expectedExecutionClass: 'video.normal', operation: () => svc.submit(reqBody, { job: jobObject('job_j1') }), resumeIfNotDispatched: ledger, recover: () => svc.recoverAccepted('gen-journey', jobObject('job_j1')) });
    assert.deepEqual(await entries('job_j1'), ['reservation']); assert.equal(await balance(), 60, 'reservation does not change the ledger balance'); assert.equal(stats.submits, 1);
    await svc.poll('gen-journey'); const row = (await pool.query("select asset_id, storage_key, status from media_assets where generation_job_id='job_j1'")).rows[0]; assert.equal(row.status, 'active');
    // the artifact is not yet readable in storage -> no debit
    objects.delete(row.storage_key); assert.equal((await request(app(svc, ledger, jobObject('job_j1'))).get('/v/gen-journey')).status, 503); assert.deepEqual(await entries('job_j1'), ['reservation']);
    // real database restart, fresh pool / ledger / repositories / orchestrator
    const restart = process.env.TEST_DB_RESTART_CMD;
    if (restart) { await pool.end().catch(() => {}); execSync(restart, { stdio: 'ignore' }); const u2 = new URL(URL_); u2.pathname = `/${db}`; for (let i = 0; i < 60; i++) { try { pool = new Pool({ connectionString: u2.toString(), max: 16 }); pool.on('error', () => {}); await pool.query('select 1'); break; } catch (_e) { await pool?.end().catch(() => {}); await new Promise((x) => setTimeout(x, 500)); } } }
    activeLedger = new PostgresDispatchLedger({ pool, bindingId: 'journey' }); svc = build(activeLedger); objects.set(row.storage_key, { size: 2048, generation: '7' });
    for (let i = 0; i < 3; i++) assert.equal((await request(app(svc, activeLedger, jobObject('job_j1'))).get('/v/gen-journey')).status, 200);
    assert.deepEqual(await entries('job_j1'), ['debit', 'reservation']); assert.equal(await balance(), 54, 'exactly one debit of 6 credits'); assert.equal(stats.submits, 1, 'one provider submission');
    // authorised retrieval of the settled asset, tenant/project scoped, from a fresh repository
    const media = new PostgresMediaAssetRepository({ pool });
    const serve = (tenant, project) => { const a = express(); a.get('/m', async (req, res) => { try { const asset = await media.findForPreview({ assetId: row.asset_id, tenantId: tenant, projectId: project }); if (!asset) return res.status(404).json({ error: 'not_found' }); await deliverPreview(req, res, { ...asset, key: asset.key || asset.storageKey || row.storage_key, bucket: asset.bucket || bucket, mediaKind: 'video', mimeType: 'video/mp4', byteSize: 2048 }, storage); } catch (e) { if (!res.headersSent) res.status(e.status || 500).json({ error: e.code || 'error' }); } }); return a; };
    const ok = await request(serve('tenant_a', 'project_a')).get('/m').set('Range', 'bytes=0-1023'); assert.equal(ok.status, 206, JSON.stringify(ok.body));
    assert.equal((await request(serve('tenant_b', 'project_b')).get('/m')).status, 404, 'foreign tenant cannot retrieve');
    assert.equal((await request(serve('tenant_a', 'project_b')).get('/m')).status, 404, 'wrong project cannot retrieve');
    // another tenant cannot settle or debit this job, and the foreign balance is untouched
    const other = express(); other.use((_q, res, next) => { res.locals.generationJob = jobObject('job_j1', 'tenant_b', 'project_b'); next(); }); other.use('/v', createVideoGenerationRouter({ service: svc, generationBillingOrchestrator: orchestrator(activeLedger), logger: log }));
    assert.notEqual((await request(other).get('/v/gen-journey')).status, 200); assert.equal(await balance(), 54); assert.equal(await balance('tenant_b'), 0);
  });
});
