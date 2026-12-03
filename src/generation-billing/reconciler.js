'use strict';
// BG-ACC-02: bounded reconciliation of generations whose dispatch outcome is unknown. SERVER-INTERNAL ONLY: no route, no customer input reaches this class.
// A reservation whose marker is `dispatching` or `ambiguous` keeps the customer's credits reserved. An operator (or a future approved sweeper) resolves it once, with evidence:
//   not_generated -> the provider confirmed nothing was generated: release the reservation (idempotent release key), marker -> resolved_not_generated
//   generated     -> the provider confirmed the work exists: debit (idempotent debit key), marker -> resolved_generated (original result is then recoverable)
// Bounds: a mandatory minimum marker age (so an in-flight call is never resolved), a hard batch limit, an evidence reference, one terminal resolution per job, tenant-scoped reads.
const { PENDING_STATES, EVIDENCE_REF } = require('./dispatch');
const { GenerationBillingAuthorityError, GenerationBillingUnavailableError } = require('./errors');
const MAX_BATCH = 100;
const MIN_AGE_FLOOR_MS = 60 * 1000;

class ReconciliationError extends Error { constructor(code) { super(code); this.name = 'ReconciliationError'; this.code = code; } }

class GenerationReconciler {
  // minAgeMs has NO default: how long a dispatch may legitimately stay in flight is an operational decision. It must be at least 60 s.
  constructor({ ledger, orchestrator, minAgeMs, maxBatch = 50, now = () => new Date() } = {}) {
    if (!ledger || typeof ledger.listPending !== 'function' || typeof ledger.transition !== 'function') throw new TypeError('RECONCILER_LEDGER_REQUIRED');
    if (!orchestrator || typeof orchestrator.settleSuccessfulExecution !== 'function' || typeof orchestrator.releaseFailedExecution !== 'function') throw new TypeError('RECONCILER_ORCHESTRATOR_REQUIRED');
    if (!Number.isSafeInteger(minAgeMs) || minAgeMs < MIN_AGE_FLOOR_MS) throw new TypeError('RECONCILER_MIN_AGE_REQUIRED');
    if (!Number.isSafeInteger(maxBatch) || maxBatch < 1 || maxBatch > MAX_BATCH) throw new TypeError('RECONCILER_BATCH_INVALID');
    Object.assign(this, { ledger, orchestrator, minAgeMs, maxBatch, now });
  }
  async listPending({ limit = this.maxBatch } = {}) {
    const n = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), this.maxBatch) : this.maxBatch;
    return this.ledger.listPending({ olderThanMs: this.minAgeMs, limit: n });
  }
  // `job` is the frozen generation job (server-loaded). Throws ReconciliationError for anything that is not a clean, aged, pending marker.
  async resolve({ job, outcome, evidenceRef }) {
    if (!job || typeof job.tenant_id !== 'string' || typeof job.job_id !== 'string') throw new GenerationBillingAuthorityError();
    if (outcome !== 'generated' && outcome !== 'not_generated') throw new ReconciliationError('RECONCILE_OUTCOME_INVALID');
    if (typeof evidenceRef !== 'string' || !EVIDENCE_REF.test(evidenceRef) || /\.\./.test(evidenceRef)) throw new ReconciliationError('RECONCILE_EVIDENCE_REQUIRED');
    const key = { tenantId: job.tenant_id, jobId: job.job_id };
    const marker = await this.ledger.get(key);
    if (!marker) throw new ReconciliationError('RECONCILE_NO_MARKER'); // never dispatched: a worker may resume it; nothing to reconcile
    if (!PENDING_STATES.includes(marker.state)) throw new ReconciliationError('RECONCILE_NOT_PENDING');
    if (this.now().getTime() - Date.parse(marker.updated_at) < this.minAgeMs) throw new ReconciliationError('RECONCILE_TOO_EARLY');
    try {
      if (outcome === 'not_generated') await this.orchestrator.releaseFailedExecution({ job });
      else await this.orchestrator.settleSuccessfulExecution({ job });
    } catch (error) { throw error instanceof GenerationBillingAuthorityError ? error : new GenerationBillingUnavailableError(); }
    const done = await this.ledger.transition({ ...key, from: PENDING_STATES, to: outcome === 'generated' ? 'resolved_generated' : 'resolved_not_generated', evidenceRef });
    if (!done) throw new ReconciliationError('RECONCILE_NOT_PENDING'); // lost a race with another resolver; the financial effect above is idempotent
    return { job_id: job.job_id, state: done.state };
  }
}
module.exports = { GenerationReconciler, ReconciliationError, MAX_BATCH, MIN_AGE_FLOOR_MS };
