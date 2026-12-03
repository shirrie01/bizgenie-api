'use strict';
// BG-ACC-02 commercial defect closure: durable dispatch-start evidence and provider-outcome classification at the provider boundary.
//
// Rule: BEFORE a provider call that can spend money, a marker row is written (atomically, once per job). AFTER the call the marker records the outcome:
//   accepted  -> the provider accepted the work (result_ref = provider operation id when known)
//   rejected  -> a DEFINITIVE rejection (the provider refused the request; nothing was generated). Credits may be released.
//   ambiguous -> anything else after dispatch (timeout, 5xx, network, unparseable answer): the provider MAY have accepted. Credits stay reserved.
// Without a marker the provider was never called, so a retry may safely dispatch. A marker without a definitive rejection means a retry must NOT dispatch.
// Fail closed: the only definitive outcome is an explicit rejection; every other error after the marker is ambiguous.
const { GenerationReconciliationRequiredError } = require('./errors');

const DEFINITIVE_REJECTION_CODES = Object.freeze(['VIDEO_PROVIDER_REJECTED']);
const STATES = Object.freeze(['dispatching', 'accepted', 'rejected', 'ambiguous', 'resolved_generated', 'resolved_not_generated']);
const PENDING_STATES = Object.freeze(['dispatching', 'ambiguous']);
const EVIDENCE_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/;
const REF = /^[A-Za-z0-9._:/-]{1,200}$/;

function classifyProviderOutcome(error) {
  if (error && (error.dispatchOutcome === 'rejected' || DEFINITIVE_REJECTION_CODES.includes(error.code))) return 'definitive';
  return 'ambiguous';
}

class DispatchLedgerError extends Error { constructor(code) { super(code); this.name = 'DispatchLedgerError'; this.code = code; } }

class InMemoryDispatchLedger {
  constructor({ now = () => new Date() } = {}) { this.now = now; this.rows = new Map(); }
  key(tenantId, jobId) { return `${tenantId}\u0000${jobId}`; }
  async begin({ tenantId, jobId, generationId = null }) {
    const k = this.key(tenantId, jobId);
    if (this.rows.has(k)) return { created: false, row: { ...this.rows.get(k) } };
    const row = { tenant_id: tenantId, job_id: jobId, generation_id: generationId || jobId, state: 'dispatching', result_ref: null, evidence_ref: null, created_at: this.now().toISOString(), updated_at: this.now().toISOString() };
    this.rows.set(k, row); return { created: true, row: { ...row } };
  }
  async get({ tenantId, jobId }) { const r = this.rows.get(this.key(tenantId, jobId)); return r ? { ...r } : null; }
  // Forward-only conditional transition. Returns the updated row or null when the current state is not one of `from`.
  async transition({ tenantId, jobId, from, to, resultRef = null, evidenceRef = null }) {
    const r = this.rows.get(this.key(tenantId, jobId)); if (!r || !from.includes(r.state)) return null;
    r.state = to; if (resultRef !== null) r.result_ref = resultRef; if (evidenceRef !== null) r.evidence_ref = evidenceRef; r.updated_at = this.now().toISOString(); return { ...r };
  }
  async listPending({ olderThanMs, limit }) {
    const cutoff = this.now().getTime() - olderThanMs;
    return [...this.rows.values()].filter((r) => PENDING_STATES.includes(r.state) && Date.parse(r.updated_at) <= cutoff).sort((a, b) => a.updated_at.localeCompare(b.updated_at)).slice(0, limit).map((r) => ({ ...r }));
  }
}

// pg Pool (or client) over table public.generation_dispatch_markers (draft migration 20261210090000). Every statement carries tenant_id.
class PostgresDispatchLedger {
  constructor({ pool, now = () => new Date() } = {}) { if (!pool || typeof pool.query !== 'function') throw new TypeError('DISPATCH_LEDGER_POOL_REQUIRED'); this.pool = pool; this.now = now; }
  async begin({ tenantId, jobId, generationId = null }) {
    const ins = await this.pool.query('insert into public.generation_dispatch_markers(tenant_id,job_id,generation_id,state) values($1,$2,$3,\'dispatching\') on conflict (tenant_id,job_id) do nothing returning *', [tenantId, jobId, generationId || jobId]);
    if (ins.rows[0]) return { created: true, row: ins.rows[0] };
    const ex = await this.pool.query('select * from public.generation_dispatch_markers where tenant_id=$1 and job_id=$2', [tenantId, jobId]);
    return { created: false, row: ex.rows[0] || null };
  }
  async get({ tenantId, jobId }) { return (await this.pool.query('select * from public.generation_dispatch_markers where tenant_id=$1 and job_id=$2', [tenantId, jobId])).rows[0] || null; }
  async transition({ tenantId, jobId, from, to, resultRef = null, evidenceRef = null }) {
    const r = await this.pool.query('update public.generation_dispatch_markers set state=$4, result_ref=coalesce($5,result_ref), evidence_ref=coalesce($6,evidence_ref), updated_at=now() where tenant_id=$1 and job_id=$2 and state=any($3::text[]) returning *', [tenantId, jobId, [].concat(from), to, resultRef, evidenceRef]);
    return r.rows[0] || null;
  }
  async listPending({ olderThanMs, limit }) {
    return (await this.pool.query('select * from public.generation_dispatch_markers where state=any($1::text[]) and updated_at <= now() - ($2::bigint * interval \'1 millisecond\') order by updated_at, job_id limit $3', [PENDING_STATES, olderThanMs, limit])).rows;
  }
}

const dispatchMark = (job) => ({ tenantId: job.tenant_id, jobId: job.job_id });

// Runs `call` (the provider request, including parsing its answer) behind a durable marker and classifies any failure.
//   guard = { ledger } or null. With no ledger the classification still applies (an ambiguous failure never releases credits) but no durable evidence is written.
// Returns the call's value. Throws the ORIGINAL error for a definitive rejection (the caller may release), or GenerationReconciliationRequiredError for anything ambiguous.
async function guardedDispatch({ guard = null, job, generationId = null, call, resultRef = (v) => (v && typeof v.provider_job_id === 'string' && REF.test(v.provider_job_id) ? v.provider_job_id : null) }) {
  if (typeof call !== 'function') throw new TypeError('DISPATCH_CALL_REQUIRED');
  const ledger = guard && guard.ledger;
  const gid = generationId || (job && job.job_id) || null;
  if (ledger) {
    const begun = await ledger.begin({ ...dispatchMark(job), generationId: gid });
    if (!begun.created) throw new GenerationReconciliationRequiredError({ jobId: job.job_id, generationId: (begun.row && begun.row.generation_id) || gid });
  }
  let value;
  try { value = await call(); } catch (error) {
    if (classifyProviderOutcome(error) === 'definitive') { if (ledger) await ledger.transition({ ...dispatchMark(job), from: ['dispatching'], to: 'rejected' }).catch(() => {}); throw error; }
    if (ledger) await ledger.transition({ ...dispatchMark(job), from: ['dispatching'], to: 'ambiguous' }).catch(() => {});
    const e = new GenerationReconciliationRequiredError({ jobId: job && job.job_id, generationId: gid }); e.cause = error; throw e;
  }
  if (ledger) await ledger.transition({ ...dispatchMark(job), from: ['dispatching'], to: 'accepted', resultRef: resultRef(value) }).catch(() => {});
  return value;
}

module.exports = { DEFINITIVE_REJECTION_CODES, STATES, PENDING_STATES, EVIDENCE_REF, DispatchLedgerError, InMemoryDispatchLedger, PostgresDispatchLedger, classifyProviderOutcome, guardedDispatch };
