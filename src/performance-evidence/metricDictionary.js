'use strict';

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

module.exports = { metricDictionary: Object.freeze({ version: VERSION, metrics }), EVIDENCE_CLASSES, permitsEvidenceClass };
