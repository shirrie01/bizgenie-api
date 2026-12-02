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
    const r = d(asset({ use_scope, rights_basis }));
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
  assert.equal(d(asset({ expires_at: '2027-01-01T00:00:00Z' })).allowed, true);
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
