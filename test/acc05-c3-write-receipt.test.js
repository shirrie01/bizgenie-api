'use strict';
// C3: the durable video write returns a trusted receipt (storage generation + provider operation); a same-key replacement between write and measurement is refused.
const test = require('node:test'); const assert = require('node:assert/strict');
const { DurableMediaAssetStore } = require('../src/media/storage'); const { InMemoryMediaAssetRepository } = require('../src/media/repository');
const lineage = { tenant_id: 'tenant_a', project_id: 'project_a', generation_job_id: 'job_r', generation_id: 'job_r', provider_job_id: 'op-r' };
function make({ replaceAfterCopy = false } = {}) {
  let gen = 0; const objects = new Map(); const deleted = [];
  const storage = { bucket: 'bz-receipt-test', async copyObject({ destinationKey }) { objects.set(destinationKey, ++gen); return { byteSize: 100, generation: String(gen) }; }, async download() { if (replaceAfterCopy) for (const k of objects.keys()) objects.set(k, ++gen); return Buffer.alloc(10); },
    async statPreview({ key }) { return { size: 100, mimeType: 'video/mp4', generation: String(objects.get(key)) }; }, async delete({ key }) { deleted.push(key); objects.delete(key); } };
  const inspector = async () => ({ status: 'measured', container: 'mp4', byte_size: 100, video: { width: 1280, height: 720, duration_seconds: 8, codec: 'h264' }, audio: [] });
  const store = new DurableMediaAssetStore({ mediaKind: 'video', repository: new InMemoryMediaAssetRepository(), storage, videoSourcePrefix: 'gs://p/', videoInspector: inspector, requireVideoValidation: true });
  return { store, deleted };
}
test('the persisted pointer carries the write-receipt generation and the provider operation', async () => {
  const { store } = make(); const p = await store.save({ lineage, source: { location: 'gs://p/x.mp4', mime_type: 'video/mp4', duration_seconds: 8 }, expected: { aspect_ratio: '16:9', duration_seconds: 8 } }).catch((e) => e);
  if (p instanceof Error) return assert.fail(`save failed: ${p.message} ${p.reasons || ''}`);
  assert.equal(p.storage_generation, '1'); assert.equal(p.provider_operation, 'op-r');
});
test('a same-key replacement between the write and the measurement is refused and the object is discarded', async () => {
  const { store, deleted } = make({ replaceAfterCopy: true });
  const err = await store.save({ lineage, source: { location: 'gs://p/x.mp4', mime_type: 'video/mp4', duration_seconds: 8 }, expected: { aspect_ratio: '16:9', duration_seconds: 8 } }).then(() => null, (e) => e);
  assert.ok(err); assert.equal(err.name, 'MediaPersistenceError'); assert.equal(deleted.length >= 1, true);
});
