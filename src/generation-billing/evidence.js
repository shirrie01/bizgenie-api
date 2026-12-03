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
  const digest = createHash('sha256').update(JSON.stringify([binding.tenant_id, binding.job_id, binding.generation_id, binding.provider_operation_id, binding.outcome, binding.observed_at])).digest('hex').slice(0, 32);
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
    const binding = { tenant_id: tenantId, job_id: jobId, generation_id: generationId, provider_operation_id: raw.provider_operation_id, outcome: raw.outcome, observed_at: new Date(observed).toISOString() };
    const evidence_ref = derivedRef(key, binding);
    emit({ decision: 'verified', tenant_id: tenantId, job_id: jobId, provider_key: key, outcome: raw.outcome, evidence_ref, provenance: raw.provenance });
    return { verified: true, tenant_id: tenantId, job_id: jobId, outcome: raw.outcome, evidence_ref };
  };
}

// Veo adapter: reads the provider's own operation status for THE operation recorded in the accepted marker. Only a completed operation is "generated".
// Running, failed, errored or unreachable -> unknown (the existing poll path, not this reconciler, settles ordinary completions and failures).
function createVeoEvidenceAdapter({ provider, loadRecord, now = () => new Date() } = {}) {
  if (!provider || typeof provider.poll !== 'function') throw new TypeError('EVIDENCE_VEO_PROVIDER_REQUIRED');
  if (typeof loadRecord !== 'function') throw new TypeError('EVIDENCE_VEO_RECORD_LOADER_REQUIRED');
  const { normalizePoll } = require('../video-generation/provider');
  return async ({ tenantId, jobId, generationId, marker }) => {
    if (!marker.result_ref) return { provider: 'google-vertex-ai', provider_operation_id: 'none', outcome: 'unknown', observed_at: now().toISOString(), provenance: 'veo.no_operation_id' };
    const record = await loadRecord({ tenantId, generationId });
    if (!record || record.tenant_id !== tenantId || record.generation_job_id !== jobId || record.generation_id !== generationId) throw new EvidenceError('EVIDENCE_RECORD_MISMATCH');
    const polled = normalizePoll(await provider.poll({ provider_job_id: marker.result_ref, quality: record.quality, aspect_ratio: record.aspect_ratio, duration_seconds: record.duration_seconds, transaction_correlation_id: record.transaction_correlation_id }));
    if (polled.provider_job_id !== marker.result_ref) throw new EvidenceError('EVIDENCE_OPERATION_MISMATCH');
    return { provider: polled.provider, provider_operation_id: polled.provider_job_id, outcome: polled.status === 'completed' ? 'generated' : 'unknown', observed_at: now().toISOString(), provenance: 'veo.fetch_predict_operation' };
  };
}

// Bounded scan for ONE tenant (never all tenants). jobLoader is server-side: ({tenantId, jobId}) -> frozen job or null. Each job is resolved independently; a failure never stops the batch.
// Restart-safe: all state lives in the durable ledger claims, so re-running the scan finishes interrupted claims and skips resolved ones.
async function reconcileTenantBatch({ reconciler, jobLoader, tenantId, limit = 25, audit = () => {} } = {}) {
  if (!reconciler || typeof reconciler.listPending !== 'function' || typeof reconciler.resolve !== 'function') throw new TypeError('EVIDENCE_RECONCILER_REQUIRED');
  if (typeof jobLoader !== 'function') throw new TypeError('EVIDENCE_JOB_LOADER_REQUIRED');
  const pending = await reconciler.listPending({ tenantId, limit }); const results = [];
  for (const marker of pending.slice(0, limit)) {
    let entry = { job_id: marker.job_id, state: marker.state };
    try {
      const job = await jobLoader({ tenantId, jobId: marker.job_id });
      if (!job || job.tenant_id !== tenantId || job.job_id !== marker.job_id) { entry = { ...entry, result: 'skipped', code: 'JOB_UNAVAILABLE' }; }
      else { const r = await reconciler.resolve({ job }); entry = { ...entry, result: 'resolved', state: r.state }; }
    } catch (error) { entry = { ...entry, result: 'unresolved', code: (error && error.code) || 'ERROR' }; }
    try { audit({ tenant_id: tenantId, ...entry }); } catch (_e) { /* audit never changes the outcome */ }
    results.push(entry);
  }
  return { scanned: results.length, resolved: results.filter((r) => r.result === 'resolved').length, unresolved: results.filter((r) => r.result !== 'resolved').length, results };
}

// Closed-by-default composition. Returns null unless explicitly enabled. Enabled but incomplete -> throws at startup (never half-open). NOT called from createProductionApp.
function composeReconciliation({ env = process.env, ledger, orchestrator, evidenceVerifier, GenerationReconciler } = {}) {
  if (env.BIZGENIE_RECONCILIATION_ENABLED !== 'true') return null;
  const minAgeMs = Number(env.BIZGENIE_RECONCILIATION_MIN_AGE_MS);
  if (!ledger || !orchestrator || typeof evidenceVerifier !== 'function' || typeof GenerationReconciler !== 'function') throw new Error('RECONCILIATION_COMPOSITION_INCOMPLETE');
  if (!Number.isSafeInteger(minAgeMs)) throw new Error('RECONCILIATION_MIN_AGE_INVALID');
  return new GenerationReconciler({ ledger, orchestrator, minAgeMs, evidenceVerifier });
}

module.exports = { PROVIDER_CAPABILITIES, EvidenceError, createEvidenceVerifier, createVeoEvidenceAdapter, reconcileTenantBatch, composeReconciliation, MAX_EVIDENCE_AGE_MS };
