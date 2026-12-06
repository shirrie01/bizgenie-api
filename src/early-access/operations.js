// Operator-side retention, subject deletion and staged invitation recording (BG-ACC07). Runs as bizgenie_early_access_ops.
// Nothing here sends mail or contacts anyone; invitations are RECORDED only. Dry-run is the default for destructive actions.
const { randomUUID, randomBytes, createHash } = require("node:crypto");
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
  await pool.query("INSERT INTO public.early_access_retention_runs (id, run_at, deleted_leads, deleted_rate_buckets) VALUES ($1,$2,$3,$4)", [randomUUID(), now, leads, buckets]);
  return { dry_run: false, deleted_leads: leads, deleted_rate_buckets: buckets };
}

// Verified subject-deletion workflow. The requester's identity is verified by a human operator OUTSIDE this code; the operator's label and an evidence reference
// (ticket/verification record id, never the personal data itself) are recorded BEFORE anything is deleted. Two steps: request (records evidence) then execute.
async function requestDeletion(pool, { workEmail, verifiedBy, verificationRef, now = new Date() }) {
  if (typeof workEmail !== "string" || !workEmail.includes("@")) throw new Error("A verified work email is required");
  if (typeof verifiedBy !== "string" || !verifiedBy.trim() || verifiedBy.length > 120) throw new Error("verifiedBy (operator label) is required");
  if (typeof verificationRef !== "string" || !verificationRef.trim() || verificationRef.length > 200 || verificationRef.includes("@")) throw new Error("verificationRef must be an evidence reference, not personal data");
  const found = await pool.query("SELECT id FROM public.early_access_leads WHERE work_email = $1", [workEmail.trim().toLowerCase()]);
  if (found.rowCount !== 1) return { requested: false, matches: found.rowCount };
  const id = randomUUID();
  await pool.query("INSERT INTO public.early_access_deletion_requests (id, lead_id, verified_by, verification_ref, requested_at) VALUES ($1,$2,$3,$4,$5)", [id, found.rows[0].id, verifiedBy.trim(), verificationRef.trim(), now]);
  return { requested: true, request_id: id };
}
async function executeDeletion(pool, { requestId, execute = false, now = new Date() }) {
  const req = (await pool.query("SELECT id, lead_id, executed_at FROM public.early_access_deletion_requests WHERE id = $1", [requestId])).rows[0];
  if (!req) throw new Error("deletion request not found");
  if (req.executed_at) return { dry_run: false, already_executed: true };
  const r = (await pool.query("SELECT (SELECT count(*)::int FROM public.early_access_receipts WHERE lead_id = $1) receipts, (SELECT count(*)::int FROM public.early_access_invitations WHERE lead_id = $1) invitations", [req.lead_id])).rows[0];
  if (!execute) return { dry_run: true, receipts: r.receipts, invitations: r.invitations };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM public.early_access_leads WHERE id = $1", [req.lead_id]);
    await client.query("UPDATE public.early_access_deletion_requests SET executed_at = $2, receipts_deleted = $3, invitations_deleted = $4 WHERE id = $1 AND executed_at IS NULL", [requestId, now, r.receipts, r.invitations]);
    await client.query("COMMIT");
  } catch (e) { try { await client.query("ROLLBACK"); } catch {} throw e; } finally { client.release(); }
  return { dry_run: false, deleted: true, receipts_deleted: r.receipts, invitations_deleted: r.invitations };
}

// Retention health: exits non-zero in the CLI when expired personal data is still held beyond a lag or no purge run has been recorded recently. Counts only.
async function retentionHealth(pool, { now = new Date(), maxLagHours = 48 } = {}) {
  const lag = new Date(now.getTime() - maxLagHours * 3600000);
  const o = (await pool.query("SELECT count(*)::int n FROM public.early_access_leads WHERE expires_at <= $1", [lag])).rows[0].n;
  const last = (await pool.query("SELECT max(run_at) t FROM public.early_access_retention_runs")).rows[0].t;
  const stale = !last || last < lag;
  const held = (await pool.query("SELECT count(*)::int n FROM public.early_access_leads")).rows[0].n;
  const status = o > 0 ? "OVERDUE" : (held > 0 && stale ? "NO_RECENT_RUN" : "OK");
  return { status, overdue_expired_leads: o, last_run_at: last, max_lag_hours: maxLagHours };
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
// Invitation redemption (BG-ACC11). The token is returned ONCE to the operator for out-of-band delivery; only its SHA-256 is stored. Nothing is sent here.
// ttlHours has no default (a founder decision) and is bounded 1..720. One token per invitation; rotation is deliberately unsupported until decided.
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const hashToken = (token) => createHash("sha256").update(token, "utf8").digest();
async function issueInvitationToken(pool, { invitationId, ttlHours, now = new Date() }) {
  if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > 720) throw new Error("ttlHours must be an explicit integer from 1 to 720");
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(now.getTime() + ttlHours * 3600000);
  await pool.query("INSERT INTO public.early_access_invitation_tokens (invitation_id, token_hash, issued_at, expires_at) VALUES ($1,$2,$3,$4)", [invitationId, hashToken(token), now, expires]);
  return { token, expires_at: expires.toISOString() };
}
// Atomic single-use redemption. Unknown, malformed, expired, replayed, or withdrawn/declined all return the same null (no oracle). Returns no personal data.
async function redeemInvitationToken(pool, { token, now = new Date() }) {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const hit = (await client.query(`SELECT t.invitation_id FROM public.early_access_invitation_tokens t JOIN public.early_access_invitations i ON i.id = t.invitation_id
      WHERE t.token_hash = $1 AND t.redeemed_at IS NULL AND t.expires_at > $2 AND t.issued_at <= $2 AND i.status IN ('approved','sent') FOR UPDATE OF t, i`, [hashToken(token), now])).rows[0];
    if (!hit) { await client.query("ROLLBACK"); return null; }
    await client.query("UPDATE public.early_access_invitation_tokens SET redeemed_at = $2 WHERE invitation_id = $1", [hit.invitation_id, now]);
    await client.query("UPDATE public.early_access_invitations SET status = 'accepted', status_updated_at = $2 WHERE id = $1", [hit.invitation_id, now]);
    await client.query("COMMIT");
    return { invitation_id: hit.invitation_id };
  } catch (e) { try { await client.query("ROLLBACK"); } catch {} throw e; } finally { client.release(); }
}

module.exports = { issueInvitationToken, redeemInvitationToken, signupSummary, retentionHealth, requestDeletion, executeDeletion, purgeExpired, proposeInvitations, recordStageApproval, setInvitationStatus, APPROVAL };
