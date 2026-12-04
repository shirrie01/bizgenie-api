// Operator-side retention, subject deletion and staged invitation recording (BG-ACC07). Runs as bizgenie_early_access_ops.
// Nothing here sends mail or contacts anyone; invitations are RECORDED only. Dry-run is the default for destructive actions.
const { randomUUID } = require("node:crypto");
const APPROVAL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[0-9]+#issuecomment-[0-9]+$/;
const BATCH = 500;

async function purgeExpired(pool, { now = new Date(), execute = false, maxBatches = 20 } = {}) {
  if (!execute) {
    const l = await pool.query("SELECT count(*)::int n FROM public.early_access_leads WHERE expires_at <= $1", [now]);
    const b = await pool.query("SELECT count(*)::int n FROM public.early_access_rate_buckets WHERE expires_at <= $1", [now]);
    return { dry_run: true, expired_leads: l.rows[0].n, expired_rate_buckets: b.rows[0].n };
  }
  let leads = 0, buckets = 0;
  for (let i = 0; i < maxBatches; i++) {
    const l = await pool.query("DELETE FROM public.early_access_leads WHERE id IN (SELECT id FROM public.early_access_leads WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2)", [now, BATCH]);
    const b = await pool.query("DELETE FROM public.early_access_rate_buckets WHERE (client_hash, window_start) IN (SELECT client_hash, window_start FROM public.early_access_rate_buckets WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2)", [now, BATCH]);
    leads += l.rowCount; buckets += b.rowCount;
    if (l.rowCount < BATCH && b.rowCount < BATCH) break;
  }
  return { dry_run: false, deleted_leads: leads, deleted_rate_buckets: buckets };
}

// Subject deletion by a VERIFIED work email (verification of the requester is an operator process outside this code). Receipts and invitations cascade.
async function deleteSubject(pool, { workEmail, execute = false }) {
  if (typeof workEmail !== "string" || !workEmail.includes("@")) throw new Error("A verified work email is required");
  const email = workEmail.trim().toLowerCase();
  const found = await pool.query("SELECT id FROM public.early_access_leads WHERE work_email = $1", [email]);
  if (!execute) return { dry_run: true, matches: found.rowCount };
  const del = await pool.query("DELETE FROM public.early_access_leads WHERE work_email = $1", [email]);
  return { dry_run: false, deleted: del.rowCount };
}

// Proposed ordering (needs founder confirmation): founding_customer before early_access, then earliest received. Only unexpired, not already invited.
async function proposeInvitations(pool, { stage, count, now = new Date() }) {
  if (![1, 2].includes(stage) || !Number.isSafeInteger(count) || count < 1) throw new Error("stage 1 or 2 and a positive count are required");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const rows = (await client.query(`SELECT id FROM public.early_access_leads l WHERE l.expires_at > $1
      AND NOT EXISTS (SELECT 1 FROM public.early_access_invitations i WHERE i.lead_id = l.id)
      ORDER BY (l.intention = 'founding_customer') DESC, l.received_at, l.id LIMIT $2`, [now, count])).rows;
    for (const r of rows) await client.query("INSERT INTO public.early_access_invitations (id, lead_id, stage, status, selected_at, status_updated_at) VALUES ($1,$2,$3,'selected',$4,$4)", [randomUUID(), r.id, stage, now]);
    await client.query("COMMIT");
    return { selected: rows.length };
  } catch (e) { try { await client.query("ROLLBACK"); } catch {} throw e; } finally { client.release(); }
}

async function recordStageApproval(pool, { stage, approvalRef, now = new Date() }) {
  if (!APPROVAL.test(approvalRef || "")) throw new Error("approvalRef must be the founder's GitHub issue comment URL");
  const r = await pool.query("UPDATE public.early_access_invitation_stages SET approval_ref = $2, approved_at = $3 WHERE stage = $1 AND approved_at IS NULL", [stage, approvalRef, now]);
  if (r.rowCount !== 1) throw new Error("stage not found or already approved");
  return { stage, approved: true };
}

async function setInvitationStatus(pool, { id, status, now = new Date() }) {
  const r = await pool.query("UPDATE public.early_access_invitations SET status = $2, status_updated_at = $3 WHERE id = $1", [id, status, now]);
  return r.rowCount === 1;
}
// Read-only progress toward the ~350 pre-launch sign-up objective. Counts only; no personal data is returned.
async function signupSummary(pool, { now = new Date(), target = 350 } = {}) {
  const r = (await pool.query(`SELECT count(*)::int total,
      count(*) FILTER (WHERE expires_at > $1)::int unexpired,
      count(*) FILTER (WHERE intention = 'founding_customer' AND expires_at > $1)::int founding_customer,
      count(*) FILTER (WHERE intention = 'early_access' AND expires_at > $1)::int early_access
    FROM public.early_access_leads`, [now])).rows[0];
  const m = (await pool.query(`SELECT count(DISTINCT lead_id)::int marketing_consented FROM public.early_access_receipts WHERE marketing_consent`)).rows[0];
  return { ...r, ...m, target, remaining_to_target: Math.max(0, target - r.unexpired) };
}
module.exports = { signupSummary, purgeExpired, deleteSubject, proposeInvitations, recordStageApproval, setInvitationStatus, APPROVAL };
