'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/reference-studio/retentionPolicy');

// SYNTHETIC test values only: they are NOT proposed retention decisions (the real values are UNRESOLVED and come from configuration).
const cfg = (o = {}) => ({ classes: { short: { basis: 'duration', seconds: 100 }, campaign: { basis: 'campaign_end', grace_seconds: 10 }, brand: { basis: 'until_deleted' } }, fingerprint_rule: 'retain_with_campaign', takedown_response_seconds: 3600, ...o });
const T0 = new Date('2026-12-02T12:00:00Z');

test('there are no defaults: every missing or malformed value throws RETENTION_POLICY_UNRESOLVED', () => {
  const bad = [undefined, null, {}, { classes: {} }, cfg({ fingerprint_rule: undefined }), cfg({ fingerprint_rule: 'maybe' }), cfg({ takedown_response_seconds: undefined }), cfg({ takedown_response_seconds: 0 }), cfg({ takedown_response_seconds: 1.5 }),
    cfg({ classes: { campaign: { basis: 'campaign_end', grace_seconds: 1 }, brand: { basis: 'until_deleted' } } }), cfg({ classes: { ...cfg().classes, short: { basis: 'duration' } } }), cfg({ classes: { ...cfg().classes, short: { basis: 'duration', seconds: -5 } } }),
    cfg({ classes: { ...cfg().classes, campaign: { basis: 'campaign_end', grace_seconds: -1 } } }), cfg({ classes: { ...cfg().classes, brand: { basis: 'forever' } } }), cfg({ classes: { ...cfg().classes, brand: 7 } })];
  for (const b of bad) assert.throws(() => R.createRetentionPolicy(b), { code: 'RETENTION_POLICY_UNRESOLVED' }, JSON.stringify(b));
  assert.equal(Object.isFrozen(R.createRetentionPolicy(cfg())), true);
  assert.throws(() => R.expiryFor(undefined, { retention_class: 'short', from: T0 }), { code: 'RETENTION_CLASS_UNKNOWN' });
});
test('retention_class -> expiry per configured basis; legacy rows get no class and no expiry', () => {
  const p = R.createRetentionPolicy(cfg());
  assert.deepEqual(R.expiryFor(p, { retention_class: 'short', from: T0 }), { expires_at: '2026-12-02T12:01:40.000Z', retention_class_missing: false });
  assert.deepEqual(R.expiryFor(p, { retention_class: 'campaign', campaign_ends_at: new Date('2027-01-01T00:00:00Z') }), { expires_at: '2027-01-01T00:00:10.000Z', retention_class_missing: false });
  assert.deepEqual(R.expiryFor(p, { retention_class: 'brand', from: T0 }), { expires_at: null, retention_class_missing: false });
  for (const rc of [undefined, null]) assert.deepEqual(R.expiryFor(p, { retention_class: rc, from: T0 }), { expires_at: null, retention_class_missing: true });
  assert.throws(() => R.expiryFor(p, { retention_class: 'weekly', from: T0 }), { code: 'RETENTION_CLASS_UNKNOWN' });
  assert.throws(() => R.expiryFor(p, { retention_class: 'short' }), { code: 'RETENTION_INPUT_INVALID' });
  assert.throws(() => R.expiryFor(p, { retention_class: 'campaign', from: T0 }), { code: 'RETENTION_INPUT_INVALID' });
  assert.throws(() => R.expiryFor(p, { retention_class: 'short', from: new Date('x') }), { code: 'RETENTION_INPUT_INVALID' });
});
test('isExpired is inclusive of the boundary and false for no expiry or a bad clock', () => {
  assert.equal(R.isExpired('2026-12-02T12:00:00Z', T0), true); assert.equal(R.isExpired('2026-12-02T12:00:01Z', T0), false); assert.equal(R.isExpired(null, T0), false); assert.equal(R.isExpired('2020-01-01T00:00:00Z', 'x'), false);
});
test('deletion cascade order: stop use, remove bytes, remove derived, fingerprints per configured rule, evidence last', () => {
  const derived = { fingerprint_ids: ['f2', 'f1', 'f1'], continuity_manifest_ids: ['m1'], scene_clip_ids: ['s1'], derived_object_keys: ['k2', 'k1'] };
  for (const [rule, step] of [['retain_with_campaign', 'retain_fingerprints_with_campaign'], ['delete_with_asset', 'delete_fingerprints']]) {
    const plan = R.planDeletionCascade(R.createRetentionPolicy(cfg({ fingerprint_rule: rule })), { asset_id: 'a1', tenant_id: 't1', trigger: 'customer_deletion', derived });
    assert.deepEqual(plan.steps.map((s) => s.step), ['revoke_media_asset', 'mark_intake_revoked_then_deleted', 'delete_object_bytes', 'delete_derived_objects', 'detach_scene_clips', 'clear_manifest_reference_to_asset', step, 'write_deletion_evidence']);
    assert.deepEqual(plan.steps.find((s) => s.step === step).targets, ['f1', 'f2']); assert.deepEqual(plan.steps[3].targets, ['k1', 'k2']);
    assert.equal(plan.steps.at(-1).evidence.trigger, 'customer_deletion'); assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.steps));
  }
  const bare = R.planDeletionCascade(R.createRetentionPolicy(cfg()), { asset_id: 'a1', tenant_id: 't1', trigger: 'expiry' });
  assert.deepEqual(bare.steps.map((s) => s.step), ['revoke_media_asset', 'mark_intake_revoked_then_deleted', 'delete_object_bytes', 'write_deletion_evidence']);
  const p = R.createRetentionPolicy(cfg());
  for (const bad of [{}, { asset_id: 'a', tenant_id: 't' }, { asset_id: 'a', tenant_id: 't', trigger: 'whim' }, { asset_id: '', tenant_id: 't', trigger: 'expiry' }]) assert.throws(() => R.planDeletionCascade(p, bad), { code: 'RETENTION_INPUT_INVALID' });
  assert.throws(() => R.planDeletionCascade(undefined, { asset_id: 'a', tenant_id: 't', trigger: 'expiry' }), { code: 'RETENTION_POLICY_UNRESOLVED' });
});
test('takedown request: immutable record, response deadline from configuration, use blocked at receipt', () => {
  const p = R.createRetentionPolicy(cfg()); const base = { request_id: 'r1', asset_id: 'a1', tenant_id: 't1', requester_kind: 'rights_holder', reason_code: 'copyright', received_at: T0 };
  const t = R.createTakedownRequest(p, { ...base, reference: 'ticket-42' });
  assert.deepEqual(t, { schema: 'takedown-request.v1', request_id: 'r1', asset_id: 'a1', tenant_id: 't1', requester_kind: 'rights_holder', reason_code: 'copyright', reference: 'ticket-42', received_at: '2026-12-02T12:00:00.000Z', respond_by: '2026-12-02T13:00:00.000Z', state: 'received', block_use_immediately: true, cascade_trigger: 'takedown' });
  assert.equal(Object.isFrozen(t), true); assert.equal('reference' in R.createTakedownRequest(p, base), false);
  for (const bad of [{ requester_kind: 'anyone' }, { reason_code: 'dislike' }, { received_at: 'x' }, { request_id: '' }, { asset_id: undefined }, { reference: 'x'.repeat(201) }, { reference: 'a\nb' }]) assert.throws(() => R.createTakedownRequest(p, { ...base, ...bad }), { code: 'TAKEDOWN_INPUT_INVALID' }, JSON.stringify(bad));
  assert.throws(() => R.createTakedownRequest(undefined, base), { code: 'RETENTION_POLICY_UNRESOLVED' });
});
