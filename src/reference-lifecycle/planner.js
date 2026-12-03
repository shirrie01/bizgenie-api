'use strict';
// FD-03 lifecycle: expiry and deletion as PURE planner functions. No I/O, no clock, no randomness, no scheduler, no executor.
// planReferenceDeletion() returns a deterministic, DRY-RUN-ONLY plan with audit (tombstone) records. runDeletionPlan() is a guard that refuses to do
// anything unless an explicit executor is injected AND deletion is enabled (RETENTION_DELETION_ENABLED, off by default); there is no default executor.
//
// Ordering (the safety property), per asset: 1 block_use (stop every new release), 2 derived artefacts (thumbnails, fingerprints, composites, scene clips; quotes are
// DETACHED, never deleted: billing records survive), 3 the primary object, 4 the tombstone. Derived always precedes the primary. Tombstones keep ids, sha256, the reason and times, never media.
const { createHash } = require('node:crypto');

const REASONS = Object.freeze(['retention_expiry', 'customer_deletion', 'takedown']);
const DERIVED_KINDS = Object.freeze(['thumbnail', 'fingerprint', 'composite', 'scene_clip', 'quote']);
const KIND_RANK = Object.freeze({ thumbnail: 0, composite: 1, scene_clip: 2, fingerprint: 3, quote: 4 });
const DAY_MS = 86400000;
const SCHEMA = 'reference-deletion-plan.v1';

class PlannerError extends Error {
  constructor(code) { super(code); this.name = 'PlannerError'; this.code = code; this.status = 404; }
}
const isStr = (v) => typeof v === 'string' && v.length > 0;
const validDate = (d) => d instanceof Date && Number.isFinite(d.getTime());
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}
const digest = (v) => createHash('sha256').update(canonical(v)).digest('hex');

// Effective expiry. An explicit expires_at wins. Otherwise a customer `reference` asset with no class or the `short` class gets the DEFAULT
// retention (FD-03, proposed) counted from created_at; `campaign`/`brand` classes and generated assets have no default expiry here.
function effectiveExpiry(asset, config) {
  if (asset.expires_at !== undefined && asset.expires_at !== null) {
    const t = new Date(asset.expires_at);
    return validDate(t) ? { expires_at: t.toISOString(), basis: 'explicit_expires_at' } : { expires_at: null, basis: 'invalid_expires_at' };
  }
  const days = config?.retentionDays;
  const klass = asset.retention_class;
  if (asset.source_kind === 'reference' && (klass === undefined || klass === null || klass === 'short') && Number.isSafeInteger(days) && days > 0) {
    const c = new Date(asset.created_at);
    if (validDate(c)) return { expires_at: new Date(c.getTime() + days * DAY_MS).toISOString(), basis: 'default_reference_retention' };
  }
  return { expires_at: null, basis: 'no_expiry' };
}
// Strict, same instant semantics as referenceGuard.isExpired; an unparseable expiry fails closed as "expired".
function isAssetExpired(asset, config, now) {
  const e = effectiveExpiry(asset, config);
  if (e.basis === 'invalid_expires_at') return { expired: true, ...e };
  if (e.expires_at === null) return { expired: false, ...e };
  return { expired: new Date(e.expires_at).getTime() <= now.getTime(), ...e };
}

// input: {
//   tenantId, now: Date, config: {retentionDays}, reason: 'retention_expiry'|'customer_deletion'|'takedown',
//   assets: [{asset_id,tenant_id,project_id,brand_id,sha256,storage_bucket,storage_key,created_at,expires_at,retention_class,source_kind,status}],
//   derived: [{derived_id,kind,tenant_id,asset_ids:[parents],storage_key?,sha256?}],          // thumbnails, fingerprints, composites, scene clips, quotes
//   storageObjects: [{bucket,key,tenant_id}],                                                 // inventory; an object absent from it is already gone
//   tombstones: [{asset_id}]                                                                  // existing audit metadata: assets already deleted are skipped
// }
function planReferenceDeletion(input = {}) {
  const { tenantId, now, config = {}, reason = 'retention_expiry', assets, derived = [], storageObjects = [], tombstones = [], onlyAssetIds = null } = input;
  if (!isStr(tenantId) || !validDate(now) || !REASONS.includes(reason) || !Array.isArray(assets) || !Array.isArray(derived) || !Array.isArray(storageObjects) || !Array.isArray(tombstones)) throw new PlannerError('PLAN_INPUT_INVALID');
  const explicit = onlyAssetIds === null ? null : new Set(onlyAssetIds);
  const objects = new Map(); for (const o of storageObjects) if (o && isStr(o.bucket) && isStr(o.key)) objects.set(`${o.bucket}\u0000${o.key}`, o);
  const done = new Set(tombstones.filter((t) => t && isStr(t.asset_id)).map((t) => t.asset_id));
  const denied = [], skipped = [], planned = [];

  for (const asset of [...assets].filter((a) => a && typeof a === 'object').sort((a, b) => cmp(String(a.asset_id), String(b.asset_id)))) {
    if (!isStr(asset.asset_id)) { denied.push({ asset_id: null, reason: 'ASSET_INVALID' }); continue; }
    if (asset.tenant_id !== tenantId) { denied.push({ asset_id: asset.asset_id, reason: 'CROSS_TENANT' }); continue; }
    if (explicit && !explicit.has(asset.asset_id)) continue;
    if (done.has(asset.asset_id)) { skipped.push({ asset_id: asset.asset_id, reason: 'ALREADY_DELETED' }); continue; }
    if (asset.status === 'deleted') { skipped.push({ asset_id: asset.asset_id, reason: 'ALREADY_DELETED' }); continue; }
    const ex = isAssetExpired(asset, config, now);
    if (reason === 'retention_expiry' && !ex.expired) { skipped.push({ asset_id: asset.asset_id, reason: 'NOT_EXPIRED' }); continue; }
    if (reason === 'retention_expiry' && !isStr(asset.sha256)) { /* still planned: tombstone records sha256 as null rather than blocking deletion */ }

    // Derived artefacts of THIS asset. Another tenant's derived record is never planned (and is reported).
    const mine = [];
    for (const d of derived) {
      if (!d || !DERIVED_KINDS.includes(d.kind) || !isStr(d.derived_id) || !Array.isArray(d.asset_ids) || !d.asset_ids.includes(asset.asset_id)) continue;
      if (d.tenant_id !== tenantId) { denied.push({ asset_id: asset.asset_id, derived_id: d.derived_id, reason: 'CROSS_TENANT_DERIVED' }); continue; }
      mine.push(d);
    }
    mine.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || cmp(a.derived_id, b.derived_id));

    const steps = [{ step: 'block_use', asset_id: asset.asset_id, note: 'revoke so no new provider, preview or composition release can start' }];
    const objectStep = (bucket, key, forId, kind) => {
      const o = objects.get(`${bucket}\u0000${key}`);
      if (!o) return { step: 'delete_object', target_id: forId, kind, status: 'already_absent' };
      if (o.tenant_id !== tenantId) return null;
      return { step: 'delete_object', target_id: forId, kind, status: 'present' };
    };
    let crossObject = false;
    for (const d of mine) {
      if (d.kind === 'quote') { steps.push({ step: 'detach_quote_reference', target_id: d.derived_id, kind: 'quote', note: 'billing record kept; only the reference to the asset is cleared' }); continue; }
      if (isStr(d.storage_key)) {
        const s = objectStep(asset.storage_bucket, d.storage_key, d.derived_id, d.kind);
        if (!s) { crossObject = true; denied.push({ asset_id: asset.asset_id, derived_id: d.derived_id, reason: 'CROSS_TENANT_OBJECT' }); continue; }
        steps.push(s);
      }
      if (d.kind === 'fingerprint' || d.kind === 'scene_clip') steps.push({ step: 'delete_record', target_id: d.derived_id, kind: d.kind });
    }
    if (crossObject) { skipped.push({ asset_id: asset.asset_id, reason: 'DERIVED_OBJECT_TENANT_MISMATCH' }); continue; }
    if (isStr(asset.storage_key) && isStr(asset.storage_bucket)) {
      const s = objectStep(asset.storage_bucket, asset.storage_key, asset.asset_id, 'primary');
      if (!s) { denied.push({ asset_id: asset.asset_id, reason: 'CROSS_TENANT_OBJECT' }); continue; }
      steps.push(s);
    }
    const tombstone = {
      schema: 'reference-tombstone.v1', asset_id: asset.asset_id, tenant_id: tenantId, project_id: asset.project_id ?? null, brand_id: asset.brand_id ?? null,
      sha256: isStr(asset.sha256) ? asset.sha256 : null, deletion_reason: reason, expiry_basis: ex.basis, expired_at: reason === 'retention_expiry' ? ex.expires_at : null,
      planned_at: now.toISOString(), derived: mine.map((d) => ({ derived_id: d.derived_id, kind: d.kind, sha256: isStr(d.sha256) ? d.sha256 : null })),
    };
    steps.push({ step: 'write_tombstone', asset_id: asset.asset_id });
    planned.push({ asset_id: asset.asset_id, steps, tombstone });
  }
  const body = { schema: SCHEMA, dry_run: true, tenant_id: tenantId, reason, planned_at: now.toISOString(), assets: planned, skipped, denied };
  const plan = { ...body, plan_id: digest(body) };
  return deepFreeze(plan);
}
function deepFreeze(o) { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; }
// A plan is intact only when its id is the digest of its own content (a tampered or hand-built plan is refused).
function planIsIntact(plan) {
  if (!plan || plan.schema !== SCHEMA || plan.dry_run !== true || !isStr(plan.plan_id)) return false;
  const { plan_id, ...body } = plan;
  return digest(body) === plan_id;
}

// The ONLY path from a plan to side effects, and it is closed unless BOTH keys are present:
//   1. an explicit injected `executor` ({ execute(step, ctx) }); there is no default and nothing in this module touches storage, and
//   2. config.deletionEnabled === true (env RETENTION_DELETION_ENABLED === 'true'; default off).
// Steps run in plan order, per asset, stopping at the first failure; every step is idempotent by construction (`already_absent` becomes a no-op).
async function runDeletionPlan({ plan, executor, config, tenantId } = {}) {
  if (!executor || typeof executor.execute !== 'function') throw new PlannerError('RETENTION_EXECUTOR_REQUIRED');
  if (!config || config.deletionEnabled !== true) throw new PlannerError('RETENTION_DELETION_DISABLED');
  if (!planIsIntact(plan)) throw new PlannerError('PLAN_INTEGRITY_FAILED');
  if (!isStr(tenantId) || plan.tenant_id !== tenantId) throw new PlannerError('PLAN_TENANT_MISMATCH');
  const results = [];
  for (const a of plan.assets) {
    for (const step of a.steps) {
      if (step.status === 'already_absent') { results.push({ asset_id: a.asset_id, step: step.step, outcome: 'noop' }); continue; }
      const ctx = Object.freeze({ tenant_id: plan.tenant_id, asset_id: a.asset_id, plan_id: plan.plan_id, tombstone: step.step === 'write_tombstone' ? a.tombstone : undefined });
      let ok = false; try { ok = (await executor.execute(step, ctx)) !== false; } catch { ok = false; }
      results.push({ asset_id: a.asset_id, step: step.step, outcome: ok ? 'done' : 'failed' });
      if (!ok) return Object.freeze({ plan_id: plan.plan_id, completed: false, results });
    }
  }
  return Object.freeze({ plan_id: plan.plan_id, completed: true, results });
}
module.exports = { REASONS, DERIVED_KINDS, SCHEMA, PlannerError, effectiveExpiry, isAssetExpired, planReferenceDeletion, planIsIntact, runDeletionPlan, digest };
