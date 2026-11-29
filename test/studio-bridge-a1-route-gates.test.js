'use strict';
// BG-RELEASE08-A1-SMOKE-CLOSURE-01: route/permission semantics of the REAL bridge (src/studio-bridge/service.js, unchanged since dfd49116) under the A0, A1 and A2 permission sets.
// Synthetic fixtures only: two identities (the pinned founder and another customer), a stub token verifier and a recording upstream. No network.
const { test } = require('node:test'), assert = require('node:assert/strict'), request = require('supertest');
const { createStudioBridge, founder, other, target } = require('./helpers/founder-bridge');
const { KEY, bodyHash } = require('../src/studio-bridge/founderCampaign');
const scope = { tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a' }, CAMPAIGN = '33333333-3333-4333-8333-333333333333', OTHER_CAMPAIGN = '00000000-0000-4000-8000-000000000000';
const campaignBody = { ...scope, name: 'Synthetic root', goal: 'Get more local enquiries', display_timezone: 'Europe/London', idempotency_key: KEY };
const CLOSED = { allowWrites: false, allowWorkspaceBootstrap: false, allowDraftWorkflow: false, allowGenerationConfirmation: false, allowSocialWrites: false, allowStripeCheckout: false };
const PROFILES = {
  A0: { ...target, ...CLOSED, allowFounderOnboarding: false, allowFounderRecommendations: false, allowFounderCampaignRoot: false },
  A1: { ...target, ...CLOSED, allowFounderOnboarding: true, allowFounderRecommendations: true, allowFounderCampaignRoot: true, founderCampaign: { ...scope, body_sha256: bodyHash(campaignBody) } },
};
PROFILES.A2 = { ...PROFILES.A1, allowFounderDraftWorkflow: true, allowFounderCopyEditing: true, founderDraftScope: { ...scope, campaign_id: CAMPAIGN } };
function kit(profile) {
  const calls = []; const verify = async (t) => { if (t === 'founder') return { kind: 'customer', auth_user_id: founder, trusted_scope: scope }; if (t === 'other') return { kind: 'customer', auth_user_id: other, trusted_scope: scope }; throw Error('invalid'); };
  const app = createStudioBridge({ target: PROFILES[profile], tokenVerifier: { verifyIdentityAccessToken: verify, verifyAccessToken: verify }, iamTokenProvider: async () => 'iam', fetchImpl: async (u, i) => { calls.push(`${i.method} ${new URL(u).pathname}`); return Response.json({ ok: true }, { status: 200 }); } });
  const send = (method, path, token, body = {}) => { let r = request(app)[method.toLowerCase()](path); if (token) r = r.set('authorization', 'Bearer ' + token); return r.send(body); };
  return { calls, send };
}
test('enabling founder onboarding legitimately changes unauthenticated POST /customer/workspace/bootstrap from 403 (A0) to 401 (A1/A2): the route is admitted to AUTHENTICATION for the pinned founder only', async () => {
  const a0 = kit('A0'); const r0 = await a0.send('POST', '/customer/workspace/bootstrap', null); assert.equal(r0.status, 403); assert.equal(r0.body.error.code, 'STAGING_WRITES_DISABLED');
  for (const p of ['A1', 'A2']) { const k = kit(p); const r = await k.send('POST', '/customer/workspace/bootstrap', null); assert.equal(r.status, 401, p); assert.equal(r.body.error.code, 'AUTHENTICATION_REQUIRED'); assert.deepEqual(k.calls, [], 'no upstream call without authentication'); }
});
test('generic or unauthorised bootstrap stays prohibited: no token, invalid token and a DIFFERENT authenticated identity never reach the API under A1/A2', async () => {
  for (const p of ['A1', 'A2']) {
    const k = kit(p);
    assert.equal((await k.send('POST', '/customer/workspace/bootstrap', null)).status, 401);
    assert.equal((await k.send('POST', '/customer/workspace/bootstrap', 'garbage')).status, 401);
    const o = await k.send('POST', '/customer/workspace/bootstrap', 'other'); assert.equal(o.status, 403); assert.equal(o.body.error.code, 'STAGING_WRITES_DISABLED');
    assert.deepEqual(k.calls, [], p + ': wrong identity, invalid token and no token never reach the upstream');
  }
});
test('the founder identity can reach bootstrap under founder onboarding (reviewed design), and the API makes that a NO-OP for a founder who already has workspaces (Fairway + Fonzo): nothing is created', async () => {
  const k = kit('A1'); const r = await k.send('POST', '/customer/workspace/bootstrap', 'founder'); assert.equal(r.status, 200); assert.deepEqual(k.calls, ['POST /customer/workspace/bootstrap']);
  const { CustomerWorkspaceService, InMemoryCustomerWorkspaceRepository, workspaceDto, defaultWorkspaceIds } = require('../src/customer-workspace');
  const mk = (n, name) => ({ auth_user_id: founder, workspace: workspaceDto({ tenant_id: 'tenant_a', tenant_name: 'T', project_id: 'project_' + n, project_name: 'P' + n, brand_id: 'brand_' + n, brand_name: name, role: 'owner' }) });
  const repo = new InMemoryCustomerWorkspaceRepository({ workspaces: [mk('fairway', 'Fairway'), mk('fonzo', 'Fonzo')] }); let provisions = 0; const before = JSON.stringify(repo.listWorkspacesForAuthUserId(founder));
  const svc = new CustomerWorkspaceService({ repository: repo, brandBrainRepository: {}, scopeProvisioner: { provisionTrustedScope: async () => { provisions++; return {}; } } });
  const res = await svc.bootstrapWorkspace({ actor: { kind: 'customer', auth_user_id: founder }, request: {} });
  assert.equal(res.status, 'selection_required'); assert.equal(JSON.stringify(repo.listWorkspacesForAuthUserId(founder)), before, 'no workspace created or changed'); assert.equal(provisions, 0, 'no scope provisioning for the multi-workspace founder');
  assert.ok(defaultWorkspaceIds);
});
test('additional-workspace creation, selection and every unrelated write stay closed for EVERY identity (no token, other, founder) under A1 and A2', async () => {
  const closed = [['POST', '/customer/workspace/brands'], ['POST', '/customer/workspace/select'], ['POST', '/customer/generation-quotes'], ['POST', '/customer/generation-quotes/' + CAMPAIGN + '/confirm'], ['POST', '/customer/assets/uploads'], ['PUT', '/customer/assets/uploads/' + CAMPAIGN + '/bytes'], ['POST', '/customer/assets/' + CAMPAIGN + '/complete'], ['POST', '/customer/social/oauth-intents'], ['POST', '/customer/social/dispatches'], ['POST', '/billing/stripe/checkout'], ['POST', '/customer/creative-jobs/quoted:' + CAMPAIGN + '/attach']];
  for (const p of ['A1', 'A2']) for (const [m, path] of closed) for (const t of [null, 'other', 'founder']) { const k = kit(p); const r = await k.send(m, path, t); assert.equal(r.status, 403, `${p} ${m} ${path} ${t}`); assert.deepEqual(k.calls, [], `${p} ${m} ${path}`); }
});
test('A1 keeps the draft workflow, copy editing and campaign content-items closed; A2 admits ONLY the pinned campaign after authentication (unauthenticated is 401 for pinned and unpinned alike)', async () => {
  const a1 = kit('A1'); for (const t of [null, 'founder']) assert.equal((await a1.send('POST', `/customer/campaigns/${OTHER_CAMPAIGN}/content-items`, t)).status, 403); assert.equal((await a1.send('POST', `/customer/campaigns/${CAMPAIGN}/content-items`, 'founder')).status, 403);
  const a2 = kit('A2'); for (const id of [CAMPAIGN, OTHER_CAMPAIGN]) assert.equal((await a2.send('POST', `/customer/campaigns/${id}/content-items`, null)).status, 401, 'unauthenticated cannot tell pinned from unpinned');
  assert.equal((await a2.send('POST', `/customer/campaigns/${OTHER_CAMPAIGN}/content-items`, 'founder', { tenant_id: 'tenant_a', project_id: 'project_a' })).status, 404); assert.equal((await a2.send('POST', `/customer/campaigns/${CAMPAIGN}/content-items`, 'other', { tenant_id: 'tenant_a', project_id: 'project_a' })).status, 403);
  assert.deepEqual(a2.calls, [], 'unpinned campaign and wrong identity never reach the upstream');
});
test('campaign root is admitted under A1/A2 to authentication only (401 unauthenticated), closed under A0; other identities are 403 and a non-pinned body is refused', async () => {
  assert.equal((await kit('A0').send('POST', '/customer/campaigns', null, campaignBody)).status, 403);
  for (const p of ['A1', 'A2']) { const k = kit(p); assert.equal((await k.send('POST', '/customer/campaigns', null, campaignBody)).status, 401); assert.equal((await k.send('POST', '/customer/campaigns', 'other', campaignBody)).status, 403); assert.equal((await k.send('POST', '/customer/campaigns', 'founder', { ...campaignBody, name: 'Different' })).status, 403); assert.deepEqual(k.calls, [], p); assert.equal((await k.send('POST', '/customer/campaigns', 'founder', campaignBody)).status, 200); assert.equal(k.calls.length, 1); }
});
