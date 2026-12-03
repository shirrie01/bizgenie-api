'use strict';
// BG-ACC-01-FD-20261202 lane A2: bounded, validated reference lifecycle limits. Server environment ONLY (never request bodies, headers or object metadata).
// FD-03: 30-day DEFAULT reference retention. PROPOSED, pending legal review (config default, easily changed).
// FD-04: 250 MB reference upload cap. PROPOSED, pending capacity validation (config default, bounded min/max).
// An out-of-range or malformed override is a configuration ERROR (fail closed at boot), never silently clamped.
// RETENTION_DELETION_ENABLED is OFF unless the literal string 'true' is set; it is only one of two keys (an injected executor is the other).
const MIB = 1024 * 1024;
const LIMITS = Object.freeze({
  retention_days: Object.freeze({ env: 'REFERENCE_RETENTION_DAYS', default: 30, min: 1, max: 365, status: 'proposed_pending_legal_review', decision: 'FD-03' }),
  upload_bytes: Object.freeze({ env: 'REFERENCE_UPLOAD_MAX_BYTES', default: 250 * MIB, min: 1 * MIB, max: 1024 * MIB, status: 'proposed_pending_capacity_validation', decision: 'FD-04' }),
});
// The mounted intake route buffers the body in memory; it keeps its historical 32 MiB ceiling until a streaming path exists (FD-04 deferral).
const BUFFERED_UPLOAD_CEILING_BYTES = 32 * MIB;

class LifecycleConfigError extends Error {
  constructor(code, detail) { super(code); this.name = 'LifecycleConfigError'; this.code = code; this.detail = detail; }
}
function readInt(env, spec) {
  const raw = env[spec.env];
  if (raw === undefined || raw === '') return spec.default;
  if (typeof raw !== 'string' || !/^[0-9]{1,12}$/.test(raw.trim())) throw new LifecycleConfigError('LIFECYCLE_CONFIG_INVALID', spec.env);
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < spec.min || n > spec.max) throw new LifecycleConfigError('LIFECYCLE_CONFIG_OUT_OF_RANGE', spec.env);
  return n;
}
// `env` is the server process environment (injected for tests). Returns a frozen config. Throws LifecycleConfigError on any bad value.
function loadReferenceLifecycleConfig(env = process.env) {
  if (!env || typeof env !== 'object') throw new LifecycleConfigError('LIFECYCLE_CONFIG_INVALID', 'env');
  const retentionDays = readInt(env, LIMITS.retention_days);
  const uploadMaxBytes = readInt(env, LIMITS.upload_bytes);
  return Object.freeze({
    retentionDays,
    uploadMaxBytes,
    deletionEnabled: env.RETENTION_DELETION_ENABLED === 'true',
    proposed: Object.freeze({
      retentionDays: Object.freeze({ decision: 'FD-03', status: LIMITS.retention_days.status, is_default: env[LIMITS.retention_days.env] === undefined || env[LIMITS.retention_days.env] === '' }),
      uploadMaxBytes: Object.freeze({ decision: 'FD-04', status: LIMITS.upload_bytes.status, is_default: env[LIMITS.upload_bytes.env] === undefined || env[LIMITS.upload_bytes.env] === '' }),
    }),
  });
}
// Validates a cap handed in by composition code (service constructor); same bounds as the env path.
function assertUploadCap(value) {
  const s = LIMITS.upload_bytes;
  if (!Number.isSafeInteger(value) || value < s.min || value > s.max) throw new LifecycleConfigError('LIFECYCLE_CONFIG_OUT_OF_RANGE', s.env);
  return value;
}
module.exports = { MIB, LIMITS, BUFFERED_UPLOAD_CEILING_BYTES, LifecycleConfigError, loadReferenceLifecycleConfig, assertUploadCap };
