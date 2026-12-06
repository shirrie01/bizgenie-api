'use strict';

const { Observation } = require('./contract');

const VERSION = 'metric-dictionary.v1';
const EVIDENCE_CLASSES = Object.freeze(['provider_verified', 'customer_attested', 'estimated_suitability', 'simulated']);
const definitions = {
  reach: ['count', 'Distinct accounts reached'],
  views: ['count', 'Platform-defined view events'],
  impressions: ['count', 'Times content was displayed'],
  clicks: ['count', 'Click events'],
  leads: ['count', 'Recorded lead events'],
  conversions: ['count', 'Recorded conversion events'],
  sales: ['count', 'Recorded sales events'],
  revenue: ['currency', 'Recorded revenue in the source currency'],
  enquiries: ['count', 'Customer-recorded enquiries'],
  value: ['currency', 'Customer-recorded monetary value'],
  watch_time_seconds: ['seconds', 'Total recorded viewing time in seconds'],
  completion_rate: ['ratio', 'Fraction of counted starts that completed'],
  likes: ['count', 'Like events'],
  comments: ['count', 'Comment events'],
  shares: ['count', 'Share events'],
  saves: ['count', 'Save events'],
  reactions: ['count', 'Reaction events'],
  profile_visits: ['count', 'Profile visits'],
  replies: ['count', 'Reply events'],
  link_clicks: ['count', 'Link click events'],
  subscriber_conversions: ['count', 'Recorded subscription conversions'],
};

const existingVerifiedMetrics = new Set(['reach', 'views', 'impressions', 'clicks', 'leads', 'conversions', 'sales', 'revenue']);
const metrics = Object.freeze(Object.fromEntries(Object.entries(definitions).map(([id, [unit, definition]]) => {
  const allowed = ['customer_attested', 'simulated'];
  // Existing canonical observations accept the existing outcome metrics. A new
  // dictionary entry cannot grant a connector permission to verify a metric.
  if (existingVerifiedMetrics.has(id)) allowed.unshift('provider_verified');
  return [id, Object.freeze({
    id, unit, definition,
    allowed_source_classes: Object.freeze(allowed),
    platforms_supported: Object.freeze([]),
  })];
})));

function permitsEvidenceClass(metric, sourceClass, requestedClass = sourceClass) {
  return sourceClass === requestedClass &&
    Object.hasOwn(metrics, metric) &&
    metrics[metric].allowed_source_classes.includes(sourceClass);
}

function connectorSupportsMeasurement(dictionary, observation) {
  if (!dictionary ||
      dictionary.version !== observation.measurement_context?.dictionary_version) return false;
  const metric = Object.hasOwn(metrics, observation.metric) ? metrics[observation.metric] : null;
  const declared = Object.hasOwn(dictionary.metrics ?? {}, observation.metric)
    ? dictionary.metrics[observation.metric] : null;
  const unit = observation.unit;
  const validUnit = metric?.unit === 'currency'
    ? Observation.shape.unit.options.includes(unit) && unit !== 'count'
    : metric?.unit === unit;
  return validUnit && declared?.unit === unit &&
    Observation.shape.attribution.options.includes(observation.attribution) &&
    Array.isArray(declared.attributions) && declared.attributions.includes(observation.attribution);
}

// Derives the connector-shaped dictionary consumed by DurableLearningService
// ({ version, metrics[m].{ unit, attributions[] } }) from the canonical registry.
// Only metrics that the canonical Observation contract can carry as
// provider_verified are emitted (never the attested/engagement-only metrics),
// units come from Observation.unit, and revenue requires one explicit currency.
function connectorDictionary({ revenueUnit } = {}) {
  const currencies = Observation.shape.unit.options.filter((u) => u !== 'count');
  if (!currencies.includes(revenueUnit)) throw new TypeError('connectorDictionary requires revenueUnit of ' + currencies.join('|'));
  const attributions = Object.freeze([...Observation.shape.attribution.options]);
  const verifiable = Observation.shape.metric.options.filter((id) => permitsEvidenceClass(id, 'provider_verified'));
  return Object.freeze({
    version: VERSION,
    metrics: Object.freeze(Object.fromEntries(verifiable.map((id) => [id, Object.freeze({
      unit: metrics[id].unit === 'currency' ? revenueUnit : metrics[id].unit,
      attributions,
    })]))),
  });
}

module.exports = { metricDictionary: Object.freeze({ version: VERSION, metrics }), EVIDENCE_CLASSES, permitsEvidenceClass, connectorSupportsMeasurement, connectorDictionary };
