// Read-only monitoring of internally absorbed provider cost (BG-COST-ALLOCATION-20261204). Source of truth for WHICH jobs were absorbed: the committed claim result of each released job.
// Source of truth for the MONEY: the existing provider-spend ledger (public.provider_spend_reservations). There is no second monetary authority; this view only joins and classifies.
// Cap accounting mirrors the ledger: every non-cancelled reservation counts its full bound_minor (GBP 100/month, 10 customers), so unknown outcomes retain their bound.
// Fail closed: an allocation without exactly one tenant-matching reservation in a dispatched state is reported as incomplete evidence, never as zero cost.
const { createHash } = require('node:crypto');
const { POLICY } = require('./localRejection');
const reservationId = (jobId, operation) => 'dispatch:' + createHash('sha256').update(JSON.stringify([jobId, operation])).digest('hex'); // mirrors src/provider-spend/dispatch.js
const num = (v) => (v === null || v === undefined ? null : Number(v));

// Per-allocation audit view: each absorbed-cost allocation joined to its original job/reservation.
//   cost_status: 'verified_actual' (settled, actual_minor + evidence_ref) | 'estimated_exposure' (dispatching/uncertain; bound retained, actual unknown)
//                | 'breach' (actual exceeded bound) | 'incomplete' (no/ambiguous/inconsistent reservation evidence)
async function listAbsorbedCostAllocations({ pool, tenantId = null, since, until = null } = {}) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('COST_MONITOR_POOL_REQUIRED');
  if (!(since instanceof Date) || Number.isNaN(since.getTime())) throw new TypeError('COST_MONITOR_SINCE_REQUIRED');
  const a = await pool.query(
    `select e.job_id, q.tenant_id as quote_tenant_id, e.result->'cost_allocation'->>'tenant_id' as allocation_tenant_id, e.result->'cost_allocation'->>'job_id' as allocation_job_id,
            (e.result->'cost_allocation'->>'provider_calls_returned')::int as provider_calls, e.error_code, e.updated_at
       from public.generation_execution_claims e join public.generation_quotes q on q.quote_id=e.quote_id and q.job_id=e.job_id
      where e.state='failed' and e.result->'cost_allocation'->>'policy'=$1 and e.updated_at>=$2 and ($3::timestamptz is null or e.updated_at<$3) and ($4::text is null or q.tenant_id=$4)
      order by e.updated_at, e.job_id`, [POLICY, since, until, tenantId]);
  if (!a.rows.length) return [];
  const tenants = [...new Set(a.rows.map((x) => x.quote_tenant_id))];
  const ops = await pool.query('select distinct operation from public.provider_spend_reservations where tenant_id = any($1::text[])', [tenants]);
  const ids = []; const idToJob = new Map();
  for (const x of a.rows) for (const o of ops.rows) { const id = reservationId(x.job_id, o.operation); ids.push(id); idToJob.set(id, x.job_id); }
  const res = ids.length ? await pool.query('select id, tenant_id, operation, bound_minor, actual_minor, state, evidence_ref from public.provider_spend_reservations where id = any($1::text[])', [ids]) : { rows: [] };
  const byJob = new Map();
  for (const r of res.rows) { const j = idToJob.get(r.id); if (!byJob.has(j)) byJob.set(j, []); byJob.get(j).push(r); }
  return a.rows.map((x) => {
    const found = byJob.get(x.job_id) || [];
    const out = { job_id: x.job_id, tenant_id: x.quote_tenant_id, rejection_code: x.error_code, provider_calls: x.provider_calls, rejected_at: x.updated_at,
      reservation_id: null, operation: null, estimated_exposure_minor: null, verified_actual_minor: null, evidence_ref: null, reservation_state: null, cost_status: 'incomplete', incomplete_reason: null };
    const bad = (reason) => ({ ...out, incomplete_reason: reason });
    if (x.allocation_tenant_id !== x.quote_tenant_id || x.allocation_job_id !== x.job_id) return bad('ALLOCATION_IDENTITY_MISMATCH');
    // Tenant ownership is validated BEFORE any reservation field is projected. A foreign-tenant reservation is never described (no id, operation, state, bound, actual or evidence).
    const own = found.filter((r) => r.tenant_id === x.quote_tenant_id);
    if (found.length !== own.length) return bad('RESERVATION_TENANT_MISMATCH');
    if (own.length === 0) return bad('RESERVATION_MISSING');
    if (own.length > 1) return bad('RESERVATION_AMBIGUOUS');
    const r = own[0];
    Object.assign(out, { reservation_id: r.id, operation: r.operation, reservation_state: r.state, estimated_exposure_minor: num(r.bound_minor) });
    if (r.state === 'settled') {
      if (r.actual_minor === null || !r.evidence_ref || num(r.actual_minor) > num(r.bound_minor)) return bad('SETTLED_EVIDENCE_INCOMPLETE');
      return { ...out, verified_actual_minor: num(r.actual_minor), evidence_ref: r.evidence_ref, cost_status: 'verified_actual' };
    }
    if (r.state === 'breach') return { ...out, evidence_ref: r.evidence_ref, cost_status: 'breach' };
    if (r.state === 'dispatching' || r.state === 'uncertain') return { ...out, cost_status: 'estimated_exposure' };
    return bad('RESERVATION_NOT_DISPATCHED'); // reserved/cancelled yet a provider call returned: ledger and claim disagree
  });
}

// Per-tenant summary (backwards-compatible fields + monetary view). incomplete=true => the money figures are NOT complete; flagged is forced true.
async function summarizeAbsorbedProviderCost({ pool, tenantId = null, since, until = null, flagAtOrAbove = 3 } = {}) {
  const rows = await listAbsorbedCostAllocations({ pool, tenantId, since, until });
  const by = new Map();
  for (const x of rows) {
    const t = by.get(x.tenant_id) || { tenant_id: x.tenant_id, rejections: 0, provider_calls: 0, first_at: x.rejected_at, last_at: x.rejected_at, cap_accounted_minor: 0, verified_actual_minor: 0, unverified_exposure_minor: 0, unknown_outcomes: 0, breaches: 0, incomplete_evidence: 0, incomplete_reasons: [] };
    t.rejections += 1; t.provider_calls += x.provider_calls || 0;
    if (x.rejected_at < t.first_at) t.first_at = x.rejected_at;
    if (x.rejected_at > t.last_at) t.last_at = x.rejected_at;
    if (x.cost_status === 'incomplete') { t.incomplete_evidence += 1; if (!t.incomplete_reasons.includes(x.incomplete_reason)) t.incomplete_reasons.push(x.incomplete_reason); }
    else {
      t.cap_accounted_minor += x.estimated_exposure_minor; // the ledger counts the full bound for every dispatched reservation
      if (x.cost_status === 'verified_actual') t.verified_actual_minor += x.verified_actual_minor;
      else { t.unverified_exposure_minor += x.estimated_exposure_minor; t.unknown_outcomes += 1; if (x.cost_status === 'breach') t.breaches += 1; }
    }
    by.set(x.tenant_id, t);
  }
  return [...by.values()].sort((p, q) => q.rejections - p.rejections || (p.tenant_id < q.tenant_id ? -1 : 1))
    .map((t) => ({ ...t, flagged: t.rejections >= flagAtOrAbove || t.incomplete_evidence > 0 || t.breaches > 0, incomplete: t.incomplete_evidence > 0 }));
}
module.exports = { summarizeAbsorbedProviderCost, listAbsorbedCostAllocations, reservationId };
