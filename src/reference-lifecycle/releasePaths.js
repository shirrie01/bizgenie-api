'use strict';
// FD-05 / FD-06: internal release paths are a CODE-OWNED allow-list with verified provenance. Customer input can never set them.
// - APPROVED_RELEASE_PATHS is the single registry (the DB twin is the immutable table public.media_release_paths, draft migration 20261207090000).
// - createInternalReleaseStamper() is constructed only by server composition code with injected provenance verifiers; it is the ONLY way to obtain an
//   asset record that the repositories will accept with internal_release_path set (a module-private WeakSet brand; JSON from a request can never carry it).
// - Fail closed: no verifier for a path, a verifier that throws, or one that does not return exactly `true` => no stamp.
const APPROVED_RELEASE_PATHS = Object.freeze({
  platform_reference_ingest: Object.freeze({ id: 'platform_reference_ingest', approved_by: 'FD-05', requires_provenance: true, description: 'Server-side platform reference ingest with verified provenance' }),
});
const RELEASE_PATH_IDS = Object.freeze(Object.keys(APPROVED_RELEASE_PATHS));
const stamped = new WeakSet();

class ReleasePathError extends Error {
  constructor(code) { super(code); this.name = 'ReleasePathError'; this.code = code; this.status = 404; }
}
// Keys no customer-reachable input (request body, query, metadata, object metadata) may carry. Matched case-insensitively at any depth.
const FORBIDDEN_KEYS = Object.freeze(['internal_release_path', 'internal_release', 'release_path', 'provenance', 'provenance_verified', 'generation_job_id', 'generation_id', 'generated', 'platform_generated']);
function findForbiddenProvenance(input, depth = 0, seen = new Set()) {
  if (input === null || typeof input !== 'object' || depth > 8 || seen.has(input)) return null;
  seen.add(input);
  for (const k of Object.keys(input)) {
    const lk = k.toLowerCase();
    if (FORBIDDEN_KEYS.includes(lk)) return k;
    if (lk === 'source_kind' && typeof input[k] === 'string' && input[k].toLowerCase() === 'generated') return k;
    const nested = findForbiddenProvenance(input[k], depth + 1, seen);
    if (nested) return `${k}.${nested}`;
  }
  return null;
}
// Throws when a customer-controlled structure tries to assert provenance or an internal release path.
function assertNoCustomerProvenance(input) {
  if (findForbiddenProvenance(input)) throw new ReleasePathError('CUSTOMER_PROVENANCE_REJECTED');
  return input;
}
// Returns a copy with forbidden keys removed (for object metadata read back from storage, which must never be trusted for provenance).
function stripCustomerProvenance(input, depth = 0) {
  if (Array.isArray(input)) return depth > 8 ? [] : input.map((v) => stripCustomerProvenance(v, depth + 1));
  if (input === null || typeof input !== 'object') return input;
  if (depth > 8) return {};
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    const lk = k.toLowerCase();
    if (FORBIDDEN_KEYS.includes(lk)) continue;
    if (lk === 'source_kind' && typeof v === 'string' && v.toLowerCase() === 'generated') continue;
    out[k] = stripCustomerProvenance(v, depth + 1);
  }
  return out;
}
// verifiers: { [pathId]: async ({ asset, evidence }) => true }. Unknown path ids in `verifiers` are rejected at construction.
function createInternalReleaseStamper({ verifiers } = {}) {
  if (!verifiers || typeof verifiers !== 'object') throw new TypeError('Release stamper needs provenance verifiers');
  for (const [id, fn] of Object.entries(verifiers)) if (!APPROVED_RELEASE_PATHS[id] || typeof fn !== 'function') throw new TypeError('Unapproved release path or verifier');
  return Object.freeze({
    // Returns a NEW asset record carrying internal_release_path, registered as server-stamped. Does not mutate the input.
    async stamp({ asset, path, evidence } = {}) {
      if (!asset || typeof asset !== 'object' || asset.source_kind !== 'reference' || typeof asset.tenant_id !== 'string' || !asset.tenant_id) throw new ReleasePathError('RELEASE_PATH_DENIED');
      if (typeof path !== 'string' || !Object.hasOwn(APPROVED_RELEASE_PATHS, path)) throw new ReleasePathError('RELEASE_PATH_DENIED');
      const verify = Object.hasOwn(verifiers, path) ? verifiers[path] : null;
      if (!verify) throw new ReleasePathError('PROVENANCE_UNVERIFIABLE');
      let ok = false;
      try { ok = (await verify({ asset: Object.freeze({ ...asset }), evidence })) === true; } catch { ok = false; }
      if (!ok) throw new ReleasePathError('PROVENANCE_UNVERIFIABLE');
      const out = { ...asset, internal_release_path: path };
      stamped.add(out);
      return out;
    },
  });
}
const isServerStamped = (asset) => !!asset && typeof asset === 'object' && stamped.has(asset);
// Repository gate: an asset may carry internal_release_path only when it came out of a stamper (and the path is still in the allow-list).
function assertStampedIfFlagged(asset) {
  if (!asset || asset.internal_release_path === undefined) return asset;
  if (!isServerStamped(asset) || !Object.hasOwn(APPROVED_RELEASE_PATHS, asset.internal_release_path)) throw new ReleasePathError('RELEASE_PATH_DENIED');
  return asset;
}
module.exports = { APPROVED_RELEASE_PATHS, RELEASE_PATH_IDS, FORBIDDEN_KEYS, ReleasePathError, findForbiddenProvenance, assertNoCustomerProvenance, stripCustomerProvenance, createInternalReleaseStamper, isServerStamped, assertStampedIfFlagged };
