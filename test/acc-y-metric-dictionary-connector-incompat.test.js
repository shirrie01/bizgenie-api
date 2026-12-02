'use strict';

// ACC-01 Lane Y: review condition E2 for Codex PR #290. Additive only.
//
// EXPECTED FAIL-CLOSED BEHAVIOUR (documented, not a defect to "fix" here):
// src/performance-evidence/metricDictionary.js is a static REGISTRY. It is NOT
// a connector dictionary as required by DurableLearningService.ingest
// (src/learning-persistence/service.js, the `measurement_context` check):
//   connector.dictionary = { version, metrics[m].{ unit, attributions[] } }
//   requires dictionary.version === observation.measurement_context.dictionary_version
//            definition.unit === observation.unit
//            definition.attributions.includes(observation.attribution)
// The registry has no `attributions`, uses unit 'currency'/'seconds'/'ratio'
// (Observation.unit is count|gbp|usd|eur), and its version is
// 'metric-dictionary.v1'. Wiring it as connector.dictionary today rejects every
// observation with EVIDENCE_DICTIONARY_REQUIRED. These tests pin that so a later
// wiring change cannot silently pass.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DurableLearningService } = require('../src/learning-persistence/service');
const { Observation } = require('../src/performance-evidence/contract');
const { metricDictionary } = require('../src/performance-evidence/metricDictionary');

const ids = { tenant: 'tenant_a', project: 'project_a', brand: 'brand_a' };
const NOW = new Date('2026-08-20T12:00:00.000Z');

function fixture(dictionary, { metric = 'clicks', unit = 'count', version = metricDictionary.version } = {}) {
  const campaign_id = randomUUID(), variant_id = randomUUID(), dispatch_id = randomUUID(), connection_id = randomUUID();
  const inserts = [];
  const client = {
    async query(sql, args) {
      if (sql.includes('from social_connections')) {
        return { rows: [{ connection_id, tenant_id: ids.tenant, project_id: ids.project, brand_id: ids.brand, platform: 'instagram', account_id: 'acct', status: 'active', expires_at: '2027-01-01T00:00:00.000Z', granted_scopes: ['insights'] }] };
      }
      if (sql.includes('from social_dispatches')) {
        return { rows: [{ dispatch_id, campaign_id, variant_id, published_at: '2026-08-01T00:00:00.000Z' }] };
      }
      if (sql.includes('from campaign_performance_objectives')) return { rows: [{ objective: 'traffic', metric, version: 1 }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('from platform_performance_observations')) return { rows: [] };
      if (sql.startsWith('insert into platform_performance_observations')) { inserts.push(args); return { rows: [] }; }
      assert.fail(`unexpected query: ${sql.slice(0, 80)}`);
    },
  };
  const service = new DurableLearningService({
    enabled: true,
    maxAgeMs: 1000,
    now: () => NOW,
    billingRepository: { withTransaction: (fn) => fn(client) },
    connectors: { instagram: { requiredScopes: ['insights'], verifyObservation: async () => true, dictionary } },
  });
  const input = {
    observation_id: randomUUID(), tenant_id: ids.tenant, project_id: ids.project, brand_id: ids.brand,
    campaign_id, variant_id, publication_id: dispatch_id, objective: 'traffic', platform: 'instagram',
    attribution: 'organic', metric, unit, value: 5,
    period: { from: '2026-08-02T00:00:00.000Z', to: '2026-08-03T00:00:00.000Z' },
    observed_at: '2026-08-10T00:00:00.000Z',
    source: { kind: 'platform_api', source_id: 'src', account_id: 'acct', record_id: 'rec' },
    measurement_context: { dictionary_version: version, attribution_policy: 'policy', audience_ref: null, sample_size: null },
  };
  return { service, connection_id, input, inserts };
}

test('E2 control: a dictionary shaped for the live check is accepted (proves the harness reaches the check)', async () => {
  const dict = { version: 'live-shape.v1', metrics: { clicks: { unit: 'count', attributions: ['organic', 'paid'] } } };
  const f = fixture(dict, { version: 'live-shape.v1' });
  const out = await f.service.ingest(f.connection_id, f.input);
  assert.equal(out.replay, false);
  assert.equal(f.inserts.length, 1);
});

test('E2: the current metricDictionary is REJECTED by the live connector dictionary check (fail closed)', async () => {
  for (const metric of Observation.shape.metric.options) {
    const unit = metric === 'revenue' ? 'gbp' : 'count';
    const f = fixture(metricDictionary, { metric, unit });
    await assert.rejects(
      f.service.ingest(f.connection_id, f.input),
      (e) => e.code === 'EVIDENCE_DICTIONARY_REQUIRED' || e.message === 'EVIDENCE_DICTIONARY_REQUIRED',
      `${metric} must be rejected`,
    );
    assert.equal(f.inserts.length, 0, `${metric} must not be stored`);
  }
});

test('E2: precise incompatibilities of metricDictionary with the connector dictionary contract', () => {
  assert.equal(metricDictionary.version, 'metric-dictionary.v1');
  // 1. No metric carries `attributions`, so `definition.attributions?.includes(...)` is always falsy.
  for (const m of Object.values(metricDictionary.metrics)) assert.equal(m.attributions, undefined, m.id);
  // 2. Revenue unit is 'currency', which is not a valid Observation.unit (count|gbp|usd|eur).
  const validUnits = Observation.shape.unit.options;
  assert.equal(metricDictionary.metrics.revenue.unit, 'currency');
  assert.ok(!validUnits.includes('currency'));
  // 3. Units seconds/ratio also have no Observation.unit equivalent (and are not verifiable metrics today).
  for (const id of ['watch_time_seconds', 'completion_rate']) assert.ok(!validUnits.includes(metricDictionary.metrics[id].unit), id);
  // 4. Only non-currency count metrics even have a unit match.
  const unitMatches = Object.values(metricDictionary.metrics).filter((m) => validUnits.includes(m.unit)).map((m) => m.id);
  assert.ok(!unitMatches.includes('revenue') && !unitMatches.includes('value'));
});

test('E2: a registry with attributions but the wrong revenue unit is still rejected (no partial wiring passes)', async () => {
  const withAttributions = {
    version: metricDictionary.version,
    metrics: Object.fromEntries(Object.entries(metricDictionary.metrics).map(([k, m]) => [k, { ...m, attributions: ['organic', 'paid'] }])),
  };
  const rev = fixture(withAttributions, { metric: 'revenue', unit: 'gbp' });
  await assert.rejects(rev.service.ingest(rev.connection_id, rev.input), (e) => /EVIDENCE_DICTIONARY_REQUIRED/.test(`${e.code}${e.message}`));
  // Count metrics would pass once attributions exist: so attributions AND a unit mapping are both required.
  const ok = fixture(withAttributions);
  assert.equal((await ok.service.ingest(ok.connection_id, ok.input)).replay, false);
});
