'use strict';
// BG-RELEASE08 A1/A2 profile builder: synthetic values only; the accepted Release 04/R2 validators are the authority.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const { createHash } = require('node:crypto'); const { spawnSync } = require('node:child_process');
const h8 = (v) => createHash('sha256').update(v).digest('hex').slice(0, 8);
const FOUNDER = '11111111-1111-4111-8111-111111111111', TENANT = 'tenant_owner_synth', FAIRWAY_PROJECT = 'project_fairway_synth', FAIRWAY_BRAND = 'brand_fairway_synth';
Object.assign(process.env, { EXPECT_TENANT_H: h8(TENANT), EXPECT_PROJECT_H: h8(FAIRWAY_PROJECT), EXPECT_BRAND_H: h8(FAIRWAY_BRAND), EXPECT_FOUNDER_H: h8(FOUNDER) });
const { buildProfile } = require('../scripts/release08/profile-prepare');
const { validateFounderCampaignRelease } = require('../scripts/staging/validate-founder-campaign-release');
const { validateFounderRelease04 } = require('../scripts/staging/validate-founder-release04');
const ref = (n) => `https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-${n}`;
const FONZO = { tenant_id: TENANT, project_id: 'project_fonzo_synth', brand_id: 'brand_fonzo_synth' };
const CAMPAIGN = '33333333-3333-4333-8333-333333333333';
const serving = () => ({ environment: { BIZGENIE_ENVIRONMENT: 'staging', SUPABASE_URL: 'https://zrczojyxebwjgpymbmgu.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic', BG_BRIDGE_STUDIO_ORIGIN: 'https://bizgenie-studio-staging.pages.dev', BG_BRIDGE_TARGET_URL: 'https://a0-dfd49116---bizgenie-api-staging-synthetic-ew.a.run.app', BG_BRIDGE_AUDIENCE: 'https://bizgenie-api-staging-synthetic-ew.a.run.app', BG_BRIDGE_REVISION: 'bizgenie-api-staging-00041-abc', BG_BRIDGE_SOURCE_SHA: 'd'.repeat(40), BG_BRIDGE_BIND: '0.0.0.0', BG_BRIDGE_FOUNDER_AUTH_USER_ID: FOUNDER, BG_BRIDGE_ALLOW_WRITES: 'false' } });
const refs = () => ({ approval: ref(1), scope: ref(2), rollback: ref(3), tag: ref(4), pool: ref(5), auth: ref(6), campaignBinding: ref(7), campaignRepository: ref(8), provenance: ref(9), draft: ref(11), draftBinding: ref(12), draftPool: ref(13), draftRollback: ref(14) });
const body = () => ({ ...FONZO, name: 'Fonzo launch', goal: 'Launch the sugar-free soft drink range', display_timezone: 'Europe/London', idempotency_key: 'bg-r2-founder-campaign-v1' });
const IMG = 'europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy/bizgenie-studio-bridge@sha256:' + 'b'.repeat(64);
const a1 = (over = {}) => ({ profile: 'A1', serving: serving(), sourceSha: 'a'.repeat(40), image: IMG, refs: refs(), fonzo: { ...FONZO }, campaignBody: body(), ...over });
const a2 = (over = {}) => { const first = buildProfile(a1()); return { profile: 'A2', serving: serving(), sourceSha: 'a'.repeat(40), image: IMG, refs: refs(), fonzo: { ...FONZO }, a1BodySha256: first.manifest.environment.BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256, campaignId: CAMPAIGN, ...over }; };
const bad = (fn) => assert.throws(fn, /PROFILE_NOT_READY/);

test('A1 builds the founder onboarding, recommendations and campaign-root profile and passes the accepted campaign validator; nothing else is enabled', () => {
  const r = buildProfile(a1()); assert.match(r.status, /FOUNDER_CAMPAIGN_VALIDATED/); const e = r.deployEnv;
  for (const k of ['ONBOARDING', 'RECOMMENDATIONS', 'CAMPAIGN_ROOT']) assert.strictEqual(e[`BG_BRIDGE_ALLOW_FOUNDER_${k}`], 'true');
  for (const k of ['WRITES', 'GENERATION_CONFIRMATION', 'SOCIAL_WRITES', 'STRIPE_CHECKOUT', 'WORKSPACE_BOOTSTRAP', 'DRAFT_WORKFLOW']) assert.strictEqual(e[`BG_BRIDGE_ALLOW_${k}`], 'false');
  assert.ok(!('PORT' in e)); assert.strictEqual(r.manifest.environment.PORT, '8080'); assert.strictEqual(e.BG_BRIDGE_REVIEW_REF, ref(1)); assert.ok(!Object.keys(e).some((k) => /INTAKE|SOCIAL_CONN|VIDEO|ADDITIONAL_WORKSPACE|DRAFT_(TENANT|PROJECT|BRAND|CAMPAIGN)|COPY_EDIT|FOUNDER_DRAFT/.test(k)));
  assert.match(e.BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256, /^[a-f0-9]{64}$/); assert.doesNotThrow(() => validateFounderCampaignRelease(structuredClone(r.manifest)));
  assert.deepStrictEqual(Object.keys(r.hashes).sort(), ['body', 'brand', 'campaign', 'project', 'tenant']); assert.ok(Object.values(r.hashes).every((v) => v === null || /^[0-9a-f]{8}$/.test(v)));
});
test('A2 adds only the draft workflow (review, approval, calendar) and copy editing for the new campaign, passes the accepted draft-connections validator, and carries NO intake, social or video setting', () => {
  const r = buildProfile(a2()); assert.match(r.status, /RELEASE04_VALIDATED/); const e = r.deployEnv;
  assert.strictEqual(e.BG_BRIDGE_ALLOW_FOUNDER_DRAFT_WORKFLOW, 'true'); assert.strictEqual(e.BG_BRIDGE_ALLOW_FOUNDER_COPY_EDITING, 'true'); assert.strictEqual(e.BG_BRIDGE_FOUNDER_DRAFT_CAMPAIGN_ID, CAMPAIGN);
  for (const k of ['PROJECT', 'BRAND', 'TENANT']) assert.strictEqual(e[`BG_BRIDGE_FOUNDER_DRAFT_${k}_ID`], FONZO[`${k.toLowerCase()}_id`]);
  assert.ok(!Object.keys(e).some((k) => /INTAKE|SOCIAL_CONN|VIDEO|ADDITIONAL_WORKSPACE|WORKSPACE_(TENANT|IDEMPOTENCY|BUSINESS)/.test(k))); assert.strictEqual(e.BG_BRIDGE_ALLOW_DRAFT_WORKFLOW, 'false'); assert.strictEqual(e.BG_BRIDGE_ALLOW_WRITES, 'false');
  assert.doesNotThrow(() => validateFounderRelease04({ profile: 'draft_connections', baseProfile: structuredClone(r.manifest), approvalRef: ref(11), routeEvidenceRef: ref(12), rollbackEvidenceRef: ref(14) }));
  assert.strictEqual(r.hashes.campaign, h8(CAMPAIGN));
});
test('the protected Fairway scope, a foreign tenant, a mismatched body, bad references and every unexpected input are refused', () => {
  const cases = {
    fairwayProject: a1({ fonzo: { ...FONZO, project_id: FAIRWAY_PROJECT }, campaignBody: { ...body(), project_id: FAIRWAY_PROJECT } }), fairwayBrand: a1({ fonzo: { ...FONZO, brand_id: FAIRWAY_BRAND }, campaignBody: { ...body(), brand_id: FAIRWAY_BRAND } }), otherTenant: a1({ fonzo: { ...FONZO, tenant_id: 'tenant_other' }, campaignBody: { ...body(), tenant_id: 'tenant_other' } }),
    bodyOtherProject: a1({ campaignBody: { ...body(), project_id: 'project_other' } }), bodyBadKey: a1({ campaignBody: { ...body(), idempotency_key: 'another-key' } }), bodyBadZone: a1({ campaignBody: { ...body(), display_timezone: 'Mars/Phobos' } }), bodyExtraField: a1({ campaignBody: { ...body(), extra: 1 } }), bodyMissing: a1({ campaignBody: undefined }),
    otherFounder: a1({ serving: { environment: { ...serving().environment, BG_BRIDGE_FOUNDER_AUTH_USER_ID: '22222222-2222-4222-8222-222222222222' } } }), notStaging: a1({ serving: { environment: { ...serving().environment, BIZGENIE_ENVIRONMENT: 'production' } } }), missingServingKey: a1({ serving: { environment: { BIZGENIE_ENVIRONMENT: 'staging' } } }),
    refNotUrl: a1({ refs: { ...refs(), scope: 'https://example.com/x' } }), refMissing: a1({ refs: { ...refs(), pool: undefined } }), refUnresolved: a1({ refs: { ...refs(), auth: 'UNRESOLVED' } }), newRefsReused: a1({ refs: { ...refs(), scope: ref(1) } }), badImage: a1({ image: 'latest' }), badSha: a1({ sourceSha: 'abc' }), badProfile: a1({ profile: 'A3' }),
    a2NoCampaign: a2({ campaignId: undefined }), a2BadCampaign: a2({ campaignId: 'not-a-uuid' }), a2BadBodyHash: a2({ a1BodySha256: 'xyz' }), a2DraftRefsReused: a2({ refs: { ...refs(), draftBinding: ref(1) } }), a2MissingDraftRef: a2({ refs: { ...refs(), draftRollback: undefined } }),
  };
  for (const [name, input] of Object.entries(cases)) { try { buildProfile(input); assert.fail(name + ' was accepted'); } catch (e) { assert.match(e.message, /PROFILE_NOT_READY/, name); } }
});
test('the CLI writes two private files (mode 600), no PORT, and prints only status and 8-character fingerprints', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-prof-')); const envF = path.join(dir, 'env.yaml'), manF = path.join(dir, 'manifest.json');
  const r = spawnSync('node', [path.join(__dirname, '..', 'scripts', 'release08', 'profile-prepare.js'), envF, manF], { input: JSON.stringify(a1()), encoding: 'utf8', env: process.env });
  assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(fs.statSync(envF).mode & 0o777, 0o600); assert.strictEqual(fs.statSync(manF).mode & 0o777, 0o600); const out = JSON.parse(r.stdout); assert.match(out.status, /VALIDATED/);
  for (const secret of [FOUNDER, TENANT, 'project_fonzo_synth', 'brand_fonzo_synth', 'sb_publishable_synthetic', body().goal]) { assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), 'leaked ' + secret); }
  assert.ok(!/^PORT:/m.test(fs.readFileSync(envF, 'utf8'))); const bad = spawnSync('node', [path.join(__dirname, '..', 'scripts', 'release08', 'profile-prepare.js'), envF, manF], { input: JSON.stringify(a1({ campaignBody: { ...body(), project_id: 'x' } })), encoding: 'utf8', env: process.env });
  assert.strictEqual(bad.status, 1); assert.match(bad.stderr, /PROFILE_NOT_READY/); assert.ok(!bad.stderr.includes('project_fonzo_synth')); fs.rmSync(dir, { recursive: true, force: true });
});
