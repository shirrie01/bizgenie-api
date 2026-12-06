'use strict';
// ACC11: closes REMAINING_DEFECTS #3 using the canonical registry. Additive; the
// ACC-01 incompatibility tests still pin that the raw registry is not a connector dictionary.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Observation } = require('../src/performance-evidence/contract');
const { metricDictionary, connectorDictionary, connectorSupportsMeasurement, permitsEvidenceClass } = require('../src/performance-evidence/metricDictionary');

const obs = (metric, unit, attribution = 'organic', version = metricDictionary.version) => ({ metric, unit, attribution, measurement_context: { dictionary_version: version } });

test('derived dictionary covers exactly the canonical provider-verifiable metrics with canonical units', () => {
  const d = connectorDictionary({ revenueUnit: 'gbp' });
  assert.equal(d.version, metricDictionary.version);
  assert.deepEqual(Object.keys(d.metrics).sort(), [...Observation.shape.metric.options].sort());
  for (const [id, m] of Object.entries(d.metrics)) {
    assert.equal(m.unit, id === 'revenue' ? 'gbp' : 'count', id);
    assert.ok(Observation.shape.unit.options.includes(m.unit));
    assert.deepEqual([...m.attributions], ['organic', 'paid']);
  }
});

test('no unsupported or attested-only metric is ever provider-verifiable through the derived dictionary', () => {
  const d = connectorDictionary({ revenueUnit: 'eur' });
  for (const id of ['enquiries', 'value', 'watch_time_seconds', 'completion_rate', 'likes', 'comments', 'shares', 'saves', 'reactions', 'profile_visits', 'replies', 'link_clicks', 'subscriber_conversions']) {
    assert.equal(Object.hasOwn(d.metrics, id), false, id);
    assert.equal(permitsEvidenceClass(id, 'provider_verified'), false, id);
    assert.equal(connectorSupportsMeasurement(d, obs(id, 'count')), false, id);
  }
});

test('connector check accepts the right unit/attribution and fails closed otherwise', () => {
  const d = connectorDictionary({ revenueUnit: 'usd' });
  for (const id of Observation.shape.metric.options) {
    const unit = id === 'revenue' ? 'usd' : 'count';
    for (const a of ['organic', 'paid']) assert.equal(connectorSupportsMeasurement(d, obs(id, unit, a)), true, `${id}/${a}`);
  }
  assert.equal(connectorSupportsMeasurement(d, obs('revenue', 'gbp')), false, 'wrong currency');
  assert.equal(connectorSupportsMeasurement(d, obs('revenue', 'count')), false);
  assert.equal(connectorSupportsMeasurement(d, obs('clicks', 'gbp')), false);
  assert.equal(connectorSupportsMeasurement(d, obs('clicks', 'count', 'influencer')), false);
  assert.equal(connectorSupportsMeasurement(d, obs('clicks', 'count', 'organic', 'metric-dictionary.v0')), false);
  assert.equal(connectorSupportsMeasurement(null, obs('clicks', 'count')), false);
});

test('revenue currency must be explicit and valid; the result is immutable', () => {
  for (const bad of [undefined, 'count', 'currency', 'GBP', '', 'jpy']) assert.throws(() => connectorDictionary({ revenueUnit: bad }), TypeError, String(bad));
  assert.throws(() => connectorDictionary(), TypeError);
  const d = connectorDictionary({ revenueUnit: 'gbp' });
  assert.ok(Object.isFrozen(d) && Object.isFrozen(d.metrics) && Object.isFrozen(d.metrics.clicks));
});
