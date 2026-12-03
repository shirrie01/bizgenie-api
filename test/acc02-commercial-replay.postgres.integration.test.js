// BG-ACC-02 commercial defect closure: real PostgreSQL replay and concurrent-worker proofs (gated on TEST_DATABASE_URL; synthetic data, no provider calls).
// The dispatch-marker migration is a DRAFT in this branch; it is applied only to this disposable test database.
const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');
const { after, before, beforeEach, describe, it } = require('node:test'); const { Pool } = require('pg');
const { BillingService, DuplicateFinancialEffectError, PostgresBillingRepository } = require('../src/billing');
const { GenerationBillingOrchestrator, GenerationReconciliationRequiredError, PostgresDispatchLedger, GenerationReconciler, guardedDispatch } = require('../src/generation-billing');
const { VideoProviderTimeoutError, VideoProviderRejectedError } = require('../src/video-generation/errors');
const URL_ = process.env.TEST_DATABASE_URL; const d = URL_ ? describe : describe.skip;
const NOW = '2026-08-23T12:00:00.000Z'; const AUTH = '11111111-1111-4111-8111-111111111111';
const jobObject = (id, tenant = 'tenant_a', project = 'project_a') => ({ job_id: id, tenant_id: tenant, project_id: project, execution_class: 'video.normal', actor_correlation: { kind: 'customer', auth_user_id: AUTH }, request_correlation_id: `corr_${id}`, idempotency_key: `job_request_${id}`, created_at: NOW, allowed_scopes: ['generation:execute'] });
d('ACC-02 commercial replay and concurrency on real PostgreSQL', { concurrency: 1 }, () => {
  let admin, pool, db, repository, service, clock;
  const names = ['job_1', 'job_2', 'job_3', 'job_4', 'job_5', 'job_6'];
  const mk = () => new GenerationBillingOrchestrator({ billingService: new BillingService({ repository: new PostgresBillingRepository({ pool, now: () => new Date(NOW) }), now: () => new Date(NOW) }), dispatchLedger: new PostgresDispatchLedger({ pool }), logger: { error() {} } });
  const entries = async (job) => (await pool.query("select entry_type from credit_ledger where tenant_id='tenant_a' and generation_id=$1 order by entry_type", [job])).rows.map((r) => r.entry_type);
  before(async () => {
    admin = new Pool({ connectionString: URL_, max: 4 }); db = `acc02_repl_${process.pid}_${Date.now()}`.toLowerCase();
    const c = await admin.connect(); try { await c.query('select pg_advisory_lock(734921)'); await c.query("do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if; end $$"); } finally { try { await c.query('select pg_advisory_unlock(734921)'); } finally { c.release(); } }
    await admin.query(`create database ${db}`); const u = new URL(URL_); u.pathname = `/${db}`; pool = new Pool({ connectionString: u.toString(), max: 24 });
    await pool.query("create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable set search_path='' as 'select null::uuid'");
    const dir = path.join(__dirname, '..', 'supabase', 'migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) { try { await pool.query(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { e.message = `${f}: ${e.message}`; throw e; } }
  });
  after(async () => { await pool?.end(); if (admin && db) { for (let i = 0; i < 50; i++) { const r = await admin.query('select count(*)::int n from pg_stat_activity where datname=$1', [db]); if (!r.rows[0].n) break; await new Promise((x) => setTimeout(x, 20)); } await admin.query(`drop database if exists ${db}`); } await admin?.end(); });
  beforeEach(async () => {
    await pool.query('truncate table public.generation_dispatch_markers, public.credit_ledger, public.generation_jobs, public.credit_accounts, public.tenant_entitlements, public.commercial_execution_prices, public.commercial_policies, public.projects, public.tenant_memberships, public.tenants, public.customer_profiles, auth.users restart identity cascade');
    await pool.query('insert into auth.users(id) values($1)', [AUTH]); await pool.query("insert into customer_profiles(auth_user_id,display_name) values($1,'o')", [AUTH]);
    await pool.query("insert into tenants(tenant_id,name,created_by) values('tenant_a','A',$1),('tenant_b','B',$1)", [AUTH]); await pool.query("insert into projects(project_id,tenant_id,name) values('project_a','tenant_a','P'),('project_b','tenant_b','P')");
    await pool.query("insert into commercial_policies(policy_id,plan_code,policy_version,status,included_monthly_credits,bolt_on_eligible,effective_from) values('pol','standard',1,'draft',100,true,'2026-01-01T00:00:00.000Z')");
    await pool.query("insert into commercial_execution_prices(policy_id,execution_class,credit_cost) values('pol','video.normal',6)"); await pool.query("update commercial_policies set status='active' where policy_id='pol'");
    for (const t of ['a', 'b']) await pool.query("insert into tenant_entitlements(entitlement_id,tenant_id,policy_id,plan_code,status,starts_at,reference_period_start,reference_period_end,included_monthly_credit_grant) values($1,$2,'pol','standard','active','2026-01-01T00:00:00.000Z','2026-08-01T00:00:00.000Z','2026-09-01T00:00:00.000Z',100)", [`ent_${t}`, `tenant_${t}`]);
    await pool.query("insert into credit_accounts(account_id,tenant_id) values('acc_a','tenant_a'),('acc_b','tenant_b')");
    for (const n of names) for (const [t, p] of [['tenant_a', 'project_a']]) await pool.query("insert into generation_jobs(job_id,tenant_id,project_id,execution_class,auth_user_id,request_correlation_id,idempotency_key,allowed_scopes,execution_content,created_at) values($1,$2,$3,'video.normal',$4,$5,$6,'[\"generation:execute\"]'::jsonb,'{}'::jsonb,$7)", [n, t, p, AUTH, `corr_${n}`, `job_request_${n}`, NOW]);
    service = new BillingService({ repository: new PostgresBillingRepository({ pool, now: () => new Date(NOW) }), now: () => new Date(NOW) });
    await service.adjustCredits({ tenantId: 'tenant_a', amount: 100, direction: 'credit', transactionCorrelationId: 'fund', idempotencyKey: 'fund' });
  });

  it('requireFresh replay: a second reservation for the same job from a fresh process is rejected by the ledger, not re-reserved', async () => {
    const first = mk(); await first.reserve(first.stateFor(jobObject('job_1')));
    await assert.rejects(async () => { const o = mk(); await o.reserve(o.stateFor(jobObject('job_1'))); }, (e) => e instanceof DuplicateFinancialEffectError || e instanceof GenerationReconciliationRequiredError);
    assert.deepEqual(await entries('job_1'), ['reservation']);
  });
  it('concurrent workers (separate orchestrators, real pool): one reservation, one provider dispatch, the rest get reconciliation', async () => {
    let calls = 0; const op = () => guardedDispatch({ guard: { ledger: new PostgresDispatchLedger({ pool }) }, job: jobObject('job_2'), generationId: 'gen-2', call: async () => { calls++; await new Promise((r) => setTimeout(r, 80)); return { provider_job_id: 'op-2' }; } });
    const settled = await Promise.allSettled(Array.from({ length: 8 }, () => mk().beginExecution({ job: jobObject('job_2'), expectedExecutionClass: 'video.normal', operation: op, resumeIfNotDispatched: true })));
    assert.equal(calls, 1, 'exactly one provider call'); assert.equal(settled.filter((s) => s.status === 'fulfilled').length, 1);
    for (const s of settled.filter((x) => x.status === 'rejected')) assert.equal(s.reason.code, 'GENERATION_RECONCILIATION_REQUIRED');
    assert.equal((await entries('job_2')).filter((t) => t === 'reservation').length, 1); assert.equal((await entries('job_2')).filter((t) => t === 'reservation_release').length, 0);
    assert.equal((await pool.query("select count(*)::int n from generation_dispatch_markers where job_id='job_2'")).rows[0].n, 1);
  });
  it('restart after reserve with no marker resumes once; with an ambiguous marker returns reconciliation and never dispatches', async () => {
    const o = mk(); await o.reserve(o.stateFor(jobObject('job_3'))); let calls = 0;
    const ok = () => guardedDispatch({ guard: { ledger: new PostgresDispatchLedger({ pool }) }, job: jobObject('job_3'), call: async () => { calls++; return { provider_job_id: 'op-3' }; } });
    await mk().beginExecution({ job: jobObject('job_3'), expectedExecutionClass: 'video.normal', operation: ok, resumeIfNotDispatched: true }); assert.equal(calls, 1);
    const amb = () => guardedDispatch({ guard: { ledger: new PostgresDispatchLedger({ pool }) }, job: jobObject('job_4'), generationId: 'gen-4', call: async () => { calls++; throw new VideoProviderTimeoutError(); } });
    await assert.rejects(mk().beginExecution({ job: jobObject('job_4'), expectedExecutionClass: 'video.normal', operation: amb, resumeIfNotDispatched: true }), (e) => e.code === 'GENERATION_RECONCILIATION_REQUIRED' && e.generation_id === 'gen-4');
    const before_ = calls; await assert.rejects(mk().beginExecution({ job: jobObject('job_4'), expectedExecutionClass: 'video.normal', operation: amb, resumeIfNotDispatched: true }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    assert.equal(calls, before_); assert.deepEqual(await entries('job_4'), ['reservation']);
    assert.equal((await pool.query("select state from generation_dispatch_markers where job_id='job_4'")).rows[0].state, 'ambiguous');
  });
  it('definitive rejection releases; reconciler resolves an ambiguous marker once, idempotently, after the minimum age', async () => {
    await assert.rejects(mk().beginExecution({ job: jobObject('job_5'), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: true, operation: () => guardedDispatch({ guard: { ledger: new PostgresDispatchLedger({ pool }) }, job: jobObject('job_5'), call: async () => { throw new VideoProviderRejectedError(); } }) }), { code: 'VIDEO_PROVIDER_REJECTED' });
    assert.deepEqual(await entries('job_5'), ['reservation', 'reservation_release'].sort());
    await assert.rejects(mk().beginExecution({ job: jobObject('job_6'), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: true, operation: () => guardedDispatch({ guard: { ledger: new PostgresDispatchLedger({ pool }) }, job: jobObject('job_6'), call: async () => { throw new VideoProviderTimeoutError(); } }) }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    const ledger = new PostgresDispatchLedger({ pool }); const rec = new GenerationReconciler({ ledger, orchestrator: mk(), minAgeMs: 60000 });
    await assert.rejects(rec.resolve({ job: jobObject('job_6'), outcome: 'not_generated', evidenceRef: 'ops:ticket-6' }), { code: 'RECONCILE_TOO_EARLY' });
    await pool.query("alter table generation_dispatch_markers disable trigger all"); await pool.query("update generation_dispatch_markers set updated_at=now()-interval '2 minutes' where job_id='job_6'"); await pool.query('alter table generation_dispatch_markers enable trigger all');
    assert.equal((await rec.listPending()).length, 1);
    await rec.resolve({ job: jobObject('job_6'), outcome: 'not_generated', evidenceRef: 'ops:ticket-6' }); assert.deepEqual(await entries('job_6'), ['reservation', 'reservation_release'].sort());
    await assert.rejects(rec.resolve({ job: jobObject('job_6'), outcome: 'generated', evidenceRef: 'ops:ticket-7' }), { code: 'RECONCILE_NOT_PENDING' }); assert.equal((await entries('job_6')).length, 2);
  });
  it('marker table: atomic begin under concurrency, tenant isolation, and the state machine is enforced by the database', async () => {
    const l = new PostgresDispatchLedger({ pool }); const r = await Promise.all(Array.from({ length: 12 }, () => l.begin({ tenantId: 'tenant_a', jobId: 'job_1', generationId: 'g' }))); assert.equal(r.filter((x) => x.created).length, 1);
    assert.equal((await l.begin({ tenantId: 'tenant_b', jobId: 'job_1', generationId: 'g' })).created, true); assert.equal(await l.get({ tenantId: 'tenant_c', jobId: 'job_1' }), null);
    assert.ok(await l.transition({ tenantId: 'tenant_a', jobId: 'job_1', from: 'dispatching', to: 'accepted', resultRef: 'op' }));
    await assert.rejects(pool.query("update generation_dispatch_markers set state='ambiguous' where tenant_id='tenant_a' and job_id='job_1'"), /illegal generation_dispatch_markers transition/);
    await assert.rejects(pool.query("update generation_dispatch_markers set generation_id='x' where tenant_id='tenant_a' and job_id='job_1'"), /immutable/);
    await assert.rejects(pool.query("delete from generation_dispatch_markers where tenant_id='tenant_a' and job_id='job_1'"), /never deleted/);
    for (const role of ['anon', 'authenticated', 'service_role']) assert.equal((await pool.query("select has_table_privilege($1,'public.generation_dispatch_markers','select,insert,update,delete') ok", [role])).rows[0].ok, false);
  });
});
