'use strict';
// Test support (lane B-2): SYNTHETIC trust fixtures for quality evidence (FD-08 roster, FD-09 expiry). These identities are labelled synthetic and are NOT an evaluator approval;
// the production roster (config/evaluator-roster.json) is empty and unapproved.
const { createRoster, rosterDigest } = require('../../src/evaluator-roster');
const { CRITERIA, CEILING } = require('../../src/quality/creativeAcceptance');
const FAR_PAST = '2020-01-01T00:00:00Z', FAR_FUTURE = '2100-01-01T00:00:00Z';
const DISC = { human: 'role', model: 'model_id', deterministic: 'checker_version' };
const DEFAULT_IDENTITIES = Object.freeze([
  { kind: 'human', id: 'r1', role: 'x' }, { kind: 'human', id: 'r', role: 'x' }, { kind: 'human', id: 'reviewer-1', role: 'brand_reviewer' }, { kind: 'human', id: 'synthetic-reviewer', role: 'brand_reviewer' },
  // no model identity: the immutable ceiling allows a model for no criterion, so a roster cannot list one (validateRosterDocument refuses it)
  { kind: 'deterministic', id: 'checker-1', checker_version: '1.0.0' }, { kind: 'deterministic', id: 'synthetic-checker', checker_version: '1.0.0' }, { kind: 'deterministic', id: 'c', checker_version: '1' },
]);
function rosterDoc(identities = DEFAULT_IDENTITIES, over = {}) {
  const evaluators = identities.map((i) => ({ id: i.id, kind: i.kind, [DISC[i.kind]]: i[DISC[i.kind]], allowed_criteria: CRITERIA.filter((c) => CEILING[c].includes(i.kind)), valid_from: FAR_PAST, valid_until: FAR_FUTURE, status: 'active', ...(i.entry || {}) }));
  return { schema: 'bg-evaluator-roster.v1', version: 'synthetic-roster.v1', status: 'approved', approved_by_ref: 'synthetic-not-a-founder-approval', evaluators, ...over };
}
const rosterFor = (identities, over) => { const doc = rosterDoc(identities, over); return createRoster(doc, { pinnedVersion: doc.version, pinnedSha256: rosterDigest(doc) }); };
const syntheticRoster = () => rosterFor(DEFAULT_IDENTITIES);
const TTL_ENV = Object.freeze({ CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS: '900' });
// Validity window around `now`: issued one minute ago, lives for `ttl` seconds from issue (within the 900 s test TTL).
const validity = (now = new Date(), { lead = 60, ttl = 600 } = {}) => ({ issued_at: new Date(now.getTime() - lead * 1000).toISOString(), expires_at: new Date(now.getTime() - lead * 1000 + ttl * 1000).toISOString() });
module.exports = { rosterDoc, rosterFor, syntheticRoster, DEFAULT_IDENTITIES, TTL_ENV, validity, FAR_PAST, FAR_FUTURE };
