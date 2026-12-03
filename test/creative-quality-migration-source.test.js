const assert = require('node:assert/strict'); const { test } = require('node:test'); const fs = require('node:fs');
const file = fs.readdirSync('supabase/migrations').find((f) => /^20261204\d*_create_creative_quality_records\.sql$/.test(f));
test('creative_quality_records draft migration is source-only, RLS-forced, append-only and grants nothing to Supabase API roles', () => {
  assert.ok(file, 'migration is in the lane B range 20261204*');
  const s = fs.readFileSync(`supabase/migrations/${file}`, 'utf8');
  assert.match(s, /NOT APPLIED/); assert.match(s, /ROLLBACK NOTE/); assert.match(s, /begin;/); assert.match(s, /commit;/);
  assert.equal((s.match(/create table public\./g) || []).length, 1); assert.match(s, /create table public\.creative_quality_records/);
  assert.match(s, /enable row level security/); assert.match(s, /force row level security/);
  assert.match(s, /foreign key\(tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id\)references public\.campaign_revisions/);
  assert.match(s, /unique\(revision_id,record_sha256\)/); assert.match(s, /advisory boolean not null default true check\(advisory\)/);
  assert.match(s, /nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls/);
  assert.match(s, /grant select,insert on public\.creative_quality_records to bizgenie_creative_quality_runtime/);
  assert.doesNotMatch(s, /grant [^;]*(update|delete|truncate|all)[^;]* to /i);
  assert.doesNotMatch(s, /grant [^;]*\bto (anon|authenticated|service_role|public)\b/i); assert.match(s, /\['anon','authenticated','service_role'\]/);
  assert.doesNotMatch(s.replace(/^--.*$/gm, ''), /\b(insert into|update public|delete from|drop table public|truncate table)\b/i);
  assert.match(s, /before update or delete/);
});
test('M-B2 migration size/shape checks, text length checks and trigger search_path are present', () => {
  const s = fs.readFileSync(`supabase/migrations/${file}`, 'utf8');
  assert.match(s, /octet_length\(criteria::text\) <= 16384/); assert.match(s, /creative_quality_criteria_verdict/); assert.match(s, /creative_quality_criteria_basis_ref/);
  assert.match(s, /tenant_id text not null check\(length\(tenant_id\) between 1 and 120\)/); assert.match(s, /set search_path = pg_catalog/); assert.match(s, /advisory boolean not null default true check\(advisory\)/);
});
