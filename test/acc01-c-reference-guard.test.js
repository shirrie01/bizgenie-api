'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decideRelease, assertReleasable, partitionReleasable, ReferenceGuardError, DESTINATIONS } = require('../src/reference-studio/referenceGuard');

const NOW = new Date('2026-12-02T12:00:00Z');
const asset = (p = {}) => ({ asset_id: 'a1', tenant_id: 'tenant_a', state: 'ready', ...p });
const provider = { kind: 'generation_provider', tenant_id: 'tenant_a' };
const d = (a, dest = provider, now = NOW) => decideRelease({ asset: a, destination: dest, now });

test('reference_only (by scope OR by rights basis) is never released to a generation provider, in any combination', () => {
  for (const use_scope of [undefined, null, 'brand_asset', 'reference_only']) for (const rights_basis of [undefined, null, 'owned', 'licensed', 'reference_only']) {
    const ref = use_scope === 'reference_only' || rights_basis === 'reference_only';
    const r = d(asset({ use_scope, rights_basis, people_present: false }));
    assert.equal(r.allowed, !ref, JSON.stringify({ use_scope, rights_basis })); if (ref) assert.equal(r.reason, 'REFERENCE_ONLY');
  }
});
test('reference_only stays usable for same-tenant analysis (the purpose of reference-only intake)', () => {
  assert.equal(d(asset({ use_scope: 'reference_only' }), { kind: 'analysis', tenant_id: 'tenant_a' }).allowed, true);
});
test('cross-tenant: nothing is ever released to another tenant, with any scope, even when the destination names the owner tenant kind', () => {
  for (const a of [asset(), asset({ use_scope: 'brand_asset' }), asset({ use_scope: 'reference_only' })]) for (const kind of DESTINATIONS) {
    assert.equal(d(a, { kind, tenant_id: 'tenant_b' }).allowed, false, kind); assert.equal(d(a, { kind: 'other_tenant', tenant_id: 'tenant_a' }).allowed, false);
  }
  assert.equal(d(asset(), { kind: 'generation_provider' }).reason, 'CROSS_TENANT'); // missing tenant fails closed
  assert.equal(d(asset({ use_scope: 'reference_only' }), { kind: 'tenant_member', tenant_id: 'tenant_b' }).reason, 'CROSS_TENANT');
});
test('revoked, deleted, rejected, quarantined, initiated and unknown states are unreleasable to every destination', () => {
  for (const state of ['revoked', 'deleted', 'rejected', 'quarantined', 'initiated', 'weird', undefined]) for (const kind of ['generation_provider', 'analysis', 'tenant_member']) assert.equal(d(asset({ state }), { kind, tenant_id: 'tenant_a' }).reason, 'ASSET_NOT_READY');
});
test('expiry: past or unparsable expires_at denies; future allows; exactly now denies', () => {
  assert.equal(d(asset({ expires_at: '2026-12-02T11:59:59Z' })).reason, 'ASSET_EXPIRED');
  assert.equal(d(asset({ expires_at: NOW })).reason, 'ASSET_EXPIRED');
  assert.equal(d(asset({ expires_at: 'garbage' })).reason, 'ASSET_EXPIRED');
  assert.equal(d(asset({ expires_at: '2027-01-01T00:00:00Z', people_present: false })).allowed, true);
  // boundary: one millisecond before expiry is releasable, the exact instant and one ms after are not
  const at = (ms) => d(asset({ expires_at: new Date(NOW.getTime() + ms), people_present: false }));
  assert.equal(at(1).allowed, true); assert.equal(at(0).reason, 'ASSET_EXPIRED'); assert.equal(at(-1).reason, 'ASSET_EXPIRED');
});
test('people present without consent_ref is denied to a provider; with consent it passes', () => {
  assert.equal(d(asset({ people_present: true })).reason, 'CONSENT_MISSING'); assert.equal(d(asset({ people_present: true, consent_ref: 'C-1' })).allowed, true);
});
test('legacy rows (no C5 field) keep today\'s behaviour: same tenant, ready, allowed', () => { assert.deepEqual(d(asset()), { allowed: true, reason: null }); });
test('fails closed on unknown enumerations, destinations, bad assets and a bad clock', () => {
  assert.equal(d(asset({ use_scope: 'public' })).reason, 'USE_SCOPE_UNKNOWN'); assert.equal(d(asset({ rights_basis: 'public_domain' })).reason, 'RIGHTS_BASIS_UNKNOWN');
  assert.equal(d(asset(), { kind: 'cdn', tenant_id: 'tenant_a' }).reason, 'DESTINATION_UNKNOWN'); assert.equal(decideRelease({ asset: asset(), now: NOW }).reason, 'DESTINATION_UNKNOWN');
  for (const a of [null, undefined, {}, 'x', { tenant_id: '' }]) assert.equal(d(a).reason, 'ASSET_INVALID');
  for (const now of [undefined, new Date('x'), Date.now(), '2026-12-02']) assert.equal(decideRelease({ asset: asset(), destination: provider, now }).reason, 'CLOCK_INVALID');
});
test('assertReleasable throws a uniform ReferenceGuardError that carries a reason but a generic message', () => {
  assert.equal(assertReleasable({ asset: asset(), destination: provider, now: NOW }), true);
  assert.throws(() => assertReleasable({ asset: asset({ use_scope: 'reference_only' }), destination: provider, now: NOW }), (e) => e instanceof ReferenceGuardError && e.code === 'REFERENCE_RELEASE_DENIED' && e.reason === 'REFERENCE_ONLY' && e.status === 404 && e.message === 'REFERENCE_RELEASE_DENIED');
});
test('partitionReleasable never lets a denied asset through and reports ids with reasons only', () => {
  const r = partitionReleasable({ assets: [asset({ asset_id: 'ok' }), asset({ asset_id: 'ref', use_scope: 'reference_only' }), asset({ asset_id: 'rev', state: 'revoked' }), asset({ asset_id: 'x', tenant_id: 'tenant_b' }), null], destination: provider, now: NOW });
  assert.deepEqual(r.allowed.map((a) => a.asset_id), ['ok']); assert.deepEqual(r.denied, [{ asset_id: 'ref', reason: 'REFERENCE_ONLY' }, { asset_id: 'rev', reason: 'ASSET_NOT_READY' }, { asset_id: 'x', reason: 'CROSS_TENANT' }, { asset_id: null, reason: 'ASSET_INVALID' }]);
  assert.deepEqual(partitionReleasable({ assets: 'nope', destination: provider, now: NOW }), { allowed: [], denied: [] });
});
test('the guard is pure: it does not mutate its input', () => { const a = Object.freeze(asset({ use_scope: 'reference_only' })); assert.doesNotThrow(() => d(a)); });

test('M-C2: declaring any rights fact without people_present is undeclared and denied to a provider; legacy and declared rows are unaffected', () => {
  for (const patch of [{ rights_basis: 'owned' }, { use_scope: 'brand_asset' }, { source_kind: 'upload' }, { retention_class: 'campaign' }, { expires_at: '2027-01-01T00:00:00Z' }, { licence_ref: 'L-1' }]) assert.equal(d(asset(patch)).reason, 'PEOPLE_UNDECLARED', JSON.stringify(patch));
  assert.equal(d(asset({ rights_basis: 'owned', people_present: false })).allowed, true);
  assert.equal(d(asset({ rights_basis: 'owned', people_present: null })).reason, 'PEOPLE_UNDECLARED');
  assert.equal(d(asset({ rights_basis: 'owned' }), { kind: 'analysis', tenant_id: 'tenant_a' }).allowed, true);
  assert.equal(d(asset()).allowed, true);
});
test('allowedUsesForIntake withholds only *.generate.reference when the intake is not provider-releasable', () => {
  const { allowedUsesForIntake } = require('../src/reference-studio/referenceGuard');
  const uses = ['campaign.preview', 'image.generate.reference', 'video.generate.reference'];
  const f = (intake) => allowedUsesForIntake({ intake: { tenant_id: 'tenant_a', ...intake }, allowedUses: uses, now: NOW });
  for (const i of [{ use_scope: 'reference_only' }, { rights_basis: 'reference_only' }, { expires_at: new Date(NOW.getTime()) }, { people_present: true }, { rights_basis: 'owned' }, { use_scope: 'zzz' }]) assert.deepEqual(f(i), ['campaign.preview'], JSON.stringify(i));
  assert.deepEqual(f({}), uses); assert.deepEqual(f({ rights_basis: 'owned', people_present: false }), uses); assert.deepEqual(f({ people_present: true, consent_ref: 'C-1' }), uses);
  assert.deepEqual(allowedUsesForIntake({ intake: { tenant_id: 't', use_scope: 'reference_only' }, allowedUses: undefined, now: NOW }), ['campaign.preview']);
});
