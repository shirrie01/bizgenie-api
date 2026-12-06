// BG-SEC01 S1: executeDeletion must be atomic and replay-accurate under concurrency. Disposable PostgreSQL only; synthetic data.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Pool } = require("pg");
const ops = require("../src/early-access/operations");
const { OPS_ROLE } = require("../src/early-access/runtime");
const endpoint = process.env.TEST_DATABASE_URL;

test("executeDeletion: overlapping calls, replay, absent request, dependency counts, rollback", { skip: !endpoint }, async (t) => {
  const db = new URL(endpoint); assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(db.hostname));
  const admin = new Pool({ connectionString: db.toString() }); t.after(() => admin.end());
  const name = "ea_d_" + randomUUID().replaceAll("-", ""); await admin.query(`CREATE DATABASE ${name}`); db.pathname = "/" + name;
  const pool = new Pool({ connectionString: db.toString(), max: 12 });
  t.after(async () => { await pool.end(); const c = new Pool({ connectionString: endpoint }); try { await c.query(`DROP DATABASE ${name}`); } finally { await c.end(); } });
  await pool.query("do $$ declare r text; begin foreach r in array array['anon','authenticated','service_role'] loop if not exists(select 1 from pg_roles where rolname=r) then execute format('create role %I nologin', r); end if; end loop; end $$");
  await pool.query(fs.readFileSync(path.join(__dirname, "../supabase/migrations/20261211090000_create_early_access_interest.sql"), "utf8"));
  const opsPool = { query: async (...a) => { const c = await pool.connect(); try { await c.query(`set role ${OPS_ROLE}`); return await c.query(...a); } finally { try { await c.query("reset role"); } finally { c.release(); } } },
    connect: async () => { const c = await pool.connect(); await c.query(`set role ${OPS_ROLE}`); const rel = c.release.bind(c); c.release = () => { c.query("reset role").finally(rel); }; return c; } };
  const now = new Date("2026-12-12T12:00:00Z");
  const lead = async (n, receipts = 1) => {
    const id = randomUUID();
    await pool.query("insert into public.early_access_leads(id,work_email,profile,intention,received_at,expires_at) values($1,$2,'{}','early_access',$3,$4)", [id, `d${n}@example.test`, now, new Date(now.getTime() + 86400000)]);
    for (let i = 0; i < receipts; i++) await pool.query("insert into public.early_access_receipts(submission_id,reference_id,lead_id,fingerprint,intention,marketing_consent,consent,attribution,received_at) values($1,$2,$3,$4,'early_access',false,'{}','{}',$5)", [`s${n}-${i}`, `r${n}-${i}`, id, "f" + n + i, now]);
    return id;
  };
  const request = async (n) => (await ops.requestDeletion(opsPool, { workEmail: `d${n}@example.test`, verifiedBy: "op-1", verificationRef: "T-" + n, now })).request_id;

  // overlapping executes: exactly one reports deleted, every other caller sees the replay result, evidence is written once
  await lead(1, 3); const r1 = await request(1);
  const outs = await Promise.all(Array.from({ length: 8 }, () => ops.executeDeletion(opsPool, { requestId: r1, execute: true, now })));
  assert.equal(outs.filter((o) => o.deleted === true).length, 1, JSON.stringify(outs));
  assert.deepEqual(outs.find((o) => o.deleted), { dry_run: false, deleted: true, receipts_deleted: 3, invitations_deleted: 0 });
  assert.equal(outs.filter((o) => o.already_executed === true).length, 7);
  const ev = (await pool.query("select receipts_deleted, invitations_deleted, executed_at from public.early_access_deletion_requests where id=$1", [r1])).rows[0];
  assert.deepEqual([ev.receipts_deleted, ev.invitations_deleted], [3, 0]);

  // absent request
  await assert.rejects(ops.executeDeletion(opsPool, { requestId: randomUUID(), execute: true }), /not found/);
  await assert.rejects(ops.executeDeletion(opsPool, { requestId: randomUUID() }), /not found/);

  // dry run is read-only and does not lock out or consume the request
  const l2 = await lead(2, 2); const r2 = await request(2);
  assert.deepEqual(await ops.executeDeletion(opsPool, { requestId: r2 }), { dry_run: true, receipts: 2, invitations: 0 });
  assert.equal((await pool.query("select count(*)::int n from public.early_access_leads where id=$1", [l2])).rows[0].n, 1);

  // lead already gone (e.g. retention purge): fail closed, nothing recorded as executed
  await pool.query("delete from public.early_access_leads where id=$1", [l2]);
  await assert.rejects(ops.executeDeletion(opsPool, { requestId: r2, execute: true, now }), /lead no longer exists/);
  assert.equal((await pool.query("select executed_at from public.early_access_deletion_requests where id=$1", [r2])).rows[0].executed_at, null);

  // rollback: a failure after the lead delete leaves the lead and its receipts intact and the request unexecuted
  const l3 = await lead(3, 2); const r3 = await request(3);
  await pool.query("create function public.sec01_fail() returns trigger language plpgsql as $f$ begin raise exception 'sec01 injected failure'; end $f$");
  await pool.query("create trigger sec01_fail before update on public.early_access_deletion_requests for each row execute function public.sec01_fail()");
  await assert.rejects(ops.executeDeletion(opsPool, { requestId: r3, execute: true, now }), /injected failure/);
  assert.equal((await pool.query("select count(*)::int n from public.early_access_leads where id=$1", [l3])).rows[0].n, 1);
  assert.equal((await pool.query("select count(*)::int n from public.early_access_receipts where lead_id=$1", [l3])).rows[0].n, 2);
  assert.equal((await pool.query("select executed_at from public.early_access_deletion_requests where id=$1", [r3])).rows[0].executed_at, null);
  await pool.query("drop trigger sec01_fail on public.early_access_deletion_requests");
  assert.deepEqual(await ops.executeDeletion(opsPool, { requestId: r3, execute: true, now }), { dry_run: false, deleted: true, receipts_deleted: 2, invitations_deleted: 0 });
  assert.deepEqual(await ops.executeDeletion(opsPool, { requestId: r3, execute: true, now }), { dry_run: false, already_executed: true });

  // an in-flight capture (upsert + receipt, uncommitted) cannot be missed by the counts or left behind: execution waits for it and counts it
  const l4 = await lead(4, 1); const r4 = await request(4);
  const cap = await pool.connect();
  try {
    await cap.query("set role bizgenie_early_access_runtime"); await cap.query("BEGIN");
    await cap.query("insert into public.early_access_leads(id,work_email,profile,intention,received_at,expires_at) values($1,'d4@example.test','{}','early_access',$2,$3) on conflict (work_email) do update set intention = early_access_leads.intention", [randomUUID(), now, new Date(now.getTime() + 86400000)]);
    await cap.query("insert into public.early_access_receipts(submission_id,reference_id,lead_id,fingerprint,intention,marketing_consent,consent,attribution,received_at) values('s4-late','r4-late',$1,'f4late','early_access',false,'{}','{}',$2)", [l4, now]);
    const pending = ops.executeDeletion(opsPool, { requestId: r4, execute: true, now });
    await new Promise((r) => setTimeout(r, 300));
    await cap.query("COMMIT");
    assert.deepEqual(await pending, { dry_run: false, deleted: true, receipts_deleted: 2, invitations_deleted: 0 });
  } finally { try { await cap.query("ROLLBACK"); } catch {} try { await cap.query("reset role"); } finally { cap.release(); } }
  assert.equal((await pool.query("select count(*)::int n from public.early_access_receipts where lead_id=$1", [l4])).rows[0].n, 0);
});
