'use strict';
// Lane A2 DRAFT migration 20261207090000: source checks (always run) and parity against a DISPOSABLE PostgreSQL (gated on TEST_DATABASE_URL, e.g.
// postgresql://postgres@127.0.0.1:5455/postgres on a throwaway local server; skipped otherwise). The test creates and drops its own database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const { randomUUID } = require('node:crypto');
const dir = path.join(__dirname, '../supabase/migrations');
const all = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const mine = all.filter((f) => /^20261207\d*_/.test(f));

test('lane A2 migrations are only in the 20261207* range, exactly one, sorting after every earlier migration', () => {
  assert.equal(mine.length, 1); assert.ok(all.slice(all.indexOf(mine[0]) + 1).every((f) => /^202612(0[89]|[1-3]\d)/.test(f)), 'only later lane ranges (20261208+) may sort after the 20261207 draft');
  assert.ok(all.indexOf(mine[0]) > all.findIndex((f) => /add_media_asset_internal_release_path/.test(f)));
});
test('DRAFT, additive, no data deletion, registry and tombstones immutable, no media columns, rollback note', () => {
  const sql = fs.readFileSync(path.join(dir, mine[0]), 'utf8'), code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').toLowerCase();
  assert.match(sql, /DRAFT/); assert.match(sql, /never applied/i); assert.match(sql, /ROLLBACK NOTE/);
  for (const bad of [/\bdelete\s+from\b/, /\btruncate\s+table\b/, /\bdrop\s+table\b/, /\bdrop\s+column\b/, /\balter\s+column\b/, /\bupdate\s+public\./, /disable row level security/, /create policy/, /\bgrant\b/]) assert.doesNotMatch(code, bad);
  for (const t of ['media_release_paths', 'media_asset_release_provenance', 'reference_deletion_tombstones']) { assert.match(code, new RegExp(`alter table public\\.${t} enable row level security`)); assert.match(code, new RegExp(`${t}[^;]*from public`)); }
  assert.match(code, /before update or delete on public\.media_release_paths/); assert.match(code, /before truncate on public\.media_release_paths/);
  assert.match(code, /before update or delete on public\.reference_deletion_tombstones/); assert.match(code, /create constraint trigger media_assets_release_provenance_chk/);
  const tomb = code.slice(code.indexOf('create table if not exists public.reference_deletion_tombstones'), code.indexOf(');', code.indexOf('create table if not exists public.reference_deletion_tombstones')));
  for (const banned of ['storage', 'bucket', 'url', 'bytes', 'data ', 'object']) assert.ok(!tomb.includes(banned), banned);
  assert.ok(!/create or replace function public\.protect_media_asset_authority/.test(code), 'does not rewrite the authority trigger');
});
test('the SQL registry seed equals the code allow-list', () => {
  const sql = fs.readFileSync(path.join(dir, mine[0]), 'utf8'); const { RELEASE_PATH_IDS } = require('../src/reference-lifecycle/releasePaths');
  const seeded = [...sql.matchAll(/values \('([a-z_]+)', 'FD-05'/g)].map((m) => m[1]); assert.deepEqual(seeded.sort(), [...RELEASE_PATH_IDS].sort());
});

const url = process.env.TEST_DATABASE_URL;
(url ? test : test.skip)('PG parity (disposable database): registry, provenance, tombstones, privileges, planner tombstone insertable', async () => {
  const { Pool } = require('pg'); const { PostgresBrandBrainRepository } = require('../src/brand-brain'); const { objectKey } = require('../src/media');
  const { planReferenceDeletion } = require('../src/reference-lifecycle/planner'); const { RELEASE_PATH_IDS } = require('../src/reference-lifecycle/releasePaths');
  const admin = new Pool({ connectionString: url }), db = 'acc02_a_' + randomUUID().replaceAll('-', ''); await admin.query(`create database ${db}`);
  const u = new URL(url); u.pathname = '/' + db; const pool = new Pool({ connectionString: u.toString(), max: 4 });
  try {
    await pool.query("create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable set search_path='' as 'select null::uuid'");
    await pool.query("do $$ begin if not exists(select 1 from pg_roles where rolname='anon')then create role anon nologin;end if;if not exists(select 1 from pg_roles where rolname='authenticated')then create role authenticated nologin;end if;if not exists(select 1 from pg_roles where rolname='service_role')then create role service_role nologin bypassrls;end if;end $$");
    for (const f of all) await pool.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    const A = '11111111-1111-4111-8111-111111111111'; await pool.query('insert into auth.users values($1)', [A]); await pool.query('insert into customer_profiles(auth_user_id) values($1)', [A]);
    await pool.query("insert into tenants(tenant_id,name,created_by) values('tenant_a','A',$1)", [A]); await pool.query("insert into tenant_memberships(tenant_id,auth_user_id,role) values('tenant_a',$1,'owner')", [A]);
    await pool.query("insert into projects(project_id,tenant_id,name) values('project_a','tenant_a','A')");
    await new PostgresBrandBrainRepository({ pool }).upsert({ brand_id: 'brand_a', project_id: 'project_a', name: 'A', identity: { description: 'Synthetic.' }, commercial: { primary_cta: 'Go' }, metadata: { version: 1, status: 'approved', created_at: '2026-10-26T12:00:00.000Z', updated_at: '2026-10-26T12:00:00.000Z' } });
    // registry == code allow-list; immutable
    assert.deepEqual((await pool.query('select path_id from media_release_paths order by 1')).rows.map((r) => r.path_id), [...RELEASE_PATH_IDS].sort());
    await assert.rejects(pool.query("update media_release_paths set approved_by='x'"), /append-only/); await assert.rejects(pool.query('delete from media_release_paths'), /append-only/); await assert.rejects(pool.query('truncate media_release_paths'), /append-only|foreign key/);
    await assert.rejects(pool.query("insert into media_release_paths(path_id,approved_by,description) values('Bad Path','x','y')"), /check/);
    const ins = (id, flag, kind = 'reference') => `insert into media_assets(asset_id,tenant_id,project_id,${kind === 'reference' ? 'brand_id,' : ''}source_kind,media_kind,storage_bucket,storage_key,mime_type,allowed_uses,status,internal_release_path) values('${id}','tenant_a','project_a',${kind === 'reference' ? "'brand_a'," : ''}'${kind}','image','media-bucket','${objectKey({ tenantId: 'tenant_a', projectId: 'project_a', mediaKind: 'image', assetId: id, extension: 'png' })}','image/png',array['campaign.preview'],'active',${flag ? `'${flag}'` : 'null'})`;
    // flagged asset needs verified provenance at commit
    const id1 = randomUUID(); await assert.rejects(pool.query(ins(id1, 'platform_reference_ingest')), /requires verified provenance/);
    const id2 = randomUUID(); await pool.query(`with a as (${ins(id2, 'platform_reference_ingest')} returning asset_id) insert into media_asset_release_provenance(asset_id,path_id,verifier,evidence_ref) select asset_id,'platform_reference_ingest','test','synthetic' from a`);
    await assert.rejects(pool.query(ins(randomUUID(), 'customer_says_so')), /media_assets_internal_release_path_fk/);
    await assert.rejects(pool.query("update media_asset_release_provenance set verifier='x'"), /append-only/); await assert.rejects(pool.query('delete from media_asset_release_provenance'), /append-only/);
    await assert.rejects(pool.query("update media_assets set internal_release_path=null where asset_id=$1", [id2]), /immutable/);
    await pool.query(ins(randomUUID(), null)); // unflagged reference unaffected
    // no customer-flaggable generated asset: the flag is reference-only
    await assert.rejects(pool.query(`insert into media_assets(asset_id,tenant_id,project_id,generation_job_id,generation_id,source_kind,media_kind,storage_bucket,storage_key,mime_type,allowed_uses,status,internal_release_path) values($1,'tenant_a','project_a','j','g','generated','image','b',$2,'image/png','{}','active','platform_reference_ingest')`, [randomUUID(), 'k']), /./);
    // tombstones: planner output is insertable; append-only; no media columns
    const aid = randomUUID(), now = new Date('2026-12-03T12:00:00.000Z');
    const plan = planReferenceDeletion({ tenantId: 'tenant_a', now, config: { retentionDays: 30 }, assets: [{ asset_id: aid, tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', sha256: 'a'.repeat(64), source_kind: 'reference', created_at: '2026-10-01T00:00:00Z', storage_bucket: 'b', storage_key: 'k' }], derived: [{ derived_id: 'fp1', kind: 'fingerprint', tenant_id: 'tenant_a', asset_ids: [aid] }], storageObjects: [] });
    const t = plan.assets[0].tombstone;
    await pool.query('insert into reference_deletion_tombstones(asset_id,tenant_id,project_id,brand_id,sha256,deletion_reason,expiry_basis,expired_at,planned_at,plan_id,derived) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [t.asset_id, t.tenant_id, t.project_id, t.brand_id, t.sha256, t.deletion_reason, t.expiry_basis, t.expired_at, t.planned_at, plan.plan_id, JSON.stringify(t.derived)]);
    await assert.rejects(pool.query('insert into reference_deletion_tombstones(asset_id,tenant_id,deletion_reason,planned_at,plan_id) values($1,$2,$3,now(),$4)', [randomUUID(), 't', 'because', 'a'.repeat(64)]), /check/);
    await assert.rejects(pool.query('insert into reference_deletion_tombstones(asset_id,tenant_id,deletion_reason,planned_at,plan_id,sha256) values($1,$2,$3,now(),$4,$5)', [randomUUID(), 't', 'takedown', 'a'.repeat(64), 'zz']), /check/);
    await assert.rejects(pool.query("update reference_deletion_tombstones set deletion_reason='takedown'"), /append-only/); await assert.rejects(pool.query('delete from reference_deletion_tombstones'), /append-only/);
    const cols = (await pool.query("select column_name from information_schema.columns where table_name='reference_deletion_tombstones'")).rows.map((r) => r.column_name);
    for (const c of cols) assert.ok(!/key|bucket|url|byte|object|data$/.test(c), c);
    // privileges and RLS
    for (const tbl of ['media_release_paths', 'media_asset_release_provenance', 'reference_deletion_tombstones']) {
      const x = (await pool.query("select relrowsecurity, has_table_privilege('anon',oid,'select,insert,update,delete') a, has_table_privilege('authenticated',oid,'select,insert,update,delete') b from pg_class where relname=$1 and relkind='r'", [tbl])).rows[0];
      assert.deepEqual(x, { relrowsecurity: true, a: false, b: false }, tbl);
    }
  } finally { await pool.end(); await admin.query(`drop database ${db}`); await admin.end(); }
});
