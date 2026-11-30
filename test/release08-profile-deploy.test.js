'use strict';
// BG-RELEASE08 A1/A2 profile deploy/smoke/shift/rollback against a fixture-driven gcloud and curl stub (no cloud access). Reuses the reviewed A0 library; synthetic identities only.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const { createHash } = require('node:crypto'); const { spawnSync, execFileSync } = require('node:child_process');
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); const SYN_JWT = b64u({ alg: 'ES256', typ: 'JWT', kid: 'k' }) + '.' + b64u({ sub: 'synthetic-subject', aud: 'authenticated' }) + '.' + 'S'.repeat(43);
const h8 = (v) => createHash('sha256').update(v).digest('hex').slice(0, 8);
const FOUNDER = '11111111-1111-4111-8111-111111111111', TENANT = 'tenant_owner_synth', FAIRWAY_PROJECT = 'project_fairway_synth', FAIRWAY_BRAND = 'brand_fairway_synth', FONZO = { tenant_id: TENANT, project_id: 'project_fonzo_synth', brand_id: 'brand_fonzo_synth' }, CAMPAIGN = '33333333-3333-4333-8333-333333333333';
const IDENT = { EXPECT_TENANT_H: h8(TENANT), EXPECT_PROJECT_H: h8(FAIRWAY_PROJECT), EXPECT_BRAND_H: h8(FAIRWAY_BRAND), EXPECT_FOUNDER_H: h8(FOUNDER) }; Object.assign(process.env, IDENT);
const { buildProfile } = require('../scripts/release08/profile-prepare');
const S = path.join(__dirname, '..', 'scripts', 'release08'); const have = (c) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0; const tools = have('bash') && have('jq') && have('sha256sum');
// Registry manifests are content-addressed: the synthetic approved digests are the real sha256 of synthetic manifests, served by the curl stub from $STUB_DIR/oci.
const sha = (b) => createHash('sha256').update(b).digest('hex');
const imgM = (n) => JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: 'sha256:' + sha('cfg' + n), size: 10 }, layers: [{ mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', digest: 'sha256:' + sha('layer' + n), size: 100 }] });
const BRIDGE_MANI = imgM('bridge'), BRIDGE_CHILD_MANI = imgM('bridge-amd64'), ATT_MANI = imgM('bridge-attestation'); const BCH = 'sha256:' + sha(BRIDGE_CHILD_MANI), ATD = 'sha256:' + sha(ATT_MANI);
const dsc = (digest, size, os, arch) => ({ mediaType: 'application/vnd.oci.image.manifest.v1+json', digest, size, platform: { architecture: arch, os } });
const BRIDGE_INDEX = JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [dsc(BCH, BRIDGE_CHILD_MANI.length, 'linux', 'amd64'), dsc(ATD, ATT_MANI.length, 'unknown', 'unknown')] }); const BIDX = 'sha256:' + sha(BRIDGE_INDEX);
const REPO = 'europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy', BA = 'bizgenie-api-staging-00029-wtc', BAD = 'sha256:e443d4bc136c79080f6535f78a7fb72a03d69a6ea39b91473ee3d84e240f7ae2', NEWA = 'bizgenie-api-staging-00041-abc', NAD = 'sha256:' + 'a'.repeat(64);
const A0REV = 'bizgenie-studio-bridge-staging-00040-xyz', A0D = 'sha256:' + '4'.repeat(64), A1REV = 'bizgenie-studio-bridge-staging-00042-aaa', A1D = 'sha256:' + '6'.repeat(64), NEWB = 'bizgenie-studio-bridge-staging-00043-bbb', BRIDGE_IMAGE_DIGEST = 'sha256:' + sha(BRIDGE_MANI);
const BRREF = `${REPO}/bizgenie-studio-bridge@${BRIDGE_IMAGE_DIGEST}`; const BRIDGE_PIN = 'https://bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app', BRIDGE_REGIONAL = 'https://bizgenie-studio-bridge-staging-303691956826.europe-west1.run.app', HOST = BRIDGE_PIN.slice(8);
const AUD = 'https://bizgenie-api-staging-abc123xyz-ew.a.run.app'; const ref = (n) => `https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-${n}`;
const A0REFS = { evApproval: ref(1), evScope: ref(2), evRollback: ref(3), evReconciliation: ref(4), evBridgeReconciliation: ref(5), evTag: ref(6) };
const refs = () => ({ approval: ref(101), scope: ref(102), rollback: ref(103), tag: ref(6), pool: ref(105), auth: ref(106), campaignBinding: ref(107), campaignRepository: ref(108), provenance: ref(109), draft: ref(111), draftBinding: ref(112), draftPool: ref(113), draftRollback: ref(114) });
const servingEnvObj = () => ({ BIZGENIE_ENVIRONMENT: 'staging', SUPABASE_URL: 'https://zrczojyxebwjgpymbmgu.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic', BG_BRIDGE_STUDIO_ORIGIN: 'https://bizgenie-studio-staging.pages.dev', BG_BRIDGE_TARGET_URL: `https://a0-dfd49116---${AUD.slice(8)}`, BG_BRIDGE_AUDIENCE: AUD, BG_BRIDGE_REVISION: NEWA, BG_BRIDGE_SOURCE_SHA: 'dfd49116a0fe6bde11dbc25ca4599a03b8046999', BG_BRIDGE_BIND: '0.0.0.0', BG_BRIDGE_FOUNDER_AUTH_USER_ID: FOUNDER });
const BODY = { ...FONZO, name: 'Fonzo launch', goal: 'Launch the sugar-free range', display_timezone: 'Europe/London', idempotency_key: 'bg-r2-founder-campaign-v1' };
const IMG = BRREF;
const envList = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
const yamlOf = (o) => Object.entries(o).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n') + '\n';
const ctr = (env) => ({ image: 'x', ports: [{ containerPort: 8080 }], resources: { limits: { cpu: '1', memory: '512Mi' } }, env });
const svc = (name, env, traffic, url, latest) => ({ metadata: { name, namespace: '303691956826', annotations: { 'run.googleapis.com/urls': JSON.stringify([BRIDGE_REGIONAL, BRIDGE_PIN]) } }, status: { latestReadyRevisionName: latest, traffic, url }, spec: { template: { metadata: { annotations: {} }, spec: { serviceAccountName: 'sa@x', containerConcurrency: 80, timeoutSeconds: 300, containers: [ctr(env)] } } } });
const rev = (env, digest) => ({ status: { imageDigest: `${REPO}/x@${digest}`, conditions: [{ type: 'Ready', status: 'True' }] }, metadata: { annotations: {} }, spec: { serviceAccountName: 'sa@x', containerConcurrency: 80, timeoutSeconds: 300, containers: [ctr(env)] } });

// profile: 'A1' (previous stage = A0 revision serving) or 'A2' (previous = A1 revision serving)
function world(profile, { mutateInput, mutateYaml, mutateManifest, evOverride, noAdoptFixture, bridgeIndex = false } = {}) {
  const lc = profile.toLowerCase(), home = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-prof-')), d = path.join(home, 'stub'), priv = path.join(home, '.bg-private'), bin = path.join(home, 'bin'); for (const x of [d, priv, bin]) fs.mkdirSync(x);
  const W = (n, o) => fs.writeFileSync(path.join(d, n), JSON.stringify(o));
  const prevRev = profile === 'A1' ? A0REV : A1REV, prevD = profile === 'A1' ? A0D : A1D;
  const prevEnv = envList({ ...servingEnvObj(), BG_BRIDGE_ALLOW_WRITES: 'false' });
  W('svc-bizgenie-api-staging.json', svc('bizgenie-api-staging', [{ name: 'X', value: '1' }], [{ revisionName: BA, percent: 100 }, { revisionName: NEWA, tag: 'a0-dfd49116', url: `https://a0-dfd49116---${AUD.slice(8)}` }], AUD, BA)); W(`rev-${BA}.json`, rev([{ name: 'X', value: '1' }], BAD)); W(`rev-${NEWA}.json`, rev([{ name: 'X', value: '1' }], NAD));
  const traffic = profile === 'A1' ? [{ revisionName: A0REV, percent: 100, tag: 'a0-dfd49116', url: `https://a0-dfd49116---${HOST}` }] : [{ revisionName: A1REV, percent: 100, tag: 'a1-dfd49116', url: `https://a1-dfd49116---${HOST}` }, { revisionName: A0REV, tag: 'a0-dfd49116', url: `https://a0-dfd49116---${HOST}` }];
  W('svc-bizgenie-studio-bridge-staging.json', svc('bizgenie-studio-bridge-staging', prevEnv, traffic, BRIDGE_PIN, prevRev)); W(`rev-${prevRev}.json`, rev(prevEnv, prevD)); W(`rev-${A0REV}.json`, rev(prevEnv, A0D));
  // stage states: A0 always; A1 for A2
  const a0 = { apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, bridgeRevision: A0REV, bridgeDigest: A0D, ...A0REFS, evTagRevision: NEWA }; fs.writeFileSync(path.join(priv, 'a0-state.json'), JSON.stringify(a0));
  // the A1 profile (built with the real builder) supplies the A1 body hash for A2
  const a1in = { profile: 'A1', serving: { environment: servingEnvObj() }, sourceSha: 'dfd49116a0fe6bde11dbc25ca4599a03b8046999', image: IMG, refs: refs(), fonzo: { ...FONZO }, campaignBody: BODY }; const a1 = buildProfile(a1in); const bodySha = a1.manifest.environment.BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256;
  if (profile === 'A2') fs.writeFileSync(path.join(priv, 'a1-state.json'), JSON.stringify({ bridgeRevision: A1REV, bridgeDigest: A1D, bodySha256: bodySha, bodyH8: bodySha.slice(0, 8), fonzoTenantH: a1.hashes.tenant, fonzoProjectH: a1.hashes.project, fonzoBrandH: a1.hashes.brand, evProfileApproval: ref(101), evProfileScope: ref(102), evProfileRollback: ref(103) }));
  let input = profile === 'A1' ? a1in : { profile: 'A2', serving: { environment: servingEnvObj() }, sourceSha: a1in.sourceSha, image: IMG, refs: { ...refs(), approval: ref(201), scope: ref(202), rollback: ref(203), draft: ref(211), draftBinding: ref(212), draftRollback: ref(214) }, fonzo: { ...FONZO }, a1BodySha256: bodySha, campaignId: CAMPAIGN };
  if (mutateInput) input = mutateInput(input); const built = buildProfile(input); const man = mutateManifest ? mutateManifest(built.manifest) : built.manifest;
  let yaml = yamlOf(built.deployEnv); if (mutateYaml) yaml = mutateYaml(yaml, built); fs.writeFileSync(path.join(priv, `${lc}-bridge-env.yaml`), yaml); fs.writeFileSync(path.join(priv, `${lc}-manifest.json`), JSON.stringify(man));
  const st = { fonzoTenantH: built.hashes.tenant, fonzoProjectH: built.hashes.project, fonzoBrandH: built.hashes.brand, bodyH8: bodySha.slice(0, 8), ...(profile === 'A1' ? { bodySha256: bodySha } : { campaignId: CAMPAIGN }) }; fs.writeFileSync(path.join(priv, `${lc}-state.json`), JSON.stringify(st));
  // the revision a successful deploy would create: its environment equals the env file exactly (read back from the file, as Cloud Run would report it)
  let newEnv; try { newEnv = Object.entries(Object.fromEntries(yaml.trim().split('\n').map((l) => [l.slice(0, l.indexOf(': ')), JSON.parse(l.slice(l.indexOf(': ') + 2))]))).map(([name, value]) => ({ name, value })); } catch { newEnv = []; } W(`rev-${NEWB}.json`, rev(newEnv, bridgeIndex ? BCH : BRIDGE_IMAGE_DIGEST)); fs.mkdirSync(path.join(d, 'oci')); for (const b of [BRIDGE_MANI, BRIDGE_CHILD_MANI, ATT_MANI, BRIDGE_INDEX]) fs.writeFileSync(path.join(d, 'oci', sha(b)), b); const brref = bridgeIndex ? `${REPO}/bizgenie-studio-bridge@${BIDX}` : BRREF;
  fs.writeFileSync(path.join(d, 'deploy-effect.sh'), `#!/bin/sh\nsvc=$3; [ "$svc" = bizgenie-studio-bridge-staging ] || exit 0\nf="$STUB_DIR/svc-$svc.json"; jq '.status.traffic += [{revisionName:"${NEWB}",tag:"${lc}-dfd49116",url:"https://${lc}-dfd49116---${HOST}"}]' "$f" > "$f.x" && mv "$f.x" "$f"\n`);
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'release08', 'gcloud-stub.sh'), path.join(bin, 'gcloud')); fs.chmodSync(path.join(bin, 'gcloud'), 0o755); fs.copyFileSync(path.join(__dirname, 'fixtures', 'release08', 'curl-profile-stub.sh'), path.join(bin, 'curl')); fs.chmodSync(path.join(bin, 'curl'), 0o755);
  fs.writeFileSync(path.join(d, 'auth-code'), '200'); fs.writeFileSync(path.join(d, 'auth-body'), JSON.stringify({ workspaces: [{ project_id: FONZO.project_id }] }));
  const evs = profile === 'A1' ? { EV_PROFILE_APPROVAL: ref(101), EV_PROFILE_SCOPE: ref(102), EV_PROFILE_ROLLBACK: ref(103) } : { EV_PROFILE_APPROVAL: ref(201), EV_PROFILE_SCOPE: ref(202), EV_PROFILE_ROLLBACK: ref(203), EV_DRAFT_APPROVAL: ref(211), EV_DRAFT_BINDING: ref(212), EV_DRAFT_ROLLBACK: ref(214) };
  const run = (script, args, env = {}, input) => spawnSync('bash', [path.join(S, script), ...args], { input, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, STUB_DIR: d, BG_LIB: path.join(S, 'a0-lib.sh'), STUB_PINNED_CAMPAIGN: CAMPAIGN, ...IDENT, ...env } });
  const deploy = (sub, env = {}) => run('profile-deploy.sh', [profile, sub], { BRIDGE_REF: brref, ...evs, ...(evOverride || {}), ...env });
  const calls = () => (fs.existsSync(path.join(d, 'calls.log')) ? fs.readFileSync(path.join(d, 'calls.log'), 'utf8') : '');
  return { home, d, priv, lc, brref, deploy, run, calls, evs, st: () => JSON.parse(fs.readFileSync(path.join(priv, `${lc}-state.json`), 'utf8')), smoke: (token = SYN_JWT) => run('profile-smoke.sh', [profile], profile === 'A2' ? { STUB_DRAFT_OPEN: '1' } : {}, token + '\n'), evid: () => path.join(priv, `${lc}-smoke-evidence.json`), svcFile: path.join(d, 'svc-bizgenie-studio-bridge-staging.json') };
}
const out = (r) => r.stdout + r.stderr;
const noTrafficOrApi = (w) => assert.doesNotMatch(w.calls(), /update-traffic|run deploy bizgenie-api/);

test('A1/A2 deploy: a tagged NO-TRAFFIC bridge revision from the accepted E1 image and the validated profile env; API, traffic and baseline untouched; state and evidence bound', { skip: !tools }, () => {
  for (const profile of ['A1', 'A2']) {
    const w = world(profile); const c = w.deploy('check-templates'); assert.strictEqual(c.status, 0, out(c)); assert.match(out(c), /TEMPLATE CHECK: PASS/);
    const r = w.deploy('bridge'); assert.strictEqual(r.status, 0, profile + out(r)); assert.match(w.calls(), new RegExp(`run deploy bizgenie-studio-bridge-staging .*--env-vars-file=.*--no-traffic.*--tag=${w.lc}-dfd49116`)); noTrafficOrApi(w);
    const st = w.st(); assert.strictEqual(st.bridgeRevision, NEWB); assert.strictEqual(st.baseBridgeRevision, profile === 'A1' ? A0REV : A1REV); assert.strictEqual(st.apiRevision, NEWA); assert.strictEqual(st.evProfileApproval, w.evs.EV_PROFILE_APPROVAL);
    assert.ok(!out(r).includes(FOUNDER) && !out(r).includes(FONZO.project_id), 'no private value printed');
  }
});
test('profile deploy refuses a stage that is not next: previous revision not serving, tampered traffic, moved API tag, missing previous state', { skip: !tools }, () => {
  let w = world('A1'); let j = JSON.parse(fs.readFileSync(w.svcFile, 'utf8')); j.status.traffic = [{ revisionName: 'bizgenie-studio-bridge-staging-00099-zzz', percent: 100 }]; fs.writeFileSync(w.svcFile, JSON.stringify(j)); assert.notStrictEqual(w.deploy('bridge').status, 0); assert.doesNotMatch(w.calls(), /run deploy bizgenie-studio/);
  w = world('A1'); j = JSON.parse(fs.readFileSync(w.svcFile, 'utf8')); j.status.traffic = [{ revisionName: A0REV, percent: 60 }, { revisionName: NEWB, percent: 40 }]; fs.writeFileSync(w.svcFile, JSON.stringify(j)); assert.notStrictEqual(w.deploy('bridge').status, 0); assert.doesNotMatch(w.calls(), /run deploy bizgenie-studio/);
  w = world('A1'); const af = path.join(w.d, 'svc-bizgenie-api-staging.json'); j = JSON.parse(fs.readFileSync(af, 'utf8')); j.status.traffic = [{ revisionName: BA, percent: 100 }]; fs.writeFileSync(af, JSON.stringify(j)); assert.notStrictEqual(w.deploy('bridge').status, 0); assert.doesNotMatch(w.calls(), /run deploy/);
  w = world('A2'); fs.rmSync(path.join(w.priv, 'a1-state.json')); const r = w.deploy('bridge'); assert.notStrictEqual(r.status, 0); assert.doesNotMatch(w.calls(), /run deploy/);
  w = world('A1'); fs.rmSync(path.join(w.priv, 'a0-state.json')); assert.notStrictEqual(w.deploy('bridge').status, 0);
});
test('profile env file: unsafe flags, extra names (intake, social, video, workspace), PORT, wrong pins, wrong review reference, manifest mismatch and malformed values are refused before any deploy', { skip: !tools }, () => {
  const edits = {
    writesTrue: (y) => y.replace('BG_BRIDGE_ALLOW_WRITES: "false"', 'BG_BRIDGE_ALLOW_WRITES: "true"'), generationTrue: (y) => y.replace('BG_BRIDGE_ALLOW_GENERATION_CONFIRMATION: "false"', 'BG_BRIDGE_ALLOW_GENERATION_CONFIRMATION: "true"'), socialWritesTrue: (y) => y.replace('BG_BRIDGE_ALLOW_SOCIAL_WRITES: "false"', 'BG_BRIDGE_ALLOW_SOCIAL_WRITES: "true"'), stripeTrue: (y) => y.replace('BG_BRIDGE_ALLOW_STRIPE_CHECKOUT: "false"', 'BG_BRIDGE_ALLOW_STRIPE_CHECKOUT: "true"'), bootstrapTrue: (y) => y.replace('BG_BRIDGE_ALLOW_WORKSPACE_BOOTSTRAP: "false"', 'BG_BRIDGE_ALLOW_WORKSPACE_BOOTSTRAP: "true"'), broadDraftTrue: (y) => y.replace('BG_BRIDGE_ALLOW_DRAFT_WORKFLOW: "false"', 'BG_BRIDGE_ALLOW_DRAFT_WORKFLOW: "true"'),
    onboardingFalse: (y) => y.replace('BG_BRIDGE_ALLOW_FOUNDER_ONBOARDING: "true"', 'BG_BRIDGE_ALLOW_FOUNDER_ONBOARDING: "false"'), intake: (y) => y + 'BG_BRIDGE_ALLOW_FOUNDER_ASSET_INTAKE: "true"\n', social: (y) => y + 'BG_BRIDGE_ALLOW_FOUNDER_SOCIAL_CONNECTIONS: "true"\n', video: (y) => y + 'BG_BRIDGE_ALLOW_FOUNDER_VIDEO: "true"\n', workspace: (y) => y + 'BG_BRIDGE_ALLOW_FOUNDER_ADDITIONAL_WORKSPACE: "true"\n', port: (y) => y + 'PORT: "8080"\n', linkedin: (y) => y + 'LINKEDIN_CLIENT_ID: "x"\n', dup: (y) => y + 'BG_BRIDGE_ALLOW_WRITES: "false"\n', comment: (y) => '# x\n' + y, newline: (y) => y.replace('BIZGENIE_ENVIRONMENT: "staging"', 'BIZGENIE_ENVIRONMENT: "staging\\n"'),
    wrongSha: (y) => y.replace(/BG_BRIDGE_SOURCE_SHA: "[0-9a-f]{40}"/, 'BG_BRIDGE_SOURCE_SHA: "' + 'a'.repeat(40) + '"'), wrongRevision: (y) => y.replace(NEWA, 'bizgenie-api-staging-00099-zzz'), wrongTarget: (y) => y.replace('a0-dfd49116---', 'a1-dfd49116---'), wrongBodyHash: (y) => y.replace(/(BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256: ")[0-9a-f]/, '$1' + 'f'.replace('f', 'e')), wrongProject: (y) => y.replace(FONZO.project_id, FAIRWAY_PROJECT), wrongTenant: (y) => y.replace(new RegExp(TENANT, 'g'), 'tenant_other'), wrongReview: (y) => y.replace(/BG_BRIDGE_REVIEW_REF: "[^"]*"/, 'BG_BRIDGE_REVIEW_REF: "' + ref(999) + '"'), secretKey: (y) => y.replace('sb_publishable_synthetic', 'sb_secret_x'),
  };
  for (const [name, edit] of Object.entries(edits)) for (const profile of ['A1', 'A2']) { const w = world(profile, { mutateYaml: edit }); const r = w.deploy('bridge'); assert.notStrictEqual(r.status, 0, `${profile} ${name}`); assert.doesNotMatch(w.calls(), /run deploy bizgenie-studio/, `${profile} ${name}`); }
  for (const profile of ['A1', 'A2']) { const w = world(profile, { mutateManifest: (m) => ({ ...m, environment: { ...m.environment, BG_BRIDGE_BIND: '127.0.0.1' } }) }); assert.notStrictEqual(w.deploy('bridge').status, 0); assert.doesNotMatch(w.calls(), /run deploy bizgenie-studio/); }
  const a2draft = world('A2', { mutateYaml: (y) => y.replace(CAMPAIGN, '44444444-4444-4444-8444-444444444444') }); assert.notStrictEqual(a2draft.deploy('bridge').status, 0); assert.doesNotMatch(a2draft.calls(), /run deploy bizgenie-studio/);
});
test('profile evidence: new, valid, pairwise distinct and never reused from A0 or the previous stage', { skip: !tools }, () => {
  for (const profile of ['A1', 'A2']) {
    const cases = { missing: { EV_PROFILE_APPROVAL: '' }, notUrl: { EV_PROFILE_SCOPE: 'https://example.com/x' }, duplicate: { EV_PROFILE_ROLLBACK: ref(profile === 'A1' ? 101 : 201) }, reusedA0Approval: { EV_PROFILE_APPROVAL: A0REFS.evApproval }, reusedA0Tag: { EV_PROFILE_SCOPE: A0REFS.evTag }, reusedA0Rollback: { EV_PROFILE_ROLLBACK: A0REFS.evRollback } };
    if (profile === 'A2') Object.assign(cases, { draftMissing: { EV_DRAFT_APPROVAL: '' }, draftDuplicate: { EV_DRAFT_BINDING: ref(211) }, reusedA1: { EV_DRAFT_ROLLBACK: ref(103) } });
    for (const [name, env] of Object.entries(cases)) { const w = world(profile); const r = w.deploy('bridge', env); assert.notStrictEqual(r.status, 0, `${profile} ${name}`); assert.doesNotMatch(w.calls(), /run deploy bizgenie-studio/, `${profile} ${name}`); }
  }
});
test('profile smoke: exact named checks (including profile-permission and Fonzo identity checks), mandatory authenticated read, canonical destination, then the shift consumes only that evidence; INDETERMINATE protections come from the reviewed library', { skip: !tools || !have('curl') }, () => {
  for (const profile of ['A1', 'A2']) {
    const w = world(profile); assert.strictEqual(w.deploy('bridge').status, 0); const sm = w.smoke(); assert.strictEqual(sm.status, 0, out(sm)); const e = JSON.parse(fs.readFileSync(w.evid(), 'utf8'));
    assert.strictEqual(e.tag, `${w.lc}-dfd49116`); assert.strictEqual(e.revision, NEWB); assert.strictEqual(e.authenticatedRead, true); assert.ok(e.checks.every((c) => c.result === 'PASS')); assert.ok(e.checks.some((c) => /recommendations permission ACTIVE/.test(c.name)) && e.checks.some((c) => /Fonzo project fingerprint/.test(c.name))); assert.strictEqual(e.checks.some((c) => /draft workflow ACTIVE for the pinned campaign/.test(c.name)), profile === 'A2');
    assert.ok(!out(sm).includes(SYN_JWT));
    // shift: success path, with the stub moving traffic exactly
    fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), `#!/bin/sh\nf="$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"; jq '.status.traffic=[{revisionName:"${NEWB}",percent:100,tag:"${w.lc}-dfd49116",url:"https://${w.lc}-dfd49116---${HOST}"},{revisionName:"${profile === 'A1' ? A0REV : A1REV}",tag:"${profile === 'A1' ? 'a0' : 'a1'}-dfd49116",url:"https://x---${HOST}"}] | .status.latestReadyRevisionName="${NEWB}"' "$f" > "$f.x" && mv "$f.x" "$f"\n`);
    const bad = w.deploy('shift-bridge', { PROFILE_CONFIRM_REVISION: 'wrong' }); assert.notStrictEqual(bad.status, 0); assert.doesNotMatch(w.calls(), /update-traffic/);
    const ok = w.deploy('shift-bridge', { PROFILE_CONFIRM_REVISION: NEWB }); assert.strictEqual(ok.status, 0, out(ok)); assert.match(ok.stdout, /bridge now serves/); assert.match(w.calls(), new RegExp(`update-traffic bizgenie-studio-bridge-staging .*--to-revisions=${NEWB}=100`));
  }
});
test('profile smoke refuses every wrong shape: failed authenticated read, wrong identity, missing pinned campaign, forbidden destination; no PASS evidence, earlier evidence removed, shift refused', { skip: !tools || !have('curl') }, () => {
  const w = world('A2'); assert.strictEqual(w.deploy('bridge').status, 0); assert.strictEqual(w.smoke().status, 0); assert.ok(fs.existsSync(w.evid()));
  fs.writeFileSync(path.join(w.d, 'auth-body'), JSON.stringify({ workspaces: [{ project_id: FAIRWAY_PROJECT }] })); const r = w.smoke(); assert.notStrictEqual(r.status, 0); assert.ok(!fs.existsSync(w.evid()), 'earlier evidence must be removed');
  const sh = w.deploy('shift-bridge', { PROFILE_CONFIRM_REVISION: NEWB }); assert.notStrictEqual(sh.status, 0); assert.doesNotMatch(w.calls(), /update-traffic/);
  const w2 = world('A2'); assert.strictEqual(w2.deploy('bridge').status, 0); const st = w2.st(); delete st.campaignId; fs.writeFileSync(path.join(w2.priv, 'a2-state.json'), JSON.stringify(st)); assert.notStrictEqual(w2.smoke().status, 0);
  const w3 = world('A1'); assert.strictEqual(w3.deploy('bridge').status, 0); const j = JSON.parse(fs.readFileSync(w3.svcFile, 'utf8')); j.status.url = 'https://other-service-g3z4wwvftq-ew.a.run.app'; fs.writeFileSync(w3.svcFile, JSON.stringify(j)); const rr = w3.smoke(); assert.notStrictEqual(rr.status, 0); assert.strictEqual((fs.existsSync(path.join(w3.d, 'curl-argv.log')) ? fs.readFileSync(path.join(w3.d, 'curl-argv.log'), 'utf8') : '').split('\n').filter((l) => l && !/docker\.pkg\.dev\/v2\//.test(l)).join('\n'), '', 'no non-registry request may be made to a forbidden destination');
  const w4 = world('A1'); assert.strictEqual(w4.deploy('bridge').status, 0); fs.writeFileSync(path.join(w4.d, 'auth-code'), '401'); assert.notStrictEqual(w4.smoke().status, 0); assert.ok(!fs.existsSync(w4.evid()));
});
test('rollback restores the previous-stage revision with an exact readback, and a failed recovery locks the profile (INDETERMINATE)', { skip: !tools }, () => {
  const w = world('A1'); const patch = fs.readFileSync(path.join(w.home, 'bin', 'gcloud'), 'utf8'); fs.writeFileSync(path.join(w.home, 'bin', 'gcloud'), patch.replace('[ -f "$STUB_DIR/traffic-effect.sh" ] && bash "$STUB_DIR/traffic-effect.sh" "$@"; true;;', 'if [ -f "$STUB_DIR/traffic-effect.sh" ]; then bash "$STUB_DIR/traffic-effect.sh" "$@" || exit 1; fi;;'));
  const j = JSON.parse(fs.readFileSync(w.svcFile, 'utf8')); fs.copyFileSync(w.svcFile, w.svcFile + '.orig'); j.status.traffic = [{ revisionName: NEWB, percent: 100 }]; fs.writeFileSync(w.svcFile, JSON.stringify(j));
  fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), '#!/bin/sh\nf="$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"; rm -f "$f"\n'); const bad = w.deploy('rollback-bridge'); assert.notStrictEqual(bad.status, 0); assert.match(bad.stderr, /INDETERMINATE/); assert.ok(fs.existsSync(path.join(w.priv, 'a1-indeterminate.json')));
  for (const sub of ['bridge', 'check-templates', 'shift-bridge']) { const r = w.deploy(sub, { PROFILE_CONFIRM_REVISION: NEWB }); assert.notStrictEqual(r.status, 0, sub); assert.match(r.stderr, /INDETERMINATE/, sub); }
  fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), `#!/bin/sh\ncp "$STUB_DIR/svc-bizgenie-studio-bridge-staging.json.orig" "$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"\n`); const ok = w.deploy('rollback-bridge'); assert.strictEqual(ok.status, 0, out(ok)); assert.ok(!fs.existsSync(path.join(w.priv, 'a1-indeterminate.json')));
});
test('generated artefacts are reproducible from the reviewed A0 sources; the security-critical smoke blocks are carried over byte for byte; the A0 files are untouched', { skip: !tools }, () => {
  const root = path.join(__dirname, '..'); const before = ['a0-lib.sh', 'profile-smoke.sh', 'profile-founder-run.sh'].map((f) => fs.readFileSync(path.join(S, f), 'utf8')); execFileSync('bash', [path.join(S, 'build-profile-bundle.sh')], { cwd: root });
  ['a0-lib.sh', 'profile-smoke.sh', 'profile-founder-run.sh'].forEach((f, i) => assert.strictEqual(fs.readFileSync(path.join(S, f), 'utf8'), before[i], `${f} drifted: run scripts/release08/build-profile-bundle.sh`));
  const a0 = fs.readFileSync(path.join(S, 'a0-deploy.sh'), 'utf8'), lib = fs.readFileSync(path.join(S, 'a0-lib.sh'), 'utf8'); assert.ok(a0.startsWith(lib), 'a0-lib.sh must be the reviewed a0-deploy.sh up to its dispatch'); assert.ok(!/^case "\$\{1:-\}" in$/m.test(lib));
  const smoke0 = fs.readFileSync(path.join(S, 'a0-smoke.sh'), 'utf8').split('\n'), smoke1 = fs.readFileSync(path.join(S, 'profile-smoke.sh'), 'utf8');
  const critical = smoke0.filter((l) => !/A0 SMOKE/.test(l) && /curl -q|^BRIDGE_(SERVICE|REGIONAL)_ORIGIN=|^BRIDGE_PROJECT_NUMBER=|^NORM=|^jq -e "\$NORM"|^TRAFFIC=|--proto =https|^\[ "\$\(jq -r '\.metadata|^\[ "\$URL" =|^LIVE=|^\[\[ "\$LIVE"|^URL=|^read -rs|^\[ -n "\$T" \]|rm -f "\$EVID"|authenticatedRead:true|^BODY=|^trap /.test(l));
  assert.ok(critical.length >= 15, 'found ' + critical.length); for (const l of critical) assert.ok(smoke1.includes(l), 'profile smoke lost a reviewed line: ' + l.slice(0, 80));
  assert.strictEqual(spawnSync('bash', ['-n', path.join(S, 'profile-founder-run.sh')]).status, 0); assert.strictEqual(spawnSync('bash', [path.join(S, 'profile-founder-run.sh'), 'A9'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: os.tmpdir() } }).status, 1);
});
test('OCI: an approved bridge INDEX is resolved before the A1/A2 deploy; the revision must report the verified linux/amd64 child; state and evidence keep parent and runtime; the shift re-resolves', { skip: !tools || !have('curl') }, () => {
  for (const profile of ['A1', 'A2']) {
    const w = world(profile, { bridgeIndex: true }); const r = w.deploy('bridge'); assert.strictEqual(r.status, 0, profile + out(r)); noTrafficOrApi(w);
    const st = w.st(); assert.strictEqual(st.bridgeParentDigest, BIDX); assert.strictEqual(st.bridgeDigest, BCH); assert.strictEqual(st.apiParentDigest, NAD); assert.strictEqual(st.apiDigest, NAD);
    assert.strictEqual(w.smoke().status, 0); const e = JSON.parse(fs.readFileSync(w.evid(), 'utf8')); assert.strictEqual(e.parentDigest, BIDX); assert.strictEqual(e.digest, BCH); assert.strictEqual(e.apiParentDigest, NAD);
    fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), `#!/bin/sh\nf="$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"; jq '.status.traffic=[{revisionName:"${NEWB}",percent:100,tag:"${w.lc}-dfd49116",url:"https://${w.lc}-dfd49116---${HOST}"}] | .status.latestReadyRevisionName="${NEWB}"' "$f" > "$f.x" && mv "$f.x" "$f"\n`);
    const other = w.deploy('shift-bridge', { PROFILE_CONFIRM_REVISION: NEWB, BRIDGE_REF: BRREF }); assert.notStrictEqual(other.status, 0); assert.match(other.stderr, /differ from the deployed/); assert.doesNotMatch(w.calls(), /update-traffic/);
    const ok = w.deploy('shift-bridge', { PROFILE_CONFIRM_REVISION: NEWB }); assert.strictEqual(ok.status, 0, out(ok)); assert.match(w.calls(), /update-traffic bizgenie-studio-bridge-staging .*--to-revisions=/);
  }
});
test('OCI: a bridge revision reporting the index or any other digest, a bad index, or a missing/invalid A0 API parent digest is refused before or after deploy without shifting', { skip: !tools }, () => {
  for (const profile of ['A1', 'A2']) {
    let w = world(profile, { bridgeIndex: true }); const f = path.join(w.d, `rev-${NEWB}.json`); let j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.imageDigest = `${REPO}/x@${BIDX}`; fs.writeFileSync(f, JSON.stringify(j)); let r = w.deploy('bridge'); assert.notStrictEqual(r.status, 0, profile + ' index digest'); assert.match(r.stderr, /differs from the verified runtime digest/); assert.doesNotMatch(w.calls(), /update-traffic/);
    w = world(profile, { bridgeIndex: true }); fs.writeFileSync(path.join(w.d, 'oci', BIDX.slice(7)), JSON.stringify({ schemaVersion: 2, manifests: [] })); r = w.deploy('bridge'); assert.notStrictEqual(r.status, 0); assert.doesNotMatch(w.calls(), /run deploy bizgenie-studio|update-traffic/);
    w = world(profile, { bridgeIndex: true }); fs.rmSync(path.join(w.d, 'oci', BCH.slice(7))); r = w.deploy('bridge'); assert.notStrictEqual(r.status, 0); assert.doesNotMatch(w.calls(), /run deploy bizgenie-studio|update-traffic/);
    for (const bad of ['', 'sha256:xyz']) { w = world(profile); const a0 = path.join(w.priv, 'a0-state.json'); const s0 = JSON.parse(fs.readFileSync(a0, 'utf8')); if (bad === '') delete s0.apiParentDigest; else s0.apiParentDigest = bad; fs.writeFileSync(a0, JSON.stringify(s0)); r = w.deploy('bridge'); assert.notStrictEqual(r.status, 0, profile + ' ' + bad); assert.match(r.stderr, /approved API parent digest/); assert.doesNotMatch(w.calls(), /run deploy bizgenie-studio/); }
    w = world(profile); assert.strictEqual(w.deploy('bridge').status, 0); assert.strictEqual(w.smoke().status, 0); const ev = JSON.parse(fs.readFileSync(w.evid(), 'utf8')); fs.writeFileSync(w.evid(), JSON.stringify({ ...ev, parentDigest: 'sha256:' + '7'.repeat(64) })); r = w.deploy('shift-bridge', { PROFILE_CONFIRM_REVISION: NEWB }); assert.notStrictEqual(r.status, 0, 'evidence parent mismatch'); assert.doesNotMatch(w.calls(), /update-traffic/);
  }
});
test('prepare pins the accepted Fonzo scope: the entered tenant/project/brand must hash to the accepted fingerprints before anything is written', { skip: !tools }, () => {
  const m = fs.readFileSync(path.join(S, 'profile-run.main.sh'), 'utf8'); const line = m.split('\n').find((l) => /do not match the accepted Fonzo fingerprints/.test(l)); assert.ok(line, 'pin check present'); assert.ok(m.indexOf(line) < m.indexOf('INPUT=$(jq -n'), 'pin precedes any input/profile construction');
  const probe = (t, p, b) => spawnSync('bash', ['-c', `die() { echo "STOP: $*"; exit 1; }; h8() { printf %s "$1" | sha256sum | cut -c1-8; }; TENANT_ID=$1 PROJECT_ID=$2 BRAND_ID=$3; ${line.trim()}; echo PINNED`, '_', t, p, b], { encoding: 'utf8', env: { PATH: process.env.PATH, EXPECT_TENANT_H: h8('tenant-x'), EXPECT_FONZO_PROJECT_H: h8('proj-x'), EXPECT_FONZO_BRAND_H: h8('brand-x') } });
  assert.match(probe('tenant-x', 'proj-x', 'brand-x').stdout, /PINNED/);
  for (const bad of [['tenant-y', 'proj-x', 'brand-x'], ['tenant-x', 'proj-y', 'brand-x'], ['tenant-x', 'proj-x', 'brand-y'], ['', '', '']]) { const r = probe(...bad); assert.notStrictEqual(r.status, 0); assert.match(r.stdout, /accepted Fonzo fingerprints/); assert.doesNotMatch(r.stdout, /PINNED/); }
  assert.match(m, /1e34d928/); assert.match(m, /b65f0d4f/); assert.match(m, /7129d2ba/);
});

// ======== A1/A2 isolated launcher (BG-RELEASE08-A1-PREFLIGHT-FIX-01): the REAL generated runner is executed, so its `env -i` launcher is part of the path ========
const RUNNER = path.join(S, 'profile-founder-run.sh'); const NEWAPPR = ref(7258543345 % 100000);
function launchWorld({ templateName = false, extraTemplateEnv = [], profile = 'A1' } = {}) {
  const w = world(profile); const sf = path.join(w.d, 'svc-bizgenie-studio-bridge-staging.json'), prevRev = profile === 'A1' ? A0REV : A1REV, rf = path.join(w.d, `rev-${prevRev}.json`);
  const S_ = JSON.parse(fs.readFileSync(sf, 'utf8')), R_ = JSON.parse(fs.readFileSync(rf, 'utf8'));
  if (templateName) R_.spec.containers[0].name = 'bizgenie-studio-bridge-1'; for (const e of extraTemplateEnv) S_.spec.template.spec.containers[0].env.push(e);
  fs.writeFileSync(sf, JSON.stringify(S_)); fs.writeFileSync(rf, JSON.stringify(R_));
  const bin = path.join(w.home, 'bin'); for (const t of ['gcloud', 'curl']) { fs.renameSync(path.join(bin, t), path.join(w.home, t + '-real.sh')); fs.writeFileSync(path.join(bin, t), `#!/bin/bash\nexport STUB_DIR="$HOME/stub"\nenv | grep -oE '^(EV_[A-Z_]*|LEAKCHECK|SECRETX)=' >> "$HOME/stub/envseen.log"\nexec "$HOME/${t}-real.sh" "$@"\n`); fs.chmodSync(path.join(bin, t), 0o755); }
  const runner = (copy) => { if (!copy) return RUNNER; const p = path.join(w.home, 'runner-test-copy.sh'); fs.writeFileSync(p, fs.readFileSync(RUNNER, 'utf8').split('5cfdc9a2c4ba86676a1d1f365f3edc493cf039ea7829265e80f4a5a679b1667f').join(BRIDGE_IMAGE_DIGEST.slice(7))); return p; };
  const launch = (cmd, env = {}, input = '', copy = false) => spawnSync('bash', [runner(copy), profile, cmd], { input, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: w.home, LEAKCHECK: '1', SECRETX: 'sentinel', EV_APPROVAL: ref(99), EV_RECONCILIATION: ref(98), ...env } });
  const seen = () => (fs.existsSync(path.join(w.d, 'envseen.log')) ? fs.readFileSync(path.join(w.d, 'envseen.log'), 'utf8') : '');
  return { ...w, launch, seen };
}
test('isolated launcher: preflight with the approved container-name discrepancy passes only when the approval reference crosses the isolation boundary; nothing else leaks', { skip: !tools }, () => {
  const x = launchWorld({ templateName: true }); const ok = x.launch('preflight', { EV_BRIDGE_RECONCILIATION: NEWAPPR }); assert.strictEqual(ok.status, 0, out(ok)); assert.match(out(ok), /TEMPLATE CHECK: PASS/); assert.match(out(ok), new RegExp(`approved bridge reconciliation \\(evidence ${NEWAPPR.replace(/[/.#]/g, '\\$&')}\\)`)); assert.match(out(ok), /container-name\(\(unnamed\)<-bizgenie-studio-bridge-1\)/);
  const seen = x.seen(); assert.match(seen, /EV_BRIDGE_RECONCILIATION=/); assert.doesNotMatch(seen, /EV_APPROVAL=|EV_RECONCILIATION=|LEAKCHECK=|SECRETX=/, 'env -i isolation preserved: nothing but the approved reference crosses');
  const missing = x.launch('preflight'); assert.notStrictEqual(missing.status, 0); assert.match(out(missing), /export EV_BRIDGE_RECONCILIATION/);
  assert.doesNotMatch(x.calls(), /run deploy|update-traffic/);
});
test('isolated launcher: malformed, foreign or reused reconciliation references are refused before or at the comparator; nothing is deployed', { skip: !tools }, () => {
  const x = launchWorld({ templateName: true });
  for (const bad of ['abc', 'http://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-1', 'https://github.com/other/bizgenie-api/issues/191#issuecomment-1', 'https://github.com/shirrie01/bizgenie-api/issues/190#issuecomment-1', NEWAPPR + ' x', NEWAPPR + '\n', 'https://example.com/x']) { const r = x.launch('preflight', { EV_BRIDGE_RECONCILIATION: bad }); assert.notStrictEqual(r.status, 0, JSON.stringify(bad)); assert.match(out(r), /not a #191 issue-comment URL/, JSON.stringify(bad)); }
  assert.doesNotMatch(x.calls(), /services describe/, 'a malformed reference stops the launcher before any cloud read');
  const reuse = x.launch('preflight', { EV_BRIDGE_RECONCILIATION: ref(5) }); assert.notStrictEqual(reuse.status, 0); assert.match(out(reuse), /reuses the A0 evidence reference evBridgeReconciliation/);
  assert.doesNotMatch(x.calls(), /run deploy|update-traffic/);
});
test('A1 comparator accepts ONLY the container-name discrepancy: historical A0 environment differences and any other drift are refused even with a valid approval', { skip: !tools }, () => {
  for (const extra of [[{ name: 'BG_BRIDGE_ALLOW_FOUNDER_CAMPAIGN_ROOT', value: 'true' }], [{ name: 'BG_BRIDGE_ALLOW_DRAFT_WORKFLOW', value: 'true' }], [{ name: 'BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256', value: 'f'.repeat(64) }], [{ name: 'BG_BRIDGE_UNREVIEWED_FLAG', value: 'true' }]]) {
    const x = launchWorld({ templateName: true, extraTemplateEnv: extra }); const r = x.launch('preflight', { EV_BRIDGE_RECONCILIATION: NEWAPPR }); assert.notStrictEqual(r.status, 0, extra[0].name); assert.match(out(r), /template differs/); assert.match(out(r), new RegExp(`ENV c0\\.${extra[0].name}`)); assert.doesNotMatch(out(r), /TEMPLATE CHECK: PASS/);
  }
  const noDiff = launchWorld(); const r2 = noDiff.launch('preflight'); assert.strictEqual(r2.status, 0, out(r2)); assert.match(out(r2), /TEMPLATE CHECK: PASS/);
  const sidecar = launchWorld({ templateName: true }); const rf = path.join(sidecar.d, `rev-${A0REV}.json`); const R_ = JSON.parse(fs.readFileSync(rf, 'utf8')); R_.spec.containers[0].ports = [{ containerPort: 9090 }]; fs.writeFileSync(rf, JSON.stringify(R_)); const r3 = sidecar.launch('preflight', { EV_BRIDGE_RECONCILIATION: NEWAPPR }); assert.notStrictEqual(r3.status, 0);
});
test('isolated launcher: the approved reference survives into `run` (template check inside the same isolated process); missing reference refuses there too', { skip: !tools }, () => {
  const x = launchWorld({ templateName: true }); const input = `${ref(101)}\n${ref(102)}\n${ref(103)}\n`;
  const r = x.launch('run', { EV_BRIDGE_RECONCILIATION: NEWAPPR }, input, true); assert.match(out(r), /bridge image: approved/); assert.match(out(r), new RegExp(`approved bridge reconciliation \\(evidence ${NEWAPPR.replace(/[/.#]/g, '\\$&')}\\)`), 'reference reached the comparator inside run');
  assert.doesNotMatch(x.seen(), /EV_APPROVAL=|EV_RECONCILIATION=|LEAKCHECK=|SECRETX=/);
  const x2 = launchWorld({ templateName: true }); const m = x2.launch('run', {}, input, true); assert.notStrictEqual(m.status, 0); assert.match(out(m), /export EV_BRIDGE_RECONCILIATION/); assert.doesNotMatch(x2.calls(), /run deploy|update-traffic/);
  const x3 = launchWorld({ templateName: true }); const d = x3.launch('run', { EV_BRIDGE_RECONCILIATION: ref(101) }, input, true); assert.notStrictEqual(d.status, 0); assert.match(out(d), /must be distinct from EV_PROFILE_APPROVAL/); assert.doesNotMatch(x3.calls(), /run deploy|update-traffic/);
});

test('smoke token hardening: a malformed or injection-shaped token is refused with fixed reasons BEFORE any authenticated request; no evidence is written and the token is never echoed', { skip: !tools || !have('curl') }, () => {
  const bad = { quote: 'a"b.c.d', singleQuote: "a'b.c.d", backslash: 'a\\b.c.d', space: SYN_JWT + ' extra', directive: SYN_JWT + '" -o /tmp/x', bearer: 'Bearer ' + SYN_JWT, twoParts: 'aaa.bbb', notJson: 'AAAA.BBBB.CCCC', headerWithoutAlg: b64u({ typ: 'JWT' }) + '.' + b64u({}) + '.' + 'S'.repeat(43), headerArray: b64u([]) + '.' + b64u({}) + '.sig', tooLong: 'a'.repeat(9000), empty: '' };
  for (const profile of ['A1', 'A2']) { const w = world(profile); assert.strictEqual(w.deploy('bridge').status, 0);
    for (const [name, tok] of Object.entries(bad)) { fs.rmSync(path.join(w.d, 'curl-stdin.log'), { force: true }); const r = w.smoke(tok); assert.notStrictEqual(r.status, 0, `${profile} ${name}`); assert.match(out(r), /token shape check FAILED|mandatory/, `${profile} ${name}`); assert.ok(!fs.existsSync(w.evid()), `${profile} ${name}: no evidence`); assert.ok(!fs.existsSync(path.join(w.d, 'curl-stdin.log')), `${profile} ${name}: no authenticated request`); if (tok.length > 8) assert.ok(!out(r).includes(tok), `${profile} ${name}: token echoed`); }
    assert.strictEqual(w.smoke().status, 0, 'a well-formed token still passes'); }
});
test('smoke-only continuation (A1 smoke) against the EXISTING deployed revision through the isolated runner: no deployment, no template check, evidence only after every check passes', { skip: !tools || !have('curl') }, () => {
  const x = launchWorld({ templateName: true }); const b = x.deploy('bridge', { EV_BRIDGE_RECONCILIATION: NEWAPPR }); assert.strictEqual(b.status, 0, out(b)); const before = x.calls().split('\n').filter((l) => /run deploy/.test(l)).length;
  const r = x.launch('smoke', {}, SYN_JWT + '\n'); assert.strictEqual(r.status, 0, out(r)); assert.match(out(r), /A1 SMOKE: PASS/); const e = JSON.parse(fs.readFileSync(x.evid(), 'utf8')); assert.strictEqual(e.revision, NEWB); assert.ok(e.checks.every((c) => c.result === 'PASS')); assert.strictEqual(e.authenticatedRead, true);
  assert.strictEqual(x.calls().split('\n').filter((l) => /run deploy/.test(l)).length, before, 'the smoke deployed nothing'); assert.doesNotMatch(x.calls(), /update-traffic/); assert.doesNotMatch(out(r), /TEMPLATE CHECK/);
  fs.rmSync(path.join(x.priv, 'a1-state.json')); const none = x.launch('smoke', {}, SYN_JWT + '\n'); assert.notStrictEqual(none.status, 0); assert.match(out(none), /nothing to smoke/);
});

// ---- A1 verify-live: independent read-only verification of the LIVE deployment before the pinned campaign request ----
function liveWorld(mut = {}) {
  const w = world('A1'); const pin = JSON.parse(fs.readFileSync(path.join(w.priv, 'a1-manifest.json'), 'utf8')).environment.BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256;
  const liveEnv = envList(JSON.parse(fs.readFileSync(path.join(w.d, `rev-${NEWB}.json`), 'utf8')).spec.containers[0].env.reduce((o, e) => ({ ...o, [e.name]: e.value }), {}));
  const j = JSON.parse(fs.readFileSync(w.svcFile, 'utf8')); j.status.traffic = [{ revisionName: NEWB, percent: 100, tag: 'a1-dfd49116', url: `https://a1-dfd49116---${HOST}` }]; j.status.latestReadyRevisionName = NEWB; if (mut.traffic) j.status.traffic = mut.traffic; fs.writeFileSync(w.svcFile, JSON.stringify(j));
  const rj = JSON.parse(fs.readFileSync(path.join(w.d, `rev-${NEWB}.json`), 'utf8')); if (mut.env) rj.spec.containers[0].env = mut.env(rj.spec.containers[0].env); if (mut.digest) rj.status.imageDigest = `${REPO}/x@${mut.digest}`; if (mut.ready === false) rj.status.conditions = [{ type: 'Ready', status: 'False' }]; fs.writeFileSync(path.join(w.d, `rev-${NEWB}.json`), JSON.stringify(rj));
  const st = JSON.parse(fs.readFileSync(path.join(w.priv, 'a1-state.json'), 'utf8')); Object.assign(st, { bridgeRevision: NEWB, bridgeDigest: BRIDGE_IMAGE_DIGEST, bridgeParentDigest: BRIDGE_IMAGE_DIGEST, bodySha256: pin }, mut.state || {}); fs.writeFileSync(path.join(w.priv, 'a1-state.json'), JSON.stringify(st));
  if (mut.apiTagMoved) { const a = JSON.parse(fs.readFileSync(path.join(w.d, 'svc-bizgenie-api-staging.json'), 'utf8')); a.status.traffic = a.status.traffic.map((t) => (t.tag ? { ...t, revisionName: BA } : t)); fs.writeFileSync(path.join(w.d, 'svc-bizgenie-api-staging.json'), JSON.stringify(a)); }
  const verify = (env = {}) => w.deploy('verify-live', { A1_EXPECT_REVISION: NEWB, A1_EXPECT_API_REVISION: NEWA, A1_EXPECT_BODY_SHA256: pin, ...env });
  return { ...w, verify, pin };
}
test('verify-live passes only for the exact live A1 revision at 100%, runtime digest, pinned API revision and body pin; it is strictly read-only', { skip: !tools || !have('curl') }, () => {
  const w = liveWorld(); const r = w.verify(); assert.strictEqual(r.status, 0, out(r)); assert.match(out(r), /LIVE VERIFIED \(read-only\)/); assert.doesNotMatch(w.calls(), /update-traffic|run deploy|services update|add-iam|set-iam|sql|psql/);
  const bad = world('A1').deploy('verify-live'); assert.notStrictEqual(bad.status, 0, 'the built-in expected revision is the approved 00008-nuj, not a test revision');
  assert.match(fs.readFileSync(path.join(S, 'profile-deploy.sh'), 'utf8'), /A1_EXPECT_REVISION:-bizgenie-studio-bridge-staging-00008-nuj\}.*A1_EXPECT_API_REVISION:-bizgenie-api-staging-00035-juq\}.*A1_EXPECT_BODY_SHA256:-e6efb9c8ede23190651e72cd15d4053576126f0ae9d00e818239ac34bb9d14a6\}/);
});
test('verify-live refuses every drift: wrong revision, runtime digest, split or missing traffic, not Ready, broad flag open, founder flag closed, wrong API pin, wrong body pin, moved API tag', { skip: !tools || !have('curl') }, () => {
  const setv = (name, value) => (env) => env.map((e) => (e.name === name ? { ...e, value } : e));
  const cases = {
    stateRevision: [{ state: { bridgeRevision: 'bizgenie-studio-bridge-staging-00009-xyz' } }, /does not record the approved A1 bridge revision/],
    stateDigest: [{ state: { bridgeDigest: 'sha256:' + 'e'.repeat(64) } }, /digests .* differ/],
    runtimeDigest: [{ digest: 'sha256:' + 'd'.repeat(64) }, /runtime digest .* differs|differ/],
    split: [{ traffic: [{ revisionName: NEWB, percent: 90 }, { revisionName: A0REV, percent: 10 }] }, /not serving exactly/],
    other: [{ traffic: [{ revisionName: A0REV, percent: 100 }] }, /not serving exactly/],
    notReady: [{ ready: false }, /not Ready/],
    broadOpen: [{ env: setv('BG_BRIDGE_ALLOW_WRITES', 'true') }, /permission|false/i],
    socialOpen: [{ env: setv('BG_BRIDGE_ALLOW_SOCIAL_WRITES', 'true') }, /permission|false/i],
    founderClosed: [{ env: setv('BG_BRIDGE_ALLOW_FOUNDER_CAMPAIGN_ROOT', 'false') }, /three A1 founder|true/i],
    apiPin: [{ env: setv('BG_BRIDGE_REVISION', 'bizgenie-api-staging-00099-zzz') }, /not pinned to the approved API revision/],
    bodyPinLive: [{ env: setv('BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256', 'f'.repeat(64)) }, /campaign pin is not the approved/],
    bodyPinState: [{ state: { bodySha256: 'f'.repeat(64) } }, /recorded campaign body pin/],
    apiTag: [{ apiTagMoved: true }, /API tag|no longer points/],
  };
  for (const [name, [mut, re]] of Object.entries(cases)) { const w = liveWorld(mut); const r = w.verify(); assert.notStrictEqual(r.status, 0, name); assert.match(out(r), re, name); assert.doesNotMatch(w.calls(), /update-traffic|run deploy|services update/, name); }
  const wr = liveWorld(); assert.notStrictEqual(wr.verify({ A1_EXPECT_API_REVISION: 'bizgenie-api-staging-00036-aaa' }).status, 0, 'recorded API revision must be the approved one');
});
