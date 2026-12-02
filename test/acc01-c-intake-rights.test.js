'use strict';
// BG-ACCELERATION-01 lane C, contract C5: optional rights fields on media intake. Synthetic fakes only; no database or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { CustomerMediaIntakeService } = require('../src/media-intake/service');
const { harness, readyRow, actor, scope, png } = require('./helpers/acc01-intake-fake');

const NOW = new Date('2026-12-02T12:00:00Z');
const base = { ...scope, filename: 'a.png', content_type: 'image/png', bytes: png.length, rights_confirmed: true, idempotency_key: 'idem.1' };
function svc(h, overrides = {}) {
  return new CustomerMediaIntakeService({ billingRepository: h.billing, storage: h.storage, enabled: true, now: () => NOW, inspector: { inspect: async () => ({}) }, rightsPolicy: { version: 'synthetic.v1', statement: 'synthetic attestation' }, ...overrides });
}
const BASE_COLS = 'asset_id,tenant_id,project_id,brand_id,created_by,filename,content_type,declared_bytes,storage_key,rights_policy_version,rights_statement,rights_confirmed_at,idempotency_key,intent_hash,created_at,updated_at';

test('back-compat: with no C5 field the insert statement and the response shape are exactly today\'s', async () => {
  const h = harness(); const out = await svc(h).initiate(actor, base);
  assert.equal(h.log.inserts.length, 1);
  assert.ok(h.log.inserts[0].sql.includes(`(${BASE_COLS})values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$12,$12) returning *`));
  assert.equal(h.log.inserts[0].params.length, 14);
  for (const k of ['source_kind', 'rights_basis', 'use_scope', 'people_present', 'consent_ref', 'licence_ref', 'retention_class', 'expires_at']) assert.equal(k in out, false, k);
  assert.equal(out.rights_confirmed, true);
});

test('supplied C5 fields are stored in extra columns only and echoed in the response', async () => {
  const h = harness(); const out = await svc(h).initiate(actor, { ...base, source_kind: 'upload', rights_basis: 'licensed', licence_ref: 'LIC-1', use_scope: 'brand_asset', people_present: true, consent_ref: 'CONSENT-9', retention_class: 'campaign', expires_at: '2027-01-01T00:00:00Z' });
  const { sql, params } = h.log.inserts[0];
  assert.ok(sql.includes(`${BASE_COLS},source_kind,rights_basis,use_scope,people_present,consent_ref,licence_ref,retention_class,expires_at)`));
  assert.equal(params.length, 14 + 8);
  assert.equal(out.rights_basis, 'licensed'); assert.equal(out.people_present, true); assert.equal(out.expires_at, '2027-01-01T00:00:00.000Z'); assert.equal(out.rights_confirmed, true);
});

test('default: a reference_only rights basis without use_scope derives use_scope reference_only', async () => {
  const h = harness(); const out = await svc(h).initiate(actor, { ...base, rights_basis: 'reference_only' });
  assert.equal(out.use_scope, 'reference_only'); assert.equal(out.rights_basis, 'reference_only');
});

test('idempotency intent hash is unchanged for legacy requests and differs when a C5 field is added', async () => {
  const { digest } = require('../src/generation-quotes/service');
  const h1 = harness(); await svc(h1).initiate(actor, base); const h2 = harness(); await svc(h2).initiate(actor, { ...base, source_kind: 'upload', people_present: false });
  assert.equal(h1.log.inserts[0].params[13], digest(base)); assert.notEqual(h2.log.inserts[0].params[13], h1.log.inserts[0].params[13]);
});

const matrix = [
  ['rights_confirmed false', { rights_confirmed: false }],
  ['rights_confirmed absent', { rights_confirmed: undefined }],
  ['unknown source_kind', { source_kind: 'scraped' }],
  ['unknown rights_basis', { rights_basis: 'public_domain' }],
  ['unknown use_scope', { use_scope: 'anything' }],
  ['unknown retention_class', { retention_class: 'forever' }],
  ['people_present non-boolean', { people_present: 'yes' }],
  ['people_present true without consent_ref', { people_present: true }],
  ['licensed without licence_ref', { rights_basis: 'licensed' }],
  ['reference_only basis with brand_asset scope', { rights_basis: 'reference_only', use_scope: 'brand_asset' }],
  ['reference_only scope with brand retention', { use_scope: 'reference_only', retention_class: 'brand' }],
  ['reference_only basis with brand retention', { rights_basis: 'reference_only', retention_class: 'brand' }],
  ['expires_at not a datetime', { expires_at: 'tomorrow' }],
  ['expires_at in the past', { expires_at: '2026-12-01T00:00:00Z' }],
  ['expires_at exactly now', { expires_at: NOW.toISOString() }],
  ['consent_ref with spaces/injection', { people_present: true, consent_ref: "x'; drop table" }],
  ['consent_ref too long', { people_present: true, consent_ref: 'a'.repeat(201) }],
  ['unknown extra field', { stray: 1 }],
  ['M-C2: rights_basis owned without people_present', { rights_basis: 'owned' }],
  ['M-C2: licensed with licence_ref but no people_present', { rights_basis: 'licensed', licence_ref: 'L-1' }],
  ['M-C2: brand_asset scope without people_present', { use_scope: 'brand_asset' }],
  ['M-C2: source_kind alone without people_present', { source_kind: 'upload' }],
];
for (const [name, patch] of matrix) test('validation matrix rejects: ' + name, async () => {
  const h = harness(); await assert.rejects(svc(h).initiate(actor, { ...base, ...patch }), (e) => e.code === 'VALIDATION_ERROR' && e.status === 400); assert.equal(h.log.inserts.length, 0);
});

const accepted = [
  ['every source kind x basis', { source_kind: 'licensed_dataset', rights_basis: 'owned', people_present: false }],
  ['consented people', { people_present: true, consent_ref: 'consent:2026/12-01#a' }],
  ['people absent needs no consent', { people_present: false }],
  ['reference only short retention (people_present moot: never provider-released)', { rights_basis: 'reference_only', use_scope: 'reference_only', retention_class: 'short' }],
  ['owned brand asset', { rights_basis: 'owned', use_scope: 'brand_asset', retention_class: 'brand', people_present: false }],
];
for (const [name, patch] of accepted) test('validation matrix accepts: ' + name, async () => { const h = harness(); await svc(h).initiate(actor, { ...base, ...patch }); assert.equal(h.log.inserts.length, 1); });

test('loader (C5): reference_only, expired, consent-less and non-ready assets are never returned for generation; legacy and brand_asset rows still are', async () => {
  const right = { requiredRight: 'image.generate.reference' };
  const denied = [{ use_scope: 'reference_only' }, { rights_basis: 'reference_only' }, { expires_at: new Date('2026-12-02T11:00:00Z') }, { people_present: true, consent_ref: null }, { state: 'revoked' }, { state: 'deleted' }];
  for (const patch of denied) { const h = harness({ row: readyRow(patch) }); await assert.rejects(svc(h).referenceForGeneration(actor, readyRow().asset_id, scope, right), (e) => e.code === 'RESOURCE_NOT_AVAILABLE', JSON.stringify(patch)); }
  for (const patch of [{}, { use_scope: 'brand_asset', rights_basis: 'owned', people_present: false }, { people_present: true, consent_ref: 'C-1', expires_at: new Date('2027-01-01T00:00:00Z') }]) {
    const h = harness({ row: readyRow(patch) }); const r = await svc(h).referenceForGeneration(actor, readyRow().asset_id, scope, right); assert.deepEqual(r.bytes, png);
  }
});
test('loader (C5): composition path is covered by the same guard', async () => {
  const h = harness({ row: readyRow({ use_scope: 'reference_only' }) }); await assert.rejects(svc(h).referenceForComposition(actor, readyRow().asset_id, scope), { code: 'RESOURCE_NOT_AVAILABLE' });
});
