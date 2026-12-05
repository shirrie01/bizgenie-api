// BG-ACC07: the #326 runtime-role evidence tool run against the early-access roles on a disposable database. Synthetic; not a target check.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { Pool } = require("pg");
const endpoint = process.env.TEST_DATABASE_URL;
const root = path.join(__dirname, "..");

test("evidence tool: declared early-access profiles are READY for dedicated logins and not for over-privileged or mis-declared ones", { skip: !endpoint }, async (t) => {
  const db = new URL(endpoint); assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(db.hostname));
  const admin = new Pool({ connectionString: db.toString() }); t.after(() => admin.end());
  const name = "ea_ev_" + randomUUID().replaceAll("-", ""); const tag = name.slice(-8);
  await admin.query(`CREATE DATABASE ${name}`); db.pathname = "/" + name;
  const pool = new Pool({ connectionString: db.toString(), max: 2 });
  const logins = [];
  t.after(async () => { await pool.end(); const c = new Pool({ connectionString: endpoint }); try { await c.query(`DROP DATABASE ${name}`); for (const r of logins) await c.query(`DROP ROLE IF EXISTS ${r}`); } finally { await c.end(); } });
  await pool.query("do $$ declare r text; begin foreach r in array array['anon','authenticated','service_role'] loop if not exists(select 1 from pg_roles where rolname=r) then execute format('create role %I nologin', r); end if; end loop; end $$");
  await pool.query(fs.readFileSync(path.join(root, "supabase/migrations/20261211090000_create_early_access_interest.sql"), "utf8"));
  await pool.query("create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key); insert into supabase_migrations.schema_migrations values ('20261211090000')");
  const mk = async (n, member, extra = "") => { const r = `ea_${n}_${tag}`; logins.push(r); await admin.query(`create role ${r} login password 'pw_${tag}' nosuperuser nobypassrls nocreatedb nocreaterole noreplication inherit ${extra}`); if (member) await pool.query(`grant ${member} to ${r}`); await pool.query(`grant usage on schema supabase_migrations to ${r}; grant select on supabase_migrations.schema_migrations to ${r}`); return r; };
  const url = (r) => { const u = new URL(db.toString()); u.username = r; u.password = "pw_" + tag; return u.toString(); };
  const run = (login, profile, extraArgs = []) => {
    const file = path.join(root, "docs/engineering/acceleration/profiles", profile);
    try { return { code: 0, out: JSON.parse(execFileSync("node", [path.join(root, "scripts/ops/runtime-role-evidence.js"), "--url-env", "EA_URL", "--expect", file, ...extraArgs], { env: { ...process.env, EA_URL: url(login) }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) }; }
    catch (e) { let out = null; try { out = JSON.parse(e.stdout); } catch {} if (process.env.EA_DEBUG) console.error(String(e.stderr)); return { code: e.status, out }; }
  };
  const rt = await mk("rt", "bizgenie_early_access_runtime"), ops = await mk("ops", "bizgenie_early_access_ops");
  const a = run(rt, "early-access-runtime.expectations.json");
  assert.equal(a.code, 0, JSON.stringify(a.out && (a.out.readiness || a.out.verdict)));
  assert.equal(a.out.readiness.verdict, "READY");
  const b = run(ops, "early-access-ops.expectations.json");
  assert.equal(b.code, 0, JSON.stringify(b.out && (b.out.readiness || b.out.verdict)));
  // negative: the ops login judged against the runtime profile is not READY (extra privileges / forbidden membership declared)
  assert.notEqual(run(ops, "early-access-runtime.expectations.json").code, 0);
  assert.notEqual(run(rt, "early-access-ops.expectations.json").code, 0);
  // negative: a login that is a superuser-like over-grant (delete on receipts, an append-only table) is BLOCKED
  const bad = await mk("bad", "bizgenie_early_access_runtime");
  await pool.query(`grant delete on public.early_access_receipts to bizgenie_early_access_runtime`);
  const c = run(bad, "early-access-runtime.expectations.json"); assert.equal(c.code, 1); assert.equal(c.out.readiness.verdict, "BLOCKED");
  await pool.query(`revoke delete on public.early_access_receipts from bizgenie_early_access_runtime`);
  // negative: an unmigrated history makes the profile incomplete/blocked, never green
  await pool.query("delete from supabase_migrations.schema_migrations");
  assert.notEqual(run(rt, "early-access-runtime.expectations.json").code, 0);
  // negative: an empty expectations document can never be green
  const empty = path.join(require("node:os").tmpdir(), "ea-empty-" + tag + ".json"); fs.writeFileSync(empty, "{}");
  try { execFileSync("node", [path.join(root, "scripts/ops/runtime-role-evidence.js"), "--url-env", "EA_URL", "--expect", empty], { env: { ...process.env, EA_URL: url(rt) }, stdio: "pipe" }); assert.fail("empty expectations went green"); } catch (e) { assert.equal(e.status, 4); }
});
