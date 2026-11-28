'use strict';
// BG-RELEASE08 A1/A2 — OFFLINE builder and validator of the private bridge profile for Fonzo. Reads one JSON object on stdin, writes only two private files (mode 600) and prints status and
// 8-character hashes (never ids, tokens or campaign contents). It never contacts cloud, database or provider services, and the accepted validators are the authority:
//   A1  = validate-founder-campaign-release.js        (founder onboarding + recommendations + campaign root, Fonzo tuple pinned, body hash pinned)
//   A2  = validate-founder-release04.js (draft_connections) (A1 + founder draft workflow pinned to the new campaign + copy editing; NO asset intake and NO social connections: those need E4/E3)
// Usage:  node profile-prepare.js <outEnvFile> <outManifestFile>   (stdin = JSON, see buildProfile)
const fs = require('node:fs'); const path = require('node:path'); const { createHash } = require('node:crypto');
const root = path.join(__dirname, '..', '..');
const { validateFounderCampaignRelease } = require(path.join(root, 'scripts/staging/validate-founder-campaign-release'));
const { validateFounderRelease04 } = require(path.join(root, 'scripts/staging/validate-founder-release04'));
const { bodyHash } = require(path.join(root, 'src/studio-bridge/founderCampaign'));
const FAIRWAY_H = { tenant: process.env.EXPECT_TENANT_H || '7129d2ba', project: process.env.EXPECT_PROJECT_H || 'b321c195', brand: process.env.EXPECT_BRAND_H || '01e15c41', founder: process.env.EXPECT_FOUNDER_H || 'd5a6f5ec' };
const h8 = (v) => createHash('sha256').update(String(v)).digest('hex').slice(0, 8);
const COMMENT = /^https:\/\/github\.com\/shirrie01\/bizgenie-api\/issues\/191#issuecomment-\d+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IMAGE = /^europe-west1-docker\.pkg\.dev\/bizgenie-backend\/cloud-run-source-deploy\/bizgenie-studio-bridge@sha256:[a-f0-9]{64}$/;
const R2_IMAGE = 'europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy/bizgenie-studio-bridge@sha256:5f4519afba18377726460273d668cad1b3f961222a357cf16c1fe9e5b33e8c9c';
const STEP7 = { revision: 'bizgenie-studio-bridge-staging-step7-c023184c', image: 'europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy/bizgenie-studio-bridge@sha256:312be533f275ad578e52973ec6fb00eff266a07d1af53de6982ab423bf96ce18' };
const KEEP = ['BIZGENIE_ENVIRONMENT', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'BG_BRIDGE_STUDIO_ORIGIN', 'BG_BRIDGE_TARGET_URL', 'BG_BRIDGE_AUDIENCE', 'BG_BRIDGE_REVISION', 'BG_BRIDGE_SOURCE_SHA', 'BG_BRIDGE_BIND', 'BG_BRIDGE_FOUNDER_AUTH_USER_ID'];
const FALSE_FLAGS = ['WRITES', 'GENERATION_CONFIRMATION', 'SOCIAL_WRITES', 'STRIPE_CHECKOUT', 'WORKSPACE_BOOTSTRAP', 'DRAFT_WORKFLOW'];
const fail = (why) => { const e = new Error('PROFILE_NOT_READY'); e.why = why; throw e; };

// input: { profile:'A1'|'A2', serving:{environment:{...}} (the currently serving A0/A1 bridge revision's plain env), sourceSha, image, serviceAccount?,
//          refs:{ approval, scope, rollback, tag, pool, auth, campaignBinding, campaignRepository, provenance, [draft, draftBinding, draftPool, draftRollback] },
//          fonzo:{tenant_id,project_id,brand_id}, campaignBody (A1), campaignId (A2), a1BodySha256 (A2) }
function buildProfile(inp) {
  if (!inp || !['A1', 'A2'].includes(inp.profile)) fail('profile');
  const s = inp.serving?.environment || {}; const env = {};
  for (const k of KEEP) { if (typeof s[k] !== 'string' || !s[k]) fail('serving environment lacks ' + k); env[k] = s[k]; }
  if (env.BIZGENIE_ENVIRONMENT !== 'staging') fail('not staging');
  const refKeys = ['approval', 'scope', 'rollback', 'tag', 'pool', 'auth', 'campaignBinding', 'campaignRepository', 'provenance'].concat(inp.profile === 'A2' ? ['draft', 'draftBinding', 'draftPool', 'draftRollback'] : []);
  for (const k of refKeys) if (!COMMENT.test(inp.refs?.[k] || '')) fail('evidence reference ' + k + ' is not a #191 comment URL');
  const newRefs = ['approval', 'scope', 'rollback'].concat(inp.profile === 'A2' ? ['draft', 'draftBinding', 'draftRollback'] : []);
  if (new Set(newRefs.map((k) => inp.refs[k])).size !== newRefs.length) fail('the new approval/readback references must be distinct');
  const f = inp.fonzo || {}; for (const k of ['tenant_id', 'project_id', 'brand_id']) if (typeof f[k] !== 'string' || !f[k]) fail('Fonzo ' + k);
  if (h8(f.tenant_id) !== FAIRWAY_H.tenant) fail('the Fonzo tenant must be the founder owner tenant (additional workspace)');
  if (h8(f.project_id) === FAIRWAY_H.project || h8(f.brand_id) === FAIRWAY_H.brand) fail('the Fonzo scope must differ from the protected Fairway project and brand');
  if (h8(env.BG_BRIDGE_FOUNDER_AUTH_USER_ID) !== FAIRWAY_H.founder) fail('founder identity pin does not match the recorded fingerprint');
  env.BG_BRIDGE_REVIEW_REF = inp.refs.approval; env.PORT = '8080';
  for (const k of FALSE_FLAGS) env['BG_BRIDGE_ALLOW_' + k] = 'false';
  const body = inp.profile === 'A1' ? inp.campaignBody : null; let sha = inp.a1BodySha256;
  if (inp.profile === 'A1') {
    if (!body || body.tenant_id !== f.tenant_id || body.project_id !== f.project_id || body.brand_id !== f.brand_id) fail('campaign body is not for the Fonzo scope');
    try { sha = bodyHash(body); } catch { fail('campaign body invalid'); }
  } else if (!/^[a-f0-9]{64}$/.test(sha || '')) fail('A1 body hash');
  Object.assign(env, { BG_BRIDGE_ALLOW_FOUNDER_ONBOARDING: 'true', BG_BRIDGE_ALLOW_FOUNDER_RECOMMENDATIONS: 'true', BG_BRIDGE_ALLOW_FOUNDER_CAMPAIGN_ROOT: 'true', BG_BRIDGE_FOUNDER_CAMPAIGN_TENANT_ID: f.tenant_id, BG_BRIDGE_FOUNDER_CAMPAIGN_PROJECT_ID: f.project_id, BG_BRIDGE_FOUNDER_CAMPAIGN_BRAND_ID: f.brand_id, BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256: sha });
  if (!IMAGE.test(inp.image || '') || !/^[0-9a-f]{40}$/.test(inp.sourceSha || '')) fail('image or source SHA');
  const r = inp.refs;
  const envelope = { project: 'bizgenie-backend', region: 'europe-west1', service: 'bizgenie-studio-bridge-staging', sourceSha: inp.sourceSha, image: inp.image, serviceAccount: 'bizgenie-staging-runtime@bizgenie-backend.iam.gserviceaccount.com',
    identitySuitabilityEvidence: r.scope, publicInvokerApproval: r.approval, upstreamTagEvidence: r.tag, founderOnboardingApproval: r.approval, founderIdentityBindingEvidence: r.scope, upstreamDatabasePoolEvidence: r.pool, upstreamAuthProvisionerEvidence: r.auth,
    founderRecommendationsApproval: r.approval, bridgeImageProvenanceEvidence: r.provenance, rollbackEvidence: r.rollback, founderCampaignApproval: r.approval, campaignAcceptanceBindingEvidence: r.campaignBinding, campaignRepositoryAcceptanceEvidence: r.campaignRepository, environment: env };
  let manifest; let status;
  if (inp.profile === 'A1') { status = validateFounderCampaignRelease(structuredClone(envelope)).status; manifest = envelope; }
  else {
    if (!UUID.test(inp.campaignId || '') || h8(inp.campaignId) === h8('')) fail('campaign id');
    Object.assign(env, { BG_BRIDGE_ALLOW_FOUNDER_DRAFT_WORKFLOW: 'true', BG_BRIDGE_ALLOW_FOUNDER_COPY_EDITING: 'true', BG_BRIDGE_FOUNDER_DRAFT_TENANT_ID: f.tenant_id, BG_BRIDGE_FOUNDER_DRAFT_PROJECT_ID: f.project_id, BG_BRIDGE_FOUNDER_DRAFT_BRAND_ID: f.brand_id, BG_BRIDGE_FOUNDER_DRAFT_CAMPAIGN_ID: inp.campaignId });
    Object.assign(envelope, { founderDraftWorkflowApproval: r.draft, founderDraftCampaignBindingEvidence: r.draftBinding, draftWorkflowDatabasePoolEvidence: r.draftPool, founderDraftRollbackEvidence: r.draftRollback,
      founderDraftCampaignBinding: { auth_user_id: env.BG_BRIDGE_FOUNDER_AUTH_USER_ID, tenant_id: f.tenant_id, project_id: f.project_id, brand_id: f.brand_id, campaign_id: inp.campaignId },
      founderDraftRollback: { acceptedR2: { revision: inp.acceptedR2Revision || 'bizgenie-studio-bridge-staging-00005-yuv', image: R2_IMAGE }, step7: STEP7 } });
    // the accepted Release 04 gate: draft workflow + copy editing; asset intake and social connections are deliberately absent
    try { status = validateFounderRelease04({ profile: 'draft_connections', baseProfile: structuredClone(envelope), approvalRef: r.draft, routeEvidenceRef: r.draftBinding, rollbackEvidenceRef: r.draftRollback }).status; } catch { fail('the accepted draft-connections validator refused the profile'); }
    manifest = envelope;
  }
  if (Object.keys(env).some((k) => /INTAKE|SOCIAL_CONNECTIONS|VIDEO|ADDITIONAL_WORKSPACE|WORKSPACE_(TENANT|IDEMPOTENCY|BUSINESS)/.test(k))) fail('a workspace, intake, social or video setting leaked into the profile');
  const deployEnv = { ...env }; delete deployEnv.PORT; // PORT is reserved by Cloud Run
  return { status, manifest, deployEnv, hashes: { tenant: h8(f.tenant_id), project: h8(f.project_id), brand: h8(f.brand_id), campaign: inp.campaignId ? h8(inp.campaignId) : null, body: sha.slice(0, 8) } };
}
function main() {
  const [envFile, manifestFile] = process.argv.slice(2); if (!envFile || !manifestFile) { console.error('usage: profile-prepare.js <env> <manifest>'); process.exit(2); }
  let out; try { out = buildProfile(JSON.parse(fs.readFileSync(0, 'utf8'))); } catch (e) { console.error('PROFILE_NOT_READY' + (e.why ? ': ' + e.why : '')); process.exit(1); }
  fs.writeFileSync(envFile, Object.entries(out.deployEnv).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n') + '\n', { mode: 0o600 }); fs.writeFileSync(manifestFile, JSON.stringify(out.manifest), { mode: 0o600 });
  fs.chmodSync(envFile, 0o600); fs.chmodSync(manifestFile, 0o600); console.log(JSON.stringify({ status: out.status, fingerprints: out.hashes }));
}
if (require.main === module) main();
module.exports = { buildProfile, h8, STEP7, R2_IMAGE };
