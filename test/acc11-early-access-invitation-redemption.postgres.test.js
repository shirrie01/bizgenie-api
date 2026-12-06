// BG-ACC11: invitation token issue/redeem on disposable PostgreSQL only. Synthetic data; nothing is sent.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Pool } = require("pg");
const ops = require("../src/early-access/operations");
const { OPS_ROLE, RUNTIME_ROLE } = require("../src/early-access/runtime");
const endpoint = process.env.TEST_DATABASE_URL;
const mig = (f) => fs.readFileSync(path.join(__dirname, "../supabase/migrations", f), "utf8");
const APPROVAL = "https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-1";

test("48th migration is append-only after the 47-file early-access prefix", () => {
  const files = fs.readdirSync(path.join(__dirname, "../supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
  assert.equal(files.length, 48);
  assert.equal(files[46], "20261211090000_create_early_access_interest.sql");
  assert.equal(files[47], "20261212090000_create_early_access_invitation_tokens.sql");
});

test("token issuance and single-use redemption: hashed storage, expiry, replay, withdrawal, role isolation, deletion cascade", { skip: !endpoint }, async (t) => {
  const db = new URL(endpoint); assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(db.hostname));
  const admin = new Pool({ connectionString: db.toString() }); t.after(() => admin.end());
  const name = "ea_t_" + randomUUID().replaceAll("-", ""); await admin.query(`CREATE DATABASE ${name}`); db.pathname = "/" + name;
  const pool = new Pool({ connectionString: db.toString(), max: 4 });
  t.after(async () => { await pool.end(); const c = new Pool({ connectionString: endpoint }); try { await c.query(`DROP DATABASE ${name}`); } finally { await c.end(); } });
  await pool.query("do $$ declare r text; begin foreach r in array array['anon','authenticated','service_role'] loop if not exists(select 1 from pg_roles where rolname=r) then execute format('create role %I nologin', r); end if; end loop; end $$");
  await pool.query(mig("20261211090000_create_early_access_interest.sql"));
  await pool.query(mig("20261212090000_create_early_access_invitation_tokens.sql"));
  const as = async (role, fn) => { const c = await pool.connect(); try { await c.query(`set role ${role}`); return await fn(c); } finally { try { await c.query("reset role"); } finally { c.release(); } } };
  const opsPool = { query: (...a) => as(OPS_ROLE, (c) => c.query(...a)), connect: async () => { const c = await pool.connect(); await c.query(`set role ${OPS_ROLE}`); const rel = c.release.bind(c); c.release = () => { c.query("reset role").finally(rel); }; return c; } };
  const now = new Date("2026-12-12T12:00:00Z");
  const lead = async (n) => { const id = randomUUID(); await pool.query("insert into public.early_access_leads(id,work_email,profile,intention,received_at,expires_at) values($1,$2,'{}','early_access',$3,$4)", [id, `t${n}@example.test`, now, new Date(now.getTime() + 30 * 86400000)]); return id; };
  const inv = async (leadId, status) => { const id = randomUUID(); await pool.query("insert into public.early_access_invitations(id,lead_id,stage,status,selected_at,status_updated_at) values($1,$2,1,$3,$4,$4)", [id, leadId, status, now]); return id; };

  // stage not approved: no approved invitation can exist, so nothing can be tokenised
  const l0 = await lead(0), i0 = await inv(l0, "selected");
  await assert.rejects(ops.issueInvitationToken(opsPool, { invitationId: i0, ttlHours: 24, now }), /approved invitation/);
  await ops.recordStageApproval(opsPool, { stage: 1, approvalRef: APPROVAL, now });
  await ops.setInvitationStatus(opsPool, { id: i0, status: "approved", now });

  // explicit, bounded lifetime; no default
  for (const bad of [undefined, 0, -1, 1.5, 721, "24"]) await assert.rejects(ops.issueInvitationToken(opsPool, { invitationId: i0, ttlHours: bad, now }), /ttlHours/, String(bad));

  const issued = await ops.issueInvitationToken(opsPool, { invitationId: i0, ttlHours: 24, now });
  assert.match(issued.token, /^[A-Za-z0-9_-]{43}$/);
  // only the hash is stored; the token itself appears nowhere in the table
  const stored = (await pool.query("select token_hash, expires_at from public.early_access_invitation_tokens where invitation_id=$1", [i0])).rows[0];
  assert.equal(stored.token_hash.length, 32);
  assert.equal((await pool.query("select count(*)::int n from public.early_access_invitation_tokens t where t::text like '%' || $1 || '%'", [issued.token])).rows[0].n, 0);
  // one token per invitation: no silent rotation
  await assert.rejects(ops.issueInvitationToken(opsPool, { invitationId: i0, ttlHours: 24, now }), /duplicate key/);

  // roles: runtime role has no access; ops cannot delete or rewrite identity
  await assert.rejects(as(RUNTIME_ROLE, (c) => c.query("select * from public.early_access_invitation_tokens")), /permission denied/);
  await assert.rejects(opsPool.query("delete from public.early_access_invitation_tokens"), /permission denied/);
  await assert.rejects(opsPool.query("update public.early_access_invitation_tokens set expires_at = expires_at + interval '1 day'"), /permission denied/);
  for (const r of ["anon", "authenticated", "service_role"]) assert.equal((await pool.query("select has_table_privilege($1,'public.early_access_invitation_tokens','select') s", [r])).rows[0].s, false, r);

  // malformed / unknown tokens: same null, nothing consumed
  for (const bad of [undefined, null, "", "short", "A".repeat(43), "!".repeat(43), issued.token + "x", issued.token.slice(1)]) assert.equal(await ops.redeemInvitationToken(opsPool, { token: bad, now }), null, String(bad));
  // before issue time and at/after expiry: refused and not consumed
  assert.equal(await ops.redeemInvitationToken(opsPool, { token: issued.token, now: new Date(now.getTime() - 1000) }), null);
  assert.equal(await ops.redeemInvitationToken(opsPool, { token: issued.token, now: new Date(now.getTime() + 24 * 3600000) }), null);
  assert.equal((await pool.query("select redeemed_at from public.early_access_invitation_tokens where invitation_id=$1", [i0])).rows[0].redeemed_at, null);

  // exactly one of many concurrent redemptions wins
  const at = new Date(now.getTime() + 3600000);
  const results = await Promise.all(Array.from({ length: 6 }, () => ops.redeemInvitationToken(opsPool, { token: issued.token, now: at })));
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(results.find(Boolean), { invitation_id: i0 });
  assert.equal((await pool.query("select status from public.early_access_invitations where id=$1", [i0])).rows[0].status, "accepted");
  assert.equal(await ops.redeemInvitationToken(opsPool, { token: issued.token, now: at }), null, "replay");

  // a withdrawn/declined invitation cannot be redeemed, and its token is not consumed
  const l1 = await lead(1), i1 = await inv(l1, "approved");
  const t1 = await ops.issueInvitationToken(opsPool, { invitationId: i1, ttlHours: 24, now });
  await ops.setInvitationStatus(opsPool, { id: i1, status: "withdrawn", now });
  assert.equal(await ops.redeemInvitationToken(opsPool, { token: t1.token, now: at }), null);
  assert.equal((await pool.query("select redeemed_at from public.early_access_invitation_tokens where invitation_id=$1", [i1])).rows[0].redeemed_at, null);

  // sent invitations redeem; the redemption result carries no personal data
  const l2 = await lead(2), i2 = await inv(l2, "approved"); await ops.setInvitationStatus(opsPool, { id: i2, status: "sent", now });
  const t2 = await ops.issueInvitationToken(opsPool, { invitationId: i2, ttlHours: 1, now }).catch((e) => e);
  assert.ok(t2 instanceof Error, "a token can only be issued while the invitation is approved");
  const l3 = await lead(3), i3 = await inv(l3, "approved");
  const t3 = await ops.issueInvitationToken(opsPool, { invitationId: i3, ttlHours: 2, now });
  await ops.setInvitationStatus(opsPool, { id: i3, status: "sent", now });
  assert.deepEqual(await ops.redeemInvitationToken(opsPool, { token: t3.token, now: at }), { invitation_id: i3 });

  // the table-level single-use and immutability guards hold even for the database owner
  await assert.rejects(pool.query("update public.early_access_invitation_tokens set redeemed_at = null where invitation_id=$1", [i0]), /single-use|immutable|check/);
  await assert.rejects(pool.query("update public.early_access_invitation_tokens set expires_at = expires_at + interval '1 hour' where invitation_id=$1", [i1]), /immutable/);

  // deletion: removing the lead removes its invitation and token (no orphan credential)
  assert.equal((await pool.query("select count(*)::int n from public.early_access_invitation_tokens where invitation_id=$1", [i3])).rows[0].n, 1);
  await pool.query("delete from public.early_access_leads where id=$1", [l3]);
  assert.equal((await pool.query("select count(*)::int n from public.early_access_invitation_tokens where invitation_id=$1", [i3])).rows[0].n, 0);
});
