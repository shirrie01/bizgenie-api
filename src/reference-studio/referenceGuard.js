'use strict';
// BG-ACCELERATION-01 lane C: pure release guard for customer media (contract C5).
// An asset whose use_scope OR rights_basis is `reference_only` can never be released to a generation provider or to another tenant.
// Fail closed: unknown destinations, unknown enumeration values, a missing/invalid clock, a non-ready state, an expired asset or a
// people-without-consent record all deny. Legacy rows (every C5 field null/absent) keep today's behaviour: same-tenant, ready, allowed.
// No I/O, no clock of its own: `now` is injected.
const DESTINATIONS = Object.freeze(['generation_provider', 'analysis', 'tenant_member', 'other_tenant']);
const USE_SCOPES = new Set(['brand_asset', 'reference_only']);
const RIGHTS_BASES = new Set(['owned', 'licensed', 'reference_only']);

class ReferenceGuardError extends Error {
  constructor(reason) { super('REFERENCE_RELEASE_DENIED'); this.name = 'ReferenceGuardError'; this.code = 'REFERENCE_RELEASE_DENIED'; this.reason = reason; this.status = 404; }
}
const nil = (v) => v === undefined || v === null;

// asset: intake row (tenant_id, state, use_scope, rights_basis, people_present, consent_ref, expires_at).
// destination: { kind, tenant_id } where tenant_id is the tenant that would receive the bytes (providers are released on behalf of the requesting tenant).
function decideRelease({ asset, destination, now }) {
  const deny = (reason) => ({ allowed: false, reason });
  if (!asset || typeof asset !== 'object' || typeof asset.tenant_id !== 'string' || !asset.tenant_id) return deny('ASSET_INVALID');
  if (!destination || !DESTINATIONS.includes(destination.kind)) return deny('DESTINATION_UNKNOWN');
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return deny('CLOCK_INVALID');
  if (destination.kind === 'other_tenant') return deny('CROSS_TENANT');
  if (typeof destination.tenant_id !== 'string' || destination.tenant_id !== asset.tenant_id) return deny('CROSS_TENANT');
  if (!nil(asset.use_scope) && !USE_SCOPES.has(asset.use_scope)) return deny('USE_SCOPE_UNKNOWN');
  if (!nil(asset.rights_basis) && !RIGHTS_BASES.has(asset.rights_basis)) return deny('RIGHTS_BASIS_UNKNOWN');
  if (asset.state !== 'ready') return deny('ASSET_NOT_READY'); // revoked, deleted, rejected, quarantined and initiated are all unreleasable
  if (!nil(asset.expires_at)) { const t = new Date(asset.expires_at).getTime(); if (!Number.isFinite(t) || t <= now.getTime()) return deny('ASSET_EXPIRED'); }
  const referenceOnly = asset.use_scope === 'reference_only' || asset.rights_basis === 'reference_only';
  if (destination.kind === 'generation_provider') {
    if (referenceOnly) return deny('REFERENCE_ONLY');
    if (asset.people_present === true && nil(asset.consent_ref)) return deny('CONSENT_MISSING');
  }
  return { allowed: true, reason: null };
}

function assertReleasable(input) { const d = decideRelease(input); if (!d.allowed) throw new ReferenceGuardError(d.reason); return true; }

// Filters a candidate list; denied items are returned with reasons (never silently dropped into a provider payload).
function partitionReleasable({ assets, destination, now }) {
  const allowed = [], denied = [];
  for (const asset of Array.isArray(assets) ? assets : []) { const d = decideRelease({ asset, destination, now }); (d.allowed ? allowed : denied).push(d.allowed ? asset : { asset_id: asset?.asset_id ?? null, reason: d.reason }); }
  return { allowed, denied };
}

module.exports = { DESTINATIONS, ReferenceGuardError, decideRelease, assertReleasable, partitionReleasable };
