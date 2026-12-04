'use strict';
// BG-ACC-02/03: bounded reconciliation of generations whose dispatch outcome is unknown. SERVER-INTERNAL ONLY: no route, no customer input reaches this class.
// A reservation whose marker is `dispatching` or `ambiguous` keeps the customer's credits reserved until a TRUSTED verifier proves what the provider did.
//
// Authority: the OUTCOME is never taken from the caller. A server-side `evidenceVerifier` (injected; none ships in this repository) must return a provider-attested result bound to this exact
//   tenant and job. Without a verifier `resolve` is unavailable (fail closed); `inspect` (read-only, no financial effect) is the only usable operation.
//   not_generated -> the provider confirmed nothing was generated: release the reservation (idempotent release key), marker -> resolved_not_generated
//   generated     -> the provider confirmed the work exists: debit (idempotent debit key), marker -> resolved_generated (original result is then recoverable)
// Protocol (durable claim BEFORE any financial effect; every step is a conditional transition, every financial effect an idempotent key):
//   1. verify evidence -> outcome            2. claim: dispatching|ambiguous -> resolving_<outcome> (+ evidence_ref, write-once). A second resolver with another outcome loses here.
//   3. financial effect (idempotent)         4. finalise: resolving_<outcome> -> resolved_<outcome>.
//   A crash after step 3 leaves `resolving_<outcome>`; the same verified outcome finishes it (steps 3-4 are repeatable). A different outcome is refused: a claim is never reversed.
// Bounds: a mandatory minimum marker age (an in-flight call is never resolved), a hard batch limit, tenant-scoped reads only.
const { PENDING_STATES, UNRESOLVED_STATES, EVIDENCE_REF } = require('./dispatch');
const { GenerationBillingAuthorityError, GenerationBillingUnavailableError } = require('./errors');
const MAX_BATCH = 100;
const MIN_AGE_FLOOR_MS = 60 * 1000;
const OUTCOMES = Object.freeze({ generated: 'resolved_generated', not_generated: 'resolved_not_generated' });

class ReconciliationError extends Error { constructor(code) { super(code); this.name = 'ReconciliationError'; this.code = code; } }

class GenerationReconciler {
  // minAgeMs has NO default: how long a dispatch may legitimately stay in flight is an operational decision. It must be at least 60 s.
  // evidenceVerifier: async ({ tenantId, jobId, generationId, marker }) -> { verified: true, tenant_id, job_id, outcome: 'generated'|'not_generated', evidence_ref }. Optional only for inspect-only use.
  constructor({ ledger, orchestrator, minAgeMs, maxBatch = 50, evidenceVerifier = null, settleFence = null, now = () => new Date() } = {}) {
    if (!ledger || typeof ledger.listPending !== 'function' || typeof ledger.transition !== 'function') throw new TypeError('RECONCILER_LEDGER_REQUIRED');
    if (!orchestrator || typeof orchestrator.settleSuccessfulExecution !== 'function' || typeof orchestrator.releaseFailedExecution !== 'function') throw new TypeError('RECONCILER_ORCHESTRATOR_REQUIRED');
    if (!Number.isSafeInteger(minAgeMs) || minAgeMs < MIN_AGE_FLOOR_MS) throw new TypeError('RECONCILER_MIN_AGE_REQUIRED');
    if (!Number.isSafeInteger(maxBatch) || maxBatch < 1 || maxBatch > MAX_BATCH) throw new TypeError('RECONCILER_BATCH_INVALID');
    if (evidenceVerifier !== null && typeof evidenceVerifier !== 'function') throw new TypeError('RECONCILER_VERIFIER_INVALID');
    if (settleFence !== null && typeof settleFence !== 'function') throw new TypeError('RECONCILER_FENCE_INVALID');
    Object.assign(this, { ledger, orchestrator, minAgeMs, maxBatch, evidenceVerifier, settleFence, now });
  }
  // Read-only. Tenant scope is mandatory: there is no all-tenant scan.
  async listPending({ tenantId, limit = this.maxBatch } = {}) {
    if (typeof tenantId !== 'string' || !tenantId) throw new ReconciliationError('RECONCILE_TENANT_REQUIRED');
    const n = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), this.maxBatch) : this.maxBatch;
    return this.ledger.listPending({ tenantId, olderThanMs: this.minAgeMs, limit: n });
  }
  // Read-only: the marker for a server-loaded job and whether it is old enough to resolve. No verifier, no ledger write, no financial effect.
  async inspect({ job }) {
    this.assertJob(job);
    const marker = await this.ledger.get({ tenantId: job.tenant_id, jobId: job.job_id });
    if (!marker) return { marker: null, resolvable: false };
    const aged = this.now().getTime() - Date.parse(marker.updated_at) >= this.minAgeMs;
    return { marker, resolvable: PENDING_STATES.includes(marker.state) && aged };
  }
  assertJob(job) { if (!job || typeof job.tenant_id !== 'string' || typeof job.job_id !== 'string') throw new GenerationBillingAuthorityError(); }
  async verify(job, marker) {
    if (!this.evidenceVerifier) throw new ReconciliationError('RECONCILE_UNAVAILABLE');
    let proof;
    try { proof = await this.evidenceVerifier({ tenantId: job.tenant_id, jobId: job.job_id, generationId: marker.generation_id, marker: { ...marker } }); } catch (_error) { throw new ReconciliationError('RECONCILE_EVIDENCE_UNVERIFIED'); }
    const ok = proof && proof.verified === true && proof.tenant_id === job.tenant_id && proof.job_id === job.job_id && Object.prototype.hasOwnProperty.call(OUTCOMES, proof.outcome)
      && typeof proof.evidence_ref === 'string' && EVIDENCE_REF.test(proof.evidence_ref) && !/\.\./.test(proof.evidence_ref);
    if (!ok) throw new ReconciliationError('RECONCILE_EVIDENCE_UNVERIFIED');
    return { outcome: proof.outcome, evidenceRef: proof.evidence_ref, outputPersisted: proof.output_persisted === true };
  }
  // `job` is the frozen generation job (server-loaded). Any `outcome` argument is only an assertion that must equal the verified one. Throws ReconciliationError unless everything checks out.
  async resolve({ job, outcome = null }) {
    this.assertJob(job);
    if (!this.evidenceVerifier) throw new ReconciliationError('RECONCILE_UNAVAILABLE');
    if (outcome !== null && !Object.prototype.hasOwnProperty.call(OUTCOMES, outcome)) throw new ReconciliationError('RECONCILE_OUTCOME_INVALID');
    const key = { tenantId: job.tenant_id, jobId: job.job_id };
    const marker = await this.ledger.get(key);
    if (!marker) throw new ReconciliationError('RECONCILE_NO_MARKER'); // never dispatched: a worker may resume it; nothing to reconcile
    if (!PENDING_STATES.includes(marker.state)) throw new ReconciliationError('RECONCILE_NOT_PENDING');
    const claimed = marker.state.startsWith('resolving_');
    // A fresh claim needs an aged marker. Finishing an existing claim does not (the age was proven when it was taken).
    if (!claimed && this.now().getTime() - Date.parse(marker.updated_at) < this.minAgeMs) throw new ReconciliationError('RECONCILE_TOO_EARLY');
    const proof = await this.verify(job, marker);
    if (outcome !== null && outcome !== proof.outcome) throw new ReconciliationError('RECONCILE_EVIDENCE_UNVERIFIED');
    const claimState = `resolving_${proof.outcome}`;
    if (claimed) {
      if (marker.state !== claimState || (marker.evidence_ref && marker.evidence_ref !== proof.evidenceRef)) throw new ReconciliationError('RECONCILE_CONFLICT');
    } else {
      const claim = await this.ledger.transition({ ...key, from: UNRESOLVED_STATES, to: claimState, evidenceRef: proof.evidenceRef });
      if (!claim) { // lost the claim race: report conflict if the winner chose another outcome, otherwise the winner is finishing it
        const now = await this.ledger.get(key);
        throw new ReconciliationError(now && now.state === claimState ? 'RECONCILE_IN_PROGRESS' : (now && PENDING_STATES.concat(['resolved_generated', 'resolved_not_generated']).includes(now.state) ? 'RECONCILE_CONFLICT' : 'RECONCILE_NOT_PENDING'));
      }
    }
    try {
      if (proof.outcome === 'not_generated') await this.orchestrator.releaseFailedExecution({ job });
      else await this.orchestrator.settleSuccessfulExecution({ job });
    } catch (error) { throw error instanceof GenerationBillingAuthorityError ? error : new GenerationBillingUnavailableError(); } // claim stays: a retry finishes it
    const done = await this.ledger.transition({ ...key, from: [claimState], to: OUTCOMES[proof.outcome], evidenceRef: proof.evidenceRef });
    if (!done) { const now = await this.ledger.get(key); if (now && now.state === OUTCOMES[proof.outcome]) return { job_id: job.job_id, state: now.state }; throw new ReconciliationError('RECONCILE_CONFLICT'); }
    return { job_id: job.job_id, state: done.state };
  }
  // BG-ACC-04 C3: bounded resolution path for an ACCEPTED marker (the provider accepted; the output/settlement was never confirmed). Operator-targeted by job (never part of the pending scan).
  // Only provider-verified "generated" is possible: settle (idempotent debit) then accepted -> resolved_generated (a transition the marker state machine already allows). "not_generated" is refused:
  // an accepted operation is never released by this path. A crash between settlement and the transition is finished by the same proof (the debit key is idempotent).
  async resolveAccepted({ job }) {
    this.assertJob(job);
    if (!this.evidenceVerifier) throw new ReconciliationError('RECONCILE_UNAVAILABLE');
    const key = { tenantId: job.tenant_id, jobId: job.job_id };
    const marker = await this.ledger.get(key);
    if (!marker) throw new ReconciliationError('RECONCILE_NO_MARKER');
    if (marker.state === 'resolved_generated') return { job_id: job.job_id, state: marker.state };
    if (marker.state !== 'accepted') throw new ReconciliationError('RECONCILE_NOT_ACCEPTED');
    if (this.now().getTime() - Date.parse(marker.updated_at) < this.minAgeMs) throw new ReconciliationError('RECONCILE_TOO_EARLY');
    const proof = await this.verify(job, marker);
    if (proof.outcome !== 'generated') throw new ReconciliationError('RECONCILE_EVIDENCE_UNVERIFIED');
    // Provider-reported generation is not customer output: the customer is debited only once the durable output exists. Otherwise the reservation stays held (poll persists it, then settles).
    if (!proof.outputPersisted) throw new ReconciliationError('RECONCILE_OUTPUT_NOT_PERSISTED');
    try { const settle = () => this.orchestrator.settleSuccessfulExecution({ job }); if (this.settleFence) await this.settleFence({ job, generationId: marker.generation_id }, settle); else await settle(); } catch (error) { if (error && error.code === 'VIDEO_ASSET_UNAVAILABLE') throw new ReconciliationError('RECONCILE_OUTPUT_NOT_PERSISTED'); throw error instanceof GenerationBillingAuthorityError ? error : new GenerationBillingUnavailableError(); }
    const done = await this.ledger.transition({ ...key, from: ['accepted'], to: 'resolved_generated', evidenceRef: proof.evidenceRef });
    if (!done) { const now = await this.ledger.get(key); if (now && now.state === 'resolved_generated') return { job_id: job.job_id, state: now.state }; throw new ReconciliationError('RECONCILE_CONFLICT'); }
    return { job_id: job.job_id, state: done.state };
  }
}
module.exports = { GenerationReconciler, ReconciliationError, MAX_BATCH, MIN_AGE_FLOOR_MS };
