'use strict';
// Authorised METADATA inspection of a reference asset (including an expired one). Allow-list projection: media bytes, storage identity, preview URLs and
// signed URLs are structurally absent. Only an owner or tenant admin of the asset's OWN tenant may inspect; everyone else gets the generic not-available error.
const { decideRelease } = require('../reference-studio/referenceGuard');
const { isAssetExpired } = require('./planner');

class InspectError extends Error {
  constructor() { super('RESOURCE_NOT_AVAILABLE'); this.name = 'InspectError'; this.code = 'RESOURCE_NOT_AVAILABLE'; this.status = 404; }
}
const ADMIN_ROLES = Object.freeze(['owner', 'admin']);
// actor: { kind:'customer', auth_user_id, tenant_id, role }. The caller derives tenant/role from membership server-side, never from the request.
function mayInspect(actor, asset) {
  if (!actor || actor.kind !== 'customer' || typeof actor.tenant_id !== 'string' || !actor.tenant_id || !asset || actor.tenant_id !== asset.tenant_id) return false;
  if (ADMIN_ROLES.includes(actor.role)) return true;
  return typeof actor.auth_user_id === 'string' && !!actor.auth_user_id && actor.auth_user_id === asset.created_by;
}
// asset: merged media_assets + customer_media_intakes facts (created_by, state, rights fields). now: Date. config: {retentionDays}.
function inspectReferenceMetadata({ actor, asset, now, config }) {
  if (!mayInspect(actor, asset)) throw new InspectError();
  const exp = isAssetExpired(asset, config, now);
  const reasons = [];
  if (exp.expired) reasons.push('ASSET_EXPIRED');
  const provider = decideRelease({ asset, destination: { kind: 'generation_provider', tenant_id: asset.tenant_id }, now });
  if (!provider.allowed && provider.reason !== 'ASSET_EXPIRED') reasons.push(provider.reason);
  if (asset.status === 'revoked' || asset.status === 'deleted') reasons.push(`ASSET_${asset.status.toUpperCase()}`);
  const out = {
    asset_id: asset.asset_id, tenant_id: asset.tenant_id, project_id: asset.project_id ?? null, brand_id: asset.brand_id ?? null,
    media_kind: asset.media_kind ?? null, mime_type: asset.mime_type ?? asset.content_type ?? null, byte_size: asset.byte_size ?? asset.declared_bytes ?? null,
    sha256: asset.sha256 ?? null, state: asset.state ?? null, status: asset.status ?? null,
    rights_basis: asset.rights_basis ?? null, use_scope: asset.use_scope ?? null, retention_class: asset.retention_class ?? null,
    created_at: asset.created_at ? new Date(asset.created_at).toISOString() : null,
    expires_at: exp.expires_at, expiry_basis: exp.basis, expired: exp.expired,
    released_to_provider: provider.allowed, reasons: [...new Set(reasons)].sort(),
    media_available: false,
  };
  return Object.freeze(out);
}
module.exports = { InspectError, mayInspect, inspectReferenceMetadata };
