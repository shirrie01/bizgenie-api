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
  return async function verifyCompletedAsset(record, { tenantId, jobId, projectId, providerOperationId } = {}) {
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
    if (storage.bucket !== undefined && storage.bucket !== row.storage_bucket) fail("ASSET_BUCKET_MISMATCH");
    let stat;
    try { stat = await storage.statPreview({ key: row.storage_key, signal: AbortSignal.timeout(timeoutMs) }); } catch (_e) { fail("OBJECT_UNREADABLE"); }
    if (!stat || !Number.isFinite(stat.size) || stat.size <= 0) fail("OBJECT_EMPTY_OR_MISSING");
    if (row.byte_size && Number(row.byte_size) !== stat.size) fail("OBJECT_SIZE_MISMATCH");
    if (stat.mimeType && stat.mimeType !== row.mime_type) fail("OBJECT_MIME_MISMATCH");
    return Object.freeze({ asset_id: row.asset_id, size: stat.size, storage_generation: stat.generation });
  };
}

module.exports = { createVideoAssetProof, VideoAssetUnavailableError };
