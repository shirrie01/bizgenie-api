'use strict';
// BG-ACC-02 integration wiring (SOURCE ONLY, not mounted anywhere). One composition point that assembles the FD-03..FD-10 safeguards from server configuration and injected dependencies.
// FAIL CLOSED: every component reports state 'disabled' | 'open' | 'closed' and returns null when it is not open. A caller must treat a null component as "deny". Nothing here throws on
// bad configuration (the host keeps booting with the feature closed); `strict: true` makes closed-but-enabled components throw instead. Nothing is enabled by default:
//   - quality gate: off unless CREATIVE_QUALITY_GATE_ENABLED === 'true', and then only open with a pinned policy, evidence key, TTL (no default), and an approved pinned roster;
//   - evaluator roster: the shipped config/evaluator-roster.json is EMPTY and unapproved, so it is reported closed until the founder approves identities and pins its digest;
//   - audio licences: open only with a stored-metadata loader injected by the host; the test echo resolver and fixture licences are never created here;
//   - reference provenance: the internal release stamper exists only with injected, host-owned verifiers; otherwise internal release paths stay denied;
//   - retention deletion: never enabled by this module (a founder-approved executor and a separate change are required).
// Customer input never reaches this module: it reads the server environment and server-owned dependencies only.
const { createQualityService } = require('../quality/service');
const { loadRoster } = require('../evaluator-roster');
const { createStoredMetadataResolver, assertProductionLicenceResolver } = require('../media/audioLicence');
const { loadReferenceLifecycleConfig, BUFFERED_UPLOAD_CEILING_BYTES } = require('../reference-lifecycle/config');
const { createInternalReleaseStamper } = require('../reference-lifecycle/releasePaths');

const codeOf = (e) => (e && typeof e.code === 'string' && /^[A-Z0-9_]{3,80}$/.test(e.code) ? e.code : (e && typeof e.message === 'string' && /^[A-Z0-9_]{3,80}$/.test(e.message) ? e.message : 'COMPONENT_INIT_FAILED'));
const part = (state, reason, extra = {}) => Object.freeze({ state, reason, ...extra });

function composeRoster(env, deps) {
  try { const roster = (deps.rosterLoader || loadRoster)({ env }); return { roster, view: part('open', null, { version: roster.version || null, digest: roster.digest || null }) }; }
  catch (e) { return { roster: null, view: part('closed', codeOf(e)) }; }
}
function composeQuality(env, deps, rosterResult) {
  if (!env || env.CREATIVE_QUALITY_GATE_ENABLED !== 'true') return { service: null, view: part('disabled', 'CREATIVE_QUALITY_GATE_DISABLED', { advisory_only: true }) };
  if (!rosterResult.roster) return { service: null, view: part('closed', rosterResult.view.reason, { advisory_only: true }) };
  try {
    const service = createQualityService({ env, policy: deps.qualityPolicy, repository: deps.qualityRepository, evidenceKey: deps.qualityEvidenceKey, roster: rosterResult.roster, clock: deps.clock });
    return service ? { service, view: part('open', null, { advisory_only: true }) } : { service: null, view: part('closed', 'QUALITY_SERVICE_UNAVAILABLE', { advisory_only: true }) };
  } catch (e) { return { service: null, view: part('closed', codeOf(e), { advisory_only: true }) }; }
}
function composeAudio(env, deps) {
  const load = deps.audioLicenceStore && deps.audioLicenceStore.load;
  if (typeof load !== 'function') return { resolver: null, view: part('closed', 'AUDIO_LICENCE_STORE_UNAVAILABLE') };
  try {
    const resolver = createStoredMetadataResolver({ load });
    assertProductionLicenceResolver(resolver, {}, env); // never allowFixture
    return { resolver, view: part('open', null, { fixtures_allowed: false }) };
  } catch (e) { return { resolver: null, view: part('closed', codeOf(e)) }; }
}
function composeReference(env, deps) {
  let config = null, cfgReason = null;
  try { config = loadReferenceLifecycleConfig(env); } catch (e) { cfgReason = codeOf(e); }
  let stamper = null, stampReason = 'RELEASE_PATH_VERIFIERS_UNAVAILABLE';
  if (deps.releaseVerifiers && typeof deps.releaseVerifiers === 'object' && Object.keys(deps.releaseVerifiers).length > 0) {
    try { stamper = createInternalReleaseStamper({ verifiers: deps.releaseVerifiers }); stampReason = null; } catch (e) { stamper = null; stampReason = codeOf(e); }
  }
  // The mounted intake route buffers the whole body; its operational ceiling is 32 MiB regardless of any configured/proposed larger cap (FD-04 proposal is NOT operational).
  const operational = config ? Math.min(config.uploadMaxBytes, BUFFERED_UPLOAD_CEILING_BYTES) : BUFFERED_UPLOAD_CEILING_BYTES;
  return {
    config, stamper,
    view: Object.freeze({
      config: config ? part('open', null, { retention_days: config.retentionDays, retention_days_status: config.proposed.retentionDays.status }) : part('closed', cfgReason),
      internal_release_stamper: stamper ? part('open', null) : part('closed', stampReason),
      retention_deletion: part('disabled', 'RETENTION_DELETION_NOT_AUTHORISED_IN_COMPOSITION', { flag_in_env_ignored: !!config && config.deletionEnabled }),
      upload: Object.freeze({ operational_max_bytes: operational, mounted_ceiling_bytes: BUFFERED_UPLOAD_CEILING_BYTES, configured_cap_bytes: config ? config.uploadMaxBytes : null, configured_cap_operational: false, configured_cap_status: 'proposed_pending_capacity_validation' }),
    }),
  };
}
function composeAssurance({ env = process.env, deps = {}, strict = false } = {}) {
  const roster = composeRoster(env, deps);
  const quality = composeQuality(env, deps, roster);
  const audio = composeAudio(env, deps);
  const reference = composeReference(env, deps);
  const enabledButClosed = [];
  if (quality.view.state === 'closed') enabledButClosed.push('quality:' + quality.view.reason);
  if (strict && enabledButClosed.length) { const err = new Error('ASSURANCE_COMPOSITION_CLOSED'); err.code = 'ASSURANCE_COMPOSITION_CLOSED'; err.reasons = enabledButClosed; throw err; }
  return Object.freeze({
    components: Object.freeze({ qualityService: quality.service, audioLicenceResolver: audio.resolver, internalReleaseStamper: reference.stamper, evaluatorRoster: roster.roster }),
    status: Object.freeze({ quality: quality.view, roster: roster.view, audio_licence: audio.view, reference: reference.view, c5_release_flag_untouched: true }),
  });
}
module.exports = { composeAssurance };
