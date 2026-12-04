const { MediaAssetUnavailableError, MediaConfigurationError, MediaPersistenceError } = require("./errors");
const { decideRelease, decideNoIntakeRelease, releaseSql, displayableSql, expiredSql, GENERATE_REFERENCE_RIGHTS } = require("../reference-studio/referenceGuard");
const { MediaAssetSchema } = require("./schema");
const { assertStampedIfFlagged } = require("../reference-lifecycle/releasePaths");
const { provenanceGate } = require("../reference-lifecycle/provenance");

function copy(value) {
  return value ? structuredClone(value) : value;
}

class MediaAssetRepository {
  async initialize() {}
  async create(_asset) { throw new Error("MediaAssetRepository.create is not implemented"); }
  async findOwned(_input) { throw new Error("MediaAssetRepository.findOwned is not implemented"); }
  async findAuthorizedReference(_input) { throw new Error("MediaAssetRepository.findAuthorizedReference is not implemented"); }
}

class InMemoryMediaAssetRepository extends MediaAssetRepository {
  constructor({ assets = [], generationVerifier = null, requireProvenance = false } = {}) {
    super();
    this.generationVerifier = typeof generationVerifier === "function" ? generationVerifier : null;
    this.requireProvenance = requireProvenance === true;
    this.assets = new Map();
    for (const asset of assets) this.create(asset);
  }

  async create(value) {
    assertStampedIfFlagged(value); // FD-05: internal_release_path only from a server-side stamper, never from request input
    const asset = MediaAssetSchema.parse(value);
    if (asset.source_kind === "reference" && !asset.brand_id) throw new MediaPersistenceError();
    if (this.assets.has(asset.asset_id)) throw new MediaPersistenceError();
    if ([...this.assets.values()].some((row) => row.storage_bucket === asset.storage_bucket && row.storage_key === asset.storage_key)) {
      throw new MediaPersistenceError();
    }
    this.assets.set(asset.asset_id, copy(asset));
    return copy(asset);
  }

  async findGeneratedForJob({jobId,tenantId,projectId}) {
    return [...this.assets.values()].filter(a=>a.generation_job_id===jobId&&a.tenant_id===tenantId&&a.project_id===projectId&&a.source_kind==='generated'&&a.status==='active').slice(0,2).map(copy);
  }

  async withSharedAssetLock({ assetId, tenantId, projectId }, fn) { const a = await this.findOwned({ assetId, tenantId, projectId }); if (!a) { const e = new MediaPersistenceError(); e.code = "MEDIA_ASSET_UNAVAILABLE"; throw e; } return fn(); } // in-memory double: single-threaded, no concurrent writer to fence

  async findOwned({ assetId, tenantId, projectId }) {
    const asset = this.assets.get(assetId);
    if (!asset || asset.tenant_id !== tenantId || asset.project_id !== projectId || asset.status !== "active") return null;
    return copy(asset);
  }

  // Optional C5 intake facts for the in-memory double (asset_id -> customer_media_intakes row). Production reads the table in SQL.
  setIntake(assetId, intake) { (this.intakes ||= new Map()).set(assetId, { ...intake }); }

  async findAuthorizedReference({ assetId, tenantId, projectId, brandId, requiredRight, mediaKind = "image", now = new Date() }) {
    const asset = await this.findOwned({ assetId, tenantId, projectId });
    if (!asset || asset.media_kind !== mediaKind || !asset.allowed_uses.includes(requiredRight)) return null;
    if (!this.releasable(asset, requiredRight, now)) return null;
    if (asset.source_kind === "reference" && (!brandId || asset.brand_id !== brandId)) return null;
    if (!(await provenanceGate({ asset, requiredRight, verifier: this.generationVerifier, required: this.requireProvenance }))) return null; // FD-06
    return asset;
  }

  // C-4: provider release for one asset. With an intake row the C5 guard decides; WITHOUT one (generated assets, customerReferenceImageService)
  // the asset must be platform-generated or flagged by an approved internal path when a generate right is requested (fail closed).
  releasable(asset, requiredRight, now) {
    const intake = this.intakes?.get(asset.asset_id);
    return intake
      ? decideRelease({ asset: intake, destination: { kind: "generation_provider", tenant_id: asset.tenant_id }, now }).allowed
      : decideNoIntakeRelease({ asset, requiredRight }).allowed;
  }

  // C-4: customer display state. Same predicate as the release guard (tenant_member destination): revoked/non-ready/unknown rows are excluded,
  // an expired row is returned with expired: true.
  displayState(asset, now) {
    const intake = this.intakes?.get(asset.asset_id);
    if (!intake) return { expired: false };
    const d = decideRelease({ asset: intake, destination: { kind: "tenant_member", tenant_id: asset.tenant_id }, now });
    return d.allowed ? { expired: false } : d.reason === "ASSET_EXPIRED" ? { expired: true } : null;
  }

  // Preview delivery: an expired (or revoked / non-ready) reference is never previewable. Null = denied (same as not found).
  async findForPreview({ assetId, tenantId, projectId, now = new Date() }) {
    const asset = await this.findOwned({ assetId, tenantId, projectId });
    const state = asset && this.displayState(asset, now);
    return state && !state.expired ? asset : null;
  }

  // usage 'display': customer listing, expired rows flagged. usage 'provider': only assets releasable to a generation provider for requiredRight.
  async listReferences({ tenantId, projectId, brandId, usage = "display", requiredRight = "image.generate.reference", now = new Date() }) {
    if (!["display", "provider"].includes(usage)) throw new TypeError("Unknown listing usage");
    const out = [];
    for (const asset of [...this.assets.values()].sort((a, b) => (a.asset_id < b.asset_id ? -1 : 1))) {
      if (asset.tenant_id !== tenantId || asset.project_id !== projectId || asset.status !== "active" || asset.source_kind !== "reference" || asset.brand_id !== brandId) continue;
      if (usage === "provider") { if (asset.allowed_uses.includes(requiredRight) && this.releasable(asset, requiredRight, now)) out.push({ ...copy(asset), expired: false }); continue; }
      const state = this.displayState(asset, now);
      if (state) out.push({ ...copy(asset), expired: state.expired });
    }
    return out;
  }
}

class PostgresMediaAssetRepository extends MediaAssetRepository {
  constructor({ pool, generationVerifier = null, requireProvenance = false }) {
    super();
    if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required");
    this.pool = pool;
    this.generationVerifier = typeof generationVerifier === "function" ? generationVerifier : null;
    this.requireProvenance = requireProvenance === true;
  }

  async initialize() {
    try {
      const result = await this.pool.query(`
        SELECT to_regclass('public.media_assets') AS relation,
               EXISTS (
                 SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.media_assets'::regclass
                    AND conname = 'media_assets_generation_authority_fkey'
               ) AS generation_authority,
               EXISTS (
                 SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.media_assets'::regclass
                    AND conname = 'media_assets_reference_brand_fkey'
               ) AS reference_brand_authority,
               EXISTS (
                 SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'media_assets'
                    AND column_name = 'brand_id'
               ) AS brand_column,
               EXISTS (
                 SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.media_assets'::regclass
                    AND tgname = 'protect_media_asset_authority'
                    AND NOT tgisinternal
               ) AS authority_trigger`);
      const row = result.rows[0];
      if (!row?.relation || row.generation_authority !== true || row.reference_brand_authority !== true || row.brand_column !== true || row.authority_trigger !== true) {
        throw new MediaConfigurationError();
      }
      const unsafe = await this.pool.query(`
        SELECT grantee FROM information_schema.role_table_grants
         WHERE table_schema = 'public' AND table_name = 'media_assets'
           AND grantee IN ('anon', 'authenticated', 'service_role')`);
      if (unsafe.rowCount > 0) throw new MediaConfigurationError();
    } catch (error) {
      if (error instanceof MediaConfigurationError) throw error;
      throw new MediaConfigurationError();
    }
  }

  async create(value) {
    assertStampedIfFlagged(value); // FD-05: internal_release_path only from a server-side stamper, never from request input
    const asset = MediaAssetSchema.parse(value);
    if (asset.source_kind === "reference" && !asset.brand_id) throw new MediaPersistenceError();
    try {
      // C-4: internal_release_path is written only when supplied, so code can ship before the (DRAFT) migration for every other asset.
      const flagged = asset.internal_release_path !== undefined;
      const result = await this.pool.query(
        `INSERT INTO public.media_assets
          (asset_id, tenant_id, project_id, brand_id, generation_job_id, generation_id,
           source_kind, media_kind, storage_bucket, storage_key, mime_type,
           width, height, duration_seconds, byte_size, allowed_uses, status, created_at${flagged ? ", internal_release_path" : ""})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18${flagged ? ",$19" : ""})
         RETURNING *`,
        [asset.asset_id, asset.tenant_id, asset.project_id,
          asset.brand_id || null, asset.generation_job_id || null, asset.generation_id || null,
          asset.source_kind, asset.media_kind, asset.storage_bucket,
          asset.storage_key, asset.mime_type, asset.width || null,
          asset.height || null, asset.duration_seconds || null,
          asset.byte_size || null, asset.allowed_uses, asset.status,
          asset.created_at, ...(flagged ? [asset.internal_release_path] : [])]
      );
      return this.toAsset(result.rows[0]);
    } catch (_error) {
      throw new MediaPersistenceError();
    }
  }

  async findGeneratedForJob({jobId,tenantId,projectId}) {
    try {const r=await this.pool.query("select * from public.media_assets where generation_job_id=$1 and tenant_id=$2 and project_id=$3 and source_kind='generated' and status='active' order by asset_id limit 2",[jobId,tenantId,projectId]);return r.rows.map(row=>this.toAsset(row));}
    catch {throw new MediaPersistenceError();}
  }

  // Shared row lock held across `fn` (the debit): a concurrent delete/revoke/replace UPDATE of this asset row waits until fn finishes. Fails if the row is not active.
  async withSharedAssetLock({ assetId, tenantId, projectId }, fn) {
    let client;
    try { client = await this.pool.connect(); await client.query("BEGIN"); } catch (_e) { try { client?.release(); } catch (_x) { /* ignore */ } throw new MediaPersistenceError(); }
    let result; let failure = null;
    try {
      const locked = await client.query("SELECT 1 FROM public.media_assets WHERE asset_id = $1 AND tenant_id = $2 AND project_id = $3 AND status = 'active' FOR SHARE", [assetId, tenantId, projectId]);
      if (!locked.rows[0]) { const e = new MediaPersistenceError(); e.code = "MEDIA_ASSET_UNAVAILABLE"; throw e; }
      result = await fn();
    } catch (error) { failure = error; }
    try { await client.query(failure ? "ROLLBACK" : "COMMIT"); } catch (_e) { failure = failure || new MediaPersistenceError(); }
    client.release();
    if (failure) throw failure;
    return result;
  }

  async findOwned({ assetId, tenantId, projectId }) {
    try {
      const result = await this.pool.query(
        `SELECT * FROM public.media_assets
          WHERE asset_id = $1 AND tenant_id = $2 AND project_id = $3
            AND status = 'active'`,
        [assetId, tenantId, projectId]
      );
      return result.rows[0] ? this.toAsset(result.rows[0]) : null;
    } catch (_error) {
      throw new MediaPersistenceError();
    }
  }

  async findAuthorizedReference({ assetId, tenantId, projectId, brandId, requiredRight, mediaKind = "image", now = new Date() }) {
    try {
      // C5 (M-C1): defence in depth. Even if allowed_uses still advertises a generate right, an intake that is reference-only, expired,
      // consent-less or not ready is never released. C-4: no intake row releases a generate right only for platform-generated assets or an
      // approved internal path (releaseSql). Denial is indistinguishable from "not found" (null -> MediaAssetUnavailableError).
      const result = await this.pool.query(
        `SELECT a.* FROM public.media_assets a
          LEFT JOIN public.customer_media_intakes i ON i.asset_id = a.asset_id AND i.tenant_id = a.tenant_id
          WHERE a.asset_id = $1 AND a.tenant_id = $2 AND a.project_id = $3
            AND a.media_kind = $4 AND a.status = 'active' AND $5 = ANY(a.allowed_uses)
            AND (a.source_kind = 'generated' OR (a.source_kind = 'reference' AND a.brand_id = $6))
            AND ${releaseSql("a", "i", "$7", "$5")}`,
        [assetId, tenantId, projectId, mediaKind, requiredRight, brandId || null, now]
      );
      const found = result.rows[0] ? this.toAsset(result.rows[0]) : null;
      if (found && !(await provenanceGate({ asset: found, requiredRight, verifier: this.generationVerifier, required: this.requireProvenance }))) return null; // FD-06
      return found;
    } catch (_error) {
      throw new MediaPersistenceError();
    }
  }

  // C-4: preview delivery lookup. Same predicate as the release guard (tenant_member destination) incl. the strict expiry instant.
  async findForPreview({ assetId, tenantId, projectId, now = new Date() }) {
    try {
      const result = await this.pool.query(
        `SELECT a.* FROM public.media_assets a
          LEFT JOIN public.customer_media_intakes i ON i.asset_id = a.asset_id AND i.tenant_id = a.tenant_id
          WHERE a.asset_id = $1 AND a.tenant_id = $2 AND a.project_id = $3 AND a.status = 'active'
            AND ${displayableSql("i")} AND NOT ${expiredSql("to_jsonb(i)->>'expires_at'", "$4")}`,
        [assetId, tenantId, projectId, now]
      );
      return result.rows[0] ? this.toAsset(result.rows[0]) : null;
    } catch (_error) {
      throw new MediaPersistenceError();
    }
  }

  async listReferences({ tenantId, projectId, brandId, usage = "display", requiredRight = "image.generate.reference", now = new Date() }) {
    if (!["display", "provider"].includes(usage)) throw new TypeError("Unknown listing usage");
    if (usage === "provider" && !GENERATE_REFERENCE_RIGHTS.includes(requiredRight)) return [];
    try {
      const provider = usage === "provider";
      const result = await this.pool.query(
        `SELECT a.*, ${expiredSql("to_jsonb(i)->>'expires_at'", "$4")} AS expired FROM public.media_assets a
          LEFT JOIN public.customer_media_intakes i ON i.asset_id = a.asset_id AND i.tenant_id = a.tenant_id
          WHERE a.tenant_id = $1 AND a.project_id = $2 AND a.brand_id = $3 AND a.source_kind = 'reference' AND a.status = 'active'
            AND ${provider ? `$5 = ANY(a.allowed_uses) AND ${releaseSql("a", "i", "$4", "$5")}` : `$5::text IS NULL AND ${displayableSql("i")}`}
          ORDER BY a.asset_id`,
        [tenantId, projectId, brandId, now, provider ? requiredRight : null]
      );
      return result.rows.map((row) => ({ ...this.toAsset(row), expired: row.expired === true }));
    } catch (_error) {
      throw new MediaPersistenceError();
    }
  }

  toAsset(row) {
    if (!row) throw new MediaAssetUnavailableError();
    return MediaAssetSchema.parse({
      asset_id: row.asset_id,
      tenant_id: row.tenant_id,
      project_id: row.project_id,
      ...(row.brand_id ? { brand_id: row.brand_id } : {}),
      ...(row.generation_job_id ? { generation_job_id: row.generation_job_id } : {}),
      ...(row.generation_id ? { generation_id: row.generation_id } : {}),
      source_kind: row.source_kind,
      media_kind: row.media_kind,
      storage_bucket: row.storage_bucket,
      storage_key: row.storage_key,
      mime_type: row.mime_type,
      ...(row.width ? { width: Number(row.width) } : {}),
      ...(row.height ? { height: Number(row.height) } : {}),
      ...(row.duration_seconds ? { duration_seconds: Number(row.duration_seconds) } : {}),
      ...(row.byte_size ? { byte_size: Number(row.byte_size) } : {}),
      allowed_uses: row.allowed_uses || [],
      status: row.status,
      ...(row.internal_release_path ? { internal_release_path: row.internal_release_path } : {}),
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    });
  }
}

module.exports = {
  InMemoryMediaAssetRepository,
  MediaAssetRepository,
  PostgresMediaAssetRepository,
};
