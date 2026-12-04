'use strict';
// BG-ACC-02 commercial defect closure: durable dispatch-start evidence and provider-outcome classification at the provider boundary.
//
// Rule: BEFORE a provider call that can spend money, a marker row is written (atomically, once per job). AFTER the call the marker records the outcome:
//   accepted  -> the provider accepted the work (result_ref = provider operation id when known)
//   rejected  -> a DEFINITIVE rejection (the provider refused the request; nothing was generated). Credits may be released.
//   ambiguous -> anything else after dispatch (timeout, 5xx, network, unparseable answer): the provider MAY have accepted. Credits stay reserved.
// Without a marker the provider was never called, so a retry may safely dispatch. A marker without a definitive rejection means a retry must NOT dispatch.
// Fail closed: the only definitive outcome is an explicit rejection; every other error after the marker is ambiguous.
const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { GenerationReconciliationRequiredError, GenerationBillingUnavailableError } = require('./errors');

// Only these mean "the provider did not and will not act on this request": an explicit provider refusal, or an admission/authority refusal raised BEFORE any request is sent
// (src/provider-spend/dispatch.js throws the PROVIDER_* codes ahead of dispatch()). Everything else after the marker is ambiguous.
const DEFINITIVE_REJECTION_CODES = Object.freeze(['VIDEO_PROVIDER_REJECTED', 'IMAGE_PROVIDER_REJECTED', 'PROVIDER_ADMISSION_UNAVAILABLE', 'PROVIDER_COST_ESTIMATE_UNAPPROVED', 'PROVIDER_EXECUTION_AUTHORITY_UNAVAILABLE', 'PROVIDER_EXECUTION_AUTHORITY_STALE']);
const STATES = Object.freeze(['dispatching', 'accepted', 'rejected', 'ambiguous', 'resolving_generated', 'resolving_not_generated', 'resolved_generated', 'resolved_not_generated']);
// Awaiting a verified resolution. `resolving_*` is a durable CLAIM taken BEFORE any financial effect (one outcome per job; a crash after the effect leaves the claim to be finished, never reversed).
const UNRESOLVED_STATES = Object.freeze(['dispatching', 'ambiguous']);
const CLAIMED_STATES = Object.freeze(['resolving_generated', 'resolving_not_generated']);
const PENDING_STATES = Object.freeze([...UNRESOLVED_STATES, ...CLAIMED_STATES]);
const EVIDENCE_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/;
// Provider operation references: 1..1000 chars, matching the video schema provider_job_id contract (BG-ACC-04 Veo 205-char operation names). Never truncated; out of range -> no reference (fail closed).
const REF = /^[A-Za-z0-9._:/-]{1,1000}$/;

function classifyProviderOutcome(error) {
  if (error && (error.dispatchOutcome === 'rejected' || DEFINITIVE_REJECTION_CODES.includes(error.code))) return 'definitive';
  return 'ambiguous';
}

// A durable ledger is shared between the billing orchestrator and the provider-side guard only when both hold the SAME ledger (same object, or same explicit bindingId).
// Billed resume of an unmarked reservation is allowed only then: otherwise "no marker" cannot be read as "never dispatched".
function sameDurableLedger(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return a === b || (typeof a.bindingId === 'string' && a.bindingId.length > 0 && a.bindingId === b.bindingId);
}
const requireTenant = (tenantId) => { if (typeof tenantId !== 'string' || tenantId.length < 1 || tenantId.length > 120) throw new DispatchLedgerError('DISPATCH_TENANT_REQUIRED'); };

// Set by the orchestrator around an operation it resumed on the strength of "no marker = never dispatched". guardedDispatch then REQUIRES the same ledger before it touches the provider,
// so a caller that merely claims a shared ledger cannot make an unguarded or differently-guarded provider call after a resume.
const resumeContext = new AsyncLocalStorage();
const runAsResumed = (ledger, fn) => resumeContext.run({ ledger }, fn);

const LEGAL_TRANSITIONS = Object.freeze({ dispatching: ['accepted', 'rejected', 'ambiguous', 'resolving_generated', 'resolving_not_generated'], ambiguous: ['resolving_generated', 'resolving_not_generated'], resolving_generated: ['resolved_generated'], resolving_not_generated: ['resolved_not_generated'], accepted: ['resolved_generated'] });
class DispatchLedgerError extends Error { constructor(code) { super(code); this.name = 'DispatchLedgerError'; this.code = code; } }

class InMemoryDispatchLedger {
  constructor({ now = () => new Date(), bindingId = `mem:${randomUUID()}` } = {}) { this.now = now; this.rows = new Map(); this.bindingId = bindingId; }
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
    const r = this.rows.get(this.key(tenantId, jobId)); if (!r || ![].concat(from).includes(r.state)) return null;
    // Same state machine as the SQL trigger (supabase draft item 7): an illegal move throws, exactly as the database does.
    if (r.state !== to && !LEGAL_TRANSITIONS[r.state]?.includes(to)) throw new Error(`illegal generation_dispatch_markers transition ${r.state} -> ${to}`);
    if (evidenceRef !== null && r.evidence_ref !== null && r.evidence_ref !== evidenceRef) return null; // evidence is write-once
    r.state = to; if (resultRef !== null) r.result_ref = resultRef; if (evidenceRef !== null) r.evidence_ref = evidenceRef; r.updated_at = this.now().toISOString(); return { ...r };
  }
  async listPending({ tenantId, olderThanMs, limit }) {
    requireTenant(tenantId);
    const cutoff = this.now().getTime() - olderThanMs;
    return [...this.rows.values()].filter((r) => r.tenant_id === tenantId && PENDING_STATES.includes(r.state) && Date.parse(r.updated_at) <= cutoff).sort((a, b) => a.updated_at.localeCompare(b.updated_at)).slice(0, limit).map((r) => ({ ...r }));
  }
}

// pg Pool (or client) over table public.generation_dispatch_markers (draft migration 20261210090000). Every statement carries tenant_id.
class PostgresDispatchLedger {
  constructor({ pool, now = () => new Date(), bindingId = `pg:${randomUUID()}` } = {}) { if (!pool || typeof pool.query !== 'function') throw new TypeError('DISPATCH_LEDGER_POOL_REQUIRED'); this.pool = pool; this.now = now; this.bindingId = bindingId; }
  async begin({ tenantId, jobId, generationId = null }) {
    const ins = await this.pool.query('insert into public.generation_dispatch_markers(tenant_id,job_id,generation_id,state) values($1,$2,$3,\'dispatching\') on conflict (tenant_id,job_id) do nothing returning *', [tenantId, jobId, generationId || jobId]);
    if (ins.rows[0]) return { created: true, row: ins.rows[0] };
    const ex = await this.pool.query('select * from public.generation_dispatch_markers where tenant_id=$1 and job_id=$2', [tenantId, jobId]);
    return { created: false, row: ex.rows[0] || null };
  }
  async get({ tenantId, jobId }) { return (await this.pool.query('select * from public.generation_dispatch_markers where tenant_id=$1 and job_id=$2', [tenantId, jobId])).rows[0] || null; }
  async transition({ tenantId, jobId, from, to, resultRef = null, evidenceRef = null }) {
    const r = await this.pool.query('update public.generation_dispatch_markers set state=$4, result_ref=coalesce($5,result_ref), evidence_ref=coalesce(evidence_ref,$6), updated_at=now() where tenant_id=$1 and job_id=$2 and state=any($3::text[]) and ($6::text is null or evidence_ref is null or evidence_ref=$6::text) returning *', [tenantId, jobId, [].concat(from), to, resultRef, evidenceRef]);
    return r.rows[0] || null;
  }
  // Tenant-scoped ONLY: the owner connection bypasses RLS, so scope is enforced in the statement. There is deliberately no all-tenant scan.
  async listPending({ tenantId, olderThanMs, limit }) {
    requireTenant(tenantId);
    return (await this.pool.query('select * from public.generation_dispatch_markers where tenant_id=$1 and state=any($2::text[]) and updated_at <= now() - ($3::bigint * interval \'1 millisecond\') order by updated_at, job_id limit $4', [tenantId, PENDING_STATES, olderThanMs, limit])).rows;
  }
}

const dispatchMark = (job) => ({ tenantId: job.tenant_id, jobId: job.job_id });

// Startup check shared by every billed provider path (video, image, text): the billing orchestrator and the path's provider guard hold the SAME durable ledger, or neither has one.
function assertSharedDispatchLedger({ orchestrator, guard, path = 'generation' } = {}) {
  const a = (orchestrator && orchestrator.dispatchLedger) || null; const b = (guard && guard.ledger) || null;
  if (!orchestrator || (!a && !b)) return;
  if (!sameDurableLedger(a, b)) throw new Error(`DISPATCH_LEDGER_MISMATCH: the billing orchestrator and the ${path} provider guard must share the same durable dispatch ledger`);
}

// One dispatch scope per billed job: the FIRST provider call writes the durable marker (atomically, once per job; an existing marker means a provider call may already have happened),
// later calls of the same job (text uses two) share it. Every failure is classified; only a definitive refusal may let the caller release credits.
//   scope.run(call)   runs one provider call behind the marker. Throws the ORIGINAL error for a definitive refusal, GenerationReconciliationRequiredError for anything ambiguous,
//                     GenerationBillingUnavailableError when the ledger itself cannot be written (nothing is dispatched: fail closed).
//   scope.finish(ref) closes the marker as `accepted` once the provider phase is over (idempotent, conditional, never overrides rejected/ambiguous).
// With no ledger (legacy composition) classification still applies, but no durable evidence is written and a restarted worker can never resume (the orchestrator needs the same ledger).
function createDispatchScope({ guard = null, job, generationId = null } = {}) {
  const ledger = guard && guard.ledger;
  const gid = generationId || (job && job.job_id) || null;
  let began = false; let closed = false; let succeeded = 0; // succeeded: earlier provider calls of this job that returned (potentially billable)
  const mark = () => dispatchMark(job);
  return {
    async run(call) {
      if (typeof call !== 'function') throw new TypeError('DISPATCH_CALL_REQUIRED');
      const resumed = resumeContext.getStore();
      if (resumed && !sameDurableLedger(resumed.ledger, ledger)) throw new GenerationReconciliationRequiredError({ jobId: job && job.job_id, generationId: gid }); // before any provider call
      if (ledger && !began) {
        let begun;
        try { begun = await ledger.begin({ ...mark(), generationId: gid }); } catch (_error) { throw new GenerationBillingUnavailableError(); }
        if (!begun.created) throw new GenerationReconciliationRequiredError({ jobId: job.job_id, generationId: (begun.row && begun.row.generation_id) || gid });
        began = true;
      }
      try { const value = await call(); succeeded++; return value; } catch (error) {
        // Stage-aware: a definitive refusal only releases when NO earlier call of this job returned. A refusal after a successful earlier stage leaves the job ambiguous (reservation held).
        if (classifyProviderOutcome(error) === 'definitive' && succeeded === 0) { if (ledger && began && !closed) { closed = true; await ledger.transition({ ...mark(), from: ['dispatching'], to: 'rejected' }).catch(() => {}); } throw error; }
        if (ledger && began && !closed) { closed = true; await ledger.transition({ ...mark(), from: ['dispatching'], to: 'ambiguous' }).catch(() => {}); }
        const e = new GenerationReconciliationRequiredError({ jobId: job && job.job_id, generationId: gid }); e.cause = error; throw e;
      }
    },
    async finish(ref = null) {
      if (!ledger || !began || closed) return;
      closed = true;
      await ledger.transition({ ...mark(), from: ['dispatching'], to: 'accepted', resultRef: typeof ref === 'string' && REF.test(ref) ? ref : null }).catch(() => {});
    },
  };
}

// Single-call form (video, image): the call, then the marker closes as accepted with the provider operation id as result_ref.
async function guardedDispatch({ guard = null, job, generationId = null, call, resultRef = (v) => (v && typeof v.provider_job_id === 'string' && REF.test(v.provider_job_id) ? v.provider_job_id : null) }) {
  if (typeof call !== 'function') throw new TypeError('DISPATCH_CALL_REQUIRED');
  const scope = createDispatchScope({ guard, job, generationId });
  const value = await scope.run(call);
  await scope.finish(resultRef(value));
  return value;
}

module.exports = { sameDurableLedger, runAsResumed, DEFINITIVE_REJECTION_CODES, STATES, UNRESOLVED_STATES, CLAIMED_STATES, PENDING_STATES, EVIDENCE_REF, DispatchLedgerError, InMemoryDispatchLedger, PostgresDispatchLedger, classifyProviderOutcome, guardedDispatch, createDispatchScope, assertSharedDispatchLedger };
