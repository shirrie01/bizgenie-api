'use strict';
// BG-ACCELERATION-01 lane C: pure release guard for customer media (contract C5).
// An asset whose use_scope OR rights_basis is `reference_only` can never be released to a generation provider or to another tenant.
// Fail closed: unknown destinations, unknown enumeration values, a missing/invalid clock, a non-ready state, an expired asset or a
// people-without-consent record all deny. Legacy rows (every C5 field null/absent) keep today's behaviour: same-tenant, ready, allowed.
// No I/O, no clock of its own: `now` is injected.
// CD-3 (review m-C2): a request with NO C5 rights field at all is still releasable by default (documented legacy behaviour, flag OFF). That case is now explicit: an allowed decision carries
// `diagnostics: ['LEGACY_NO_RIGHTS_FIELDS']`, and the config flag MEDIA_RELEASE_REQUIRE_C5=true (default OFF) turns it into a denial with reason LEGACY_NO_RIGHTS_FIELDS. Enabling it is a founder decision (lanes/C.md).
const DESTINATIONS = Object.freeze(['generation_provider', 'analysis', 'tenant_member', 'other_tenant']);
const USE_SCOPES = new Set(['brand_asset', 'reference_only']);
const RIGHTS_BASES = new Set(['owned', 'licensed', 'reference_only']);

class ReferenceGuardError extends Error {
  constructor(reason) { super('REFERENCE_RELEASE_DENIED'); this.name = 'ReferenceGuardError'; this.code = 'REFERENCE_RELEASE_DENIED'; this.reason = reason; this.status = 404; }
}
const nil = (v) => v === undefined || v === null;
// Config flag, read per call (never cached) so an operator change takes effect without a restart. Only the literal string 'true' enables it; every other value (unset, '1', 'TRUE', 'yes') leaves the legacy behaviour.
const LEGACY_NO_RIGHTS_FIELDS = 'LEGACY_NO_RIGHTS_FIELDS';
const requireC5FromEnv = (env = process.env) => !!env && env.MEDIA_RELEASE_REQUIRE_C5 === 'true';
// Every rights column added by C5 (people_present is handled separately). Used to detect "some rights facts were declared".
const DECLARED_FIELDS = Object.freeze(['source_kind', 'rights_basis', 'use_scope', 'consent_ref', 'licence_ref', 'retention_class', 'expires_at']);
// Rights that let bytes reach a generation provider. They must never sit on a media_assets row whose intake fails the provider-release test.
const GENERATE_REFERENCE_RIGHTS = Object.freeze(['image.generate.reference', 'video.generate.reference']);

// asset: intake row (tenant_id, state, use_scope, rights_basis, people_present, consent_ref, expires_at).
// destination: { kind, tenant_id } where tenant_id is the tenant that would receive the bytes (providers are released on behalf of the requesting tenant).
function decideRelease({ asset, destination, now, requireC5 = requireC5FromEnv() }) {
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
    // Safe default for an omitted people_present: once ANY rights fact is declared, the customer must also have declared whether people appear
    // (intake validation enforces this). A stored row that declares rights but not people_present is not releasable. A fully legacy row
    // (no C5 field at all) keeps today's behaviour; that residual is documented in lanes/C.md.
    if (nil(asset.people_present) && DECLARED_FIELDS.some((k) => !nil(asset[k]))) return deny('PEOPLE_UNDECLARED');
    if (nil(asset.people_present) && DECLARED_FIELDS.every((k) => nil(asset[k]))) {
      // No C5 rights field at all (legacy request). Default OFF keeps today's behaviour but says so; ON denies provider release.
      if (requireC5 === true) return deny(LEGACY_NO_RIGHTS_FIELDS);
      return { allowed: true, reason: null, diagnostics: [LEGACY_NO_RIGHTS_FIELDS] };
    }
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

// Rights to store on media_assets.allowed_uses at intake completion: *.generate.reference are withheld unless the intake is releasable to a provider.
function allowedUsesForIntake({ intake, allowedUses, now }) {
  const uses = Array.isArray(allowedUses) ? allowedUses : ['campaign.preview'];
  const ok = decideRelease({ asset: { ...intake, state: 'ready' }, destination: { kind: 'generation_provider', tenant_id: intake?.tenant_id }, now }).allowed;
  return ok ? [...uses] : uses.filter((u) => !GENERATE_REFERENCE_RIGHTS.includes(u));
}

// SQL twin of decideRelease(generation_provider) for a LEFT/INNER JOINed customer_media_intakes alias. No intake row (assets created by
// other paths, e.g. customerReferenceImageService) is not constrained here. to_jsonb(i)->> keeps the statement valid before the C5 columns
// exist (they read as NULL). Allow-lists make unknown enumeration values fail closed. `nowParam` is a $n placeholder bound to the clock.
function providerReleaseSql(i, nowParam, { requireC5 = requireC5FromEnv() } = {}) {
  const j = `to_jsonb(${i})`;
  return `(${i}.asset_id is null or (${i}.state = 'ready'
    and coalesce(${j}->>'use_scope', 'brand_asset') = 'brand_asset'
    and coalesce(${j}->>'rights_basis', 'owned') in ('owned', 'licensed')
    and (${j}->>'expires_at' is null or (${j}->>'expires_at')::timestamptz > ${nowParam}::timestamptz)
    and ((${j}->>'people_present') is distinct from 'true' or ${j}->>'consent_ref' is not null)
    and (${j}->>'people_present' is not null or coalesce(${DECLARED_FIELDS.map((k) => `${j}->>'${k}'`).join(', ')}) is null)${requireC5 === true ? `
    and (${j}->>'people_present' is not null or coalesce(${DECLARED_FIELDS.map((k) => `${j}->>'${k}'`).join(', ')}) is not null)` : ''}))`;
}

module.exports = { LEGACY_NO_RIGHTS_FIELDS, requireC5FromEnv, GENERATE_REFERENCE_RIGHTS, allowedUsesForIntake, providerReleaseSql, DESTINATIONS, ReferenceGuardError, decideRelease, assertReleasable, partitionReleasable };
