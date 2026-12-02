'use strict';

// ACC-01 Lane Y: review conditions E1 and E3 for Codex PR #290. Additive only.
const test = require('node:test');
const assert = require('node:assert/strict');
const map = require('../src/performance-evidence/evidenceClassMap');
const { metricDictionary, EVIDENCE_CLASSES, permitsEvidenceClass } = require('../src/performance-evidence/metricDictionary');

test('E1: mapping is frozen and one-to-one', () => {
  assert.ok(Object.isFrozen(map));
  assert.ok(Object.isFrozen(map.C4_TO_LEGACY));
  assert.ok(Object.isFrozen(map.LEGACY_TO_C4));
  assert.ok(Object.isFrozen(map.UNMAPPED_NEW_CLASSES));
  assert.deepEqual({ ...map.C4_TO_LEGACY }, {
    provider_verified: 'PLATFORM_VERIFIED',
    customer_attested: 'CUSTOMER_ATTESTED',
    simulated: 'SIMULATED',
  });
  const legacy = Object.values(map.C4_TO_LEGACY);
  assert.equal(new Set(legacy).size, legacy.length);
  for (const [c4, label] of Object.entries(map.C4_TO_LEGACY)) {
    assert.equal(map.toLegacyLabel(c4), label);
    assert.equal(map.toC4Class(label), c4);
  }
  assert.throws(() => { 'use strict'; map.C4_TO_LEGACY.simulated = 'PLATFORM_VERIFIED'; }, TypeError);
});

test('E1: every dictionary class is either mapped or explicitly documented as unmapped', () => {
  for (const cls of EVIDENCE_CLASSES) {
    const mapped = Object.hasOwn(map.C4_TO_LEGACY, cls);
    assert.equal(mapped, !map.UNMAPPED_NEW_CLASSES.includes(cls), cls);
  }
  assert.deepEqual([...map.UNMAPPED_NEW_CLASSES], ['estimated_suitability']);
});

test('E1: estimated_suitability fails closed in both directions', () => {
  assert.throws(() => map.toLegacyLabel('estimated_suitability'), map.EvidenceClassMappingError);
  assert.throws(() => map.toLegacyLabel('estimated_suitability'), /founder decision/);
  assert.throws(() => map.toC4Class('ESTIMATED_SUITABILITY'), map.EvidenceClassMappingError);
});

test('E1: unknown values throw, including prototype keys and non-strings', () => {
  for (const bad of ['', 'verified', 'PLATFORM_VERIFIED', 'constructor', '__proto__', 'toString', 'hasOwnProperty', null, undefined, 1, {}, []]) {
    assert.throws(() => map.toLegacyLabel(bad), map.EvidenceClassMappingError, String(bad));
  }
  for (const bad of ['', 'provider_verified', 'platform_verified', 'constructor', '__proto__', null, undefined, 1, {}]) {
    assert.throws(() => map.toC4Class(bad), map.EvidenceClassMappingError, String(bad));
  }
});

test('E1: no class can be upgraded by mapping or by round trip', () => {
  // Round trip is the identity, so a mapping can never move a class to another.
  for (const cls of Object.keys(map.C4_TO_LEGACY)) assert.equal(map.toC4Class(map.toLegacyLabel(cls)), cls);
  // Distinct inputs never collapse onto one output.
  const outs = Object.keys(map.C4_TO_LEGACY).map(map.toLegacyLabel);
  assert.equal(new Set(outs).size, outs.length);
  // The dictionary refuses every cross-class request for every metric.
  for (const metric of Object.keys(metricDictionary.metrics)) {
    for (const from of EVIDENCE_CLASSES) {
      for (const to of EVIDENCE_CLASSES.filter((c) => c !== from)) {
        assert.equal(permitsEvidenceClass(metric, from, to), false, `${metric}:${from}->${to}`);
      }
    }
  }
  // Lower classes can never be reached as provider_verified for non-verified metrics.
  for (const [id, m] of Object.entries(metricDictionary.metrics)) {
    if (!m.allowed_source_classes.includes('provider_verified')) {
      assert.equal(permitsEvidenceClass(id, 'provider_verified'), false, id);
    }
  }
});

test('E3: platforms_supported is empty, so provider_verified is unreachable for every metric today (fail closed)', () => {
  const entries = Object.values(metricDictionary.metrics);
  assert.ok(entries.length > 0);
  // The empty list means "not yet declared (X list UNRESOLVED)", never "supported everywhere".
  for (const m of entries) assert.deepEqual([...m.platforms_supported], []);
  const claimsVerified = entries.filter((m) => m.allowed_source_classes.includes('provider_verified'));
  assert.ok(claimsVerified.length > 0, 'metrics that nominally allow provider_verified exist');
  // Fail-closed consumer rule: provider_verified is reachable only when the
  // class is allowed AND at least one platform is declared. Today: never.
  const reachable = (m) => m.allowed_source_classes.includes('provider_verified') && m.platforms_supported.length > 0;
  assert.deepEqual(entries.filter(reachable).map((m) => m.id), []);
  // Guards against silently populating the list (e.g. with X) without a founder decision.
  for (const m of entries) assert.ok(!m.platforms_supported.includes('x'));
});
