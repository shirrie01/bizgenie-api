// BG-ACC05 C6: runtime role evidence tooling on DISPOSABLE PostgreSQL only (gated on TEST_DATABASE_URL). Creates throw-away roles in a throw-away database; touches no target.
const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');
const { after, before, describe, it } = require('node:test'); const { Pool } = require('pg'); const { execFileSync } = require('node:child_process');
const { collectRuntimeRoleEvidence, evaluateRuntimeRoleEvidence, evaluateReadiness, probePoolIsolation } = require('../src/security/runtimeRoleEvidence');
const URL_ = process.env.TEST_DATABASE_URL; const d = URL_ ? describe : describe.skip;
const EXPECT = { appendOnlyTables: ['creative_quality_records'], mutableTables: [], requiredObjects: ['creative_quality_records'] };
d('C6 runtime role evidence on disposable PostgreSQL', { concurrency: 1 }, () => {
  let admin, pool, db; const tag = `${process.pid}_${Date.now()}`.toLowerCase(); const roles = [];
  const urlFor = (role) => { const u = new URL(URL_); u.pathname = `/${db}`; u.username = role; u.password = 'pw_' + tag; return u.toString(); };
  const asRole = async (role, fn) => { const p = new Pool({ connectionString: urlFor(role), max: 2 }); p.on('error', () => {}); try { const c = await p.connect(); try { return await fn(c, p); } finally { c.release(); } } finally { await p.end(); } };
  const mkRole = async (name, attrs, grants = []) => { const r = `rt_${name}_${tag}`; roles.push(r); await admin.query(`create role ${r} login password 'pw_${tag}' ${attrs}`); for (const g of grants) await pool.query(g.replace(/\$R/g, r)); return r; };
  before(async () => {
    admin = new Pool({ connectionString: URL_, max: 3 }); admin.on('error', () => {}); db = `acc05_role_${tag}`;
    await admin.query(`create database ${db}`); const u = new URL(URL_); u.pathname = `/${db}`; pool = new Pool({ connectionString: u.toString(), max: 4 }); pool.on('error', () => {});
    for (const r of ['anon', 'authenticated', 'service_role']) await admin.query(`do $$ begin if not exists(select 1 from pg_roles where rolname='${r}') then create role ${r} nologin; end if; end $$`);
    await pool.query("create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable set search_path='' as 'select null::uuid'");
    const dir = path.join(__dirname, '..', 'supabase', 'migrations'); for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) { try { await pool.query(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { e.message = `${f}: ${e.message}`; throw e; } }
  });
  after(async () => { await pool?.end(); if (admin && db) { for (let i = 0; i < 40; i++) { const r = await admin.query('select count(*)::int n from pg_stat_activity where datname=$1', [db]); if (!r.rows[0].n) break; await new Promise((x) => setTimeout(x, 250)); } await admin.query(`drop database if exists ${db}`); for (const r of roles) await admin.query(`drop role if exists ${r}`); } await admin?.end(); });

  it('a least-privilege LOGIN member of the NOLOGIN quality role passes (the NOLOGIN role alone is not proof of a runtime login)', async () => {
    const good = await mkRole('good', 'nosuperuser nobypassrls nocreatedb nocreaterole noreplication inherit', ['grant bizgenie_creative_quality_runtime to $R']);
    const ev = await asRole(good, (c) => collectRuntimeRoleEvidence(c, { tables: EXPECT.appendOnlyTables, requiredObjects: EXPECT.requiredObjects }));
    const v = evaluateRuntimeRoleEvidence(ev, EXPECT); assert.deepEqual(v.findings, []); assert.equal(v.ok, true); assert.equal(ev.who.rolcanlogin, true);
    const base = (await pool.query("select rolcanlogin from pg_roles where rolname='bizgenie_creative_quality_runtime'")).rows[0]; assert.equal(base.rolcanlogin, false, 'the migration role cannot log in; only a separate login role can be the runtime identity');
  });
  it('refuses superuser, BYPASSRLS, over-broad and table-owning roles with specific findings', async () => {
    const su = await mkRole('su', 'superuser'); const sv = evaluateRuntimeRoleEvidence(await asRole(su, (c) => collectRuntimeRoleEvidence(c, { tables: EXPECT.appendOnlyTables, requiredObjects: EXPECT.requiredObjects })), EXPECT);
    assert.ok(sv.findings.some((f) => f.code === 'ROLE_IS_SUPERUSER')); assert.equal(sv.ok, false);
    const by = await mkRole('by', 'bypassrls nosuperuser', ['grant bizgenie_creative_quality_runtime to $R']); assert.ok(evaluateRuntimeRoleEvidence(await asRole(by, (c) => collectRuntimeRoleEvidence(c, { tables: EXPECT.appendOnlyTables })), EXPECT).findings.some((f) => f.code === 'ROLE_BYPASSES_RLS'));
    const wide = await mkRole('wide', 'nosuperuser createrole createdb', ['grant bizgenie_creative_quality_runtime to $R', 'grant create on schema public to $R', 'grant update, delete, truncate on public.creative_quality_records to $R']);
    const codes = evaluateRuntimeRoleEvidence(await asRole(wide, (c) => collectRuntimeRoleEvidence(c, { tables: EXPECT.appendOnlyTables })), EXPECT).findings.map((f) => f.code);
    for (const c of ['ROLE_CAN_CREATE_ROLES', 'ROLE_CAN_CREATE_DATABASES', 'ROLE_CAN_CREATE_IN_PUBLIC_SCHEMA', 'TRUNCATE_GRANTED', 'APPEND_ONLY_TABLE_MUTABLE']) assert.ok(codes.includes(c), c);
    const owner = await mkRole('owner', 'nosuperuser', ['alter table public.creative_quality_records owner to $R']); const oc = evaluateRuntimeRoleEvidence(await asRole(owner, (c) => collectRuntimeRoleEvidence(c, { tables: EXPECT.appendOnlyTables })), EXPECT).findings.map((f) => f.code); assert.ok(oc.includes('TABLE_OWNED_BY_RUNTIME_ROLE'));
    await pool.query(`alter table public.creative_quality_records owner to ${(await pool.query('select current_user u')).rows[0].u}`);
  });
  it('missing grants, missing objects, and unverifiable or missing migration history all fail closed', async () => {
    const none = await mkRole('none', 'nosuperuser'); let v = evaluateRuntimeRoleEvidence(await asRole(none, (c) => collectRuntimeRoleEvidence(c, { tables: ['creative_quality_records', 'no_such_table'], requiredObjects: ['no_such_table'], historyTable: 'supabase_migrations.schema_migrations' })), { ...EXPECT, appendOnlyTables: ['creative_quality_records', 'no_such_table'], requiredMigrationVersions: ['20261204090000'] });
    const codes = v.findings.map((f) => f.code); for (const c of ['SELECT_NOT_GRANTED', 'TABLE_MISSING', 'REQUIRED_OBJECT_MISSING', 'MIGRATION_HISTORY_UNVERIFIABLE']) assert.ok(codes.includes(c), c); assert.equal(v.ok, false);
    await pool.query("create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key); insert into supabase_migrations.schema_migrations values('20261204090000'); grant usage on schema supabase_migrations to " + none + "; grant select on supabase_migrations.schema_migrations to " + none);
    const have = evaluateRuntimeRoleEvidence(await asRole(none, (c) => collectRuntimeRoleEvidence(c, { historyTable: 'supabase_migrations.schema_migrations' })), { requiredMigrationVersions: ['20261204090000', '20261209090000'] }); assert.deepEqual(have.findings.filter((f) => f.code.startsWith('MIGRATION')), [{ code: 'MIGRATION_NOT_APPLIED', subject: '20261209090000' }]);
    assert.equal(evaluateRuntimeRoleEvidence(null).ok, false);
    await assert.rejects(asRole(none, (c) => collectRuntimeRoleEvidence(c, { tables: ['x; drop table y'] })), /IDENTIFIER_INVALID/);
  });
  it('pool isolation: transaction-local claims never leak across pooled requests; a session-level claim is detected', async () => {
    const good = await mkRole('pool', 'nosuperuser'); const p = new Pool({ connectionString: urlFor(good), max: 1 }); p.on('error', () => {});
    const clean = await probePoolIsolation(p, { rounds: 8 }); assert.equal(clean.ok, true); assert.equal(clean.reused_connection_observed, true); assert.deepEqual(clean.leaks, []);
    const c = await p.connect(); await c.query("select set_config('bizgenie.runtime_probe','tenant_leak',false)"); c.release();
    const leaky = await probePoolIsolation(p, { rounds: 3 }); assert.equal(leaky.ok, false); assert.ok(leaky.leaks.length >= 1);
    await p.end();
  });
  it('the operator CLI reads the URL only from a named env var, is read-only, refuses missing config, never prints the URL, and gives a READY verdict only for a complete declared profile', async () => {
    await pool.query("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations(version text primary key); insert into supabase_migrations.schema_migrations values('20261204090000') on conflict do nothing");
    const good = await mkRole('cli', 'nosuperuser nobypassrls inherit', ['grant bizgenie_creative_quality_runtime to $R', 'grant usage on schema supabase_migrations to $R', 'grant select on supabase_migrations.schema_migrations to $R']);
    const FULL = { control_profile: 'bizgenie-runtime-draft-v1', appendOnlyTables: ['creative_quality_records'], mutableTables: [], requiredObjects: ['creative_quality_records'], historyTable: 'supabase_migrations.schema_migrations', requiredMigrationVersions: ['20261204090000'] };
    const write = (name, doc) => { const f = path.join(require('node:os').tmpdir(), `expect_${name}_${tag}.json`); fs.writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc)); return f; }; const files = [];
    const run = (env, args) => { try { return { code: 0, out: execFileSync('node', [path.join(__dirname, '..', 'scripts', 'ops', 'runtime-role-evidence.js'), ...args], { env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: String(e.stdout || ''), err: String(e.stderr || '') }; } };
    const cli = (doc, user = good, extra = []) => { const f = write('x' + files.length, doc); files.push(f); return run({ RT_URL: urlFor(user) }, ['--url-env', 'RT_URL', '--expect', f, ...extra]); };
    // The exact reproducer: a valid runtime login and an EMPTY expectations document must never be green.
    const empty = cli({}); assert.equal(empty.code, 4, empty.err); const ej = JSON.parse(empty.out); assert.equal(ej.ok, false); assert.equal(ej.readiness.verdict, 'INCOMPLETE'); const ec = ej.readiness.incomplete.map((x) => x.code);
    for (const c of ['EXPECTATIONS_EMPTY', 'CONTROL_PROFILE_NOT_DECLARED', 'TABLE_EXPECTATIONS_MISSING', 'MIGRATION_HISTORY_TABLE_NOT_DECLARED', 'REQUIRED_MIGRATIONS_NOT_DECLARED']) assert.ok(ec.includes(c), c);
    for (const doc of ['[]', 'null', '"x"']) assert.notEqual(cli(doc).code, 0, doc);
    assert.equal(cli({ appendOnlyTables: ['creative_quality_records'] }).code, 4, 'tables alone are not a readiness profile');
    assert.equal(cli({ ...FULL, control_profile: undefined }).code, 4); assert.equal(cli({ ...FULL, requiredMigrationVersions: [] }).code, 4); assert.equal(cli({ ...FULL, historyTable: undefined }).code, 4);
    assert.equal(cli({ ...FULL, control_profile: undefined }).code, 4); assert.equal(cli({ ...FULL, requiredMigrationVersions: [] }).code, 4); assert.equal(cli({ ...FULL, historyTable: undefined }).code, 4);
    assert.equal(cli({}, good, ['--role-only']).code, 4, 'role-only mode is never exit 0 for an empty document'); assert.equal(JSON.parse(cli({}, good, ['--role-only']).out).readiness.verdict, 'NOT_ASSESSED');
    // Complete declared profile with real evidence: READY
    const ok = cli(FULL); assert.equal(ok.code, 0, ok.err + ok.out.slice(0, 600)); const j = JSON.parse(ok.out); assert.equal(j.ok, true); assert.equal(j.readiness.verdict, 'READY'); assert.equal(j.role, good); assert.ok(!ok.out.includes('pw_' + tag), 'no secret in output'); assert.ok(j.evidence.tables[0].policies.length >= 1, 'policies attested');
    // Evidence that fails is BLOCKED, not INCOMPLETE
    assert.equal(JSON.parse(cli({ ...FULL, requiredMigrationVersions: ['20261209090000'] }).out).readiness.verdict, 'BLOCKED'); assert.equal(cli({ ...FULL, appendOnlyTables: ['creative_quality_records', 'no_such_table'] }).code, 1);
    const f0 = files[0]; assert.equal(run({}, ['--url-env', 'RT_URL', '--expect', f0]).code, 2); assert.equal(run({ RT_URL: urlFor(good) }, ['--url-env', 'lowercase', '--expect', f0]).code, 2);
    const su = await mkRole('clisu', 'superuser'); assert.equal(cli(FULL, su).code, 1);
    for (const f of files) fs.unlinkSync(f);
  });
  it('evaluateReadiness: a clean role with no declarations is INCOMPLETE, never READY; unattested pool isolation is INCOMPLETE', async () => {
    const good = await mkRole('rdy', 'nosuperuser nobypassrls inherit', ['grant bizgenie_creative_quality_runtime to $R']); const ev = await asRole(good, (c) => collectRuntimeRoleEvidence(c, { tables: EXPECT.appendOnlyTables }));
    assert.equal(evaluateReadiness(ev, { ok: true, reused_connection_observed: true }, {}).verdict, 'INCOMPLETE'); assert.equal(evaluateReadiness(ev, { ok: true, reused_connection_observed: true }, undefined).ready, false);
    const decl = { control_profile: 'bizgenie-runtime-draft-v1', appendOnlyTables: EXPECT.appendOnlyTables, historyTable: 'supabase_migrations.schema_migrations', requiredMigrationVersions: ['1'] };
    assert.ok(evaluateReadiness(ev, null, decl).incomplete.some((x) => x.code === 'POOL_ISOLATION_NOT_ATTESTED')); assert.ok(evaluateReadiness(ev, { ok: false, reused_connection_observed: true }, decl).incomplete.some((x) => x.code === 'POOL_ISOLATION_NOT_ATTESTED'));
    assert.equal(evaluateReadiness(null, { ok: true, reused_connection_observed: true }, decl).verdict, 'BLOCKED');
  });
});
