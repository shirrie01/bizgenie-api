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
// C-4: the ONE expiry predicate (strict: the exact expiry instant is already expired; an unparseable value or clock fails closed as expired).
// decideRelease, the intake service (preview/list flag) and the in-memory repository use this; expiredSql() is its SQL twin.
function isExpired(expiresAt, now) {
  if (nil(expiresAt)) return false;
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return true;
  const t = new Date(expiresAt).getTime();
  return !Number.isFinite(t) || t <= now.getTime();
}
// Config flag, read per call (never cached) so an operator change takes effect without a restart. Only the literal string 'true' enables it; every other value (unset, '1', 'TRUE', 'yes') leaves the legacy behaviour.
const LEGACY_NO_RIGHTS_FIELDS = 'LEGACY_NO_RIGHTS_FIELDS';
const requireC5FromEnv = (env = process.env) => !!env && env.MEDIA_RELEASE_REQUIRE_C5 === 'true';
// Every rights column added by C5 (people_present is handled separately). Used to detect "some rights facts were declared".
const DECLARED_FIELDS = Object.freeze(['source_kind', 'rights_basis', 'use_scope', 'consent_ref', 'licence_ref', 'retention_class', 'expires_at']);
// Rights that let bytes reach a generation provider. They must never sit on a media_assets row whose intake fails the provider-release test.
const GENERATE_REFERENCE_RIGHTS = Object.freeze(['image.generate.reference', 'video.generate.reference']);

// C-4 (R3 INFO-1): assets with NO customer_media_intakes row. They are releasable to a provider as a *.generate.reference ONLY when
//  (1) platform generated (source_kind 'generated', which the DB constraint ties to a generation job), or
//  (2) created by an approved internal path, recorded on the asset as `internal_release_path` (allow-list below; nothing sets it today), or
//  (3) the requested right is not a generate right (campaign.preview etc. are not provider egress and are unchanged).
// Anything else, notably a customer 'reference' asset advertising a generate right with no intake row, is denied (fail closed).
const APPROVED_INTERNAL_PATHS = Object.freeze(['platform_reference_ingest']);
const NO_INTAKE_ROW = 'NO_INTAKE_ROW';
function decideNoIntakeRelease({ asset, requiredRight }) {
  if (!asset || typeof asset !== 'object' || typeof asset.tenant_id !== 'string' || !asset.tenant_id) return { allowed: false, reason: 'ASSET_INVALID' };
  if (!GENERATE_REFERENCE_RIGHTS.includes(requiredRight)) return { allowed: true, reason: null };
  if (asset.source_kind === 'generated') return { allowed: true, reason: null };
  if (asset.source_kind === 'reference' && APPROVED_INTERNAL_PATHS.includes(asset.internal_release_path)) return { allowed: true, reason: null };
  return { allowed: false, reason: NO_INTAKE_ROW };
}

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
  if (isExpired(asset.expires_at, now)) return deny('ASSET_EXPIRED');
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

// SQL twin of decideRelease(generation_provider) for a LEFT/INNER JOINed customer_media_intakes alias. C-4: a missing intake row is NOT
// released by this fragment (fail closed); callers that must accept intake-less assets use releaseSql(), which adds noIntakeReleaseSql(). to_jsonb(i)->> keeps the statement valid before the C5 columns
// exist (they read as NULL). Allow-lists make unknown enumeration values fail closed. `nowParam` is a $n placeholder bound to the clock.
function providerReleaseSql(i, nowParam, { requireC5 = requireC5FromEnv() } = {}) {
  const j = `to_jsonb(${i})`;
  return `(${i}.asset_id is not null and (${i}.state = 'ready'
    and coalesce(${j}->>'use_scope', 'brand_asset') = 'brand_asset'
    and coalesce(${j}->>'rights_basis', 'owned') in ('owned', 'licensed')
    and not ${expiredSql(`${j}->>'expires_at'`, nowParam)}
    and ((${j}->>'people_present') is distinct from 'true' or ${j}->>'consent_ref' is not null)
    and (${j}->>'people_present' is not null or coalesce(${DECLARED_FIELDS.map((k) => `${j}->>'${k}'`).join(', ')}) is null)${requireC5 === true ? `
    and (${j}->>'people_present' is not null or coalesce(${DECLARED_FIELDS.map((k) => `${j}->>'${k}'`).join(', ')}) is not null)` : ''}))`;
}

// SQL twin of isExpired for a timestamptz expression (NULL = never expires).
function expiredSql(expr, nowParam) { return `(${expr} is not null and (${expr})::timestamptz <= ${nowParam}::timestamptz)`; }
// SQL twin of decideNoIntakeRelease. `a` = media_assets alias, `rightParam` = $n placeholder holding the requested right.
function noIntakeReleaseSql(a, rightParam) {
  const rights = GENERATE_REFERENCE_RIGHTS.map((r) => `'${r}'`).join(', '), paths = APPROVED_INTERNAL_PATHS.map((r) => `'${r}'`).join(', ');
  return `(${a}.source_kind = 'generated' or not (${rightParam}::text = any(array[${rights}])) or to_jsonb(${a})->>'internal_release_path' = any(array[${paths}]))`;
}
// Provider-release test for an asset that may or may not have an intake row (LEFT JOIN): intake row -> providerReleaseSql, none -> noIntakeReleaseSql.
function releaseSql(a, i, nowParam, rightParam, opts) { return `(${providerReleaseSql(i, nowParam, opts)} or (${i}.asset_id is null and ${noIntakeReleaseSql(a, rightParam)}))`; }
// SQL twin of decideRelease(tenant_member) EXCLUDING expiry: the row is displayable (ready, known enumerations). Expiry is flagged separately via expiredSql.
function displayableSql(i) {
  const j = `to_jsonb(${i})`;
  return `(${i}.asset_id is null or (${i}.state = 'ready' and coalesce(${j}->>'use_scope', 'brand_asset') in ('brand_asset', 'reference_only') and coalesce(${j}->>'rights_basis', 'owned') in ('owned', 'licensed', 'reference_only')))`;
}

module.exports = { isExpired, expiredSql, decideNoIntakeRelease, noIntakeReleaseSql, releaseSql, displayableSql, APPROVED_INTERNAL_PATHS, NO_INTAKE_ROW, LEGACY_NO_RIGHTS_FIELDS, requireC5FromEnv, GENERATE_REFERENCE_RIGHTS, allowedUsesForIntake, providerReleaseSql, DESTINATIONS, ReferenceGuardError, decideRelease, assertReleasable, partitionReleasable };
