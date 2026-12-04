const { createHash, randomUUID } = require("node:crypto");
const { MediaAssetUnavailableError, MediaConfigurationError, MediaPersistenceError, MediaValidationError } = require("./errors");
const { GENERATED_VIDEO, validateGeneratedVideo } = require("./platformMediaProfiles");
const { inspectImage, validateGeneratedImage } = require("./imageInspection");

const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
const MIME_EXTENSIONS = Object.freeze({
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
});

function sha(value) {
  return createHash("sha256").update(value).digest("hex");
}

function objectKey({ tenantId, projectId, mediaKind, assetId, extension }) {
  return `assets/${sha(tenantId)}/${sha(projectId)}/${mediaKind}/${assetId}.${extension}`;
}

function parseGcsLocation(value) {
  const match = typeof value === "string" && value.match(/^gs:\/\/([^/]+)\/(.+)$/i);
  if (!match || !match[2] || match[2].includes("..")) throw new MediaPersistenceError();
  return { bucket: match[1], key: match[2] };
}

class GoogleCloudMediaStorage {
  constructor({ bucket, accessTokenProvider, fetchImpl = globalThis.fetch }) {
    if (typeof bucket !== "string" || !/^[a-z0-9][a-z0-9._-]+[a-z0-9]$/.test(bucket)) {
      throw new MediaConfigurationError("MEDIA_STORAGE_BUCKET is invalid");
    }
    if (typeof accessTokenProvider !== "function" || typeof fetchImpl !== "function") {
      throw new MediaConfigurationError();
    }
    this.bucket = bucket;
    this.accessTokenProvider = accessTokenProvider;
    this.fetchImpl = fetchImpl;
  }

  async request(url, init = {}) {
    let token;
    try {
      token = await this.accessTokenProvider();
    } catch {
      throw new MediaPersistenceError();
    }
    if (typeof token !== "string" || !token.trim()) throw new MediaPersistenceError();
    let response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        headers: { authorization: `Bearer ${token}`, ...(init.headers || {}) },
      });
    } catch {
      throw new MediaPersistenceError();
    }
    if (!response?.ok) throw new MediaPersistenceError();
    return response;
  }

  async initialize() {
    try {
      const response = await this.request(
        `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}`
      );
      const metadata = await response.json();
      if (
        metadata?.name !== this.bucket ||
        metadata?.iamConfiguration?.uniformBucketLevelAccess?.enabled !== true ||
        metadata?.iamConfiguration?.publicAccessPrevention !== "enforced"
      ) {
        throw new MediaConfigurationError();
      }
    } catch (error) {
      if (error instanceof MediaConfigurationError) throw error;
      throw new MediaConfigurationError();
    }
  }

  async previewRequest(url, { signal, headers = {} }) {
    let response;
    try {
      const token = await this.accessTokenProvider();
      signal.throwIfAborted();
      if (typeof token !== "string" || !token.trim()) throw new MediaPersistenceError();
      response = await this.fetchImpl(url, { method: "GET", redirect: "error", signal,
        headers: { authorization: `Bearer ${token}`, "Accept-Encoding": "identity", ...headers } });
      signal.throwIfAborted();
      if (![200, 206].includes(response.status)) throw new MediaPersistenceError();
      return response;
    } catch {
      // A failed/late response cannot retain a request while cancellation stalls.
      try { Promise.resolve(response?.body?.cancel()).catch(() => {}); } catch {}
      throw new MediaPersistenceError();
    }
  }

  async statPreview({ key, signal }) {
    const url = new URL(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(key)}`);
    url.searchParams.set("fields", "size,contentType,generation");
    const response = await this.previewRequest(url.toString(), { signal });
    if (response.status !== 200) { await response.body?.cancel(); throw new MediaPersistenceError(); }
    const reader = response.body.getReader();
    const chunks = []; let bytes = 0;
    try {
      while (true) {
        const part = await reader.read(); if (part.done) break;
        bytes += part.value.length; if (bytes > 16 * 1024) throw new MediaPersistenceError();
        chunks.push(Buffer.from(part.value));
      }
      const metadata = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      return { size: Number(metadata.size), mimeType: metadata.contentType, generation: metadata.generation };
    } catch { await reader.cancel(); throw new MediaPersistenceError(); }
    finally { reader.releaseLock(); }
  }

  async openPreview({ key, generation, range, signal }) {
    const url = new URL(`https://storage.googleapis.com/download/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(key)}`);
    url.searchParams.set("alt", "media"); url.searchParams.set("generation", generation);
    url.searchParams.set("ifGenerationMatch", generation);
    return this.previewRequest(url.toString(), { signal,
      headers: range.partial ? { Range: `bytes=${range.start}-${range.end}` } : {} });
  }

  async putImmutableObject({key,data,mimeType}) {
    const url=new URL(`https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o`);
    url.searchParams.set('uploadType','media');url.searchParams.set('name',key);url.searchParams.set('ifGenerationMatch','0');
    const response=await this.request(url.toString(),{method:'POST',redirect:'error',headers:{'content-type':mimeType},body:data});
    try { Promise.resolve(response.body?.cancel()).catch(()=>{}); } catch {}
  }

  async putObject({ key, data, mimeType }) {
    const url = new URL(
      `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o`
    );
    url.searchParams.set("uploadType", "media");
    url.searchParams.set("name", key);
    url.searchParams.set("ifGenerationMatch", "0");
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const response = await this.request(url, {
      method: "POST",
      headers: { "content-type": mimeType, "content-length": String(body.length) },
      body,
    });
    const result = await response.json();
    if (result?.bucket !== this.bucket || result?.name !== key) throw new MediaPersistenceError();
    return { byteSize: Number(result.size || body.length), ...(/^[0-9]{1,32}$/.test(String(result.generation ?? "")) ? { generation: String(result.generation) } : {}) };
  }

  async copyObject({ source, destinationKey, allowedSourcePrefix }) {
    if (typeof allowedSourcePrefix !== "string" || !source.startsWith(allowedSourcePrefix)) {
      throw new MediaPersistenceError();
    }
    const parsed = parseGcsLocation(source);
    const url = new URL(
      `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(parsed.bucket)}/o/${encodeURIComponent(parsed.key)}/rewriteTo/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(destinationKey)}`
    );
    url.searchParams.set("ifGenerationMatch", "0");
    let token;
    do {
      if (token) url.searchParams.set("rewriteToken", token);
      const response = await this.request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await response.json();
      if (result?.done === true) {
        if (result.resource?.bucket !== this.bucket || result.resource?.name !== destinationKey) {
          throw new MediaPersistenceError();
        }
        return { byteSize: Number(result.resource.size) || undefined, ...(/^[0-9]{1,32}$/.test(String(result.resource.generation ?? "")) ? { generation: String(result.resource.generation) } : {}) };
      }
      token = result?.rewriteToken;
      if (typeof token !== "string" || !token.trim()) throw new MediaPersistenceError();
    } while (token);
    throw new MediaPersistenceError();
  }

  async download({ key, maximumBytes }) {
    const url = `https://storage.googleapis.com/download/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(key)}?alt=media`;
    const response = await this.request(url);
    const declared = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > maximumBytes) throw new MediaAssetUnavailableError();
    const data = Buffer.from(await response.arrayBuffer());
    if (!data.length || data.length > maximumBytes) throw new MediaAssetUnavailableError();
    return data;
  }

  async delete({ key }) {
    try {
      await this.request(
        `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(key)}`,
        { method: "DELETE" }
      );
    } catch {
      // Orphan cleanup is best effort; the authoritative write still fails.
    }
  }
}

function requireTrustedLineage(lineage) {
  for (const field of ["tenant_id", "project_id", "generation_job_id", "generation_id"]) {
    if (typeof lineage?.[field] !== "string" || !lineage[field]) throw new MediaPersistenceError();
  }
  return lineage;
}

const composedAuthority=new WeakSet();
class DurableMediaAssetStore {
  // videoInspector: trusted byte inspection (createVideoInspector / createHardenedVideoInspector). With requireVideoValidation (the production composition always sets it)
  // a provider video is downloaded back from OUR bucket after the copy and measured; no asset row exists unless it passes, so nothing unvalidated can be approved or published.
  constructor({ mediaKind, repository, storage, videoSourcePrefix, videoInspector = null, requireVideoValidation = false, requireImageValidation = false, now = () => new Date() }) {
    if (requireVideoValidation && mediaKind === "video" && typeof videoInspector !== "function") throw new MediaPersistenceError();
    this.videoInspector = videoInspector;
    this.requireVideoValidation = requireVideoValidation;
    this.requireImageValidation = requireImageValidation; // generated images are measured from their bytes before they are stored (BG-LAUNCH-003)
    this.mediaKind = mediaKind;
    this.repository = repository;
    this.storage = storage;
    this.videoSourcePrefix = videoSourcePrefix;
    this.now = now;
  }

  async saveComposed({data,lineage},{inspect}) {
    if(this.mediaKind!=='video'||!Buffer.isBuffer(data)||data.length>32*1024*1024||typeof inspect!=='function')throw new MediaPersistenceError();
    const measured=await inspect(data);
    if(measured.status!=='measured'||measured.sha256!==sha(data)||measured.video?.codec!=='h264'||measured.audio?.length||measured.video.duration_seconds>60)throw new MediaPersistenceError();
    const input={data,lineage,source:{mime_type:'video/mp4',width:measured.video.width,height:measured.video.height,duration_seconds:measured.video.duration_seconds}};composedAuthority.add(input);return this.save(input);
  }

  // Download the copy we now own, measure its real bytes, and delete it again unless it satisfies the generated-video contract. Invalid output is definitive
  // (MediaValidationError); a storage or inspector failure is transient (MediaPersistenceError) and the same provider output is simply retried by reconciliation.
  async validateStoredVideo(key, expected) {
    const discard = async () => { try { await this.storage.delete({ key }); } catch { /* best effort */ } };
    let bytes;
    try { bytes = await this.storage.download({ key, maximumBytes: GENERATED_VIDEO.max_bytes }); }
    catch { await discard(); throw new MediaPersistenceError(); }
    let measured;
    try { measured = await this.videoInspector(bytes); } catch { await discard(); throw new MediaPersistenceError(); }
    if (measured?.status === "unavailable") { await discard(); throw new MediaPersistenceError(); }
    if (measured?.status !== "measured") { await discard(); throw new MediaValidationError([measured?.reason || "NOT_MEASURED"]); }
    const reasons = validateGeneratedVideo(measured, expected);
    if (reasons.length) { await discard(); throw new MediaValidationError(reasons); }
    return measured;
  }

  async save(input) {
    const lineage = requireTrustedLineage(input?.lineage);
    const mimeType = input.mime_type || input.source?.mime_type;
    const extension = MIME_EXTENSIONS[mimeType];
    if (!extension || (this.mediaKind === "image") !== mimeType.startsWith("image/")) {
      throw new MediaPersistenceError();
    }
    let imageFacts = null;
    if (this.mediaKind === "image" && this.requireImageValidation) {
      const measured = inspectImage(input.data);
      const reasons = validateGeneratedImage(measured, { mime_type: mimeType, width: input.width, height: input.height });
      if (reasons.length) throw new MediaValidationError(reasons);
      imageFacts = measured;
    }
    const assetId = randomUUID();
    const key = objectKey({
      tenantId: lineage.tenant_id,
      projectId: lineage.project_id,
      mediaKind: this.mediaKind,
      assetId,
      extension,
    });
    let stored, measured = null;
    if (this.mediaKind === "image" || composedAuthority.has(input)) {
      stored = await this.storage.putObject({ key, data: input.data, mimeType });
    } else {
      stored = await this.storage.copyObject({
        source: input.source?.location,
        destinationKey: key,
        allowedSourcePrefix: this.videoSourcePrefix,
      });
      if (this.mediaKind === "video" && (this.requireVideoValidation || this.videoInspector)) {
        measured = await this.validateStoredVideo(key, input.expected);
        stored = { ...stored, byteSize: measured.byte_size };
        // The bytes just measured must still be the generation this write created (a same-key replacement between write and measurement is refused).
        if (stored.generation && typeof this.storage.statPreview === "function") {
          let again; try { again = await this.storage.statPreview({ key, signal: AbortSignal.timeout(10_000) }); } catch { again = null; }
          if (!again || String(again.generation) !== stored.generation) { try { await this.storage.delete({ key }); } catch { /* best effort */ } throw new MediaPersistenceError(); }
        }
      }
    }
    try {
      const asset = await this.repository.create({
        asset_id: assetId,
        tenant_id: lineage.tenant_id,
        project_id: lineage.project_id,
        generation_job_id: lineage.generation_job_id,
        generation_id: lineage.generation_id,
        source_kind: "generated",
        media_kind: this.mediaKind,
        storage_bucket: this.storage.bucket,
        storage_key: key,
        mime_type: mimeType,
        ...(imageFacts ? { width: imageFacts.width, height: imageFacts.height } : {}),
        ...(measured ? { width: measured.video.width, height: measured.video.height, duration_seconds: Math.round(measured.video.duration_seconds * 1000) / 1000 }
          : { ...(input.width || input.source?.width ? { width: input.width || input.source.width } : {}),
              ...(input.height || input.source?.height ? { height: input.height || input.source.height } : {}),
              ...(input.source?.duration_seconds ? { duration_seconds: input.source.duration_seconds } : {}) }),
        ...(stored.byteSize ? { byte_size: stored.byteSize } : {}),
        allowed_uses: this.mediaKind === "image"
          ? ["image.generate.reference", "video.generate.reference", "campaign.preview", "campaign.publish"]
          : ["campaign.preview", "campaign.publish"],
        status: "active",
        created_at: this.now().toISOString(),
      });
      return {
        asset_id: asset.asset_id,
        location: `gs://${asset.storage_bucket}/${asset.storage_key}`,
        mime_type: asset.mime_type,
        ...(asset.width ? { width: asset.width } : {}),
        ...(asset.height ? { height: asset.height } : {}),
        ...(asset.duration_seconds ? { duration_seconds: asset.duration_seconds } : {}),
        ...(asset.byte_size ? { byte_size: asset.byte_size } : {}),
        ...(this.mediaKind === "video" ? { container: "mp4" } : {}),
        // Trusted write receipt (video only): the storage generation this write created and the provider operation it belongs to. Settlement requires both (assetProof).
        ...(this.mediaKind === "video" && stored.generation ? { storage_generation: stored.generation } : {}),
        ...(this.mediaKind === "video" && lineage.provider_job_id ? { provider_operation: String(lineage.provider_job_id).slice(0, 1000) } : {}),
      };
    } catch (error) {
      await this.storage.delete({ key });
      if (error instanceof MediaPersistenceError) throw error;
      throw new MediaPersistenceError();
    }
  }
}

class RightsAwareMediaReferenceLoader {
  constructor({ repository, storage, delivery, now = () => new Date() }) {
    this.now = now;
    this.repository = repository;
    this.storage = storage;
    this.delivery = delivery;
  }

  async load(request) {
    const asset = await this.repository.findAuthorizedReference({
      assetId: request?.asset_id,
      tenantId: request?.tenant_id,
      projectId: request?.project_id,
      brandId: request?.brand_id,
      requiredRight: request?.required_right,
      mediaKind: "image",
      now: this.now(),
    });
    if (!asset) throw new MediaAssetUnavailableError();
    if (this.delivery === "gcs") {
      return {
        asset_id: asset.asset_id,
        location: `gs://${asset.storage_bucket}/${asset.storage_key}`,
        mime_type: asset.mime_type,
        ...(asset.width ? { width: asset.width } : {}),
        ...(asset.height ? { height: asset.height } : {}),
      };
    }
    return {
      asset_id: asset.asset_id,
      data: await this.storage.download({ key: asset.storage_key, maximumBytes: MAX_IMAGE_BYTES }),
      mime_type: asset.mime_type,
    };
  }
}

module.exports = {
  DurableMediaAssetStore,
  GoogleCloudMediaStorage,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  RightsAwareMediaReferenceLoader,
  objectKey,
  parseGcsLocation,
};
