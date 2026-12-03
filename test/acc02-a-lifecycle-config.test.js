'use strict';
// BG-ACC-01-FD-20261202 lane A2: FD-03 / FD-04 configuration. Synthetic env objects only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadReferenceLifecycleConfig, assertUploadCap, LIMITS, MIB, BUFFERED_UPLOAD_CEILING_BYTES, LifecycleConfigError } = require('../src/reference-lifecycle/config');

test('defaults are the PROPOSED founder values and are flagged as proposed pending legal/capacity', () => {
  const c = loadReferenceLifecycleConfig({});
  assert.equal(c.retentionDays, 30); assert.equal(c.uploadMaxBytes, 250 * MIB); assert.equal(c.deletionEnabled, false);
  assert.equal(c.proposed.retentionDays.status, 'proposed_pending_legal_review'); assert.equal(c.proposed.retentionDays.is_default, true);
  assert.equal(c.proposed.uploadMaxBytes.status, 'proposed_pending_capacity_validation'); assert.equal(c.proposed.uploadMaxBytes.decision, 'FD-04');
  assert.ok(Object.isFrozen(c));
});
test('overrides within bounds are accepted and no longer reported as defaults', () => {
  const c = loadReferenceLifecycleConfig({ REFERENCE_RETENTION_DAYS: '7', REFERENCE_UPLOAD_MAX_BYTES: String(64 * MIB) });
  assert.equal(c.retentionDays, 7); assert.equal(c.uploadMaxBytes, 64 * MIB); assert.equal(c.proposed.retentionDays.is_default, false);
  for (const edge of [LIMITS.retention_days.min, LIMITS.retention_days.max]) assert.equal(loadReferenceLifecycleConfig({ REFERENCE_RETENTION_DAYS: String(edge) }).retentionDays, edge);
  for (const edge of [LIMITS.upload_bytes.min, LIMITS.upload_bytes.max]) assert.equal(loadReferenceLifecycleConfig({ REFERENCE_UPLOAD_MAX_BYTES: String(edge) }).uploadMaxBytes, edge);
});
test('out-of-range or malformed values are a configuration error (never clamped)', () => {
  for (const [k, v] of [['REFERENCE_RETENTION_DAYS', '0'], ['REFERENCE_RETENTION_DAYS', '366'], ['REFERENCE_RETENTION_DAYS', '-1'], ['REFERENCE_RETENTION_DAYS', '1.5'], ['REFERENCE_RETENTION_DAYS', '30d'], ['REFERENCE_RETENTION_DAYS', '1e2'], ['REFERENCE_RETENTION_DAYS', '0x10'],
    ['REFERENCE_UPLOAD_MAX_BYTES', '0'], ['REFERENCE_UPLOAD_MAX_BYTES', String(1024 * MIB + 1)], ['REFERENCE_UPLOAD_MAX_BYTES', String(MIB - 1)], ['REFERENCE_UPLOAD_MAX_BYTES', '250MB'], ['REFERENCE_UPLOAD_MAX_BYTES', 'Infinity']]) {
    assert.throws(() => loadReferenceLifecycleConfig({ [k]: v }), (e) => e instanceof LifecycleConfigError && /^LIFECYCLE_CONFIG_(INVALID|OUT_OF_RANGE)$/.test(e.code), `${k}=${v}`);
  }
  assert.throws(() => loadReferenceLifecycleConfig(null), LifecycleConfigError);
});
test('RETENTION_DELETION_ENABLED is off unless it is the literal string true', () => {
  for (const v of [undefined, '', '1', 'TRUE', 'yes', ' true', 'true ', 'on']) assert.equal(loadReferenceLifecycleConfig({ RETENTION_DELETION_ENABLED: v }).deletionEnabled, false, String(v));
  assert.equal(loadReferenceLifecycleConfig({ RETENTION_DELETION_ENABLED: 'true' }).deletionEnabled, true);
});
test('assertUploadCap enforces the same bounds for composition-supplied caps; buffered ceiling is the historical 32 MiB', () => {
  assert.equal(assertUploadCap(BUFFERED_UPLOAD_CEILING_BYTES), 32 * MIB);
  for (const bad of [0, -1, 1.5, NaN, '10', null, undefined, 2000 * MIB, MIB - 1]) assert.throws(() => assertUploadCap(bad), LifecycleConfigError);
});
test('the config reads server env only: it has no request/header/metadata input and ignores unrelated keys', () => {
  assert.equal(loadReferenceLifecycleConfig({ x_reference_upload_max_bytes: '2097152', retention_days: '2' }).uploadMaxBytes, 250 * MIB);
});
