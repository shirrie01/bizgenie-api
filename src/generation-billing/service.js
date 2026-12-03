const { createHash } = require("node:crypto");
const { DuplicateFinancialEffectError, InsufficientCreditsError } = require("../billing/errors");
const { freezeGenerationJob } = require("../generation-jobs");
const {
  GenerationBillingAuthorityError,
  GenerationReconciliationRequiredError,
  GenerationBillingUnavailableError,
  GenerationCreditsUnavailableError,
} = require("./errors");
const { sameDurableLedger, runAsResumed } = require("./dispatch");

function financialIdempotencyKey(operation, jobId) {
  const digest = createHash("sha256")
    .update(`${operation}\u0000${jobId}`)
    .digest("hex");
  return `generation:${operation}:${digest}`;
}

function jobFingerprint(job) {
  return JSON.stringify(job);
}

function reservationError(error, job = null) {
  if (error instanceof InsufficientCreditsError) {
    return new GenerationCreditsUnavailableError();
  }
  if (error instanceof DuplicateFinancialEffectError) return new GenerationReconciliationRequiredError({ jobId: job && job.job_id });
  if (error instanceof GenerationBillingAuthorityError) return error;
  return new GenerationBillingUnavailableError();
}

class GenerationBillingOrchestrator {
  constructor({
    billingService,
    qualifiesForRefund = () => false,
    logger = console,
    dispatchLedger = null,
  }) {
    if (!billingService) {
      throw new TypeError("A billing service is required");
    }
    if (typeof qualifiesForRefund !== "function") {
      throw new TypeError(
        "A server-owned refund qualification policy is required"
      );
    }
    this.billingService = billingService;
    this.qualifiesForRefund = qualifiesForRefund;
    this.logger = logger;
    // Optional durable dispatch-start ledger (see ./dispatch.js). With it, a restarted worker may resume a reservation that was provably never dispatched,
    // and may return the original result of an accepted dispatch. Without it the BG-ACC-02 FD-01 fence applies unchanged (every replay needs reconciliation).
    this.dispatchLedger = dispatchLedger;
    this.states = new Map();
  }

  stateFor(value) {
    let job;
    try {
      job = freezeGenerationJob(value);
    } catch (_error) {
      throw new GenerationBillingAuthorityError();
    }

    const fingerprint = jobFingerprint(job);
    const existing = this.states.get(job.job_id);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new GenerationBillingAuthorityError();
      }
      return existing;
    }

    const state = {
      job,
      fingerprint,
      reconstructionPromise: null,
      reservationPromise: null,
      executionPromise: null,
      debitPromise: null,
      releasePromise: null,
      refundPromise: null,
      debit: null,
    };
    this.states.set(job.job_id, state);
    return state;
  }

  requireExecutionClass(state, expectedExecutionClass) {
    if (
      typeof expectedExecutionClass !== "string" ||
      state.job.execution_class !== expectedExecutionClass
    ) {
      throw new GenerationBillingAuthorityError();
    }
  }

  reserve(state) {
    if (!state.reservationPromise) {
      const job = state.job;
      state.reservationPromise = this.billingService
        .createReservation({
          tenantId: job.tenant_id,
          projectId: job.project_id,
          generationId: job.job_id,
          executionId: job.request_correlation_id,
          transactionCorrelationId: job.request_correlation_id,
          executionClass: job.execution_class,
          idempotencyKey: financialIdempotencyKey("reserve", job.job_id),
        }, { requireFresh: true })
        .catch((error) => {
          state.reservationPromise = null;
          throw reservationError(error, job);
        });
    }
    return state.reservationPromise;
  }

  reconstruct(state) {
    if (!state.reconstructionPromise) {
      const job = state.job;
      state.reconstructionPromise = Promise.resolve()
        .then(() =>
          this.billingService.findGenerationBillingState({
            tenantId: job.tenant_id,
            projectId: job.project_id,
            generationId: job.job_id,
            executionId: job.request_correlation_id,
            transactionCorrelationId: job.request_correlation_id,
            executionClass: job.execution_class,
            reservationIdempotencyKey: financialIdempotencyKey(
              "reserve",
              job.job_id
            ),
            debitIdempotencyKey: financialIdempotencyKey("debit", job.job_id),
            releaseIdempotencyKey: financialIdempotencyKey(
              "release",
              job.job_id
            ),
          })
        )
        .then((durable) => {
          if (!durable?.reservation) {
            throw new GenerationBillingAuthorityError();
          }
          if (!state.reservationPromise) {
            state.reservationPromise = Promise.resolve(durable.reservation);
          }
          if (durable.settlement?.entry_type === "debit") {
            state.debit = durable.settlement;
            state.debitPromise = Promise.resolve(durable.settlement);
          } else if (
            durable.settlement?.entry_type === "reservation_release"
          ) {
            state.releasePromise = Promise.resolve(durable.settlement);
          }
          return durable;
        })
        .catch((error) => {
          state.reconstructionPromise = null;
          if (error instanceof GenerationBillingAuthorityError) throw error;
          throw new GenerationBillingUnavailableError();
        });
    }
    return state.reconstructionPromise;
  }

  executeOnce(state, operation) {
    if (!state.executionPromise) {
      state.executionPromise = Promise.resolve()
        .then(operation)
        .then(
          (value) => ({ ok: true, value }),
          (error) => ({ ok: false, error })
        );
    }
    return state.executionPromise;
  }

  debitOnce(state, reservation) {
    if (!state.debitPromise) {
      state.debitPromise = this.billingService
        .finalizeDebit({
          tenantId: state.job.tenant_id,
          reservationEntryId: reservation.ledger_entry_id,
          idempotencyKey: financialIdempotencyKey("debit", state.job.job_id),
        })
        .then((debit) => {
          state.debit = debit;
          return debit;
        })
        .catch((_error) => {
          state.debitPromise = null;
          throw new GenerationBillingUnavailableError();
        });
    }
    return state.debitPromise;
  }

  releaseOnce(state, reservation) {
    if (!state.releasePromise) {
      state.releasePromise = this.billingService
        .releaseReservation({
          tenantId: state.job.tenant_id,
          reservationEntryId: reservation.ledger_entry_id,
          idempotencyKey: financialIdempotencyKey("release", state.job.job_id),
        })
        .catch((error) => {
          state.releasePromise = null;
          this.logger.error?.("generation credit release failed", {
            job_id: state.job.job_id,
            code: error?.code || error?.name || "BILLING_RELEASE_ERROR",
          });
          throw new GenerationBillingUnavailableError();
        });
    }
    return state.releasePromise;
  }

  // `resumeIfNotDispatched`: the dispatch LEDGER the caller's `operation` writes its markers to (guardedDispatch). Only when it is this orchestrator's own ledger may a
  // restarted worker resume an existing reservation that has NO marker. `recover({ job, marker })` returns the original result of an accepted dispatch.
  async beginExecution({ job, expectedExecutionClass, operation, resumeIfNotDispatched = false, recover = null }) {
    if (typeof operation !== "function") {
      throw new TypeError("A generation execution operation is required");
    }
    const state = this.stateFor(job);
    this.requireExecutionClass(state, expectedExecutionClass);
    // A reconstructed reservation is financial evidence only. It grants no
    // permission to run the original provider callback in this process.
    if (state.reconstructionPromise && !state.executionPromise) {
      throw new GenerationReconciliationRequiredError({ jobId: state.job.job_id });
    }
    let reservation;
    try {
      reservation = await this.reserve(state);
    } catch (error) {
      if (!(error instanceof GenerationReconciliationRequiredError) || !this.dispatchLedger || state.executionPromise) throw error;
      const resumed = await this.resumeExisting(state, { resumeIfNotDispatched, recover });
      if (resumed.recovered) return resumed.value;
      reservation = resumed.reservation;
      if (resumed.unmarked) { const run = operation; operation = () => runAsResumed(this.dispatchLedger, run); }
    }
    const outcome = await this.executeOnce(state, operation);

    if (!outcome.ok) {
      if (outcome.error instanceof GenerationReconciliationRequiredError) throw outcome.error;
      try {
        await this.releaseOnce(state, reservation);
      } catch (_releaseError) {
        // The original generation error remains the public contract. A retry
        // reuses the same failed outcome and attempts the idempotent release
        // again without invoking the provider.
      }
      throw outcome.error;
    }

    return outcome.value;
  }

  async resumeExisting(state, { resumeIfNotDispatched, recover }) {
    const job = state.job;
    const refuse = (marker) => new GenerationReconciliationRequiredError({ jobId: job.job_id, generationId: marker && marker.generation_id });
    let marker;
    try { marker = await this.dispatchLedger.get({ tenantId: job.tenant_id, jobId: job.job_id }); } catch (_error) { throw new GenerationBillingUnavailableError(); }
    if (!marker) {
      // No marker: nothing has dispatched yet. A concurrent resumer is stopped at the atomic marker insert, so at most one provider call can happen.
      // Fail closed: "no marker" means "never dispatched" ONLY if the provider-side guard writes markers to THIS SAME durable ledger. The caller proves that by passing its ledger;
      // `true`, an absent value or a different ledger is refused (a provider call may have happened without leaving evidence here).
      if (!sameDurableLedger(resumeIfNotDispatched, this.dispatchLedger)) throw refuse(null);
      const durable = await this.reconstruct(state);
      if (durable.settlement) throw refuse(null);
      return { recovered: false, unmarked: true, reservation: await state.reservationPromise };
    }
    if ((marker.state === "accepted" || marker.state === "resolved_generated") && typeof recover === "function") {
      await this.reconstruct(state);
      let value;
      try { value = await recover({ job, marker }); } catch (_error) { throw refuse(marker); }
      state.executionPromise = Promise.resolve({ ok: true, value });
      return { recovered: true, value };
    }
    throw refuse(marker);
  }

  async settleSuccessfulExecution({ job }) {
    const state = this.stateFor(job);
    if (!state.reservationPromise || !state.executionPromise) {
      await this.reconstruct(state);
    }
    if (state.releasePromise) {
      throw new GenerationBillingAuthorityError();
    }
    const reservation = await state.reservationPromise;
    let outcome;
    if (state.executionPromise) {
      outcome = await state.executionPromise;
      if (!outcome.ok) throw new GenerationBillingAuthorityError();
    }

    await this.debitOnce(state, reservation);
    return outcome?.value;
  }

  async releaseFailedExecution({ job }) {
    const state = this.stateFor(job);
    if (!state.reservationPromise) {
      await this.reconstruct(state);
    }
    if (state.debit) {
      throw new GenerationBillingAuthorityError();
    }
    const reservation = await state.reservationPromise;
    return this.releaseOnce(state, reservation);
  }

  async execute(input) {
    await this.beginExecution(input);
    return this.settleSuccessfulExecution({ job: input.job });
  }

  async refundDebit({ job, debitEntryId, reason }) {
    const state = this.stateFor(job);
    if (
      !state.debit ||
      state.debit.ledger_entry_id !== debitEntryId ||
      state.debit.generation_id !== state.job.job_id
    ) {
      throw new GenerationBillingAuthorityError();
    }

    let qualifying;
    try {
      qualifying = await this.qualifiesForRefund({
        job: state.job,
        debit: state.debit,
        reason,
      });
    } catch (_error) {
      throw new GenerationBillingUnavailableError();
    }
    if (qualifying !== true) return null;

    if (!state.refundPromise) {
      state.refundPromise = this.billingService
        .refund({
          tenantId: state.job.tenant_id,
          debitEntryId: state.debit.ledger_entry_id,
          idempotencyKey: financialIdempotencyKey("refund", state.job.job_id),
        })
        .catch((_error) => {
          state.refundPromise = null;
          throw new GenerationBillingUnavailableError();
        });
    }
    return state.refundPromise;
  }
}

class UnconfiguredGenerationBillingOrchestrator {
  async beginExecution() {
    throw new GenerationBillingUnavailableError();
  }

  async settleSuccessfulExecution() {
    throw new GenerationBillingUnavailableError();
  }

  async releaseFailedExecution() {
    throw new GenerationBillingUnavailableError();
  }

  async execute() {
    throw new GenerationBillingUnavailableError();
  }

  async refundDebit() {
    throw new GenerationBillingUnavailableError();
  }
}

module.exports = {
  GenerationBillingOrchestrator,
  UnconfiguredGenerationBillingOrchestrator,
  financialIdempotencyKey,
};
