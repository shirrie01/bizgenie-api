'use strict';

// ACC-01 review condition E1 (additive; Codex-owned metricDictionary.js untouched).
//
// Maps the C4 evidence-class names to the existing code labels, one to one.
// docs/launch/BG_CREATIVE_INTELLIGENCE_02_ARCHITECTURE.md says the existing
// labels are the source of truth and C4 names must map onto them, not form a
// second parallel vocabulary.
//
//   provider_verified      <-> PLATFORM_VERIFIED
//   customer_attested      <-> CUSTOMER_ATTESTED
//   simulated              <-> SIMULATED
//   estimated_suitability  <-> (no existing label). NEW, UNMAPPABLE until the
//                              founder decides. The mapper fails closed on it.
//
// Nothing consumes this module today. It is a registry only.

const C4_TO_LEGACY = Object.freeze({
  provider_verified: 'PLATFORM_VERIFIED',
  customer_attested: 'CUSTOMER_ATTESTED',
  simulated: 'SIMULATED',
});

const LEGACY_TO_C4 = Object.freeze(Object.fromEntries(
  Object.entries(C4_TO_LEGACY).map(([c4, legacy]) => [legacy, c4]),
));

// Documented, not mapped. Founder decision required.
const UNMAPPED_NEW_CLASSES = Object.freeze(['estimated_suitability']);

class EvidenceClassMappingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EvidenceClassMappingError';
    this.code = 'EVIDENCE_CLASS_UNMAPPED';
  }
}

function own(map, key) {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined;
}

function toLegacyLabel(c4Class) {
  const legacy = own(C4_TO_LEGACY, c4Class);
  if (legacy === undefined) {
    throw new EvidenceClassMappingError(
      UNMAPPED_NEW_CLASSES.includes(c4Class)
        ? 'estimated_suitability is advisory and has no canonical observation label'
        : 'Unknown evidence class',
    );
  }
  return legacy;
}

function toC4Class(legacyLabel) {
  const c4 = own(LEGACY_TO_C4, legacyLabel);
  if (c4 === undefined) throw new EvidenceClassMappingError('Unknown evidence label');
  return c4;
}

module.exports = Object.freeze({
  C4_TO_LEGACY,
  LEGACY_TO_C4,
  UNMAPPED_NEW_CLASSES,
  EvidenceClassMappingError,
  toLegacyLabel,
  toC4Class,
});
