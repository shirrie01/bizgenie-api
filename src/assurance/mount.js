'use strict';
// BG-ACC-02 source-only mounting helper. Called once from createProductionApp. It composes the assurance components from the SERVER environment with NO injected dependencies,
// so every component the founder has not yet approved (roster identities, evidence TTL, licence store, release verifiers) stays closed. It registers no route and passes nothing to createApp:
// the result is returned to the host as `assurance` for the future wiring that needs approval (A-03 and the founder decisions listed in the approval packets).
// ASSURANCE_COMPOSITION_STRICT === 'true' (exact string; default off) makes startup fail when the quality gate is enabled but closed. It never enables anything.
const { composeAssurance } = require('./composition');
function mountAssurance({ env = process.env, logger = console, deps = {} } = {}) {
  const strict = !!env && env.ASSURANCE_COMPOSITION_STRICT === 'true';
  const assurance = composeAssurance({ env, deps, strict }); // throws ASSURANCE_COMPOSITION_CLOSED only in strict mode
  const s = assurance.status;
  // Reason codes only: no secret, key, path or message is logged.
  logger && typeof logger.log === 'function' && logger.log('assurance composition', JSON.stringify({ quality: [s.quality.state, s.quality.reason], roster: [s.roster.state, s.roster.reason], audio_licence: [s.audio_licence.state, s.audio_licence.reason], release_stamper: s.reference.internal_release_stamper.state, retention_deletion: s.reference.retention_deletion.state, upload_operational_max_bytes: s.reference.upload.operational_max_bytes }));
  return assurance;
}
module.exports = { mountAssurance };
