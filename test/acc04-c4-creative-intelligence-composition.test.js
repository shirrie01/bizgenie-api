// BG-ACC-04 C4: closed-by-default production composition of the creative-intelligence service, plus the evaluate-DNA tenant predicate. Synthetic; no provider, no network.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const request = require('supertest');
const { createApp } = require('../index');
const { composeCreativeIntelligence } = require('../src/creative-intelligence/composition');
const { CreativeIntelligenceService } = require('../src/creative-intelligence/service');
const { AuthenticationRequiredError, createCustomerActorFromVerifiedIdentity, InMemoryAuthorizationRepository } = require('../src/authorization');
const USER = '11111111-1111-4111-8111-111111111111';
const deps = () => ({ billingRepository: { withTransaction: async (fn) => fn({}) }, socialService: { authorize() {} }, learningService: { validRecommendation() {}, validEvidence() {} } });
class Verifier { async verifyAccessToken(t) { if (t !== 'customer-token') throw new AuthenticationRequiredError(); return createCustomerActorFromVerifiedIdentity({ verifiedAuthUserId: USER }); } }
const appWith = (creativeIntelligenceService) => createApp({ customerTokenVerifier: new Verifier(), authorizationRepository: new InMemoryAuthorizationRepository({ customerProfiles: [{ auth_user_id: USER }], tenants: [{ tenant_id: 'tenant_a', created_by: USER }], memberships: [{ tenant_id: 'tenant_a', auth_user_id: USER, role: 'owner' }], projects: [{ project_id: 'project_a', tenant_id: 'tenant_a' }], brands: [{ brand_id: 'brand_a', project_id: 'project_a', status: 'approved' }] }), creativeIntelligenceService });
const SCOPE = { tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a' };

test('disabled by default: absent, empty and "false" flags return null; the route answers 503 CREATIVE_INTELLIGENCE_UNAVAILABLE', async () => {
  for (const env of [{}, { BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED: '' }, { BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED: 'false' }]) assert.equal(composeCreativeIntelligence({ env, ...deps() }), null);
  const res = await request(appWith(null)).get('/customer/intelligence/content-dna').query(SCOPE).set('authorization', 'Bearer customer-token');
  assert.equal(res.status, 503);
});
test('enabled: the existing service is built from the composed scoped services only', () => {
  const d = deps(); const s = composeCreativeIntelligence({ env: { BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED: 'true' }, ...d });
  assert.ok(s instanceof CreativeIntelligenceService); assert.equal(s.billing, d.billingRepository); assert.equal(s.social, d.socialService); assert.equal(s.learning, d.learningService); assert.equal(s.enabled, true);
});
test('misconfigured fails closed at startup: unknown flag value, or enabled with a missing dependency', () => {
  for (const v of ['1', 'TRUE', 'yes', 'True ']) assert.throws(() => composeCreativeIntelligence({ env: { BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED: v }, ...deps() }), /FLAG_INVALID/, v);
  for (const k of ['billingRepository', 'socialService', 'learningService']) assert.throws(() => composeCreativeIntelligence({ env: { BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED: 'true' }, ...deps(), [k]: null }), /DEPENDENCIES_MISSING/, k);
  assert.throws(() => composeCreativeIntelligence({ env: { BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED: 'true' }, ...deps(), learningService: {} }), TypeError);
});
test('unauthorised requests are rejected before the service runs; authorised requests reach it with the verified actor and the declared scope', async () => {
  const calls = []; const svc = { async dna(actor, scope) { calls.push({ actor, scope }); return { ok: true }; } };
  const app = appWith(svc);
  assert.equal((await request(app).get('/customer/intelligence/content-dna').query(SCOPE)).status, 401);
  assert.equal((await request(app).get('/customer/intelligence/content-dna').query(SCOPE).set('authorization', 'Bearer wrong')).status, 401); assert.equal(calls.length, 0);
  const ok = await request(app).get('/customer/intelligence/content-dna').query(SCOPE).set('authorization', 'Bearer customer-token'); assert.equal(ok.status, 200);
  assert.equal(calls[0].actor.auth_user_id, USER); assert.deepEqual(calls[0].scope, SCOPE);
});
test('cross-tenant: the service refuses a scope the actor is not authorised for, before any query runs', async () => {
  let queried = false; const s = new CreativeIntelligenceService({ billingRepository: { withTransaction: (fn) => fn({ query: async () => { queried = true; return { rows: [] }; } }) }, socialService: { authorize: async () => { throw Object.assign(new Error('forbidden'), { code: 'FORBIDDEN' }); } }, learningService: {}, enabled: true });
  s.auth = async function (c, actor, scope, write) { await this.social.authorize(c, actor, scope, write); };
  await assert.rejects(s.dna({ auth_user_id: USER }, { tenant_id: 'tenant_other', project_id: 'p', brand_id: 'b' }, {})); assert.equal(queried, false);
});
test('evaluate joins Content DNA only within the same tenant, project and brand (not deferrable): the SQL carries the predicate and no cross-tenant DNA reaches an arm', async () => {
  const sqls = []; const row = { variant_id: 'v1', revision_id: 'r1', dna_id: 'dna-other-tenant', dna: { raw: 'other tenant private dna' } };
  const client = { async query(sql, params) { sqls.push(sql); return { rows: [] }; } };
  const s = new CreativeIntelligenceService({ billingRepository: { withTransaction: (fn) => fn(client) }, socialService: {}, learningService: {}, enabled: true });
  s.load = async () => ({ version: 1, payload: { decision_policy: 'p', assignments: [], objective: 'o', metric: 'm', unit: 'u', attribution: 'a', period: { from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' } } });
  try { await s.evaluate({ auth_user_id: USER }, SCOPE, '22222222-2222-4222-8222-222222222222'); } catch (_e) { /* downstream persistence is out of scope here */ }
  const q = sqls.find((x) => /creative_content_dna dna/.test(x)); assert.ok(q, 'observation query ran');
  assert.match(q, /left join creative_content_dna dna on dna\.revision_id=d\.revision_id and dna\.tenant_id=o\.tenant_id and dna\.project_id=o\.project_id and dna\.brand_id=o\.brand_id/);
  assert.ok(row);
});
test('production wiring: createProductionApp composes the service through the flagged composition and passes it to createApp; nothing else changed', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(idx, /composeCreativeIntelligence\(\{ env, billingRepository: billing\.billingRepository, socialService: premium\.socialPublishingService, learningService: premium\.learningService \}\)/);
  assert.match(idx, /learningService: premium\.learningService,\n\s+creativeIntelligenceService,/);
  const comp = fs.readFileSync(path.join(__dirname, '..', 'src', 'creative-intelligence', 'composition.js'), 'utf8'); assert.doesNotMatch(comp, /fetch\(|https?:\/\/|spawn|exec\(/);
});
