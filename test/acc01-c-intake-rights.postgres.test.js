'use strict';
// BG-ACCELERATION-01 lane C (C5/C9): behaviour of the DRAFT extension migration on a DISPOSABLE PostgreSQL database.
// Gated on TEST_DATABASE_URL (a server where the test may create and drop databases). SKIPPED when it is unset, which is the case in the
// sprint sandbox: these tests have NOT been executed by lane C; hosted CI runs them only where a database service is configured.
const assert = require('node:assert/strict');
const { describe, it, before, after } = require('node:test');
const { Pool } = require('pg'); const fs = require('node:fs'); const path = require('node:path'); const { randomUUID } = require('node:crypto');
const { PostgresBillingRepository } = require('../src/billing'); const { PostgresBrandBrainRepository } = require('../src/brand-brain');
const { CustomerMediaIntakeService } = require('../src/media-intake/service');
const url = process.env.TEST_DATABASE_URL;
const A = { kind: 'customer', auth_user_id: '11111111-1111-4111-8111-111111111111' }, B = { kind: 'customer', auth_user_id: '22222222-2222-4222-8222-222222222222' };

(url ? describe : describe.skip)('C5 intake extension migration (disposable PostgreSQL)', { concurrency: 1 }, () => {
  let admin, pool, db, svc;
  const scopeA = { tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a' };
  const row = (o = {}) => ({ asset_id: randomUUID(), tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', created_by: A.auth_user_id, filename: 'a.png', content_type: 'image/png', declared_bytes: 10, storage_key: 'k/' + randomUUID(), rights_policy_version: 'v1', rights_statement: 's', rights_confirmed_at: new Date(), idempotency_key: randomUUID(), intent_hash: 'a'.repeat(64), created_at: new Date(), updated_at: new Date(), ...o });
  const insert = (o) => { const r = row(o), k = Object.keys(r); return pool.query(`insert into customer_media_intakes(${k.join(',')})values(${k.map((_, i) => '$' + (i + 1)).join(',')})`, k.map((x) => r[x])).then(() => r); };
  before(async () => {
    admin = new Pool({ connectionString: url }); db = 'acc01_c5_' + randomUUID().replaceAll('-', ''); await admin.query(`create database ${db}`);
    const u = new URL(url); u.pathname = '/' + db; pool = new Pool({ connectionString: u.toString(), max: 4 });
    await pool.query("create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable set search_path='' as 'select null::uuid'");
    await pool.query("do $$ begin if not exists(select 1 from pg_roles where rolname='anon')then create role anon nologin;end if;if not exists(select 1 from pg_roles where rolname='authenticated')then create role authenticated nologin;end if;if not exists(select 1 from pg_roles where rolname='service_role')then create role service_role nologin;end if;end $$");
    const dir = path.join(__dirname, '../supabase/migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) await pool.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const a of [A, B]) { await pool.query('insert into auth.users values($1)', [a.auth_user_id]); await pool.query('insert into customer_profiles(auth_user_id) values($1)', [a.auth_user_id]); }
    await pool.query("insert into tenants(tenant_id,name,created_by) values('tenant_a','A',$1),('tenant_b','B',$2)", [A.auth_user_id, B.auth_user_id]);
    await pool.query("insert into tenant_memberships(tenant_id,auth_user_id,role) values('tenant_a',$1,'owner'),('tenant_b',$2,'owner')", [A.auth_user_id, B.auth_user_id]);
    await pool.query("insert into projects(project_id,tenant_id,name) values('project_a','tenant_a','A'),('project_b','tenant_b','B')");
    const brain = new PostgresBrandBrainRepository({ pool }), meta = { version: 1, status: 'approved', created_at: '2026-10-26T12:00:00.000Z', updated_at: '2026-10-26T12:00:00.000Z' };
    await brain.upsert({ brand_id: 'brand_a', project_id: 'project_a', name: 'A', identity: { description: 'Synthetic.' }, commercial: { primary_cta: 'Go' }, metadata: meta });
    await brain.upsert({ brand_id: 'brand_b', project_id: 'project_b', name: 'B', identity: { description: 'Synthetic.' }, commercial: { primary_cta: 'Go' }, metadata: meta });
    svc = new CustomerMediaIntakeService({ billingRepository: new PostgresBillingRepository({ pool }), storage: { bucket: 'b', putImmutableObject: async () => undefined }, enabled: true, inspector: { inspect: async () => ({}) }, rightsPolicy: { version: 'synthetic.v1', statement: 'synthetic' } });
  });
  after(async () => { await pool?.end(); if (db) await admin.query(`drop database ${db}`); await admin?.end(); });

  it('legacy inserts (no C5 column) still succeed and the new columns are NULL', async () => { const r = await insert(); const x = (await pool.query('select * from customer_media_intakes where asset_id=$1', [r.asset_id])).rows[0]; for (const c of ['source_kind', 'rights_basis', 'use_scope', 'people_present', 'consent_ref', 'licence_ref', 'retention_class', 'expires_at']) assert.equal(x[c], null, c); });
  it('table constraints reject incoherent rights facts', async () => {
    for (const o of [{ source_kind: 'scraped' }, { rights_basis: 'x' }, { use_scope: 'x' }, { retention_class: 'x' }, { people_present: true }, { rights_basis: 'licensed' }, { rights_basis: 'reference_only', use_scope: 'brand_asset' }, { rights_basis: 'reference_only' }, { use_scope: 'reference_only', retention_class: 'brand' }, { consent_ref: '' }]) await assert.rejects(insert(o), JSON.stringify(o));
    await insert({ people_present: true, consent_ref: 'C1', rights_basis: 'licensed', licence_ref: 'L1', use_scope: 'brand_asset', retention_class: 'brand', source_kind: 'upload', expires_at: new Date(Date.now() + 1e9) });
  });
  it('recorded rights facts are immutable after insert; the state machine still works', async () => {
    const r = await insert({ use_scope: 'reference_only', rights_basis: 'reference_only' });
    for (const set of ["use_scope='brand_asset'", "rights_basis='owned'", "expires_at=now()+interval '1 day'", 'people_present=true', "consent_ref='x'"]) await assert.rejects(pool.query(`update customer_media_intakes set ${set} where asset_id=$1`, [r.asset_id]), set);
    await pool.query("update customer_media_intakes set state='quarantined',updated_at=now() where asset_id=$1", [r.asset_id]);
  });
  it('RLS stays enabled and no API role holds any privilege on the table', async () => {
    const x = (await pool.query("select relrowsecurity, has_table_privilege('anon',oid,'select,insert,update,delete') a, has_table_privilege('authenticated',oid,'select,insert,update,delete') b, has_table_privilege('service_role',oid,'select,insert,update,delete') c from pg_class where relname='customer_media_intakes' and relkind='r'")).rows[0];
    assert.deepEqual(x, { relrowsecurity: true, a: false, b: false, c: false });
  });
  it('cross-tenant: another tenant cannot initiate into, or read, tenant A scope; stored C5 fields round-trip for the owner', async () => {
    const out = await svc.initiate(A, { ...scopeA, filename: 'a.png', content_type: 'image/png', bytes: 10, rights_confirmed: true, idempotency_key: 'k1', rights_basis: 'reference_only' });
    assert.equal(out.use_scope, 'reference_only');
    await assert.rejects(svc.initiate(B, { ...scopeA, filename: 'a.png', content_type: 'image/png', bytes: 10, rights_confirmed: true, idempotency_key: 'k2', rights_basis: 'owned', people_present: false }), { code: 'RESOURCE_NOT_AVAILABLE' });
    await assert.rejects(svc.get(B, out.asset_id, scopeA), { code: 'RESOURCE_NOT_AVAILABLE' });
    assert.equal((await svc.get(A, out.asset_id, scopeA)).rights_basis, 'reference_only');
  });

  // Lane C-2 (M-C1): the SQL predicate used by findAuthorizedReference and quote-time rights() must agree with decideRelease on a real database.
  it('C-2: loader SQL and quote rights() agree with decideRelease for every rights combination, at the expiry boundary', async () => {
    const { objectKey, RightsAwareMediaReferenceLoader } = require('../src/media'); const { PostgresMediaAssetRepository } = require('../src/media/repository');
    const { PostgresGenerationQuoteService } = require('../src/generation-quotes/service'); const { decideRelease } = require('../src/reference-studio/referenceGuard');
    const NOW = new Date('2026-12-02T12:00:00.000Z'), at = (ms) => new Date(NOW.getTime() + ms);
    const cases = [{}, { rights_basis: 'owned', people_present: false }, { rights_basis: 'licensed', licence_ref: 'L1', people_present: false }, { use_scope: 'reference_only' }, { rights_basis: 'reference_only', use_scope: 'reference_only', people_present: false },
      { rights_basis: 'owned', people_present: true, consent_ref: 'C1' }, { rights_basis: 'owned' }, { source_kind: 'upload' }, { retention_class: 'campaign' },
      { rights_basis: 'owned', people_present: false, expires_at: at(1) }, { rights_basis: 'owned', people_present: false, expires_at: at(0) }, { rights_basis: 'owned', people_present: false, expires_at: at(-1) }];
    const repo = new PostgresMediaAssetRepository({ pool }), q = new PostgresGenerationQuoteService({ billingRepository: {}, now: () => NOW });
    for (const o of cases) {
      const id = randomUUID(), key = objectKey({ tenantId: 'tenant_a', projectId: 'project_a', mediaKind: 'image', assetId: id, extension: 'png' });
      // the media_assets row deliberately still advertises both generate rights (defence-in-depth case)
      await pool.query("insert into media_assets(asset_id,tenant_id,project_id,brand_id,source_kind,media_kind,storage_bucket,storage_key,mime_type,allowed_uses,status) values($1,'tenant_a','project_a','brand_a','reference','image','media-bucket',$2,'image/png',array['campaign.preview','image.generate.reference'],'active')", [id, key]);
      const r = await insert({ asset_id: id, storage_key: key, ...o }); await pool.query("update customer_media_intakes set state='quarantined',generation='1',sha256=$2 where asset_id=$1", [id, 'a'.repeat(64)]); await pool.query("update customer_media_intakes set state='ready' where asset_id=$1", [id]);
      const stored = (await pool.query('select * from customer_media_intakes where asset_id=$1', [id])).rows[0], expected = decideRelease({ asset: stored, destination: { kind: 'generation_provider', tenant_id: 'tenant_a' }, now: NOW }).allowed;
      const loaded = await new RightsAwareMediaReferenceLoader({ repository: repo, storage: { bucket: 'media-bucket', download: async () => Buffer.alloc(1) }, delivery: 'bytes', now: () => NOW }).load({ asset_id: id, tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', required_right: 'image.generate.reference' }).then(() => true, (e) => { assert.equal(e.code, 'MEDIA_ASSET_NOT_AVAILABLE'); return false; });
      const quoted = await q.rights(pool, { tenant_id: 'tenant_a', project_id: 'project_a', execution_class: 'image.normal', supplied_assets: [{ asset_id: id }] }, 'brand_a').then(() => true, (e) => { assert.equal(e.code, 'RESOURCE_NOT_AVAILABLE'); assert.equal(e.status, 404); return false; });
      assert.equal(loaded, expected, 'loader ' + JSON.stringify(o)); assert.equal(quoted, expected, 'quote ' + JSON.stringify(o));
    }
  });
  // CD-3 (m-C2): MEDIA_RELEASE_REQUIRE_C5 on/off, SQL twin vs decideRelease on a real database.
  it('CD-3: providerReleaseSql(requireC5) agrees with decideRelease(requireC5) for legacy and declared rows', async () => {
    const { providerReleaseSql, decideRelease } = require('../src/reference-studio/referenceGuard'); const NOW = new Date('2026-12-02T12:00:00.000Z');
    for (const o of [{}, { people_present: false }, { rights_basis: 'owned', people_present: false }, { rights_basis: 'owned' }, { source_kind: 'upload' }, { use_scope: 'reference_only' }]) {
      const id = randomUUID(); await insert({ asset_id: id, storage_key: 'k/' + id, ...o }); await pool.query("update customer_media_intakes set state='quarantined',generation='1',sha256=$2 where asset_id=$1", [id, 'a'.repeat(64)]); await pool.query("update customer_media_intakes set state='ready' where asset_id=$1", [id]);
      const stored = (await pool.query('select * from customer_media_intakes where asset_id=$1', [id])).rows[0];
      for (const requireC5 of [false, true]) {
        const sql = (await pool.query(`select ${providerReleaseSql('i', '$1', { requireC5 })} ok from customer_media_intakes i where i.asset_id=$2`, [NOW, id])).rows[0].ok;
        assert.equal(sql, decideRelease({ asset: stored, destination: { kind: 'generation_provider', tenant_id: 'tenant_a' }, now: NOW, requireC5 }).allowed, JSON.stringify({ o, requireC5 }));
      }
    }
  });
  it('C-2: the predicate is valid and fails closed on a database where the C5 columns do not exist (pre-migration shape)', async () => {
    const { providerReleaseSql } = require('../src/reference-studio/referenceGuard');
    const r = await pool.query(`select ${providerReleaseSql('i', '$1')} ok from (select 'x'::text asset_id, 'ready'::text state) i`, [new Date()]); assert.equal(r.rows[0].ok, true);
  });
});
