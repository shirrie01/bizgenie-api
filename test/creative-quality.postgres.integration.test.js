// PostgreSQL integration for creative_quality_records. GATED on TEST_DATABASE_URL (a disposable instance); SKIPPED when it is not set, as in the hosted unit job and in the lane B sandbox.
// It creates its own throwaway database and role, installs a minimal campaign_revisions stand-in carrying the real owner unique key, applies the DRAFT migration, and removes everything afterwards.
const assert = require('node:assert/strict'); const { describe, it, before, after } = require('node:test');
const { readFileSync, readdirSync } = require('node:fs'); const { randomUUID } = require('node:crypto');
const { createDrainedPool: Pool } = require('./helpers/drained-pg-pool');
const { InMemoryQualityRepository, PostgresQualityRepository } = require('../src/quality/repository');
const adminUrl = process.env.TEST_DATABASE_URL; const suite = adminUrl ? describe : describe.skip;
const migration = readdirSync('supabase/migrations').find((f) => /^20261204\d*_create_creative_quality_records\.sql$/.test(f));
const expiryMigration = readdirSync('supabase/migrations').find((f) => /^20261208\d*_add_quality_evidence_expiry_and_roster_digest\.sql$/.test(f));
const scopeMigration = readdirSync('supabase/migrations').find((f) => /^20261209\d*_scope_creative_quality_records_rls\.sql$/.test(f));
const SCOPE = (t = 'tenant_a') => ({ tenant_id: t, project_id: 'project_a', brand_id: 'brand_a', campaign_id: '11111111-1111-4111-8111-111111111111', content_item_id: '22222222-2222-4222-8222-222222222222', variant_id: '33333333-3333-4333-8333-333333333333' });
const REV = '44444444-4444-4444-8444-444444444444';
const record = (over = {}) => ({ record_id: randomUUID(), ...SCOPE(), revision_id: REV, subject_fingerprint: 'a'.repeat(64), policy_version: 'policy-v1', policy_sha256: 'b'.repeat(64), criteria: Array.from({ length: 10 }, (_, i) => ({ criterion: `c${i}`, status: 'passed', reasons: [] })), record_sha256: 'c'.repeat(64), created_at: '2026-12-04T10:00:00.000Z', ...over });
suite('creative_quality_records — real disposable PostgreSQL', () => {
  let admin, owner, runtime, url, role, db, repo;
  before(async () => {
    admin = new Pool({ connectionString: adminUrl }); db = 'cq_' + randomUUID().replaceAll('-', ''); role = 'cq_runtime_' + randomUUID().replaceAll('-', '');
    await admin.query(`create role "${role}" nologin noinherit`); await admin.query(`create database "${db}"`);
    const u = new URL(adminUrl); u.pathname = '/' + db; url = u.toString(); owner = new Pool({ connectionString: url });
    await owner.query("do $$ begin if not exists(select 1 from pg_roles where rolname='anon')then create role anon nologin;end if;if not exists(select 1 from pg_roles where rolname='authenticated')then create role authenticated nologin;end if;if not exists(select 1 from pg_roles where rolname='service_role')then create role service_role nologin;end if;end $$");
    await owner.query(`create table public.campaign_revisions(tenant_id text,project_id text,brand_id text,campaign_id uuid,content_item_id uuid,variant_id uuid,revision_id uuid primary key,constraint campaign_revisions_owner_unique unique(tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id))`);
    for (const t of ['tenant_a', 'tenant_b']) await owner.query('insert into public.campaign_revisions values($1,$2,$3,$4,$5,$6,$7)', [t, 'project_a', 'brand_a', SCOPE().campaign_id, SCOPE().content_item_id, SCOPE().variant_id, t === 'tenant_a' ? REV : '77777777-7777-4777-8777-777777777777']);
    await owner.query(readFileSync(`supabase/migrations/${migration}`, 'utf8').replaceAll('bizgenie_creative_quality_runtime', role));
    await owner.query(readFileSync(`supabase/migrations/${expiryMigration}`, 'utf8')); // FD-08/FD-09 additive draft (20261208*), applied after the base draft
    await owner.query(readFileSync(`supabase/migrations/${scopeMigration}`, 'utf8').replaceAll('bizgenie_creative_quality_runtime', role)); // BG-ACC-02 tenant-scoped RLS draft (20261209*)
    runtime = new Pool({ connectionString: url, options: `-c role=${role}` }); repo = new PostgresQualityRepository({ pool: runtime });
  });
  after(async () => { try { const closed = await Promise.allSettled([runtime?.end(), owner?.end()]); const errors = closed.filter((r) => r.status === 'rejected').map((r) => r.reason); if (errors.length) throw new AggregateError(errors, 'fixture drain failed'); if (admin) { await admin.query(`drop database if exists "${db}"`); await admin.query(`drop role if exists "${role}"`); } } finally { await admin?.end(); } });
  it('inserts, replays idempotently and lists only inside the full scope tuple', async () => {
    const a = await repo.insert(record()); assert.equal(a.policy_sha256, 'b'.repeat(64)); const again = await repo.insert(record({ record_id: randomUUID() })); assert.equal(again.record_id, a.record_id);
    assert.equal((await repo.listByRevision(SCOPE(), REV)).length, 1); assert.equal((await repo.listByRevision(SCOPE('tenant_b'), REV)).length, 0);
    await repo.insert(record({ record_sha256: 'd'.repeat(64) })); assert.equal((await repo.listByRevision(SCOPE(), REV)).length, 2, 'many records per revision');
  });
  it('the composite foreign key denies a record whose scope does not own the revision (cross-tenant)', async () => {
    await assert.rejects(() => repo.insert(record({ tenant_id: 'tenant_b', record_sha256: 'e'.repeat(64) })), /foreign key|violates/);
    await assert.rejects(() => repo.insert(record({ record_sha256: 'f'.repeat(64), revision_id: '88888888-8888-4888-8888-888888888888' })), /foreign key|violates/);
  });
  it('RLS is tenant-scoped: no scope matches nothing; another tenant\'s scope never sees or inserts a row (database policy, not just repository predicates)', async () => {
    await repo.insert(record({ record_sha256: '9'.repeat(64) }));
    const raw = async (sets, sql, args = []) => { const c = await runtime.connect(); try { await c.query('begin'); for (const [k, v] of sets) await c.query('select set_config($1,$2,true)', [k, v]); const r = await c.query(sql, args); await c.query('commit'); return r; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
    const all = 'select count(*)::int n from public.creative_quality_records';
    assert.equal((await raw([], all)).rows[0].n, 0, 'unset scope fails closed');
    assert.equal((await raw([['bizgenie.quality_tenant_id', ''], ['bizgenie.quality_project_id', ''], ['bizgenie.quality_brand_id', '']], all)).rows[0].n, 0, 'empty scope fails closed');
    const A = [['bizgenie.quality_tenant_id', 'tenant_a'], ['bizgenie.quality_project_id', 'project_a'], ['bizgenie.quality_brand_id', 'brand_a']];
    assert.ok((await raw(A, all)).rows[0].n >= 1);
    for (const wrong of [[['bizgenie.quality_tenant_id', 'tenant_b'], ['bizgenie.quality_project_id', 'project_a'], ['bizgenie.quality_brand_id', 'brand_a']], [['bizgenie.quality_tenant_id', 'tenant_a'], ['bizgenie.quality_project_id', 'project_x'], ['bizgenie.quality_brand_id', 'brand_a']], [['bizgenie.quality_tenant_id', 'tenant_a'], ['bizgenie.quality_project_id', 'project_a'], ['bizgenie.quality_brand_id', 'brand_x']]]) {
      assert.equal((await raw(wrong, "select count(*)::int n from public.creative_quality_records where tenant_id='tenant_a'")).rows[0].n, 0, 'a mismatching scope cannot read tenant_a rows by predicate');
    }
    const insV = (t) => ["insert into public.creative_quality_records(record_id,tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id,subject_fingerprint,policy_version,policy_sha256,criteria,record_sha256,created_at) values($1,$2,'project_a','brand_a',$3,$4,$5,$6,repeat('a',64),'v',repeat('b',64),$7::jsonb,$8,now())", [randomUUID(), t, SCOPE().campaign_id, SCOPE().content_item_id, SCOPE().variant_id, REV, JSON.stringify(record().criteria), '0'.repeat(64)]];
    await assert.rejects(() => raw([], ...insV('tenant_a')), /row-level security/i, 'insert with no scope is denied');
    await assert.rejects(() => raw([['bizgenie.quality_tenant_id', 'tenant_b'], ['bizgenie.quality_project_id', 'project_a'], ['bizgenie.quality_brand_id', 'brand_a']], ...insV('tenant_a')), /row-level security/i, 'insert for another tenant than the bound scope is denied');
    const B = [['bizgenie.quality_tenant_id', 'tenant_b'], ['bizgenie.quality_project_id', 'project_a'], ['bizgenie.quality_brand_id', 'brand_a']];
    assert.equal((await raw(B, 'select count(*)::int n from public.creative_quality_records where tenant_id=$1', ['tenant_a'])).rows[0].n, 0);
    await assert.rejects(() => repo.insert(record({ tenant_id: '', record_sha256: '5'.repeat(64) })), /QUALITY_SCOPE_REQUIRED/);
    await assert.rejects(() => repo.listByRevision({ tenant_id: 'tenant_a' }, REV), /QUALITY_SCOPE_REQUIRED/);
    assert.equal((await owner.query("select count(*)::int n from pg_policies where tablename='creative_quality_records' and (qual='true' or with_check='true')")).rows[0].n, 0, 'no unconditional policy remains');
  });
  it('the runtime role cannot update, delete or truncate; checks reject malformed rows; anon/authenticated/service_role have no privilege; RLS is forced', async () => {
    for (const sql of ['update public.creative_quality_records set policy_version=\'x\'', 'delete from public.creative_quality_records', 'truncate public.creative_quality_records']) await assert.rejects(() => runtime.query(sql), /permission denied/);
    await assert.rejects(() => owner.query("update public.creative_quality_records set policy_version='x'"), /append-only/); await assert.rejects(() => owner.query('delete from public.creative_quality_records'), /append-only/);
    await assert.rejects(() => repo.insert(record({ record_sha256: '1'.repeat(64), policy_sha256: 'nothex' })), /check/); await assert.rejects(() => repo.insert(record({ record_sha256: '2'.repeat(64), criteria: [] })), /check/);
    await assert.rejects(() => (async () => { const c = await runtime.connect(); try { await c.query('begin'); await c.query("select set_config('bizgenie.quality_tenant_id','tenant_a',true),set_config('bizgenie.quality_project_id','project_a',true),set_config('bizgenie.quality_brand_id','brand_a',true)"); return await c.query("insert into public.creative_quality_records(record_id,tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id,subject_fingerprint,policy_version,policy_sha256,advisory,criteria,record_sha256,created_at) select gen_random_uuid(),tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id,repeat('a',64),'v',repeat('b',64),false,criteria,repeat('3',64),now() from public.creative_quality_records limit 1"); } finally { await c.query('rollback').catch(() => {}); c.release(); } })(), /check|row-level security/);
    const rows = (await owner.query("select relrowsecurity,relforcerowsecurity from pg_class where relname='creative_quality_records'")).rows[0]; assert.deepEqual(rows, { relrowsecurity: true, relforcerowsecurity: true });
    for (const r of ['anon', 'authenticated', 'service_role']) for (const p of ['select', 'insert', 'update', 'delete']) assert.equal((await owner.query('select has_table_privilege($1,$2,$3) ok', [r, 'public.creative_quality_records', p])).rows[0].ok, false, `${r} ${p}`);
  });
  it('M-B2: the database refuses oversize criteria, free-text verdicts and malformed basis_ref even from the runtime role', async () => {
    const mk = (f) => Array.from({ length: 10 }, (_, i) => ({ criterion: `c${i}`, status: 'passed', reasons: [], evaluator: null, verdict: 'pass', score: 9, basis_ref: `ev-${i}`, ...f(i) }));
    await assert.rejects(() => repo.insert(record({ record_sha256: 'a1'.repeat(32), criteria: mk((i) => (i === 3 ? { verdict: 'x'.repeat(2000) } : {})) })), /creative_quality_criteria_verdict|check/);
    await assert.rejects(() => repo.insert(record({ record_sha256: 'a2'.repeat(32), criteria: mk((i) => (i === 3 ? { basis_ref: 'has space' } : {})) })), /creative_quality_criteria_basis_ref|check/);
    await assert.rejects(() => repo.insert(record({ record_sha256: 'a3'.repeat(32), criteria: mk((i) => ({ reasons: ['r'.repeat(2000)] })) })), /creative_quality_criteria_size|check/);
    await assert.rejects(() => repo.insert(record({ record_sha256: 'a4'.repeat(32), tenant_id: 't'.repeat(121) })), /check|foreign key/);
    await repo.insert(record({ record_sha256: 'a5'.repeat(32), criteria: mk((i) => (i === 0 ? { verdict: null, basis_ref: null, score: null } : {})) }));
  });
  it('M-B2: the repository caps rows per revision but still replays an existing record at the cap', async () => {
    const small = new PostgresQualityRepository({ pool: runtime, maxPerRevision: (await repo.listByRevision(SCOPE(), REV)).length });
    await assert.rejects(() => small.insert(record({ record_sha256: 'b9'.repeat(32) })), /QUALITY_RECORD_LIMIT/);
    const first = (await repo.listByRevision(SCOPE(), REV))[0]; assert.equal((await small.insert(record({ record_sha256: first.record_sha256 }))).record_id, first.record_id);
  });
  it('matches the in-memory repository contract', async () => { const m = new InMemoryQualityRepository(); const r = record({ record_sha256: '9'.repeat(64) }); const a = await m.insert(r); assert.equal((await m.insert({ ...r, record_id: randomUUID() })).record_id, a.record_id); });
  it('INFO-5: the per-revision cap holds under concurrent inserts (advisory lock), not just sequentially', async () => {
    const have = (await repo.listByRevision(SCOPE(), REV)).length; const capped = new PostgresQualityRepository({ pool: runtime, maxPerRevision: have + 5 });
    const res = await Promise.allSettled(Array.from({ length: 24 }, (_, i) => capped.insert(record({ record_sha256: (i.toString(16).padStart(2, '0') + 'c').repeat(22).slice(0, 64) }))));
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 5); assert.ok(res.filter((r) => r.status === 'rejected').every((r) => /QUALITY_RECORD_LIMIT/.test(r.reason.message)));
    assert.equal((await repo.listByRevision(SCOPE(), REV)).length, have + 5);
  });
  it('FD-09/FD-08 columns: stored when present, nullable for legacy rows, and constrained (hash shape, expiry after creation, roster required)', async () => {
    const created = new Date('2026-12-04T10:00:00Z').toISOString(); const exp = new Date('2026-12-04T10:10:00Z').toISOString();
    const withExpiry = await repo.insert(record({ record_sha256: '3'.repeat(64), created_at: created, evidence_expires_at: exp, roster_sha256: '4'.repeat(64) })); assert.equal(new Date(withExpiry.evidence_expires_at).toISOString(), exp); assert.equal(withExpiry.roster_sha256, '4'.repeat(64));
    const legacy = await repo.insert(record({ record_sha256: '5'.repeat(64) })); assert.equal(legacy.evidence_expires_at, null); assert.equal(legacy.roster_sha256, null);
    await assert.rejects(() => repo.insert(record({ record_sha256: '6'.repeat(64), roster_sha256: 'nothex' })), /check/);
    await assert.rejects(() => repo.insert(record({ record_sha256: '7'.repeat(64), created_at: created, evidence_expires_at: created, roster_sha256: '4'.repeat(64) })), /check/, 'expiry must be after creation');
    await assert.rejects(() => repo.insert(record({ record_sha256: '8'.repeat(64), created_at: created, evidence_expires_at: exp })), /check/, 'an expiring record must name its roster');
    await assert.rejects(() => owner.query("update public.creative_quality_records set evidence_expires_at=now()"), /append-only/);
  });
});
