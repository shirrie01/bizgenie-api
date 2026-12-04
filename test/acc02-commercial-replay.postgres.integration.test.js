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
  const names = ['job_1', 'job_2', 'job_3', 'job_4', 'job_5', 'job_6', 'job_7', 'job_8'];
  let ledger; // ONE ledger shared by orchestrators and provider guards (same object, as the router now enforces)
  const mk = (l = ledger) => new GenerationBillingOrchestrator({ billingService: new BillingService({ repository: new PostgresBillingRepository({ pool, now: () => new Date(NOW) }), now: () => new Date(NOW) }), dispatchLedger: l, logger: { error() {} } });
  const entries = async (job) => (await pool.query("select entry_type from credit_ledger where tenant_id='tenant_a' and generation_id=$1 order by entry_type", [job])).rows.map((r) => r.entry_type);
  before(async () => {
    admin = new Pool({ connectionString: URL_, max: 4 }); admin.on('error', () => {}); db = `acc02_repl_${process.pid}_${Date.now()}`.toLowerCase();
    const c = await admin.connect(); try { await c.query('select pg_advisory_lock(734921)'); await c.query("do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if; end $$"); } finally { try { await c.query('select pg_advisory_unlock(734921)'); } finally { c.release(); } }
    await admin.query(`create database ${db}`); const u = new URL(URL_); u.pathname = `/${db}`; pool = new Pool({ connectionString: u.toString(), max: 24 }); pool.on('error', () => {});
    await pool.query("create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable set search_path='' as 'select null::uuid'");
    const dir = path.join(__dirname, '..', 'supabase', 'migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) { try { await pool.query(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { e.message = `${f}: ${e.message}`; throw e; } }
  });
  after(async () => { await pool?.end(); if (admin && db) { for (let i = 0; i < 50; i++) { const r = await admin.query('select count(*)::int n from pg_stat_activity where datname=$1', [db]); if (!r.rows[0].n) break; await new Promise((x) => setTimeout(x, 20)); } await admin.query(`drop database if exists ${db}`); } await admin?.end(); });
  beforeEach(async () => {
    ledger = new PostgresDispatchLedger({ pool, bindingId: 'pg-test' });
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
    let calls = 0; const op = () => guardedDispatch({ guard: { ledger }, job: jobObject('job_2'), generationId: 'gen-2', call: async () => { calls++; await new Promise((r) => setTimeout(r, 80)); return { provider_job_id: 'op-2' }; } });
    const settled = await Promise.allSettled(Array.from({ length: 8 }, () => mk().beginExecution({ job: jobObject('job_2'), expectedExecutionClass: 'video.normal', operation: op, resumeIfNotDispatched: ledger })));
    assert.equal(calls, 1, 'exactly one provider call'); assert.equal(settled.filter((s) => s.status === 'fulfilled').length, 1);
    for (const s of settled.filter((x) => x.status === 'rejected')) assert.equal(s.reason.code, 'GENERATION_RECONCILIATION_REQUIRED');
    assert.equal((await entries('job_2')).filter((t) => t === 'reservation').length, 1); assert.equal((await entries('job_2')).filter((t) => t === 'reservation_release').length, 0);
    assert.equal((await pool.query("select count(*)::int n from generation_dispatch_markers where job_id='job_2'")).rows[0].n, 1);
  });
  it('restart after reserve with no marker resumes once; with an ambiguous marker returns reconciliation and never dispatches', async () => {
    const o = mk(); await o.reserve(o.stateFor(jobObject('job_3'))); let calls = 0;
    const ok = () => guardedDispatch({ guard: { ledger }, job: jobObject('job_3'), call: async () => { calls++; return { provider_job_id: 'op-3' }; } });
    await mk().beginExecution({ job: jobObject('job_3'), expectedExecutionClass: 'video.normal', operation: ok, resumeIfNotDispatched: ledger }); assert.equal(calls, 1);
    const amb = () => guardedDispatch({ guard: { ledger }, job: jobObject('job_4'), generationId: 'gen-4', call: async () => { calls++; throw new VideoProviderTimeoutError(); } });
    await assert.rejects(mk().beginExecution({ job: jobObject('job_4'), expectedExecutionClass: 'video.normal', operation: amb, resumeIfNotDispatched: ledger }), (e) => e.code === 'GENERATION_RECONCILIATION_REQUIRED' && e.generation_id === 'gen-4');
    const before_ = calls; await assert.rejects(mk().beginExecution({ job: jobObject('job_4'), expectedExecutionClass: 'video.normal', operation: amb, resumeIfNotDispatched: ledger }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    assert.equal(calls, before_); assert.deepEqual(await entries('job_4'), ['reservation']);
    assert.equal((await pool.query("select state from generation_dispatch_markers where job_id='job_4'")).rows[0].state, 'ambiguous');
  });
  it('definitive rejection releases credits', async () => {
    await assert.rejects(mk().beginExecution({ job: jobObject('job_5'), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: ledger, operation: () => guardedDispatch({ guard: { ledger }, job: jobObject('job_5'), call: async () => { throw new VideoProviderRejectedError(); } }) }), { code: 'VIDEO_PROVIDER_REJECTED' });
    assert.deepEqual(await entries('job_5'), ['reservation', 'reservation_release'].sort());
  });
  const ambiguousJob = async (id) => { await assert.rejects(mk().beginExecution({ job: jobObject(id), expectedExecutionClass: 'video.normal', resumeIfNotDispatched: ledger, operation: () => guardedDispatch({ guard: { ledger }, job: jobObject(id), call: async () => { throw new VideoProviderTimeoutError(); } }) }), { code: 'GENERATION_RECONCILIATION_REQUIRED' }); await age(id); };
  const age = async (id) => { await pool.query('alter table generation_dispatch_markers disable trigger all'); await pool.query("update generation_dispatch_markers set updated_at=now()-interval '2 minutes' where job_id=$1", [id]); await pool.query('alter table generation_dispatch_markers enable trigger all'); };
  const verifier = (outcome, ref = `provider:op-${outcome}`) => async ({ tenantId, jobId }) => ({ verified: true, tenant_id: tenantId, job_id: jobId, outcome, evidence_ref: ref });
  const rec = (v, orch = mk()) => new GenerationReconciler({ ledger, orchestrator: orch, minAgeMs: 60000, evidenceVerifier: v });
  it('reconciler: unavailable without a verifier, refuses unverified evidence, bounded by age, tenant-scoped scan', async () => {
    await ambiguousJob('job_6');
    await assert.rejects(rec(null).resolve({ job: jobObject('job_6') }), { code: 'RECONCILE_UNAVAILABLE' });
    await assert.rejects(rec(async () => ({ verified: false })).resolve({ job: jobObject('job_6') }), { code: 'RECONCILE_EVIDENCE_UNVERIFIED' });
    assert.deepEqual(await entries('job_6'), ['reservation']);
    await pool.query("update generation_dispatch_markers set updated_at=now() where job_id='job_1'"); // not aged: seed + check too early
    await ledger.begin({ tenantId: 'tenant_a', jobId: 'job_1', generationId: 'g' });
    await assert.rejects(rec(verifier('not_generated')).resolve({ job: jobObject('job_1') }), { code: 'RECONCILE_TOO_EARLY' });
    await ledger.begin({ tenantId: 'tenant_b', jobId: 'job_x', generationId: 'g' }); await age('job_x');
    assert.deepEqual((await rec(null).listPending({ tenantId: 'tenant_a' })).map((r) => [r.tenant_id, r.job_id]), [['tenant_a', 'job_6']]);
    assert.deepEqual((await rec(null).listPending({ tenantId: 'tenant_b' })).map((r) => r.job_id), ['job_x']);
    await assert.rejects(rec(null).listPending({}), { code: 'RECONCILE_TENANT_REQUIRED' }); await assert.rejects(ledger.listPending({ olderThanMs: 0, limit: 10 }), { code: 'DISPATCH_TENANT_REQUIRED' });
    assert.deepEqual(await rec(verifier('not_generated', 'ops:ticket-6')).resolve({ job: jobObject('job_6') }), { job_id: 'job_6', state: 'resolved_not_generated' });
    assert.deepEqual(await entries('job_6'), ['reservation', 'reservation_release'].sort());
  });
  it('conflicting concurrent resolutions on PostgreSQL: one outcome, one financial effect', async () => {
    for (const id of ['job_2', 'job_3', 'job_4']) {
      await ambiguousJob(id);
      const results = await Promise.allSettled([...Array.from({ length: 4 }, () => rec(verifier('generated')).resolve({ job: jobObject(id) })), ...Array.from({ length: 4 }, () => rec(verifier('not_generated')).resolve({ job: jobObject(id) }))]);
      const types = await entries(id); const debit = types.includes('debit'), release = types.includes('reservation_release');
      assert.equal(debit !== release, true, `exactly one of debit/release: ${types}`); assert.equal(types.filter((t) => t === 'debit' || t === 'reservation_release').length, 1);
      const m = await ledger.get({ tenantId: 'tenant_a', jobId: id }); assert.equal(m.state, debit ? 'resolved_generated' : 'resolved_not_generated');
      const lost = results.filter((r) => r.status === 'rejected'); assert.ok(lost.length >= 1); for (const l of lost) assert.match(l.reason.code, /^RECONCILE_(CONFLICT|IN_PROGRESS|NOT_PENDING)$/);
    }
  });
  it('crash between settlement and the terminal marker transition on PostgreSQL: claim survives, same proof finishes, other outcome refused', async () => {
    await ambiguousJob('job_5'); const crashing = Object.create(ledger); let crash = true;
    crashing.transition = async (a) => { if (crash && /^resolved_/.test(a.to)) { crash = false; throw new Error('process died after settlement'); } return ledger.transition(a); };
    await assert.rejects(new GenerationReconciler({ ledger: crashing, orchestrator: mk(crashing), minAgeMs: 60000, evidenceVerifier: verifier('generated') }).resolve({ job: jobObject('job_5') }), /process died/);
    assert.equal((await ledger.get({ tenantId: 'tenant_a', jobId: 'job_5' })).state, 'resolving_generated'); assert.deepEqual(await entries('job_5'), ['debit', 'reservation']);
    await assert.rejects(rec(verifier('not_generated')).resolve({ job: jobObject('job_5') }), { code: 'RECONCILE_CONFLICT' }); assert.deepEqual(await entries('job_5'), ['debit', 'reservation']);
    assert.deepEqual(await rec(verifier('generated')).resolve({ job: jobObject('job_5') }), { job_id: 'job_5', state: 'resolved_generated' }); assert.deepEqual(await entries('job_5'), ['debit', 'reservation']);
  });
  it('negative restart under PARTIAL configuration on PostgreSQL: orchestrator has the ledger, the provider guard does not; no duplicate provider call', async () => {
    let calls = 0; const unguarded = async () => { const { guardedDispatch: g } = require('../src/generation-billing'); return g({ guard: null, job: jobObject('job_6'), call: async () => { calls++; throw new VideoProviderTimeoutError(); } }); };
    await assert.rejects(mk().beginExecution({ job: jobObject('job_6'), expectedExecutionClass: 'video.normal', operation: unguarded, resumeIfNotDispatched: null }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    assert.equal(await ledger.get({ tenantId: 'tenant_a', jobId: 'job_6' }), null);
    for (const claim of [ledger, true, undefined]) await assert.rejects(mk().beginExecution({ job: jobObject('job_6'), expectedExecutionClass: 'video.normal', operation: unguarded, resumeIfNotDispatched: claim }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    assert.equal(calls, 1, 'one provider call across every restart, even when the caller claims the shared ledger'); assert.deepEqual(await entries('job_6'), ['reservation']);
  });
  it('marker table: atomic begin under concurrency, tenant isolation, and the state machine is enforced by the database', async () => {
    const l = new PostgresDispatchLedger({ pool }); const r = await Promise.all(Array.from({ length: 12 }, () => l.begin({ tenantId: 'tenant_a', jobId: 'job_1', generationId: 'g' }))); assert.equal(r.filter((x) => x.created).length, 1);
    assert.equal((await l.begin({ tenantId: 'tenant_b', jobId: 'job_1', generationId: 'g' })).created, true); assert.equal(await l.get({ tenantId: 'tenant_c', jobId: 'job_1' }), null);
    assert.ok(await l.transition({ tenantId: 'tenant_a', jobId: 'job_1', from: 'dispatching', to: 'accepted', resultRef: 'op' }));
    await assert.rejects(pool.query("update generation_dispatch_markers set state='ambiguous' where tenant_id='tenant_a' and job_id='job_1'"), /illegal generation_dispatch_markers transition/);
    await assert.rejects(pool.query("update generation_dispatch_markers set generation_id='x' where tenant_id='tenant_a' and job_id='job_1'"), /immutable/);
    await assert.rejects(pool.query("delete from generation_dispatch_markers where tenant_id='tenant_a' and job_id='job_1'"), /never deleted/);
    await assert.rejects(pool.query("update generation_dispatch_markers set state='resolved_generated' where tenant_id='tenant_b' and job_id='job_1'"), /illegal generation_dispatch_markers transition/, 'no direct dispatching -> resolved');
    assert.ok(await l.transition({ tenantId: 'tenant_b', jobId: 'job_1', from: ['dispatching'], to: 'resolving_generated', evidenceRef: 'provider:a' }));
    await assert.rejects(pool.query("update generation_dispatch_markers set state='resolved_not_generated' where tenant_id='tenant_b' and job_id='job_1'"), /illegal generation_dispatch_markers transition/, 'a claim is never reversed');
    await assert.rejects(pool.query("update generation_dispatch_markers set evidence_ref='provider:b' where tenant_id='tenant_b' and job_id='job_1'"), /write-once/);
    assert.equal(await l.transition({ tenantId: 'tenant_b', jobId: 'job_1', from: ['resolving_generated'], to: 'resolved_generated', evidenceRef: 'provider:b' }), null, 'transition refuses different evidence');
    for (const role of ['anon', 'authenticated', 'service_role']) assert.equal((await pool.query("select has_table_privilege($1,'public.generation_dispatch_markers','select,insert,update,delete') ok", [role])).rows[0].ok, false);
  });
  it('P0 accepted video operation + record write failure: fresh orchestrator and fresh ledger/repository objects repair the durable row from the trusted marker, no resubmit, exactly one debit', async () => {
    const { PostgresVideoGenerationRepository } = require('../src/video-generation/repository'); const { VideoGenerationService } = require('../src/video-generation/service');
    const request = { generation_id: 'gen-p0', execution_id: 'exec-p0', transaction_correlation_id: 'corr-p0', user_id: AUTH, project_id: 'project_a', topic: 'synthetic', video_purpose: 'teaser', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8 };
    const stats = { submits: 0 }; const provider = { submit: async () => { stats.submits++; return { provider: 'synthetic', provider_job_id: 'op-p0', provider_model: 'm1' }; }, poll: async (r) => ({ status: 'completed', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'm1', asset_source: { location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } }) };
    const build = (failFirst) => { const repo = new PostgresVideoGenerationRepository({ pool }); if (failFirst) { const u = repo.update.bind(repo); let n = 0; repo.update = async (...a) => { if (a[1].status === 'submitted' && n++ === 0) throw new Error('db write failed'); return u(...a); }; }
      const svc = new VideoGenerationService({ repository: repo, provider, assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: { ledger } }); svc.resolveContext = async () => ({}); svc.resolveProviderInputs = async () => ({ inputImage: undefined, referenceAssets: [] }); svc.persistCompletedAsset = async () => ({ location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' }); return svc; };
    const run = (svc, o = mk()) => o.beginExecution({ job: jobObject('job_5'), expectedExecutionClass: 'video.normal', operation: () => svc.submit(request, { job: jobObject('job_5') }), resumeIfNotDispatched: ledger, recover: () => svc.recoverAccepted('gen-p0', jobObject('job_5')) });
    await assert.rejects(run(build(true)), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    const row = async () => (await pool.query("select status, provider_job_id from video_generations where generation_id='gen-p0'")).rows[0];
    assert.deepEqual(await row(), { status: 'queued', provider_job_id: null }); assert.equal((await ledger.get({ tenantId: 'tenant_a', jobId: 'job_5' })).state, 'accepted'); assert.deepEqual(await entries('job_5'), ['reservation']);
    const fresh = build(false); const rec = await run(fresh, mk(new PostgresDispatchLedger({ pool, bindingId: 'pg-test' }))); assert.equal(rec.provider_job_id, 'op-p0'); assert.equal(stats.submits, 1);
    assert.deepEqual(await row(), { status: 'submitted', provider_job_id: 'op-p0' });
    const polled = await fresh.poll('gen-p0'); assert.equal(polled.status, 'completed');
    for (let i = 0; i < 3; i++) await mk().settleSuccessfulExecution({ job: jobObject('job_5') });
    assert.deepEqual(await entries('job_5'), ['debit', 'reservation']); assert.equal(stats.submits, 1);
    await assert.rejects(fresh.recoverAccepted('gen-p0', jobObject('job_5', 'tenant_b', 'project_b')), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
  });
  it('Veo-shaped 205-character operation name: accepted-write failure, real database restart, fresh pool/repository/orchestrator recovery, one submission, one debit', async () => {
    const { execSync } = require('node:child_process'); const { PostgresVideoGenerationRepository } = require('../src/video-generation/repository'); const { VideoGenerationService } = require('../src/video-generation/service');
    const { GoogleVertexVeoProvider, GOOGLE_VEO_NORMAL_MODEL } = require('../src/video-generation/googleVeoProvider');
    const PROJECT = 'p' + 'a'.repeat(62), PREFIX = 'gs://bizgenie-test/video-output/run-1/'; const head = `projects/${PROJECT}/locations/us-central1/publishers/google/models/${GOOGLE_VEO_NORMAL_MODEL}/operations/`; const OP = head + 'x'.repeat(205 - head.length); assert.equal(OP.length, 205);
    const stats = { submits: 0, status: 0, done: false };
    const transport = { async post(url, body) { if (url.endsWith(':predictLongRunning')) { stats.submits++; return { payload: { name: OP } }; } stats.status++; return { payload: stats.done ? { name: OP, done: true, response: { videos: [{ gcsUri: `${PREFIX}s0.mp4`, mimeType: 'video/mp4' }] } } : { name: OP, done: false } }; } };
    const request = { generation_id: 'gen-veo205', execution_id: 'exec-veo', transaction_correlation_id: 'corr-veo', user_id: AUTH, project_id: 'project_a', topic: 'synthetic', video_purpose: 'teaser', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8 };
    const build = (p, l, failFirst) => { const repo = new PostgresVideoGenerationRepository({ pool: p }); if (failFirst) { const u = repo.update.bind(repo); let n = 0; repo.update = async (...a) => { if (a[1].status === 'submitted' && n++ === 0) throw new Error('db write failed'); return u(...a); }; }
      const svc = new VideoGenerationService({ repository: repo, provider: new GoogleVertexVeoProvider({ projectId: PROJECT, outputStorageUri: PREFIX, transport }), assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: { ledger: l } }); svc.resolveContext = async () => ({}); svc.resolveProviderInputs = async () => ({ inputImage: undefined, referenceAssets: [] }); svc.persistCompletedAsset = async () => ({ location: `${PREFIX}s0.mp4`, mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' }); return svc; };
    const run = (svc, l, o) => o.beginExecution({ job: jobObject('job_6'), expectedExecutionClass: 'video.normal', operation: () => svc.submit(request, { job: jobObject('job_6') }), resumeIfNotDispatched: l, recover: () => svc.recoverAccepted('gen-veo205', jobObject('job_6')) });
    await assert.rejects(run(build(pool, ledger, true), ledger, mk()), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    const marker = await ledger.get({ tenantId: 'tenant_a', jobId: 'job_6' }); assert.equal(marker.state, 'accepted'); assert.equal(marker.result_ref, OP); assert.equal(marker.result_ref.length, 205);
    assert.equal((await pool.query("select status, provider_job_id from video_generations where generation_id='gen-veo205'")).rows[0].provider_job_id, null);
    // real database restart (needs a restart command for the disposable container; skipped, and said so, when none is provided)
    const restart = process.env.TEST_DB_RESTART_CMD; if (restart) { await pool.end().catch(() => {}); execSync(restart, { stdio: 'ignore' }); const u = new URL(URL_); u.pathname = `/${db}`; for (let i = 0; i < 60; i++) { try { pool = new Pool({ connectionString: u.toString(), max: 24 }); pool.on('error', () => {}); await pool.query('select 1'); break; } catch (_e) { await pool?.end().catch(() => {}); await new Promise((r) => setTimeout(r, 500)); } } } else console.log('# NOTE: TEST_DB_RESTART_CMD not set; database restart not exercised');
    const freshLedger = new PostgresDispatchLedger({ pool, bindingId: 'pg-test' }); ledger = freshLedger; const svc = build(pool, freshLedger, false);
    const rec = await run(svc, freshLedger, mk(freshLedger)); assert.equal(rec.provider_job_id, OP); assert.equal(stats.submits, 1); assert.equal(stats.status, 1);
    stats.done = true; const polled = await svc.poll('gen-veo205'); assert.equal(polled.status, 'completed');
    for (let i = 0; i < 3; i++) await mk(freshLedger).settleSuccessfulExecution({ job: jobObject('job_6') });
    assert.deepEqual(await entries('job_6'), ['debit', 'reservation']); assert.equal(stats.submits, 1);
    await assert.rejects(svc.recoverAccepted('gen-veo205', jobObject('job_6', 'tenant_b', 'project_b')), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    const row = (await pool.query("select provider_job_id, project_id, tenant_id from video_generations where generation_id='gen-veo205'")).rows[0]; assert.equal(row.provider_job_id, OP); assert.equal(row.tenant_id, 'tenant_a');
  });
  it('recovery after settlement on real PostgreSQL: accepted video, row write fails, debit + accepted->resolved_generated committed, database restart, fresh orchestrator repairs the queued row from the same operation; one submission, one debit', async () => {
    const { execSync } = require('node:child_process'); const { PostgresVideoGenerationRepository } = require('../src/video-generation/repository'); const { VideoGenerationService } = require('../src/video-generation/service');
    const request = { generation_id: 'gen-rs', execution_id: 'exec-rs', transaction_correlation_id: 'corr-rs', user_id: AUTH, project_id: 'project_a', topic: 'synthetic', video_purpose: 'teaser', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8 };
    const stats = { submits: 0, done: false }; const provider = { submit: async () => { stats.submits++; return { provider: 'synthetic', provider_job_id: 'op-rs', provider_model: 'm1' }; }, poll: async (r) => (stats.done ? { status: 'completed', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'm1', asset_source: { location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } } : { status: 'processing', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'm1' }) };
    const build = (l, failFirst) => { const repo = new PostgresVideoGenerationRepository({ pool }); if (failFirst) { const u = repo.update.bind(repo); let n = 0; repo.update = async (...a) => { if (a[1].status === 'submitted' && n++ === 0) throw new Error('db write failed'); return u(...a); }; }
      const svc = new VideoGenerationService({ repository: repo, provider, assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: { ledger: l } }); svc.resolveContext = async () => ({}); svc.resolveProviderInputs = async () => ({ inputImage: undefined, referenceAssets: [] }); svc.persistCompletedAsset = async () => ({ location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' }); return svc; };
    const run = (svc, l, o) => o.beginExecution({ job: jobObject('job_7'), expectedExecutionClass: 'video.normal', operation: () => svc.submit(request, { job: jobObject('job_7') }), resumeIfNotDispatched: l, recover: () => svc.recoverAccepted('gen-rs', jobObject('job_7')) });
    await assert.rejects(run(build(ledger, true), ledger, mk()), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    await mk().settleSuccessfulExecution({ job: jobObject('job_7') }); assert.ok(await ledger.transition({ tenantId: 'tenant_a', jobId: 'job_7', from: ['accepted'], to: 'resolved_generated', evidenceRef: 'google-vertex-ai-veo:' + 'a'.repeat(32) }));
    const row = async () => (await pool.query("select status, provider_job_id from video_generations where generation_id='gen-rs'")).rows[0];
    assert.deepEqual(await row(), { status: 'queued', provider_job_id: null }); assert.equal((await ledger.get({ tenantId: 'tenant_a', jobId: 'job_7' })).state, 'resolved_generated'); assert.deepEqual(await entries('job_7'), ['debit', 'reservation']);
    const restart = process.env.TEST_DB_RESTART_CMD; if (restart) { await pool.end().catch(() => {}); execSync(restart, { stdio: 'ignore' }); const u2 = new URL(URL_); u2.pathname = `/${db}`; for (let i = 0; i < 60; i++) { try { pool = new Pool({ connectionString: u2.toString(), max: 24 }); pool.on('error', () => {}); await pool.query('select 1'); break; } catch (_e) { await pool?.end().catch(() => {}); await new Promise((r) => setTimeout(r, 500)); } } } else console.log('# NOTE: TEST_DB_RESTART_CMD not set; database restart not exercised');
    const fl = new PostgresDispatchLedger({ pool, bindingId: 'pg-test' }); ledger = fl; const svc = build(fl, false);
    for (let i = 0; i < 2; i++) { const rec = await run(svc, fl, mk(fl)); assert.equal(rec.provider_job_id, 'op-rs'); }
    assert.deepEqual(await row(), { status: 'submitted', provider_job_id: 'op-rs' }); assert.equal(stats.submits, 1);
    stats.done = true; assert.equal((await svc.poll('gen-rs')).status, 'completed'); for (let i = 0; i < 3; i++) await mk(fl).settleSuccessfulExecution({ job: jobObject('job_7') });
    assert.deepEqual(await entries('job_7'), ['debit', 'reservation']); assert.equal(stats.submits, 1);
    await assert.rejects(svc.recoverAccepted('gen-rs', jobObject('job_7', 'tenant_b', 'project_b')), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
  });
  it('asset proof on real PostgreSQL: debit is refused while the media row is deleted or the object is missing, survives a real database restart, and settles exactly once from the real media_assets row', async () => {
    const { execSync } = require('node:child_process'); const express = require('express'); const request = require('supertest'); const { randomUUID } = require('node:crypto');
    const { PostgresVideoGenerationRepository } = require('../src/video-generation/repository'); const { VideoGenerationService } = require('../src/video-generation/service'); const { createVideoGenerationRouter } = require('../src/video-generation/router');
    const { PostgresMediaAssetRepository } = require('../src/media/repository'); const { objectKey } = require('../src/media/storage'); const { createVideoAssetProof } = require('../src/video-generation/assetProof');
    const bucket = 'bz-media-pg'; const objects = new Map(); const storage = { bucket, async statPreview({ key }) { const o = objects.get(key); if (!o) throw new Error('404'); return { size: o.size, mimeType: 'video/mp4', generation: String(o.generation || 1) }; }, async openPreview({ key, generation }) { const o = objects.get(key); if (!o || String(o.generation || 1) !== String(generation)) return new Response('x', { status: 404 }); return new Response(new Uint8Array([1]), { status: 206 }); } };
    const request0 = { generation_id: 'gen-ap', execution_id: 'exec-ap', transaction_correlation_id: 'corr-ap', user_id: AUTH, project_id: 'project_a', topic: 'synthetic', video_purpose: 'teaser', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8 };
    const stats = { submits: 0 }; const provider = { submit: async () => { stats.submits++; return { provider: 'synthetic', provider_job_id: 'op-ap', provider_model: 'm1' }; }, poll: async (r) => ({ status: 'completed', provider: 'synthetic', provider_job_id: r.provider_job_id, provider_model: 'm1', asset_source: { location: 'gs://p/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } }) };
    const build = (l) => { const media = new PostgresMediaAssetRepository({ pool }); const svc = new VideoGenerationService({ repository: new PostgresVideoGenerationRepository({ pool }), provider, assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: { ledger: l }, assetProof: createVideoAssetProof({ mediaAssets: media, storage }) }); svc.resolveContext = async () => ({}); svc.resolveProviderInputs = async () => ({ inputImage: undefined, referenceAssets: [] });
      svc.persistCompletedAsset = async (rec) => { const assetId = randomUUID(); const key = objectKey({ tenantId: rec.tenant_id, projectId: rec.project_id, mediaKind: 'video', assetId, extension: 'mp4' }); await media.create({ asset_id: assetId, tenant_id: rec.tenant_id, project_id: rec.project_id, generation_job_id: rec.generation_job_id, generation_id: rec.generation_id, source_kind: 'generated', media_kind: 'video', storage_bucket: bucket, storage_key: key, mime_type: 'video/mp4', duration_seconds: 8, byte_size: 2048, allowed_uses: ['campaign.preview', 'campaign.publish'], status: 'active', created_at: NOW }); return { asset_id: assetId, location: `gs://${bucket}/${key}`, mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4', byte_size: 2048, storage_generation: '1', provider_operation: rec.provider_job_id }; }; return svc; };
    const app = (svc, l) => { const a = express(); a.use((_q, res, next) => { res.locals.generationJob = jobObject('job_8'); next(); }); a.use('/v', createVideoGenerationRouter({ service: svc, generationBillingOrchestrator: mk(l), logger: { info() {}, warn() {}, error() {} } })); return a; };
    let svc = build(ledger); await mk().beginExecution({ job: jobObject('job_8'), expectedExecutionClass: 'video.normal', operation: () => svc.submit(request0, { job: jobObject('job_8') }), resumeIfNotDispatched: ledger, recover: () => svc.recoverAccepted('gen-ap', jobObject('job_8')) });
    await svc.poll('gen-ap'); const row = async () => (await pool.query("select asset_id, storage_key, status from media_assets where generation_job_id='job_8'")).rows[0];
    const r0 = await row(); assert.equal(r0.status, 'active'); assert.equal((await pool.query("select status from video_generations where generation_id='gen-ap'")).rows[0].status, 'completed');
    // 1. object never reached storage: refused, reservation held
    assert.equal((await request(app(svc, ledger)).get('/v/gen-ap')).status, 503); assert.deepEqual(await entries('job_8'), ['reservation']);
    // 2. object present but the media row is deleted: refused
    objects.set(r0.storage_key, { size: 2048 }); await pool.query("update media_assets set status='deleted' where asset_id=$1", [r0.asset_id]); const del = await request(app(svc, ledger)).post('/v/gen-ap/poll'); assert.equal(del.status, 503); assert.equal(del.body.error.code, 'VIDEO_ASSET_UNAVAILABLE'); assert.deepEqual(await entries('job_8'), ['reservation']);
    await pool.query("update media_assets set status='active' where asset_id=$1", [r0.asset_id]); objects.delete(r0.storage_key);
    // 3. real database restart while the artifact is still missing; fresh pool, repositories, proof, orchestrator
    const restart = process.env.TEST_DB_RESTART_CMD; if (restart) { await pool.end().catch(() => {}); execSync(restart, { stdio: 'ignore' }); const u2 = new URL(URL_); u2.pathname = `/${db}`; for (let i = 0; i < 60; i++) { try { pool = new Pool({ connectionString: u2.toString(), max: 24 }); pool.on('error', () => {}); await pool.query('select 1'); break; } catch (_e) { await pool?.end().catch(() => {}); await new Promise((r) => setTimeout(r, 500)); } } } else console.log('# NOTE: TEST_DB_RESTART_CMD not set; database restart not exercised');
    const fl = new PostgresDispatchLedger({ pool, bindingId: 'pg-test' }); ledger = fl; svc = build(fl); assert.equal((await request(app(svc, fl)).get('/v/gen-ap')).status, 503); assert.deepEqual(await entries('job_8'), ['reservation'], 'still held after restart');
    // 3b. same-key replacement (identical size and MIME, different generation) after the restart and before the first successful proof: refused, still held
    objects.set(r0.storage_key, { size: 2048, generation: 2 }); assert.equal((await request(app(svc, fl)).get('/v/gen-ap')).status, 503); assert.equal((await request(app(svc, fl)).post('/v/gen-ap/poll')).status, 503); assert.deepEqual(await entries('job_8'), ['reservation'], 'a replaced object never settles');
    // 4. the artifact becomes real and readable: settles exactly once, replay-safe
    objects.set(r0.storage_key, { size: 2048 }); for (let i = 0; i < 3; i++) assert.equal((await request(app(svc, fl)).get('/v/gen-ap')).status, 200); assert.deepEqual(await entries('job_8'), ['debit', 'reservation']); assert.equal(stats.submits, 1);
    // 5. another tenant's authority never settles it
    const other = express(); other.use((_q, res, next) => { res.locals.generationJob = jobObject('job_8', 'tenant_b', 'project_b'); next(); }); other.use('/v', createVideoGenerationRouter({ service: svc, generationBillingOrchestrator: mk(fl), logger: { info() {}, warn() {}, error() {} } })); assert.notEqual((await request(other).get('/v/gen-ap')).status, 200); assert.deepEqual(await entries('job_8'), ['debit', 'reservation']);
  });
  it('settlement fence on real PostgreSQL: a concurrent delete of the media row waits for the debit; a delete committed first refuses the debit; the pinned generation is re-proved inside the lock', async () => {
    const { randomUUID } = require('node:crypto'); const { PostgresMediaAssetRepository } = require('../src/media/repository'); const { objectKey } = require('../src/media/storage'); const { createVideoAssetProof } = require('../src/video-generation/assetProof');
    const objects = new Map(); const storage = { bucket: 'bz-fence', async statPreview({ key }) { const o = objects.get(key); if (!o) throw new Error('404'); return { size: 10, mimeType: 'video/mp4', generation: String(o.g) }; }, async openPreview({ key, generation }) { const o = objects.get(key); if (!o || String(o.g) !== String(generation)) return new Response('x', { status: 412 }); return new Response(new Uint8Array([1]), { status: 206 }); } };
    const media = new PostgresMediaAssetRepository({ pool }); const proof = createVideoAssetProof({ mediaAssets: media, storage });
    const mkRow = async (jobName) => { const rec = { tenant_id: 'tenant_a', project_id: 'project_a', generation_job_id: jobName, generation_id: 'gen-f-' + jobName, status: 'completed', provider_job_id: 'op-f' }; const id = randomUUID(); const key = objectKey({ tenantId: 'tenant_a', projectId: 'project_a', mediaKind: 'video', assetId: id, extension: 'mp4' });
      await media.create({ asset_id: id, tenant_id: 'tenant_a', project_id: 'project_a', generation_job_id: jobName, generation_id: rec.generation_id, source_kind: 'generated', media_kind: 'video', storage_bucket: 'bz-fence', storage_key: key, mime_type: 'video/mp4', byte_size: 10, allowed_uses: ['campaign.preview'], status: 'active', created_at: NOW }); objects.set(key, { g: 1 }); rec.asset = { asset_id: id, location: `gs://bz-fence/${key}`, mime_type: 'video/mp4', storage_generation: '1', provider_operation: 'op-f' }; return { rec, id, key }; };
    const bind = (j) => ({ tenantId: 'tenant_a', jobId: j, projectId: 'project_a', providerOperationId: 'op-f' });
    // 1. concurrent delete waits for the debit window, then proceeds
    const a = await mkRow('job_7'); let deleted = false, deletedDuringDebit = null;
    const run = proof.fenced(a.rec, bind('job_7'), async () => { const del = pool.query("update media_assets set status='deleted' where asset_id=$1", [a.id]).then(() => { deleted = true; }); await new Promise((r) => setTimeout(r, 400)); deletedDuringDebit = deleted; await entries('job_7'); globalThis.__del = del; return 'debited'; });
    assert.equal(await run, 'debited'); assert.equal(deletedDuringDebit, false, 'the delete could not commit while the debit window was open'); await globalThis.__del; assert.equal(deleted, true);
    // 2. delete committed first: debit refused
    await assert.rejects(proof.fenced(a.rec, bind('job_7'), async () => assert.fail('must not debit')), { code: 'VIDEO_ASSET_UNAVAILABLE' });
    // 3. the object generation changes between the first proof and the in-lock re-proof
    const b = await mkRow('job_8'); const open = storage.openPreview.bind(storage); let n = 0; storage.openPreview = async (x) => { const r = await open(x); if (++n === 1) objects.set(b.key, { g: 2 }); return r; };
    await assert.rejects(proof.fenced(b.rec, bind('job_8'), async () => assert.fail('must not debit')), { code: 'VIDEO_ASSET_UNAVAILABLE' });
    // 3c. same-key replacement before the first proof (generation 2, identical size and MIME): refused before any lock or debit
    const e = await mkRow('job_5'); objects.set(e.key, { g: 2 }); await assert.rejects(proof.fenced(e.rec, bind('job_5'), async () => assert.fail('must not debit')), { code: 'VIDEO_ASSET_UNAVAILABLE' });
    // 3d. missing write receipt or wrong operation: refused
    const g = await mkRow('job_4'); delete g.rec.asset.storage_generation; await assert.rejects(proof(g.rec, bind('job_4')), { reason: 'WRITE_RECEIPT_GENERATION_MISSING' }); const h2 = await mkRow('job_3'); h2.rec.asset.provider_operation = 'op-other'; await assert.rejects(proof(h2.rec, bind('job_3')), { reason: 'WRITE_RECEIPT_OPERATION_MISMATCH' });
    // 4. a throwing debit rolls the lock back and the row stays usable
    storage.openPreview = open; const c = await mkRow('job_6'); await assert.rejects(proof.fenced(c.rec, bind('job_6'), async () => { throw new Error('debit failed'); }), /debit failed/); assert.equal(await proof.fenced(c.rec, bind('job_6'), async () => 'ok'), 'ok');
  });
  it('C3 production composition on real PostgreSQL: composed ledger, accepted video with failed record write, database restart, closed reconciler settles exactly once from provider-verified evidence', async () => {
    const { execSync } = require('node:child_process'); const { PostgresVideoGenerationRepository } = require('../src/video-generation/repository'); const { VideoGenerationService } = require('../src/video-generation/service');
    const { PostgresGenerationJobRepository } = require('../src/generation-jobs'); const { composeDispatchLedger, createProductionReconciliation } = require('../src/generation-billing/composition'); const { reconcileTenantBatch } = require('../src/generation-billing/evidence');
    const OP = 'projects/p/locations/us-central1/publishers/google/models/m/operations/op-c3'; const stats = { submits: 0, polls: 0 };
    const provider = { submit: async () => { stats.submits++; return { provider: 'google-vertex-ai', provider_job_id: OP, provider_model: 'm' }; }, poll: async (r) => { stats.polls++; return { status: 'completed', provider: 'google-vertex-ai', provider_job_id: r.provider_job_id, provider_model: 'm', asset_source: { location: 'gs://b/x.mp4', mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4' } }; } };
    const composed = await composeDispatchLedger({ env: { BIZGENIE_DISPATCH_LEDGER_ENABLED: 'true' }, pool }); assert.ok(composed instanceof PostgresDispatchLedger); ledger = composed;
    const request = { generation_id: 'gen-c3', execution_id: 'exec-c3', transaction_correlation_id: 'corr-c3', user_id: AUTH, project_id: 'project_a', topic: 'synthetic', video_purpose: 'teaser', quality: 'normal', aspect_ratio: '16:9', duration_seconds: 8 };
    const repo = new PostgresVideoGenerationRepository({ pool }); const u = repo.update.bind(repo); let n = 0; repo.update = async (...a) => { if (a[1].status === 'submitted' && n++ === 0) throw new Error('db write failed'); return u(...a); };
    const svc = new VideoGenerationService({ repository: repo, provider, assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: { ledger: composed } }); svc.resolveContext = async () => ({}); svc.resolveProviderInputs = async () => ({ inputImage: undefined, referenceAssets: [] });
    await assert.rejects(mk().beginExecution({ job: jobObject('job_4'), expectedExecutionClass: 'video.normal', operation: () => svc.submit(request, { job: jobObject('job_4') }), resumeIfNotDispatched: composed }), { code: 'GENERATION_RECONCILIATION_REQUIRED' });
    assert.equal((await composed.get({ tenantId: 'tenant_a', jobId: 'job_4' })).state, 'accepted'); assert.deepEqual(await entries('job_4'), ['reservation']);
    const restart = process.env.TEST_DB_RESTART_CMD; if (restart) { await pool.end().catch(() => {}); execSync(restart, { stdio: 'ignore' }); const u2 = new URL(URL_); u2.pathname = `/${db}`; for (let i = 0; i < 60; i++) { try { pool = new Pool({ connectionString: u2.toString(), max: 24 }); pool.on('error', () => {}); await pool.query('select 1'); break; } catch (_e) { await pool?.end().catch(() => {}); await new Promise((r) => setTimeout(r, 500)); } } } else console.log('# NOTE: TEST_DB_RESTART_CMD not set; database restart not exercised');
    const restartDb = async () => { if (!restart) return; await pool.end().catch(() => {}); execSync(restart, { stdio: 'ignore' }); const u3 = new URL(URL_); u3.pathname = `/${db}`; for (let i = 0; i < 60; i++) { try { pool = new Pool({ connectionString: u3.toString(), max: 24 }); pool.on('error', () => {}); await pool.query('select 1'); break; } catch (_e) { await pool?.end().catch(() => {}); await new Promise((r) => setTimeout(r, 500)); } } };
    const env = { BIZGENIE_RECONCILIATION_ENABLED: 'true', BIZGENIE_RECONCILIATION_MIN_AGE_MS: '300000' }; const clock = { t: Date.now() + 400000 };
    const { PostgresMediaAssetRepository } = require('../src/media/repository'); const { objectKey } = require('../src/media/storage'); const { createVideoAssetProof } = require('../src/video-generation/assetProof'); const { randomUUID } = require('node:crypto');
    const c3objects = new Map(); const c3storage = { bucket: 'bz-media-c3', async statPreview({ key }) { const o = c3objects.get(key); if (!o) throw new Error('404'); return { size: o.size, mimeType: 'video/mp4', generation: '1' }; }, async openPreview({ key, generation }) { const o = c3objects.get(key); if (!o) return new Response('x', { status: 404 }); return new Response(new Uint8Array([1]), { status: 206 }); } };
    const fresh = async (orchestrator) => { const l = await composeDispatchLedger({ env: { BIZGENIE_DISPATCH_LEDGER_ENABLED: 'true' }, pool }); ledger = l; const r = createProductionReconciliation({ env, ledger: l, orchestrator: orchestrator || mk(l), jobRepository: new PostgresGenerationJobRepository({ pool }), videoProvider: provider, videoRepository: new PostgresVideoGenerationRepository({ pool }), verifyVideoAsset: createVideoAssetProof({ mediaAssets: new PostgresMediaAssetRepository({ pool }), storage: c3storage }), now: () => new Date(clock.t) }); r.reconciler.now = () => new Date(clock.t); return { l, r }; };
    const run = (r, tenant = 'tenant_a') => reconcileTenantBatch({ reconciler: r.reconciler, jobLoader: r.jobLoader, tenantId: tenant, acceptedJobIds: ['job_4'] });
    const state = async () => (await pool.query("select state, evidence_ref from generation_dispatch_markers where job_id='job_4'")).rows[0];
    let f1 = await fresh(); const early = await (async () => { f1.r.reconciler.now = () => new Date(Date.now()); return run(f1.r); })(); assert.equal(early.results[0].code, 'RECONCILE_TOO_EARLY'); assert.deepEqual(await entries('job_4'), ['reservation'], 'a fresh marker is never resolved');
    f1.r.reconciler.now = () => new Date(clock.t);
    assert.equal((await run(f1.r, 'tenant_b')).results[0].code, 'JOB_UNAVAILABLE'); assert.deepEqual(await entries('job_4'), ['reservation'], 'wrong tenant cannot resolve');
    // provider says completed, but BizGenie has not persisted any output: the customer is NOT debited
    assert.equal((await run(f1.r)).results[0].code, 'RECONCILE_OUTPUT_NOT_PERSISTED'); assert.deepEqual(await entries('job_4'), ['reservation']);
    // persist the output through the normal path (repair the record, then poll persists the asset)
    const svc2 = new VideoGenerationService({ repository: new PostgresVideoGenerationRepository({ pool }), provider, assetStore: {}, referenceAssetLoader: {}, brandBrainRepository: {}, dispatchGuard: { ledger: f1.l } }); svc2.persistCompletedAsset = async (rec) => { const assetId = randomUUID(); const key = objectKey({ tenantId: rec.tenant_id, projectId: rec.project_id, mediaKind: 'video', assetId, extension: 'mp4' }); await new PostgresMediaAssetRepository({ pool }).create({ asset_id: assetId, tenant_id: rec.tenant_id, project_id: rec.project_id, generation_job_id: rec.generation_job_id, generation_id: rec.generation_id, source_kind: 'generated', media_kind: 'video', storage_bucket: 'bz-media-c3', storage_key: key, mime_type: 'video/mp4', duration_seconds: 8, byte_size: 2048, allowed_uses: ['campaign.preview', 'campaign.publish'], status: 'active', created_at: NOW }); c3objects.set(key, { size: 2048 }); return { asset_id: assetId, location: `gs://bz-media-c3/${key}`, mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4', byte_size: 2048, storage_generation: '1', provider_operation: rec.provider_job_id }; };
    await svc2.recoverAccepted('gen-c3', jobObject('job_4')); assert.equal((await svc2.poll('gen-c3')).status, 'completed');
    // interruption BEFORE the debit, database restart, advancing clock
    const real = mk(f1.l); const crashBefore = { settleSuccessfulExecution: async () => { throw new Error('crash before debit'); }, releaseFailedExecution: real.releaseFailedExecution.bind(real) };
    f1 = await fresh(crashBefore); assert.equal((await run(f1.r)).unresolved, 1); assert.deepEqual(await entries('job_4'), ['reservation']); assert.equal((await state()).state, 'accepted');
    await restartDb(); clock.t += 61000;
    // interruption AFTER the debit, before finalisation
    f1 = await fresh(); const real2 = mk(f1.l); const crashAfter = { settleSuccessfulExecution: async (a) => { await real2.settleSuccessfulExecution(a); throw new Error('crash after debit'); }, releaseFailedExecution: real2.releaseFailedExecution.bind(real2) };
    f1 = await fresh(crashAfter); assert.equal((await run(f1.r)).unresolved, 1); assert.deepEqual(await entries('job_4'), ['debit', 'reservation']); assert.equal((await state()).state, 'accepted');
    await restartDb(); clock.t += 61000;
    for (let i = 0; i < 3; i++) { f1 = await fresh(); assert.equal((await run(f1.r)).resolved, 1); clock.t += 61000; }
    assert.deepEqual(await entries('job_4'), ['debit', 'reservation'], 'one debit across both interruptions'); const m = await state(); assert.equal(m.state, 'resolved_generated'); assert.match(m.evidence_ref, /^google-vertex-ai-veo:[0-9a-f]{32}$/); assert.equal(stats.submits, 1);
  });
});
