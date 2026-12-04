'use strict';
// BG-ACC-04 C3: production composition of the durable dispatch ledger and the (closed) reconciler. CLOSED BY DEFAULT.
// BIZGENIE_DISPATCH_LEDGER_ENABLED=true builds ONE PostgresDispatchLedger that the billing orchestrator AND every image/text/video guard must share.
// Any other non-empty, non-"false" value is a misconfiguration and fails startup. Enabling it against a database without the (unapproved, draft) marker table fails startup.
// Reconciliation additionally needs BIZGENIE_RECONCILIATION_ENABLED=true plus a ledger, an orchestrator and a trusted evidence verifier; it is server-internal (no route).
const { PostgresDispatchLedger } = require('./dispatch');
const { GenerationReconciler } = require('./reconciler');
const { createEvidenceVerifier, createVeoEvidenceAdapter, composeReconciliation } = require('./evidence');

const flag = (env, name) => { const v = env[name]; if (v === undefined || v === '' || v === 'false') return false; if (v === 'true') return true; throw new Error(`${name}_INVALID`); };

async function composeDispatchLedger({ env = process.env, pool } = {}) {
  if (!flag(env, 'BIZGENIE_DISPATCH_LEDGER_ENABLED')) { if (flag(env, 'BIZGENIE_RECONCILIATION_ENABLED')) throw new Error('RECONCILIATION_REQUIRES_DISPATCH_LEDGER'); return null; }
  if (!pool || typeof pool.query !== 'function') throw new Error('DISPATCH_LEDGER_POOL_REQUIRED');
  let present; try { present = (await pool.query("select to_regclass('public.generation_dispatch_markers') as r")).rows[0].r; } catch (_e) { throw new Error('DISPATCH_LEDGER_SCHEMA_UNVERIFIED'); }
  if (!present) throw new Error('DISPATCH_LEDGER_SCHEMA_MISSING');
  return new PostgresDispatchLedger({ pool, bindingId: 'bizgenie-postgres-dispatch-ledger' });
}

// The provider that served a job is derived server-side from the stored job's execution class, never from a request.
const PROVIDER_BY_CLASS = Object.freeze({ video: 'google-vertex-ai-veo', image: 'openai-image', text: 'google-vertex-text' });
function createProductionReconciliation({ env = process.env, ledger, orchestrator, jobRepository, videoProvider, videoRepository, verifyVideoAsset = null, audit = () => {}, now } = {}) {
  if (!flag(env, 'BIZGENIE_RECONCILIATION_ENABLED')) return null;
  if (!ledger) throw new Error('RECONCILIATION_REQUIRES_DISPATCH_LEDGER');
  if (!jobRepository || typeof jobRepository.getById !== 'function' || !videoProvider || !videoRepository || typeof videoRepository.getByGenerationId !== 'function') throw new Error('RECONCILIATION_COMPOSITION_INCOMPLETE');
  const resolveProviderKey = async ({ tenantId, jobId }) => { const job = await jobRepository.getById(jobId); if (!job || job.tenant_id !== tenantId) throw new Error('JOB_UNAVAILABLE'); const k = PROVIDER_BY_CLASS[String(job.execution_class).split('.')[0]]; if (!k) throw new Error('PROVIDER_UNRESOLVED'); return k; };
  const adapters = { 'google-vertex-ai-veo': createVeoEvidenceAdapter({ provider: videoProvider, loadRecord: ({ generationId }) => videoRepository.getByGenerationId(generationId), verifyAsset: verifyVideoAsset, ...(now ? { now } : {}) }) };
  const evidenceVerifier = createEvidenceVerifier({ adapters, resolveProviderKey, audit, ...(now ? { now } : {}) });
  const settleFence = verifyVideoAsset && typeof verifyVideoAsset.fenced === 'function' ? async ({ job, generationId }, settle) => { const record = await videoRepository.getByGenerationId(generationId); if (!record || record.tenant_id !== job.tenant_id || record.generation_job_id !== job.job_id) { const { VideoAssetUnavailableError } = require('../video-generation/assetProof'); throw new VideoAssetUnavailableError('RECORD_BINDING_MISMATCH'); } return verifyVideoAsset.fenced(record, { tenantId: job.tenant_id, jobId: job.job_id, projectId: job.project_id }, settle); } : null;
  const reconciler = composeReconciliation({ env, ledger, orchestrator, evidenceVerifier, GenerationReconciler, settleFence });
  const jobLoader = async ({ tenantId, jobId }) => { const job = await jobRepository.getById(jobId); return job && job.tenant_id === tenantId ? job : null; };
  return Object.freeze({ reconciler, jobLoader });
}

module.exports = { composeDispatchLedger, createProductionReconciliation, PROVIDER_BY_CLASS };
