'use strict';
// BG-ACCELERATION-01 contract C5: optional, additive rights/provenance fields on a customer media intake.
// Every field is optional. When none is supplied the intake behaves exactly as before and no new column is written.
// `rights_confirmed: true` stays required by the caller's schema; nothing here relaxes it.
const { z } = require('zod');

const SOURCE_KINDS = Object.freeze(['upload', 'owned_url', 'connected_account', 'licensed_dataset']);
const RIGHTS_BASES = Object.freeze(['owned', 'licensed', 'reference_only']);
const USE_SCOPES = Object.freeze(['brand_asset', 'reference_only']);
const RETENTION_CLASSES = Object.freeze(['short', 'campaign', 'brand']);
const FIELDS = Object.freeze(['source_kind', 'rights_basis', 'use_scope', 'people_present', 'consent_ref', 'licence_ref', 'retention_class', 'expires_at']);
const REF = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:\/#-]*$/);

const ExtensionShape = Object.freeze({
  source_kind: z.enum(SOURCE_KINDS).optional(),
  rights_basis: z.enum(RIGHTS_BASES).optional(),
  use_scope: z.enum(USE_SCOPES).optional(),
  people_present: z.boolean().optional(),
  consent_ref: REF.optional(),
  licence_ref: REF.optional(),
  retention_class: z.enum(RETENTION_CLASSES).optional(),
  expires_at: z.string().datetime({ offset: true }).optional(),
});

const present = (b) => FIELDS.filter((k) => b[k] !== undefined);

// Cross-field coherence. Runs only on supplied fields, so absent fields can never fail.
function refineExtension(b, ctx) {
  const bad = (path, message) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (b.people_present === true && !b.consent_ref) bad('consent_ref', 'consent_ref is required when people_present is true');
  // Safe default for an omitted people_present: declaring any rights fact without saying whether people appear is rejected, unless the
  // intake is reference-only (never released to a provider, so consent is moot). Requests with no C5 field are untouched (back-compat).
  if (b.people_present === undefined && present(b).length > 0 && b.rights_basis !== 'reference_only' && b.use_scope !== 'reference_only') bad('people_present', 'people_present must be declared when rights fields are supplied');
  if (b.rights_basis === 'licensed' && !b.licence_ref) bad('licence_ref', 'licence_ref is required when rights_basis is licensed');
  if (b.rights_basis === 'reference_only' && b.use_scope === 'brand_asset') bad('use_scope', 'a reference_only rights basis cannot be a brand_asset');
  if ((b.use_scope === 'reference_only' || b.rights_basis === 'reference_only') && b.retention_class === 'brand') bad('retention_class', 'reference-only material cannot use the brand retention class');
}


// Returns the columns to store (only supplied ones; use_scope is derived from a reference_only rights basis so the stored row is self-describing).
function extensionColumns(b, now = new Date()) {
  const out = {};
  for (const k of present(b)) out[k] = b[k];
  if (out.rights_basis === 'reference_only' && out.use_scope === undefined) out.use_scope = 'reference_only';
  if (out.expires_at !== undefined) {
    const t = Date.parse(out.expires_at);
    if (!Number.isFinite(t) || t <= now.getTime()) throw new RangeError('EXPIRES_AT_NOT_IN_FUTURE');
  }
  return out;
}

// Public projection: new fields appear only when stored (back-compatible response shape).
function publicExtension(row) {
  const out = {};
  for (const k of FIELDS) {
    const v = row[k];
    if (v !== null && v !== undefined) out[k] = k === 'expires_at' ? new Date(v).toISOString() : v;
  }
  return out;
}

module.exports = { SOURCE_KINDS, RIGHTS_BASES, USE_SCOPES, RETENTION_CLASSES, FIELDS, ExtensionShape, refineExtension, extensionColumns, publicExtension };
