'use strict';
// C3 server-owned policy configuration. Version and digest come from the server environment, NEVER from a customer-editable row or a request body.
// The policy content itself is supplied by the server (deploy-time code/config) and is accepted only if it validates AND its canonical digest equals the pinned digest.
const { validatePolicy, policyDigest, validEvidenceKey, normalizeEvidenceKey, validTtl } = require('./creativeAcceptance');
const REF = /^[A-Za-z0-9_.:-]{1,120}$/; const HEX = /^[0-9a-f]{64}$/;
class QualityConfigError extends Error { constructor(code) { super(code); this.name = 'QualityConfigError'; this.code = code; } }
// Only the exact string 'true' enables; anything else (unset, 'TRUE', '1', 'yes') is off.
const flagEnabled = (env) => !!env && env.CREATIVE_QUALITY_GATE_ENABLED === 'true';
// Blocking authority is the Canon Amendment B reference; absent or malformed means advisory only.
const blockingReference = (env) => (env && typeof env.CREATIVE_QUALITY_BLOCKING_AUTHORISED === 'string' && REF.test(env.CREATIVE_QUALITY_BLOCKING_AUTHORISED) ? env.CREATIVE_QUALITY_BLOCKING_AUTHORISED : null);
function loadQualityConfig(env = process.env) {
  const enabled = flagEnabled(env);
  const version = env && typeof env.CREATIVE_QUALITY_POLICY_VERSION === 'string' ? env.CREATIVE_QUALITY_POLICY_VERSION : null;
  const sha256 = env && typeof env.CREATIVE_QUALITY_POLICY_SHA256 === 'string' ? env.CREATIVE_QUALITY_POLICY_SHA256 : null;
  const trusted = version && REF.test(version) && sha256 && HEX.test(sha256) ? { version, policy_sha256: sha256 } : null;
  const evidence_key = env && typeof env.CREATIVE_QUALITY_EVIDENCE_KEY === 'string' ? env.CREATIVE_QUALITY_EVIDENCE_KEY : null; // server secret; read from the host environment, never from a request or a table
  // FD-09: the maximum evidence lifetime is a REQUIRED setting with NO default (duration not approved). Only a plain positive integer inside the engineering guardrails counts; anything else is absent.
  const rawTtl = env && typeof env.CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS === 'string' && /^[1-9][0-9]{0,8}$/.test(env.CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS) ? Number(env.CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS) : null;
  const evidence_ttl_seconds = validTtl(rawTtl) ? rawTtl : null;
  // Optional FD-09 follow-up: JSON object {"deterministic":s,"model":s,"human":s}. It can only tighten the single ceiling above; anything malformed is recorded as invalid and fails closed at construction (never silently ignored).
  let evidence_ttl_by_kind = null, evidence_ttl_by_kind_invalid = false; const rawMap = env && env.CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS_BY_KIND;
  if (rawMap !== undefined && rawMap !== '') { try { const m = JSON.parse(rawMap); if (m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length && Object.keys(m).every((k) => ['deterministic', 'model', 'human'].includes(k) && validTtl(m[k]))) evidence_ttl_by_kind = Object.freeze({ ...m }); else evidence_ttl_by_kind_invalid = true; } catch { evidence_ttl_by_kind_invalid = true; } }
  return { enabled, evidence_ttl_seconds, evidence_ttl_by_kind, evidence_ttl_by_kind_invalid, blocking_authorisation_ref: blockingReference(env), trusted, evidence_key };
}
// Throws QualityConfigError unless the server-held policy is valid and matches the pinned version and digest. Returns the trusted pin.
function resolveTrustedPolicy(config, policy) {
  if (!config || !config.trusted) throw new QualityConfigError('QUALITY_POLICY_PIN_MISSING');
  if (validatePolicy(policy).length) throw new QualityConfigError('QUALITY_POLICY_INVALID');
  if (String(policy.version) !== config.trusted.version) throw new QualityConfigError('QUALITY_POLICY_VERSION_MISMATCH');
  if (policyDigest(policy) !== config.trusted.policy_sha256) throw new QualityConfigError('QUALITY_POLICY_DIGEST_MISMATCH');
  return { version: config.trusted.version, policy_sha256: config.trusted.policy_sha256 };
}
// M-B1: the evidence HMAC key is supplied by the host (explicit argument wins over CREATIVE_QUALITY_EVIDENCE_KEY). There is NO default: absent or weak key while enabled throws.
function resolveEvidenceKey(config, explicit) {
  const key = explicit !== undefined && explicit !== null ? explicit : config && config.evidence_key;
  if (!validEvidenceKey(key)) throw new QualityConfigError('QUALITY_EVIDENCE_KEY_MISSING');
  return normalizeEvidenceKey(key);
}
// FD-09: enabled with a missing, malformed or out-of-bounds TTL fails closed at construction.
function resolveEvidenceTtl(config) {
  if (!config || !validTtl(config.evidence_ttl_seconds)) throw new QualityConfigError('QUALITY_EVIDENCE_TTL_INVALID');
  return config.evidence_ttl_seconds;
}
function resolveEvidenceTtlByKind(config) {
  if (!config) throw new QualityConfigError('QUALITY_EVIDENCE_TTL_INVALID');
  if (config.evidence_ttl_by_kind_invalid) throw new QualityConfigError('QUALITY_EVIDENCE_TTL_BY_KIND_INVALID');
  if (!config.evidence_ttl_by_kind) return null;
  const max = resolveEvidenceTtl(config); if (Object.values(config.evidence_ttl_by_kind).some((v) => v > max)) throw new QualityConfigError('QUALITY_EVIDENCE_TTL_BY_KIND_EXCEEDS_CEILING');
  return config.evidence_ttl_by_kind;
}
module.exports = { resolveEvidenceTtlByKind, resolveEvidenceTtl, resolveEvidenceKey, QualityConfigError, loadQualityConfig, resolveTrustedPolicy };
