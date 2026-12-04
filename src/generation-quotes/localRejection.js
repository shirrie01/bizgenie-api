// BG-COST-ALLOCATION-20261204 (founder-approved): when a provider RETURNED strategy output and BizGenie's own deterministic validation rejects it,
// the customer reservation is released without debit and the provider cost is absorbed internally (recorded, capped and monitored under the existing provider-spend controls).
// Everything else (provider failure/timeout/unknown, any partial multi-call outcome, a refusal after a returned call) stays an uncertain outcome: reservation held.
// This file does NOT extend the policy to other local rejections (empty text body, media validation, etc.): that would be a materially different commercial case needing its own founder decision.
const { QuoteError } = require('./service');
const POLICY = 'BG-COST-ALLOCATION-20261204';
class LocalOutputRejectedError extends QuoteError {
  constructor(code, status, { stage } = {}) { super(code, status); this.name = 'LocalOutputRejectedError'; this.deterministic = true; this.stage = stage || null; }
}
// calls: { returned, failed } counted around the generator for THIS job. Confirmed only if at least one call returned and none failed or is outstanding.
function allocationFor({ error, calls, job, profile }) {
  if (!(error instanceof LocalOutputRejectedError) || error.deterministic !== true) return null;
  if (!calls || calls.failed !== 0 || calls.outstanding !== 0 || calls.returned < 1) return null;
  return Object.freeze({ policy: POLICY, kind: 'internal_absorbed_provider_cost', reason: 'strategy_output_rejected_locally', stage: error.stage, rejection_code: error.code,
    provider_calls_returned: calls.returned, customer_debit: false, customer_release: true, automatic_retry: false, provider_model: profile && profile.provider_model || null, job_id: job.job_id, tenant_id: job.tenant_id });
}
module.exports = { POLICY, LocalOutputRejectedError, allocationFor };
