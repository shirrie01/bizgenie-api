// Authoritative proof that a completed video record's asset is real, belongs to THIS generation (and so to the original provider operation recorded on it),
// exists in storage and is readable by the customer's tenant/project. A truthy `record.asset` pointer proves none of that. Used before ANY customer debit.
// Fails closed: every doubt is VIDEO_ASSET_UNAVAILABLE (reservation stays held; nothing is released, debited or retried).
const { VideoGenerationError } = require("./errors");

class VideoAssetUnavailableError extends VideoGenerationError {
  constructor(reason) { super(503, "VIDEO_ASSET_UNAVAILABLE", "The generated video is not yet available to the customer"); this.reason = reason; }
}

function createVideoAssetProof({ mediaAssets, storage, timeoutMs = 10_000 } = {}) {
  if (!mediaAssets || typeof mediaAssets.findOwned !== "function") throw new TypeError("VIDEO_ASSET_PROOF_MEDIA_REPOSITORY_REQUIRED");
  if (!storage || typeof storage.statPreview !== "function") throw new TypeError("VIDEO_ASSET_PROOF_STORAGE_REQUIRED");
  const fail = (reason) => { throw new VideoAssetUnavailableError(reason); };
  // expected: the trusted binding (tenant/job from the frozen job; project from the job or record; operation from the marker when reconciling).
  async function verify(record, { tenantId, jobId, projectId, providerOperationId } = {}) {
    if (!record || typeof record !== "object" || !tenantId || !jobId) fail("BINDING_MISSING");
    if (record.status !== "completed") fail("RECORD_NOT_COMPLETED");
    if (record.tenant_id !== tenantId || record.generation_job_id !== jobId) fail("RECORD_BINDING_MISMATCH");
    if (projectId && record.project_id !== projectId) fail("RECORD_PROJECT_MISMATCH");
    if (!record.provider_job_id || (providerOperationId && record.provider_job_id !== providerOperationId)) fail("OPERATION_MISMATCH");
    const pointer = record.asset;
    if (!pointer || typeof pointer.asset_id !== "string" || !pointer.asset_id || typeof pointer.location !== "string") fail("ASSET_POINTER_MISSING");
    let row;
    try { row = await mediaAssets.findOwned({ assetId: pointer.asset_id, tenantId, projectId: record.project_id }); } catch (_e) { fail("ASSET_LOOKUP_FAILED"); }
    if (!row || row.status !== "active") fail("ASSET_ROW_MISSING_OR_INACTIVE");
    if (row.source_kind !== "generated" || row.media_kind !== "video") fail("ASSET_KIND_MISMATCH");
    if (row.tenant_id !== undefined && row.tenant_id !== tenantId) fail("ASSET_TENANT_MISMATCH");
    if (row.generation_job_id !== jobId || row.generation_id !== record.generation_id) fail("ASSET_LINEAGE_MISMATCH");
    if (pointer.location !== `gs://${row.storage_bucket}/${row.storage_key}`) fail("ASSET_LOCATION_MISMATCH");
    if (pointer.mime_type !== row.mime_type) fail("ASSET_MIME_MISMATCH");
    // Trusted write receipt, persisted with the record when the object was written: the storage generation that write created and the provider operation it belongs to.
    if (typeof pointer.storage_generation !== "string" || !/^[0-9]{1,32}$/.test(pointer.storage_generation)) fail("WRITE_RECEIPT_GENERATION_MISSING");
    if (typeof pointer.provider_operation !== "string" || pointer.provider_operation !== record.provider_job_id || (providerOperationId && pointer.provider_operation !== providerOperationId)) fail("WRITE_RECEIPT_OPERATION_MISMATCH");
    if (storage.bucket !== undefined && storage.bucket !== row.storage_bucket) fail("ASSET_BUCKET_MISMATCH");
    let stat;
    try { stat = await storage.statPreview({ key: row.storage_key, signal: AbortSignal.timeout(timeoutMs) }); } catch (_e) { fail("OBJECT_UNREADABLE"); }
    if (!stat || !Number.isFinite(stat.size) || stat.size <= 0) fail("OBJECT_EMPTY_OR_MISSING");
    if (row.byte_size && Number(row.byte_size) !== stat.size) fail("OBJECT_SIZE_MISMATCH");
    if (stat.mimeType && stat.mimeType !== row.mime_type) fail("OBJECT_MIME_MISMATCH");
    if (stat.generation === undefined || stat.generation === null || String(stat.generation) === "") fail("OBJECT_GENERATION_MISSING");
    // The object now in the bucket must be the exact generation written for this operation, even when size and MIME are identical (same-key replacement).
    if (String(stat.generation) !== pointer.storage_generation) fail("OBJECT_GENERATION_MISMATCH");
    // Metadata alone is not access: read the first bytes of THIS exact object generation (ifGenerationMatch). A denied or substituted object fails here.
    if (typeof storage.openPreview !== "function") fail("BYTE_ACCESS_UNAVAILABLE");
    let body;
    try {
      body = await storage.openPreview({ key: row.storage_key, generation: String(stat.generation), range: { partial: true, start: 0, end: 0 }, signal: AbortSignal.timeout(timeoutMs) });
      if (!body || (body.status !== 200 && body.status !== 206)) fail("OBJECT_BYTES_UNREADABLE");
      const reader = body.body && body.body.getReader ? body.body.getReader() : null; if (!reader) fail("OBJECT_BYTES_UNREADABLE");
      let first; try { first = await reader.read(); } finally { try { await reader.cancel(); } catch (_e) { /* best effort */ } }
      if (!first || first.done || !first.value || first.value.length < 1) fail("OBJECT_BYTES_UNREADABLE");
    } catch (error) { if (error instanceof VideoAssetUnavailableError) throw error; fail("OBJECT_BYTES_UNREADABLE"); }
    return Object.freeze({ asset_id: row.asset_id, project_id: record.project_id, size: stat.size, storage_generation: String(stat.generation) });
  }
  // Settlement fence: prove, then hold a shared lock on the active media_assets row (any BizGenie delete/revoke/replace of the row blocks until we finish),
  // re-prove the SAME object generation inside the lock, and only then run the debit. Objects are immutable per asset id, so BizGenie-side substitution/deletion is fenced.
  // It cannot stop an out-of-band bucket deletion; that needs a bucket retention policy (operator gate).
  verify.fenced = async (record, binding, settle) => {
    if (typeof settle !== "function") throw new TypeError("VIDEO_ASSET_FENCE_SETTLE_REQUIRED");
    const first = await verify(record, binding);
    if (typeof mediaAssets.withSharedAssetLock !== "function") fail("FENCE_UNAVAILABLE");
    return mediaAssets.withSharedAssetLock({ assetId: first.asset_id, tenantId: binding.tenantId, projectId: record.project_id }, async () => {
      let second; try { second = await verify(record, binding); } catch (error) { throw error; }
      if (second.asset_id !== first.asset_id || second.storage_generation !== first.storage_generation) fail("OBJECT_GENERATION_CHANGED");
      return settle();
    }).catch((error) => { if (error instanceof VideoAssetUnavailableError) throw error; if (error && error.code === "MEDIA_ASSET_UNAVAILABLE") fail("ASSET_ROW_MISSING_OR_INACTIVE"); throw error; });
  };
  // Quoted-worker settlement: the caller already holds a transaction (`client`) in which the debit will be appended. Prove, take a shared lock on the active media row in THAT
  // transaction (blocks any BizGenie delete/revoke/replace until the debit commits or rolls back), re-prove the same write-receipt generation, then return; the caller debits.
  verify.lockedInTransaction = async (client, record, binding) => {
    const first = await verify(record, binding);
    let locked; try { locked = await client.query("SELECT 1 FROM public.media_assets WHERE asset_id = $1 AND tenant_id = $2 AND project_id = $3 AND status = 'active' FOR SHARE", [first.asset_id, binding.tenantId, record.project_id]); } catch (_e) { fail("FENCE_UNAVAILABLE"); }
    if (!locked.rows[0]) fail("ASSET_ROW_MISSING_OR_INACTIVE");
    const second = await verify(record, binding);
    if (second.asset_id !== first.asset_id || second.storage_generation !== first.storage_generation) fail("OBJECT_GENERATION_CHANGED");
    return second;
  };
  return verify;
}

module.exports = { createVideoAssetProof, VideoAssetUnavailableError };
