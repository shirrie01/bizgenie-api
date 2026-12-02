'use strict';
// Test support (lane H): one in-memory "world" for the offline founder journey. Every repository is the production in-memory
// implementation behind the REAL express app (createApp); no PostgreSQL, no provider, no Stripe, no publication connector.
const request = require('supertest');
const { createApp } = require('../../../index');
const { AuthenticationRequiredError, createCustomerActorFromVerifiedIdentity } = require('../../../src/authorization');
const { InMemoryCustomerWorkspaceRepository } = require('../../../src/customer-workspace');
const { InMemoryBrandBrainRepository } = require('../../../src/brand-brain');
const { InMemoryWorkspaceOnboardingRepository } = require('../../../src/workspace-onboarding');
const { InMemoryCampaignRepository, InMemoryPreviewRegistry, InMemoryGoalRecommendationRegistry } = require('../../../src/campaigns');
const { hashIntent } = require('../../../src/billing');
const { WorkspaceBackedAuthorizationRepository } = require('./workspaceAuthorization');
const { createIntakeWorld } = require('./intakeWorld');
const { createBillingWorld } = require('./billingWorld');
const { createQualityWorld } = require('./qualityWorld');
const { createCreativeWorld } = require('./creativeWorld');
const { FIXED_NOW, uuidSequence, clock } = require('./determinism');

const FOUNDER_ID = '11111111-1111-4111-8111-111111111111';
const FOREIGN_ID = '22222222-2222-4222-8222-222222222222';
// '<who>' is a refreshed session (carries the trusted workspace scope once provisioned); '<who>-fresh' is the pre-refresh token used only to bootstrap.
const TOKENS = Object.freeze({ founder: 'synthetic-founder-session', 'founder-fresh': 'synthetic-founder-fresh', foreign: 'synthetic-foreign-session', 'foreign-fresh': 'synthetic-foreign-fresh' });
const SILENT = { info() {}, warn() {}, error() {} };

function createWorld({ nowIso = FIXED_NOW, quality = {} } = {}) {
  const now = clock(nowIso); const campaignIds = uuidSequence(0xca); const qualityIds = uuidSequence(0x9a);
  const workspaces = new InMemoryCustomerWorkspaceRepository();
  const brandBrainRepository = new InMemoryBrandBrainRepository();
  const authorizationRepository = new WorkspaceBackedAuthorizationRepository(workspaces);
  const previewRegistry = new InMemoryPreviewRegistry({ now, idFactory: uuidSequence(0xb7) });
  const campaignRepository = new InMemoryCampaignRepository({
    now, idFactory: campaignIds, authorize: async () => true,
    resolvePreviewReceipt: (...a) => previewRegistry.resolvePreviewReceipt(...a), validatePreview: (...a) => previewRegistry.validatePreview(...a),
    // Same shape as the Postgres adapter's snapshot, sourced from the in-memory Brand Brain (approved only).
    captureBrandSnapshot: async (context, brandId) => {
      const brain = brandBrainRepository.getByProjectAndBrand(context.project_id, brandId); if (!brain || brain.metadata.status !== "approved") return null;
      const snapshot = { brand_id: brain.brand_id, project_id: brain.project_id, name: brain.name, metadata: { version: brain.metadata.version, status: brain.metadata.status } };
      for (const k of ['identity', 'voice', 'audience', 'commercial', 'competitors', 'visual']) if (brain[k] != null) snapshot[k] = brain[k];
      return { brand_snapshot_id: campaignIds(), tenant_id: context.tenant_id, project_id: context.project_id, brand_id: brandId, source_version: brain.metadata.version, source_updated_at: new Date(brain.metadata.updated_at).toISOString(), source_schema_version: 'brand-brain.v1', snapshot, snapshot_hash: hashIntent(snapshot), captured_at: now().toISOString() };
    },
  });
  const scopes = {};
  const tokenVerifier = { async verifyAccessToken(token) {
    const id = [TOKENS.founder, TOKENS['founder-fresh']].includes(token) ? FOUNDER_ID : [TOKENS.foreign, TOKENS['foreign-fresh']].includes(token) ? FOREIGN_ID : null;
    if (!id) throw new AuthenticationRequiredError();
    const fresh = token === TOKENS['founder-fresh'] || token === TOKENS['foreign-fresh'];
    return createCustomerActorFromVerifiedIdentity({ verifiedAuthUserId: id, ...(!fresh && scopes[id] ? { verifiedScope: scopes[id] } : {}) });
  } };
  tokenVerifier.verifyIdentityAccessToken = tokenVerifier.verifyAccessToken;
  const intake = createIntakeWorld({ workspaces, now });
  const app = createApp({
    authorizationRepository, customerWorkspaceRepository: workspaces, brandBrainRepository,
    workspaceOnboardingRepository: new InMemoryWorkspaceOnboardingRepository(), campaignRepository, previewRegistry,
    goalRecommendationRegistry: new InMemoryGoalRecommendationRegistry({ now, idFactory: uuidSequence(0x6e) }),
    customerTokenVerifier: tokenVerifier, mediaIntakeService: intake.service,
    customerScopeProvisioner: { async provisionTrustedScope({ auth_user_id, trusted_scope }) { scopes[auth_user_id] = trusted_scope; return { requires_session_refresh: true }; } },
    // No provider/model call is authorised anywhere in this world; env is empty so no live configuration can leak in.
    scriptGenerator: async () => { throw new Error('ACC01_NO_PROVIDER_CALL_AUTHORISED'); },
    env: {}, logger: SILENT,
  });
  const billing = createBillingWorld({ now });
  const qualityWorld = createQualityWorld({ now, newId: qualityIds, blockingAuthorisation: quality.blockingAuthorisation, maxPerRevision: quality.maxPerRevision });
  const creative = createCreativeWorld({ now });
  const client = request(app);
  const as = (call, who = 'founder') => call.set('authorization', `Bearer ${TOKENS[who]}`);
  // The in-memory workspace repository does not create the Brand Brain row that the PostgreSQL bootstrap creates (contract mismatch, reported in lanes/H.md);
  // this helper reproduces the PostgreSQL behaviour (version 1, approved, empty identity) so the REAL routes can proceed.
  async function bootstrapWorkspace(who, businessName) {
    const res = await as(client.post('/customer/workspace/bootstrap'), `${who}-fresh`).send({ business_name: businessName });
    if (res.status !== 201) return res;
    const w = res.body.workspace; const stamp = now().toISOString();
    if (!brandBrainRepository.getByProjectAndBrand(w.project_id, w.brand_id)) brandBrainRepository.upsert({ brand_id: w.brand_id, project_id: w.project_id, name: businessName, metadata: { version: 1, status: 'approved', created_at: stamp, updated_at: stamp } });
    billing.registerProject(w.tenant_id, w.project_id);
    return res;
  }
  return { bootstrapWorkspace, now, app, client, as, workspaces, brandBrainRepository, authorizationRepository, campaignRepository, previewRegistry, intake, billing, quality: qualityWorld, creative, scopes, FOUNDER_ID, FOREIGN_ID, TOKENS };
}
module.exports = { createWorld, FOUNDER_ID, FOREIGN_ID, TOKENS };
