// Test fixture: a REAL createVideoAssetProof over the in-memory media-asset repository and a fake object store whose objects can be removed/altered.
const { randomUUID } = require('node:crypto');
const { objectKey } = require('../../src/media/storage');
const { InMemoryMediaAssetRepository } = require('../../src/media/repository');
const { createVideoAssetProof } = require('../../src/video-generation/assetProof');
function proofFixture({ bucket = 'bz-media-test' } = {}) {
  const mediaAssets = new InMemoryMediaAssetRepository(); const objects = new Map();
  const storage = { bucket, stats: 0, async statPreview({ key }) { this.stats++; const o = objects.get(key); if (!o) throw new Error('storage 404'); if (o.denied) throw new Error('storage 403'); return { size: o.size, mimeType: o.mimeType, generation: String(o.generation || 1) }; },
    async openPreview({ key, generation }) { this.reads = (this.reads || 0) + 1; const o = objects.get(key); if (!o || o.denied || o.bytesDenied) return new Response('denied', { status: 403 }); if (String(o.generation || 1) !== String(generation)) return new Response('gone', { status: 412 }); return new Response(new Uint8Array([1, 2, 3]), { status: 206 }); } };
  const verify = createVideoAssetProof({ mediaAssets, storage });
  // Persist a consistent asset (row + object) for `record` and return the pointer the durable record would carry. `over` lets a test tamper with one fact.
  function seedNow(record, over = {}) {
    const assetId = over.assetId || randomUUID(); const key = objectKey({ tenantId: record.tenant_id, projectId: record.project_id, mediaKind: 'video', assetId, extension: 'mp4' });
    mediaAssets.create({ asset_id: assetId, tenant_id: record.tenant_id, project_id: record.project_id, generation_job_id: record.generation_job_id, generation_id: record.generation_id, source_kind: 'generated', media_kind: 'video', storage_bucket: bucket, storage_key: key, mime_type: 'video/mp4', duration_seconds: 8, byte_size: 4096, allowed_uses: ['campaign.preview', 'campaign.publish'], status: 'active', created_at: '2026-12-04T00:00:00.000Z', ...(over.row || {}) });
    if (!over.noObject) objects.set(key, { size: 4096, mimeType: 'video/mp4', ...(over.object || {}) });
    return { asset_id: assetId, location: `gs://${bucket}/${key}`, mime_type: 'video/mp4', duration_seconds: 8, container: 'mp4', byte_size: 4096, storage_generation: String((over.object && over.object.generation) || 1), ...(record.provider_job_id || over.operation ? { provider_operation: over.operation || record.provider_job_id } : {}), ...(over.pointer || {}) };
  }
  // A faithful stand-in for DurableMediaAssetStore.save: writes the media row + storage object from the TRUSTED lineage and returns the pointer.
  const store = { saves: 0, async save({ lineage, source }) { store.saves++; return seedNow({ tenant_id: lineage.tenant_id, project_id: lineage.project_id, generation_job_id: lineage.generation_job_id, generation_id: lineage.generation_id, provider_job_id: lineage.provider_job_id }, { pointer: { mime_type: source.mime_type, duration_seconds: source.duration_seconds } }); } };
  const seed = async (record, over) => seedNow(record, over);
  return { verify, mediaAssets, storage, objects, seed, seedNow, store };
}
module.exports = { proofFixture };
