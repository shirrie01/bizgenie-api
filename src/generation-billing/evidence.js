'use strict';
// BG-ACC-04 C3: trusted provider evidence for the reconciler. SERVER-INTERNAL, CLOSED BY DEFAULT, NOT MOUNTED ANYWHERE.
// The reconciler never trusts a caller-supplied outcome; it calls an injected `evidenceVerifier`. This module builds that verifier from provider-specific adapters and
// refuses everything it cannot prove. A timeout, an absent record, a still-running operation or a provider failure is NEVER evidence that nothing was charged.
//
// Adapter contract: async ({ tenantId, jobId, generationId, marker }) -> raw evidence
//   { provider, provider_operation_id, outcome: 'generated' | 'not_generated' | 'unknown', observed_at (ISO), provenance: <short token> }
// The verifier binds that evidence to the ORIGINAL dispatch (tenant, job, generation, marker operation reference), checks freshness, and derives a stable evidence_ref.
// Any mismatch, unknown outcome, malformed field or adapter error -> throws (the reconciler reports RECONCILE_EVIDENCE_UNVERIFIED and the reservation stays held).
const { createHash } = require('node:crypto');
const { EVIDENCE_REF } = require('./dispatch');

// Honest capability matrix: what each provider can prove. Verifiers exist ONLY where a documented provider status capability justifies them.
const PROVIDER_CAPABILITIES = Object.freeze({
  'google-vertex-ai-veo': Object.freeze({ provider_name: 'google-vertex-ai', can_prove_generated: true, can_prove_not_generated: false, basis: 'long-running operation fetch by operation name (fetchPredictOperation); needs the operation id recorded in the accepted marker', unprovable: ['ambiguous submission with no operation id', 'operation still running', 'operation error (billing effect not asserted)'] }),
  'openai-image': Object.freeze({ provider_name: 'openai', can_prove_generated: false, can_prove_not_generated: false, basis: 'no status or lookup API is used by this codebase; none is assumed', unprovable: ['everything: manual escalation'] }),
  'google-vertex-text': Object.freeze({ provider_name: 'google-vertex-text', can_prove_generated: false, can_prove_not_generated: false, basis: 'synchronous generation without an operation handle; no lookup API is used or assumed', unprovable: ['everything: manual escalation'] }),
});
const MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
class EvidenceError extends Error { constructor(code) { super(code); this.name = 'EvidenceError'; this.code = code; } }
const OUTCOMES = new Set(['generated', 'not_generated']);

function derivedRef(provider, binding) {
  // Proof identity is the claim itself (what was proven about which operation), NOT when it was observed: a fresh observation of the same fact, after a restart or an advancing clock, derives the same write-once ref.
  const digest = createHash('sha256').update(JSON.stringify([binding.tenant_id, binding.job_id, binding.generation_id, binding.provider_operation_id, binding.outcome])).digest('hex').slice(0, 32);
  const ref = `${provider}:${digest}`; if (!EVIDENCE_REF.test(ref)) throw new EvidenceError('EVIDENCE_REF_INVALID'); return ref;
}

// resolveProviderKey: server-side lookup of which provider handled this job (never from a request). adapters: { [providerKey]: adapter }. audit: optional sink for every decision.
function createEvidenceVerifier({ adapters, resolveProviderKey, now = () => new Date(), audit = () => {} } = {}) {
  if (!adapters || typeof adapters !== 'object' || !Object.keys(adapters).length) throw new TypeError('EVIDENCE_ADAPTERS_REQUIRED');
  for (const [k, a] of Object.entries(adapters)) { if (!Object.hasOwn(PROVIDER_CAPABILITIES, k) || typeof a !== 'function') throw new TypeError(`EVIDENCE_ADAPTER_INVALID:${k}`); }
  if (typeof resolveProviderKey !== 'function') throw new TypeError('EVIDENCE_PROVIDER_RESOLVER_REQUIRED');
  const emit = (event) => { try { audit({ ...event, at: now().toISOString() }); } catch (_e) { /* audit failure never changes the decision */ } };
  return async function evidenceVerifier({ tenantId, jobId, generationId, marker }) {
    const reject = (code, extra = {}) => { emit({ decision: 'rejected', code, tenant_id: tenantId, job_id: jobId, ...extra }); throw new EvidenceError(code); };
    if (typeof tenantId !== 'string' || !tenantId || typeof jobId !== 'string' || !jobId || !marker || marker.tenant_id !== tenantId || marker.job_id !== jobId || marker.generation_id !== generationId) reject('EVIDENCE_MARKER_MISMATCH');
    let key; try { key = await resolveProviderKey({ tenantId, jobId, generationId }); } catch (_e) { reject('EVIDENCE_PROVIDER_UNRESOLVED'); }
    const adapter = typeof key === 'string' && Object.hasOwn(adapters, key) ? adapters[key] : null; if (!adapter) reject('EVIDENCE_NO_VERIFIER', { provider_key: String(key) });
    let raw; try { raw = await adapter({ tenantId, jobId, generationId, marker: { ...marker } }); } catch (_e) { reject('EVIDENCE_PROVIDER_UNAVAILABLE', { provider_key: key }); }
    if (!raw || typeof raw !== 'object') reject('EVIDENCE_MALFORMED');
    if (raw.provider !== PROVIDER_CAPABILITIES[key].provider_name) reject('EVIDENCE_PROVIDER_MISMATCH', { provider_key: key });
    if (!OUTCOMES.has(raw.outcome)) reject('EVIDENCE_UNRESOLVED', { provider_key: key }); // unknown or contradictory stays unresolved
    if (raw.outcome === 'not_generated' && !PROVIDER_CAPABILITIES[key].can_prove_not_generated) reject('EVIDENCE_CAPABILITY_EXCEEDED', { provider_key: key });
    if (raw.outcome === 'generated' && !PROVIDER_CAPABILITIES[key].can_prove_generated) reject('EVIDENCE_CAPABILITY_EXCEEDED', { provider_key: key });
    if (typeof raw.provider_operation_id !== 'string' || !raw.provider_operation_id || (marker.result_ref && raw.provider_operation_id !== marker.result_ref) || (!marker.result_ref && raw.outcome === 'generated')) reject('EVIDENCE_OPERATION_MISMATCH', { provider_key: key });
    if (typeof raw.provenance !== 'string' || !/^[a-z0-9_.:-]{3,64}$/.test(raw.provenance)) reject('EVIDENCE_PROVENANCE_MISSING', { provider_key: key });
    const observed = typeof raw.observed_at === 'string' ? Date.parse(raw.observed_at) : NaN; const t = now().getTime();
    if (!Number.isFinite(observed) || observed > t + MAX_FUTURE_SKEW_MS || t - observed > MAX_EVIDENCE_AGE_MS) reject('EVIDENCE_STALE_OR_INVALID_TIME', { provider_key: key });
    if (raw.tenant_id !== undefined && raw.tenant_id !== tenantId) reject('EVIDENCE_TENANT_MISMATCH', { provider_key: key });
    if (raw.job_id !== undefined && raw.job_id !== jobId) reject('EVIDENCE_JOB_MISMATCH', { provider_key: key });
    const binding = { tenant_id: tenantId, job_id: jobId, generation_id: generationId, provider_operation_id: raw.provider_operation_id, outcome: raw.outcome };
    const evidence_ref = derivedRef(key, binding);
    emit({ decision: 'verified', tenant_id: tenantId, job_id: jobId, provider_key: key, outcome: raw.outcome, evidence_ref, provenance: raw.provenance });
    return { verified: true, tenant_id: tenantId, job_id: jobId, outcome: raw.outcome, evidence_ref, output_persisted: raw.output_persisted === true };
  };
}

// Veo adapter: reads the provider's own operation status for THE operation recorded in the accepted marker. Only a completed operation is "generated".
// Running, failed, errored or unreachable -> unknown (the existing poll path, not this reconciler, settles ordinary completions and failures).
function createVeoEvidenceAdapter({ provider, loadRecord, verifyAsset = null, now = () => new Date() } = {}) {
  if (!provider || typeof provider.poll !== 'function') throw new TypeError('EVIDENCE_VEO_PROVIDER_REQUIRED');
  if (typeof loadRecord !== 'function') throw new TypeError('EVIDENCE_VEO_RECORD_LOADER_REQUIRED');
  const { normalizePoll } = require('../video-generation/provider');
  return async ({ tenantId, jobId, generationId, marker }) => {
    if (!marker.result_ref) return { provider: 'google-vertex-ai', provider_operation_id: 'none', outcome: 'unknown', observed_at: now().toISOString(), provenance: 'veo.no_operation_id' };
    const record = await loadRecord({ tenantId, generationId });
    if (!record || record.tenant_id !== tenantId || record.generation_job_id !== jobId || record.generation_id !== generationId) throw new EvidenceError('EVIDENCE_RECORD_MISMATCH');
    const polled = normalizePoll(await provider.poll({ provider_job_id: marker.result_ref, quality: record.quality, aspect_ratio: record.aspect_ratio, duration_seconds: record.duration_seconds, transaction_correlation_id: record.transaction_correlation_id }));
    if (polled.provider_job_id !== marker.result_ref) throw new EvidenceError('EVIDENCE_OPERATION_MISMATCH');
    return { provider: polled.provider, provider_operation_id: polled.provider_job_id, outcome: polled.status === 'completed' ? 'generated' : 'unknown', observed_at: now().toISOString(), provenance: 'veo.fetch_predict_operation',
      // The provider reporting a finished operation is NOT proof that BizGenie persisted the output. Only a completed durable record with an asset, bound to this operation, counts.
      // Authoritative: the same proof the customer settlement path uses (lineage to THIS operation, row, storage object, tenant/project access). No verifier configured => never persisted.
      output_persisted: await (async () => { if (record.status !== 'completed' || record.provider_job_id !== marker.result_ref || typeof verifyAsset !== 'function') return false; try { await verifyAsset(record, { tenantId, jobId, projectId: record.project_id, providerOperationId: marker.result_ref }); return true; } catch (_e) { return false; } })() };
  };
}

// Bounded scan for ONE tenant (never all tenants). jobLoader is server-side: ({tenantId, jobId}) -> frozen job or null. Each job is resolved independently; a failure never stops the batch.
// Restart-safe: all state lives in the durable ledger claims, so re-running the scan finishes interrupted claims and skips resolved ones.
async function reconcileTenantBatch({ reconciler, jobLoader, tenantId, limit = 25, acceptedJobIds = [], audit = () => {} } = {}) {
  if (!reconciler || typeof reconciler.listPending !== 'function' || typeof reconciler.resolve !== 'function') throw new TypeError('EVIDENCE_RECONCILER_REQUIRED');
  if (typeof jobLoader !== 'function') throw new TypeError('EVIDENCE_JOB_LOADER_REQUIRED');
  const pending = await reconciler.listPending({ tenantId, limit }); const results = [];
  // Accepted markers are never part of the pending scan; the operator names the jobs (bounded by `limit`, tenant-checked by the job loader).
  const targets = [...pending.slice(0, limit).map((m) => ({ job_id: m.job_id, state: m.state, accepted: false })), ...acceptedJobIds.slice(0, limit).map((id) => ({ job_id: id, state: 'accepted', accepted: true }))];
  for (const marker of targets) {
    let entry = { job_id: marker.job_id, state: marker.state };
    try {
      const job = await jobLoader({ tenantId, jobId: marker.job_id });
      if (!job || job.tenant_id !== tenantId || job.job_id !== marker.job_id) { entry = { ...entry, result: 'skipped', code: 'JOB_UNAVAILABLE' }; }
      else { const r = marker.accepted ? await reconciler.resolveAccepted({ job }) : await reconciler.resolve({ job }); entry = { ...entry, result: 'resolved', state: r.state }; }
    } catch (error) { entry = { ...entry, result: 'unresolved', code: (error && error.code) || 'ERROR' }; }
    try { audit({ tenant_id: tenantId, ...entry }); } catch (_e) { /* audit never changes the outcome */ }
    results.push(entry);
  }
  return { scanned: results.length, resolved: results.filter((r) => r.result === 'resolved').length, unresolved: results.filter((r) => r.result !== 'resolved').length, results };
}

// Closed-by-default composition. Returns null unless explicitly enabled. Enabled but incomplete -> throws at startup (never half-open). NOT called from createProductionApp.
function composeReconciliation({ env = process.env, ledger, orchestrator, evidenceVerifier, GenerationReconciler, settleFence = null } = {}) {
  if (env.BIZGENIE_RECONCILIATION_ENABLED !== 'true') return null;
  const minAgeMs = Number(env.BIZGENIE_RECONCILIATION_MIN_AGE_MS);
  if (!ledger || !orchestrator || typeof evidenceVerifier !== 'function' || typeof GenerationReconciler !== 'function') throw new Error('RECONCILIATION_COMPOSITION_INCOMPLETE');
  if (!Number.isSafeInteger(minAgeMs)) throw new Error('RECONCILIATION_MIN_AGE_INVALID');
  return new GenerationReconciler({ ledger, orchestrator, minAgeMs, evidenceVerifier, ...(settleFence ? { settleFence } : {}) });
}

module.exports = { PROVIDER_CAPABILITIES, EvidenceError, createEvidenceVerifier, createVeoEvidenceAdapter, reconcileTenantBatch, composeReconciliation, MAX_EVIDENCE_AGE_MS };

// Operator-facing classification of a held reservation: the explicit stop condition and the next manual action. Read-only; never changes state, never infers "not charged".
function describeHeldReservation({ marker, record = null } = {}) {
  if (!marker) return { stop: 'NO_MARKER', action: 'Nothing was dispatched through the ledger; a worker may resume. No manual action.' };
  const s = marker.state;
  if (s === 'accepted' && !marker.result_ref) return { stop: 'ACCEPTED_MISSING_REFERENCE', action: 'Provider accepted but no valid operation reference was stored (unsupported length or malformed). Not auto-recoverable: escalate with provider console evidence; credits stay held.' };
  if (s === 'accepted' && record && !record.provider_job_id) return { stop: 'ACCEPTED_RECORD_UNREPAIRED', action: 'Replay the request to run recoverAccepted, or escalate if the provider status check keeps failing.' };
  if (s === 'accepted' && record && record.status === 'completed') return { stop: 'ACCEPTED_COMPLETED_UNSETTLED', action: 'Output exists; settle through the normal poll/get path (idempotent debit).' };
  if (s === 'accepted') return { stop: 'ACCEPTED_AWAITING_OUTPUT', action: 'Wait for the poll to complete; if no output arrives, escalate. Never release by elapsed time.' };
  if (s === 'ambiguous' || s === 'dispatching') return { stop: 'AMBIGUOUS_NEEDS_EVIDENCE', action: 'Provider-verified evidence required (Veo with an operation reference) or manual escalation. Partial text outcomes (strategy returned, draft refused) are in this state.' };
  if (s === 'resolving_generated' || s === 'resolving_not_generated') return { stop: 'CLAIM_IN_PROGRESS', action: 'Re-run the scan; the same proof finishes the claim. Never reverse a claim.' };
  if (s === 'rejected' || s === 'resolved_generated' || s === 'resolved_not_generated') return { stop: 'NONE', action: 'Closed.' };
  return { stop: 'UNKNOWN_STATE', action: 'Escalate; do not act.' };
}
module.exports.describeHeldReservation = describeHeldReservation;
