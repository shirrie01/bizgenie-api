'use strict';
// BG-ACCELERATION-01 lane C: retention, deletion-cascade and takedown policy as PURE functions (design section 4: "deletion cascades and is evidenced").
// Every value that is a business or legal decision (retention durations, whether fingerprints outlive their asset, takedown response time) is UNRESOLVED and
// is injected through configuration. There are NO defaults: a missing value throws RETENTION_POLICY_UNRESOLVED, so nothing implies a decision was taken.
// No I/O, no clock, no randomness: `now`, ids and the config are passed in.
const CLASSES = Object.freeze(['short', 'campaign', 'brand']);
const BASES = Object.freeze(['duration', 'campaign_end', 'until_deleted']);
const FINGERPRINT_RULES = Object.freeze(['retain_with_campaign', 'delete_with_asset']);
const TAKEDOWN_REASONS = Object.freeze(['copyright', 'likeness_or_consent', 'privacy', 'licence_expired', 'customer_request', 'other']);
const REQUESTER_KINDS = Object.freeze(['rights_holder', 'person_depicted', 'customer', 'operator']);

class PolicyError extends Error {
  constructor(code) { super(code); this.name = 'PolicyError'; this.code = code; }
}
const unresolved = () => { throw new PolicyError('RETENTION_POLICY_UNRESOLVED'); };
const posInt = (v) => Number.isSafeInteger(v) && v > 0;

// config: {
//   classes: { short|campaign|brand: { basis: 'duration', seconds } | { basis: 'campaign_end', grace_seconds } | { basis: 'until_deleted' } },
//   fingerprint_rule: 'retain_with_campaign' | 'delete_with_asset',
//   takedown_response_seconds: positive integer }
// Returns a frozen validated policy object or throws.
function createRetentionPolicy(config) {
  if (!config || typeof config !== 'object' || !config.classes || typeof config.classes !== 'object') unresolved();
  const classes = {};
  for (const c of CLASSES) {
    const v = config.classes[c];
    if (!v || typeof v !== 'object' || !BASES.includes(v.basis)) unresolved();
    if (v.basis === 'duration') { if (!posInt(v.seconds)) unresolved(); classes[c] = Object.freeze({ basis: 'duration', seconds: v.seconds }); }
    else if (v.basis === 'campaign_end') { if (!(Number.isSafeInteger(v.grace_seconds) && v.grace_seconds >= 0)) unresolved(); classes[c] = Object.freeze({ basis: 'campaign_end', grace_seconds: v.grace_seconds }); }
    else classes[c] = Object.freeze({ basis: 'until_deleted' });
  }
  if (!FINGERPRINT_RULES.includes(config.fingerprint_rule) || !posInt(config.takedown_response_seconds)) unresolved();
  return Object.freeze({ classes: Object.freeze(classes), fingerprint_rule: config.fingerprint_rule, takedown_response_seconds: config.takedown_response_seconds });
}

const validDate = (d) => d instanceof Date && Number.isFinite(d.getTime());

// retention_class -> expiry. Returns an ISO string, or null for until_deleted. `from` is the moment the clock starts (analysis completion or upload);
// `campaign_ends_at` is required for campaign_end classes. An absent retention_class (legacy rows) is NOT assigned a class: expiry is null and `retention_class_missing` is reported.
function expiryFor(policy, { retention_class, from, campaign_ends_at } = {}) {
  if (retention_class === undefined || retention_class === null) return { expires_at: null, retention_class_missing: true };
  const rule = policy?.classes?.[retention_class]; if (!rule) throw new PolicyError('RETENTION_CLASS_UNKNOWN');
  if (rule.basis === 'until_deleted') return { expires_at: null, retention_class_missing: false };
  if (rule.basis === 'duration') { if (!validDate(from)) throw new PolicyError('RETENTION_INPUT_INVALID'); return { expires_at: new Date(from.getTime() + rule.seconds * 1000).toISOString(), retention_class_missing: false }; }
  if (!validDate(campaign_ends_at)) throw new PolicyError('RETENTION_INPUT_INVALID');
  return { expires_at: new Date(campaign_ends_at.getTime() + rule.grace_seconds * 1000).toISOString(), retention_class_missing: false };
}
const isExpired = (expires_at, now) => expires_at !== null && expires_at !== undefined && validDate(now) && new Date(expires_at).getTime() <= now.getTime();

// Ordered, side-effect-free plan. The ORDER is the safety property: stop all use first, then remove bytes, then derived data, then write evidence.
// derived: { fingerprint_ids: string[], continuity_manifest_ids: string[], scene_clip_ids: string[], derived_object_keys: string[] } (everything produced from the asset).
function planDeletionCascade(policy, { asset_id, tenant_id, trigger, derived = {} } = {}) {
  if (!policy) throw new PolicyError('RETENTION_POLICY_UNRESOLVED');
  if (typeof asset_id !== 'string' || !asset_id || typeof tenant_id !== 'string' || !tenant_id || !['expiry', 'customer_deletion', 'takedown'].includes(trigger)) throw new PolicyError('RETENTION_INPUT_INVALID');
  const ids = (k) => [...new Set(Array.isArray(derived[k]) ? derived[k].filter((x) => typeof x === 'string' && x) : [])].sort();
  const steps = [
    { step: 'revoke_media_asset', target: { asset_id, tenant_id }, note: 'blocks every new release (provider, preview, composition) immediately' },
    { step: 'mark_intake_revoked_then_deleted', target: { asset_id, tenant_id } },
    { step: 'delete_object_bytes', target: { asset_id, tenant_id }, note: 'private object and every derived object key below' },
  ];
  const keys = ids('derived_object_keys'); if (keys.length) steps.push({ step: 'delete_derived_objects', targets: keys });
  const scenes = ids('scene_clip_ids'); if (scenes.length) steps.push({ step: 'detach_scene_clips', targets: scenes, note: 'lineage rows keep ids only; bytes are removed' });
  const manifests = ids('continuity_manifest_ids'); if (manifests.length) steps.push({ step: 'clear_manifest_reference_to_asset', targets: manifests });
  const fps = ids('fingerprint_ids');
  if (fps.length) steps.push(policy.fingerprint_rule === 'delete_with_asset' ? { step: 'delete_fingerprints', targets: fps } : { step: 'retain_fingerprints_with_campaign', targets: fps, note: 'abstract features only; never the media' });
  steps.push({ step: 'write_deletion_evidence', target: { asset_id, tenant_id }, evidence: { trigger, fingerprint_rule: policy.fingerprint_rule, step_count_before_evidence: steps.length } });
  return Object.freeze({ asset_id, tenant_id, trigger, steps: Object.freeze(steps.map((s) => Object.freeze(s))) });
}

// Takedown request record. Immediate effect is recorded as a flag the caller must act on: use is blocked at receipt, before any review.
function createTakedownRequest(policy, { request_id, asset_id, tenant_id, requester_kind, reason_code, received_at, reference } = {}) {
  if (!policy) throw new PolicyError('RETENTION_POLICY_UNRESOLVED');
  if (typeof request_id !== 'string' || !request_id || typeof asset_id !== 'string' || !asset_id || typeof tenant_id !== 'string' || !tenant_id || !REQUESTER_KINDS.includes(requester_kind) || !TAKEDOWN_REASONS.includes(reason_code) || !validDate(received_at)) throw new PolicyError('TAKEDOWN_INPUT_INVALID');
  if (reference !== undefined && (typeof reference !== 'string' || reference.length > 200 || /[\u0000-\u001f]/.test(reference))) throw new PolicyError('TAKEDOWN_INPUT_INVALID');
  return Object.freeze({
    schema: 'takedown-request.v1', request_id, asset_id, tenant_id, requester_kind, reason_code, ...(reference !== undefined ? { reference } : {}),
    received_at: received_at.toISOString(), respond_by: new Date(received_at.getTime() + policy.takedown_response_seconds * 1000).toISOString(),
    state: 'received', block_use_immediately: true, cascade_trigger: 'takedown',
  });
}

module.exports = { CLASSES, BASES, FINGERPRINT_RULES, TAKEDOWN_REASONS, REQUESTER_KINDS, PolicyError, createRetentionPolicy, expiryFor, isExpired, planDeletionCascade, createTakedownRequest };
