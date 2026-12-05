// BG-ACC07: proposed 47th migration, least-privilege roles, retention/deletion and staged invitation recording. Disposable PostgreSQL only; synthetic data.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Pool } = require("pg");
const { EarlyAccessRepository } = require("../src/early-access/repository");
const ops = require("../src/early-access/operations");
const { createEarlyAccessPool, RUNTIME_ROLE, OPS_ROLE } = require("../src/early-access/runtime");
const { consentHashes } = require("../src/early-access/contract");

const endpoint = process.env.TEST_DATABASE_URL;
const MIGRATION = "20261211090000_create_early_access_interest.sql";

test("config: the dedicated pool requires its own login on the same database and never reuses the application pool", () => {
  const base = { BRAND_BRAIN_DATABASE_URL: "postgres://app:pw@db.example.test:5432/main" };
  assert.throws(() => createEarlyAccessPool({ env: base, Pool: class {} }), /valid database URLs/);
  assert.throws(() => createEarlyAccessPool({ env: { ...base, EARLY_ACCESS_DATABASE_URL: base.BRAND_BRAIN_DATABASE_URL }, Pool: class {} }), /different login/);
  assert.throws(() => createEarlyAccessPool({ env: { ...base, EARLY_ACCESS_DATABASE_URL: "postgres://ea:pw@other.example.test:5432/main" }, Pool: class {} }), /same database/);
  let seen; const P = class { constructor(o) { seen = o; } };
  createEarlyAccessPool({ env: { ...base, EARLY_ACCESS_DATABASE_URL: "postgres://ea:pw@db.example.test:5432/main" }, Pool: P });
  assert.equal(seen.options, `-c role=${RUNTIME_ROLE}`);
});

test("migration is append-only: 47 files, accepted 46-file prefix unchanged", () => {
  const files = fs.readdirSync(path.join(__dirname, "../supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
  assert.equal(files.length, 47);
  assert.equal(files[45], "20261210090000_create_generation_dispatch_markers.sql");
  assert.equal(files[46], MIGRATION);
});

test("roles, grants, RLS, retention, subject deletion and capped staged invitations on disposable PostgreSQL", { skip: !endpoint }, async (t) => {
  const db = new URL(endpoint);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(db.hostname));
  const admin = new Pool({ connectionString: db.toString() });
  t.after(() => admin.end());
  const name = "ea_b_" + randomUUID().replaceAll("-", "");
  await admin.query(`CREATE DATABASE ${name}`);
  db.pathname = "/" + name;
  const pool = new Pool({ connectionString: db.toString(), max: 4 });
  t.after(async () => { await pool.end(); const c = new Pool({ connectionString: endpoint }); try { await c.query(`DROP DATABASE ${name}`); } finally { await c.end(); } });
  await pool.query("do $$ begin if not exists(select 1 from pg_roles where rolname='anon')then create role anon nologin;end if; if not exists(select 1 from pg_roles where rolname='authenticated')then create role authenticated nologin;end if; if not exists(select 1 from pg_roles where rolname='service_role')then create role service_role nologin;end if; end $$");
  await pool.query(fs.readFileSync(path.join(__dirname, "../supabase/migrations", MIGRATION), "utf8"));
  // re-applying must not silently succeed over existing relations
  await assert.rejects(pool.query(fs.readFileSync(path.join(__dirname, "../supabase/migrations", MIGRATION), "utf8")));

  const roleAttrs = (await pool.query("select rolname, rolsuper, rolbypassrls, rolcanlogin, rolinherit, rolcreaterole from pg_roles where rolname = any($1) order by 1", [[RUNTIME_ROLE, OPS_ROLE]])).rows;
  assert.equal(roleAttrs.length, 2);
  for (const r of roleAttrs) assert.deepEqual([r.rolsuper, r.rolbypassrls, r.rolcanlogin, r.rolinherit, r.rolcreaterole], [false, false, false, false, false]);
  assert.equal((await pool.query("select count(*)::int n from pg_auth_members m join pg_roles r on r.oid=m.roleid where r.rolname = any($1)", [[RUNTIME_ROLE, OPS_ROLE]])).rows[0].n, 0, "no membership granted by the migration");
  assert.equal((await pool.query("select count(*)::int n from public.early_access_leads")).rows[0].n, 0, "nothing seeded");
  assert.deepEqual((await pool.query("select stage, cumulative_limit, approval_ref from public.early_access_invitation_stages order by 1")).rows, [{ stage: 1, cumulative_limit: 10, approval_ref: null }, { stage: 2, cumulative_limit: 20, approval_ref: null }]);
  for (const r of ["anon", "authenticated", "service_role"]) for (const tbl of ["early_access_leads", "early_access_receipts", "early_access_rate_buckets", "early_access_invitation_stages", "early_access_invitations"]) {
    assert.equal((await pool.query("select has_table_privilege($1, $2, 'select') s", [r, "public." + tbl])).rows[0].s, false, `${r} ${tbl}`);
  }

  const as = async (role, fn) => { const c = await pool.connect(); try { await c.query(`set role ${role}`); return await fn({ query: (...a) => c.query(...a), connect: async () => c, release() {} , c }); } finally { try { await c.query("reset role"); } catch {} c.release(); } };
  const input = (n, extra = {}) => ({ contract_version: "early-access-interest.v1", submission_id: "s-" + n, name: "Person " + n, work_email: `p${n}@example.test`, business_name: "Synthetic " + n, industry: "product_brand", intention: "early_access", marketing_priorities: ["performance"], notes: "", privacy_contact_consent: true, marketing_consent: false, consent: { version: "early-access-contact-v1", ...consentHashes, shown_at: "2026-11-26T12:00:00Z" }, source: { utm_campaign: "fixture" }, client: { elapsed_ms: 1 }, ...extra });
  const now = new Date("2026-12-04T12:00:00Z");

  // runtime role: capture, rate-limit and preview work; it cannot read invitations, delete or purge
  const poolAs = (role) => ({ query: (...a) => as(role, (c) => c.query(...a)), connect: async () => { const c = await pool.connect(); await c.query(`set role ${role}`); const rel = c.release.bind(c); c.release = () => { c.query("reset role").finally(rel); }; return c; } });
  const runtimePool = poolAs(RUNTIME_ROLE), opsPool = poolAs(OPS_ROLE);
  const repo = new EarlyAccessRepository(runtimePool);
  await repo.initialize();
  for (let n = 1; n <= 24; n++) await repo.capture({ input: input(n, n === 23 ? { intention: "founding_customer" } : {}), fingerprint: "f" + n, now: new Date(now.getTime() + n * 1000), expiresAt: new Date(now.getTime() + 30 * 86400000) });
  assert.equal(await repo.allowAttempt("h1", now, new Date(now.getTime() + 900000), 5), true);
  await assert.rejects(runtimePool.query("select * from public.early_access_invitations"), /permission denied/);
  await assert.rejects(runtimePool.query("delete from public.early_access_leads"), /permission denied/);
  await assert.rejects(runtimePool.query("update public.early_access_invitation_stages set approval_ref = 'x'"), /permission denied/);
  await assert.rejects(opsPool.query("insert into public.early_access_leads(id,work_email,profile,intention,received_at,expires_at) values(gen_random_uuid(),'x@example.test','{}','early_access',now(),now()+interval '1 day')"), /permission denied/);

  // invitations: recording requires nothing, but approval states need a founder-comment-shaped, write-once approval; caps are database-enforced
  // concurrent proposals can never exceed the cumulative cap of 10
  const race = await Promise.allSettled([ops.proposeInvitations(opsPool, { stage: 1, count: 10, now }), ops.proposeInvitations(opsPool, { stage: 1, count: 10, now }), ops.proposeInvitations(opsPool, { stage: 1, count: 10, now })]);
  assert.ok(race.some((r) => r.status === "fulfilled"));
  assert.equal((await pool.query("select count(*)::int n from public.early_access_invitations")).rows[0].n, 10);
  const ordered = (await pool.query("select l.intention, l.work_email from public.early_access_invitations i join public.early_access_leads l on l.id=i.lead_id order by l.received_at")).rows;
  assert.ok(ordered.some((r) => r.intention === "founding_customer"), "founding customer is prioritised");
  await assert.rejects(ops.proposeInvitations(opsPool, { stage: 1, count: 1, now }), /cumulative limit 10 reached/);
  const inv = (await pool.query("select id from public.early_access_invitations limit 1")).rows[0].id;
  await assert.rejects(ops.setInvitationStatus(opsPool, { id: inv, status: "sent" }), /not approved/);
  await assert.rejects(ops.recordStageApproval(opsPool, { stage: 1, approvalRef: "founder said ok" }), /comment URL/);
  const ref = "https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7415142448";
  await assert.rejects(ops.recordStageApproval(opsPool, { stage: 2, approvalRef: ref }), /stage 2 requires an approved stage 1/);
  await ops.recordStageApproval(opsPool, { stage: 1, approvalRef: ref, now });
  await assert.rejects(ops.recordStageApproval(opsPool, { stage: 1, approvalRef: ref }), /already approved/);
  await assert.rejects(opsPool.query("update public.early_access_invitation_stages set approved_at = null, approval_ref = null where stage = 1"), /write-once|check/);
  assert.equal(await ops.setInvitationStatus(opsPool, { id: inv, status: "sent", now }), true);
  await assert.rejects(opsPool.query("update public.early_access_invitations set stage = 2"), /permission denied/);
  // stage 2 (cumulative 20) stays closed until its own approval
  await assert.rejects(ops.setInvitationStatus(opsPool, { id: inv, status: "accepted" }).then(() => opsPool.query("insert into public.early_access_invitations(id,lead_id,stage,status,selected_at,status_updated_at) select gen_random_uuid(), id, 2, 'approved', now(), now() from public.early_access_leads l where not exists (select 1 from public.early_access_invitations i where i.lead_id=l.id) limit 1")), /not approved/);
  await ops.recordStageApproval(opsPool, { stage: 2, approvalRef: "https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7999999999", now });
  assert.deepEqual(await ops.proposeInvitations(opsPool, { stage: 2, count: 10, now }), { selected: 10 });
  await assert.rejects(ops.proposeInvitations(opsPool, { stage: 2, count: 1, now }), /cumulative limit 20 reached/);
  // a declined invitation frees a slot; the lead was not deleted
  assert.equal(await ops.setInvitationStatus(opsPool, { id: inv, status: "declined" }), true);
  assert.deepEqual(await ops.proposeInvitations(opsPool, { stage: 2, count: 1, now }), { selected: 1 });

  const sum = await ops.signupSummary(opsPool, { now });
  assert.deepEqual([sum.total, sum.unexpired, sum.founding_customer, sum.early_access, sum.target, sum.remaining_to_target], [24, 24, 1, 23, 350, 326]);
  assert.deepEqual(Object.keys(sum).sort(), ["early_access", "founding_customer", "marketing_consented", "remaining_to_target", "target", "total", "unexpired"]);
  // subject deletion (dry-run default) cascades receipts and invitations
  // proposed ordering: founding customers first, then earliest received; the winning set is exactly the top 10
  const sel = (await pool.query("select l.work_email from public.early_access_invitations i join public.early_access_leads l on l.id=i.lead_id where i.stage=1")).rows.map((r) => r.work_email).sort();
  assert.deepEqual(sel, ["p1@example.test", "p2@example.test", "p23@example.test", "p3@example.test", "p4@example.test", "p5@example.test", "p6@example.test", "p7@example.test", "p8@example.test", "p9@example.test"].sort());
  // verified subject deletion: evidence first, then execute; ledger holds no personal data
  await assert.rejects(ops.requestDeletion(opsPool, { workEmail: "p3@example.test", verifiedBy: "op-1", verificationRef: "ticket for p3@example.test" }), /not personal data/);
  await assert.rejects(ops.requestDeletion(opsPool, { workEmail: "p3@example.test", verifiedBy: "", verificationRef: "T-1" }), /operator label/);
  assert.deepEqual(await ops.requestDeletion(opsPool, { workEmail: "nobody@example.test", verifiedBy: "op-1", verificationRef: "T-0" }), { requested: false, matches: 0 });
  const rq = await ops.requestDeletion(opsPool, { workEmail: "P3@example.test", verifiedBy: "op-1", verificationRef: "T-3", now });
  assert.equal(rq.requested, true);
  await assert.rejects(opsPool.query("update public.early_access_deletion_requests set verification_ref = 'tampered' where id = $1", [rq.request_id]), /immutable|permission denied/);
  assert.equal((await pool.query("select count(*)::int n from public.early_access_leads where work_email='p3@example.test'")).rows[0].n, 1, "request alone deletes nothing");
  assert.deepEqual(await ops.executeDeletion(opsPool, { requestId: rq.request_id }), { dry_run: true, receipts: 1, invitations: 1 });
  assert.deepEqual(await ops.executeDeletion(opsPool, { requestId: rq.request_id, execute: true, now }), { dry_run: false, deleted: true, receipts_deleted: 1, invitations_deleted: 1 });
  assert.deepEqual(await ops.executeDeletion(opsPool, { requestId: rq.request_id, execute: true }), { dry_run: false, already_executed: true });
  assert.equal((await pool.query("select count(*)::int n from public.early_access_receipts where submission_id='s-3'")).rows[0].n, 0);
  const ledger = (await pool.query("select * from public.early_access_deletion_requests")).rows[0];
  assert.equal(JSON.stringify(ledger).includes("p3@example"), false, "no personal data in the ledger");
  assert.equal(ledger.receipts_deleted, 1);
  await assert.rejects(opsPool.query("delete from public.early_access_deletion_requests"), /permission denied/);
  await assert.rejects(runtimePool.query("select * from public.early_access_deletion_requests"), /permission denied/);

  // retention: dry-run counts, execute deletes only expired, receipts cascade
  const later = new Date(now.getTime() + 31 * 86400000);
  const dry = await ops.purgeExpired(opsPool, { now: later });
  assert.equal(dry.dry_run, true); assert.equal(dry.expired_leads, 23);
  assert.equal((await ops.retentionHealth(opsPool, { now: new Date(later.getTime() + 3 * 86400000) })).status, "OVERDUE");
  assert.equal((await ops.retentionHealth(opsPool, { now: later })).status, "NO_RECENT_RUN");
  assert.equal((await pool.query("select count(*)::int n from public.early_access_leads")).rows[0].n, 23);
  assert.deepEqual(await ops.purgeExpired(opsPool, { now }), { dry_run: true, expired_leads: 0, expired_rate_buckets: 0 });
  const real = await ops.purgeExpired(opsPool, { now: later, execute: true });
  assert.equal(real.deleted_leads, 23);
  assert.equal((await pool.query("select count(*)::int n from public.early_access_retention_runs")).rows[0].n, 1);
  assert.equal((await ops.retentionHealth(opsPool, { now: later })).status, "OK");
  assert.equal((await pool.query("select count(*)::int n from public.early_access_receipts")).rows[0].n, 0);
  assert.equal((await pool.query("select count(*)::int n from public.early_access_invitations")).rows[0].n, 0);
});
