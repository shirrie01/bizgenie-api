'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLearningContextProvider } = require('../src/learning-persistence/quoteContextProvider');
const { createGrowthReadModel } = require('../src/creative-intelligence/growth');
const { createCreativeIntelligenceService } = require('../src/creative-intelligence/service');
const { metricDictionary, EVIDENCE_CLASSES, permitsEvidenceClass } = require('../src/performance-evidence/metricDictionary');
const { DurableLearningService } = require('../src/learning-persistence/service');
const { Observation } = require('../src/performance-evidence/contract');

test('intelligence factories remain off unless explicitly enabled and require their scoped dependencies', () => {
  const billingRepository = { withTransaction() {} };
  const socialService = { authorize() {} };
  const learningService = { validRecommendation() {}, validEvidence() {} };
  for (const create of [createLearningContextProvider, createGrowthReadModel, createCreativeIntelligenceService]) {
    assert.equal(create(), null);
    assert.equal(create({ enabled: 'true' }), null);
    assert.throws(() => create({ enabled: true }), TypeError);
  }
  assert.equal(createGrowthReadModel({ enabled: true, billingRepository }).billing, billingRepository);
  const intelligence = createCreativeIntelligenceService({ enabled: true, billingRepository, socialService, learningService });
  assert.equal(intelligence.social, socialService);
  assert.equal(intelligence.learning, learningService);
});

test('quote lookup uses the scoped objective and revalidates approved evidence in the caller transaction', async () => {
  const scope = { tenant_id: 'tenant', project_id: 'project', brand_id: 'brand' };
  const actor = { kind: 'customer', auth_user_id: 'synthetic' };
  let withdrawn = false;
  const client = {
    async query(sql, args) {
      if (sql.includes('from campaign_performance_objectives')) {
        assert.deepEqual(args, ['campaign', 'tenant', 'project', 'brand']);
        return { rows: [{ objective: 'traffic' }] };
      }
      assert.match(sql, /f\.decision='accepted'/);
      assert.deepEqual(args, ['tenant', 'project', 'brand', 'traffic']);
      return { rows: [{ recommendation_id: 'r', feedback_version: 2, payload: { metric: 'clicks', previous_value: 1, current_value: 3 } }] };
    },
  };
  const service = new DurableLearningService({ enabled: true, maxAgeMs: 1000 });
  service.auth = async (connection, principal, requested) => {
    assert.equal(connection, client);
    assert.equal(principal, actor);
    assert.deepEqual(requested, scope);
  };
  service.validRecommendation = async (connection, row) => {
    assert.equal(connection, client);
    assert.equal(row.recommendation_id, 'r');
    return !withdrawn;
  };
  const provider = createLearningContextProvider({ enabled: true, learningService: service });
  const request = { actor, scope, campaignId: 'campaign' };
  assert.deepEqual((await provider(client, request)).recommendation_ids, ['r']);
  withdrawn = true;
  assert.deepEqual((await provider(client, request)).recommendation_ids, []);
});

test('dictionary leaves existing verified metrics unchanged and cannot promote evidence classes', () => {
  assert.equal(metricDictionary.version, 'metric-dictionary.v1');
  const verified = Object.keys(metricDictionary.metrics).filter((id) => permitsEvidenceClass(id, 'provider_verified'));
  assert.deepEqual(verified, Observation.shape.metric.options);
  for (const source of EVIDENCE_CLASSES) {
    for (const target of EVIDENCE_CLASSES.filter((entry) => entry !== source)) {
      assert.equal(permitsEvidenceClass('clicks', source, target), false);
    }
  }
  assert.equal(permitsEvidenceClass('watch_time_seconds', 'customer_attested'), true);
  assert.equal(permitsEvidenceClass('watch_time_seconds', 'provider_verified'), false);
  assert.equal(permitsEvidenceClass('constructor', 'provider_verified'), false);
  assert.ok(Object.values(metricDictionary.metrics).every((entry) => entry.platforms_supported.length === 0));
});

test('existing intelligence router preserves disabled services and passes the requested scope to enabled services', async () => {
  const express = require('express');
  const request = require('supertest');
  const { createCreativeIntelligenceRouter } = require('../src/creative-intelligence/router');
  const { endpoints } = require('../docs/contracts/acc-01/intelligence-read.json');
  const actor = { kind: 'customer' };
  const auth = { verifyAccessToken: async () => actor };
  const scope = { tenant_id: 'tenant', project_id: 'project', brand_id: 'brand' };

  const off = express().use('/customer/intelligence', createCreativeIntelligenceRouter({ tokenVerifier: auth }));
  for (const route of endpoints) {
    await request(off).get(route.path).set('Authorization', 'Bearer synthetic').query(scope).expect(503);
  }

  const read = (version, field) => async (principal, requested) => {
    assert.equal(principal, actor);
    assert.deepEqual(requested, scope);
    return { contract_version: version, [field]: [], next_cursor: null };
  };
  const on = express().use('/customer/intelligence', createCreativeIntelligenceRouter({
    tokenVerifier: auth,
    service: {
      dna: read(endpoints[0].response_version, 'dna'),
      list: read(endpoints[1].response_version, 'experiments'),
    },
    growth: { read: read(endpoints[2].response_version, 'records') },
  }));
  for (const route of endpoints) {
    const result = await request(on).get(route.path).set('Authorization', 'Bearer synthetic').query(scope).expect(200);
    assert.equal(result.body.contract_version, route.response_version);
  }
});
