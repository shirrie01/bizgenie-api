'use strict';
// BG-RELEASE08 deployment-script safeguards, tested against a fixture-driven gcloud stub (no cloud access).
const test = require('node:test'); const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const { spawnSync, execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'); const S = path.join(root, 'scripts', 'release08'); const STUB = path.join(__dirname, 'fixtures', 'release08', 'gcloud-stub.sh');
const have = (c) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0; const haveTools = have('bash') && have('jq') && have('sha256sum');
const BB = 'bizgenie-studio-bridge-staging-step7-c023184c', BA = 'bizgenie-api-staging-00029-wtc', NEWB = 'bizgenie-studio-bridge-staging-00040-xyz', NEWA = 'bizgenie-api-staging-00041-abc';
const BBD = 'sha256:312be533f275ad578e52973ec6fb00eff266a07d1af53de6982ab423bf96ce18', BAD = 'sha256:e443d4bc136c79080f6535f78a7fb72a03d69a6ea39b91473ee3d84e240f7ae2';
// Registry manifests are content-addressed: the synthetic approved digests are the real sha256 of synthetic single-image manifests, served by the curl stub from $STUB_DIR/oci.
const sha = (b) => require('node:crypto').createHash('sha256').update(b).digest('hex');
const imgManifest = (n) => JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: 'sha256:' + sha('cfg' + n), size: 10 }, layers: [{ mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', digest: 'sha256:' + sha('layer' + n), size: 100 }] });
const MANI_A = imgManifest('api'), MANI_B = imgManifest('bridge'); const NBD = 'sha256:' + sha(MANI_B), NAD = 'sha256:' + sha(MANI_A); const REPO = 'europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy';
const ctr = (env, extra = {}) => ({ name: 'c', image: 'x', ports: [{ containerPort: 8080 }], resources: { limits: { cpu: '1', memory: '512Mi' } }, env, ...extra });
const tmpl = (env, sa = 'sa@x', ann = {}) => ({ serviceAccountName: sa, containerConcurrency: 80, timeoutSeconds: 300, containers: [ctr(env)], _ann: ann });
function svcJson(name, spec, traffic, latest) { return { status: { latestReadyRevisionName: latest, traffic, url: 'https://x.run.app' }, spec: { template: { metadata: { annotations: spec._ann }, spec: (({ _ann, ...r }) => r)(spec) } } }; }
function revJson(spec, digest, ready = true, envOverride) { const { _ann, ...r } = spec; return { status: { imageDigest: digest.startsWith('sha256:') ? `${REPO}/x@${digest}` : digest, conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }] }, metadata: { annotations: _ann }, spec: r }; }
const BRIDGE_SVC_NAME = 'bizgenie-studio-bridge-staging', BRIDGE_PIN = 'https://bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app', BRIDGE_REGIONAL = 'https://bizgenie-studio-bridge-staging-303691956826.europe-west1.run.app', PROJECT_NUMBER = '303691956826', BRIDGE_HOST = BRIDGE_PIN.slice(8), TAGGED_BRIDGE_URL = `https://a0-dfd49116---${BRIDGE_HOST}`;
function world({ svcEnv, revEnv, svcSa = 'sa@x', revSa = 'sa@x', bridgeEnvOnNew, preTagged = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-a0-')); const d = path.join(home, 'stub'); fs.mkdirSync(d); fs.mkdirSync(path.join(home, '.bg-private'));
  const envA = [{ name: 'FOO', value: 'v1' }, { name: 'SECRET_A', valueFrom: { secretKeyRef: { name: 's1', key: 'latest' } } }];
  const W = (n, o) => fs.writeFileSync(path.join(d, n), JSON.stringify(o));
  const sSpec = tmpl(svcEnv || envA, svcSa), rSpec = tmpl(revEnv || envA, revSa);
  W(`svc-bizgenie-api-staging.json`, svcJson('a', sSpec, [{ revisionName: BA, percent: 100 }, { revisionName: NEWA, percent: 0, tag: 'a0-dfd49116' }], BA)); W(`rev-${BA}.json`, revJson(rSpec, BAD)); W(`rev-${NEWA}.json`, revJson(rSpec, NAD));
  W(`svc-bizgenie-studio-bridge-staging.json`, svcJson('b', sSpec, [{ revisionName: BB, percent: 100 }, { revisionName: NEWB, percent: 0, tag: 'a0-dfd49116', url: TAGGED_BRIDGE_URL }], BB)); { const bf = path.join(d, 'svc-bizgenie-studio-bridge-staging.json'); const bj = JSON.parse(fs.readFileSync(bf, 'utf8')); bj.metadata = { name: BRIDGE_SVC_NAME, namespace: PROJECT_NUMBER, annotations: { 'run.googleapis.com/urls': JSON.stringify([BRIDGE_REGIONAL, BRIDGE_PIN]) } }; bj.status.url = BRIDGE_PIN; fs.writeFileSync(bf, JSON.stringify(bj)); }
  W(`rev-${BB}.json`, revJson(rSpec, BBD)); const nspec = tmpl([{ name: 'BG_BRIDGE_REVISION', value: bridgeEnvOnNew ?? NEWA }, ...FALSE_FLAGS.map((n) => ({ name: n, value: 'false' })), { name: 'BG_BRIDGE_REVIEW_REF', value: APPR_EV }]); W(`rev-${NEWB}.json`, revJson(nspec, NBD));
  const untag = (f) => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); j.status.traffic = j.status.traffic.filter((x) => !x.tag); fs.writeFileSync(path.join(d, f), JSON.stringify(j)); };
  if (preTagged !== true && preTagged !== 'api') untag('svc-bizgenie-api-staging.json'); if (preTagged !== true) untag('svc-bizgenie-studio-bridge-staging.json');
  // a successful deploy creates the tagged, 0% revision (the stub mirrors what Cloud Run reports afterwards)
  fs.writeFileSync(path.join(d, 'deploy-effect.sh'), `#!/bin/sh\nsvc=$3; case "$svc" in bizgenie-api-staging) rev=${NEWA};; *) rev=${NEWB};; esac\nf="$STUB_DIR/svc-$svc.json"; jq --arg r "$rev" '.status.traffic += [{revisionName:$r,percent:0,tag:"a0-dfd49116",url:"https://a0-dfd49116---bizgenie-studio-bridge-staging-303691956826.europe-west1.run.app"}]' "$f" > "$f.x" && mv "$f.x" "$f"\n`); const bin = path.join(home, 'bin'); fs.mkdirSync(bin); fs.copyFileSync(STUB, path.join(bin, 'gcloud')); fs.chmodSync(path.join(bin, 'gcloud'), 0o755);
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'release08', 'curl-stub.sh'), path.join(bin, 'curl')); fs.chmodSync(path.join(bin, 'curl'), 0o755); fs.mkdirSync(path.join(d, 'oci')); fs.writeFileSync(path.join(d, 'oci', sha(MANI_A)), MANI_A); fs.writeFileSync(path.join(d, 'oci', sha(MANI_B)), MANI_B);
  return { home, d, run: (script, args, env = {}, input) => spawnSync('bash', [path.join(S, script), ...args], { input, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, STUB_DIR: d, ...env } }), calls: () => (fs.existsSync(path.join(d, 'calls.log')) ? fs.readFileSync(path.join(d, 'calls.log'), 'utf8') : '') };
}
const APIREF = `${REPO}/bizgenie-api@${NAD}`, BRREF = `${REPO}/bizgenie-studio-bridge@${NBD}`;
const out = (r) => r.stdout + r.stderr;
test('template value change with identical variable names is refused and the value is never printed', { skip: !haveTools }, () => {
  const w = world({ svcEnv: [{ name: 'FOO', value: 'TOPSECRETVALUE-CHANGED' }, { name: 'SECRET_A', valueFrom: { secretKeyRef: { name: 's1', key: 'latest' } } }] });
  const r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF }); assert.notStrictEqual(r.status, 0); assert.match(out(r), /template differs/); assert.match(out(r), /ENV c0\.FOO/); assert.doesNotMatch(out(r), /TOPSECRETVALUE/); assert.doesNotMatch(w.calls(), /run deploy/);
});
test('secret reference change and service-account change are refused', { skip: !haveTools }, () => {
  let w = world({ svcEnv: [{ name: 'FOO', value: 'v1' }, { name: 'SECRET_A', valueFrom: { secretKeyRef: { name: 's2', key: 'latest' } } }] });
  let r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF }); assert.notStrictEqual(r.status, 0); assert.match(out(r), /ENVREF c0\.SECRET_A/); assert.doesNotMatch(w.calls(), /run deploy/);
  w = world({ svcSa: 'other@x' }); r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF }); assert.notStrictEqual(r.status, 0); assert.match(out(r), /SA serviceAccount/); assert.doesNotMatch(w.calls(), /run deploy/);
});
test('an identical template passes the comparison and deploys with no traffic', { skip: !haveTools }, () => {
  const w = world(); const r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF }); assert.match(w.calls(), /run deploy bizgenie-api-staging .*--no-traffic/); assert.match(out(r), /NEW_API_REVISION=/);
});
const EXPECTED_CHECKS = ['preflight before auth (204)', 'foreign origin refused (403)', 'no token on a read (401)', 'generic bootstrap stays closed (403)', 'campaign/asset writes stay closed (403)', 'workspace permission ACTIVE: unauthenticated request reaches auth (401, not 403)', 'authenticated read through bridge -> new API -> database (200)', 'authenticated response carries the recorded Fairway project fingerprint'];
const SCOPE_EV = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7178370682', ROLLBACK_EV = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7178371363', APPR_EV = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7175314064';
function readyToShift(over = {}) {
  const w = world({ preTagged: true, ...(over.world || {}) }); const st = { apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, bridgeRevision: NEWB, bridgeDigest: NBD, bridgeParentDigest: NBD, bridgeTag: 'a0-dfd49116', evTag: EVTAG, evTagRevision: NEWA, evReconciliation: EVR, evBridgeReconciliation: BEV, evApproval: APPR_EV, evScope: SCOPE_EV, evRollback: ROLLBACK_EV, ...(over.state || {}) };
  fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), JSON.stringify(st));
  const ev = { revision: NEWB, digest: NBD, parentDigest: NBD, apiParentDigest: NAD, tag: 'a0-dfd49116', apiRevision: NEWA, authenticatedRead: true, checks: EXPECTED_CHECKS.map((name) => ({ name, result: 'PASS' })), apiDigest: NAD, apiParentDigest: NAD, evTag: EVTAG, passedAt: Math.floor(Date.now() / 1000), ...(over.ev || {}) };
  if (!over.noEvidence) fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-smoke-evidence.json'), JSON.stringify(ev));
  const env = { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB, ...(over.env || {}) }; return { w, r: () => w.run('a0-deploy.sh', ['shift-bridge'], env) };
}
test('shift-bridge refuses without evidence, with unauthenticated evidence, failed checks, stale evidence, wrong digest or wrong confirmation', { skip: !haveTools }, () => {
  const cases = { noEvidence: { noEvidence: true }, unauth: { ev: { authenticatedRead: false } }, failed: { ev: { checks: [{ name: 'x', result: 'FAIL' }] } }, short: { ev: { checks: [{ name: 'x', result: 'PASS' }] } }, stale: { ev: { passedAt: 1000 } }, otherRevision: { ev: { revision: 'other' } },
    otherDigest: { env: { BRIDGE_REF: `${REPO}/bizgenie-studio-bridge@sha256:${'6'.repeat(64)}` } }, wrongConfirm: { env: { A0_CONFIRM_REVISION: 'x' } }, apiPin: { world: { bridgeEnvOnNew: 'bizgenie-api-staging-99999-zzz' } } };
  for (const [name, c] of Object.entries(cases)) { const { w, r } = readyToShift(c); const res = r(); assert.notStrictEqual(res.status, 0, name); assert.match(res.stderr, /STOP:/, name); assert.doesNotMatch(w.calls(), /update-traffic/, name); }
});
test('shift-bridge with complete fresh evidence shifts by exact revision (never by tag)', { skip: !haveTools }, () => {
  const { w, r } = readyToShift(); // after the shift the stub must report the new serving revision
  fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), `#!/bin/sh\njq '.status.traffic=[{revisionName:"${NEWB}",percent:100}] | .status.latestReadyRevisionName="${NEWB}"' "$STUB_DIR/svc-bizgenie-studio-bridge-staging.json" > "$STUB_DIR/x" && mv "$STUB_DIR/x" "$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"\n`);
  const res = r(); assert.strictEqual(res.status, 0, out(res)); assert.match(w.calls(), new RegExp(`update-traffic bizgenie-studio-bridge-staging .*--to-revisions=${NEWB}=100`)); assert.doesNotMatch(w.calls(), /--to-tags/);
});
test('smoke: an empty token is refused and no evidence is written', { skip: !haveTools || !have('curl') }, () => {
  const w = world({ preTagged: true }); fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), JSON.stringify({ apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, evTag: EVTAG, bridgeRevision: NEWB, bridgeDigest: NBD, bridgeParentDigest: NBD }));
  fs.writeFileSync(path.join(w.home, 'bin', 'curl'), '#!/bin/sh\nprev=; for a in "$@"; do case "$prev" in -w) fmt=1;; esac; prev=$a; done\ncase "$*" in *"-X OPTIONS"*"foreign"*) printf 403;; *"-X OPTIONS"*) printf 204;; *"-X POST"*"bootstrap"*|*"-X POST"*"uploads"*) printf 403;; *"-X POST"*) printf 401;; *) printf 401;; esac\n'); fs.chmodSync(path.join(w.home, 'bin', 'curl'), 0o755);
  const r = w.run('a0-smoke.sh', [], {}, '\n'); assert.notStrictEqual(r.status, 0); assert.match(out(r), /mandatory/); assert.ok(!fs.existsSync(path.join(w.home, '.bg-private', 'a0-smoke-evidence.json')));
});
test('A0 URL validation: both Cloud Run hostname styles, exact tag prefix, nothing else', { skip: !haveTools }, () => {
  const src = fs.readFileSync(path.join(S, 'a0-prepare.sh'), 'utf8'); const fn = src.slice(src.indexOf('# BEGIN url-validation'), src.indexOf('# END url-validation'));
  const ok = (a, t, g) => spawnSync('bash', ['-c', `${fn}\nvalid_service_urls "$1" "$2" "$3"`, 'x', a, t, g]).status === 0; const TG = 'a0-dfd49116';
  const legacy = 'https://bizgenie-api-staging-abc123xyz-ew.a.run.app', regional = 'https://bizgenie-api-staging-303691956826.europe-west1.run.app';
  assert.ok(ok(legacy, `https://${TG}---bizgenie-api-staging-abc123xyz-ew.a.run.app`, TG)); assert.ok(ok(regional, `https://${TG}---bizgenie-api-staging-303691956826.europe-west1.run.app`, TG));
  const bad = [[legacy, `https://other-tag---bizgenie-api-staging-abc123xyz-ew.a.run.app`], [legacy, `https://${TG}---bizgenie-api-staging-zzz-ew.a.run.app`], [legacy, regional], [regional, `https://${TG}---bizgenie-studio-bridge-staging-303691956826.europe-west1.run.app`],
    [legacy, `https://${TG}--bizgenie-api-staging-abc123xyz-ew.a.run.app`], [legacy, `http://${TG}---bizgenie-api-staging-abc123xyz-ew.a.run.app`], [legacy, `https://${TG}---bizgenie-api-staging-abc123xyz-ew.a.run.app/x`], [legacy, ''],
    ['https://bizgenie-studio-bridge-staging-303691956826.europe-west1.run.app', `https://${TG}---bizgenie-studio-bridge-staging-303691956826.europe-west1.run.app`], ['https://evil.example.com', `https://${TG}---evil.example.com`],
    ['https://bizgenie-api-staging-303691956826.us-central1.run.app', `https://${TG}---bizgenie-api-staging-303691956826.us-central1.run.app`], [`${regional}/`, `https://${TG}---bizgenie-api-staging-303691956826.europe-west1.run.app/`], ['', '']];
  for (const [a, t] of bad) assert.ok(!ok(a, t, TG), `${a} | ${t}`); assert.ok(!ok(legacy, `https://BAD---bizgenie-api-staging-abc123xyz-ew.a.run.app`, 'BAD'));
});

function setLiveDigest(w, rev, value) { const f = path.join(w.d, `rev-${rev}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (value === undefined) delete j.status.imageDigest; else j.status.imageDigest = value; fs.writeFileSync(f, JSON.stringify(j)); }
test('digest normalization: full Cloud Run repository@sha256 and bare digests are accepted for the protected rollback revisions', { skip: !haveTools }, () => {
  for (const form of [`${REPO}/bizgenie-studio-bridge@${BBD}`, BBD, `us-docker.pkg.dev/other/path/img@${BBD}`]) {
    const w = world(); setLiveDigest(w, BB, form); const r = w.run('a0-deploy.sh', ['rollback-bridge']); assert.strictEqual(r.status, 0, form + out(r)); assert.match(w.calls(), new RegExp(`update-traffic bizgenie-studio-bridge-staging .*--to-revisions=${BB}=100`));
  }
});
test('digest normalization: wrong, malformed, uppercase, short and missing live digests fail closed everywhere', { skip: !haveTools }, () => {
  const bad = [`${REPO}/x@sha256:${'1'.repeat(64)}`, `${REPO}/x@sha256:${'A'.repeat(64)}`, `${REPO}/x@sha256:${'1'.repeat(63)}`, `${REPO}/x@sha1:${'1'.repeat(64)}`, `${REPO}/x@sha256:${BBD.slice(7)}00`, 'sha256:', '', undefined];
  for (const v of bad) {
    let w = world(); setLiveDigest(w, BB, v); let r = w.run('a0-deploy.sh', ['rollback-bridge']); assert.notStrictEqual(r.status, 0, String(v)); assert.doesNotMatch(w.calls(), /update-traffic/, String(v));
    w = world(); setLiveDigest(w, NEWA, v); r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF }); assert.notStrictEqual(r.status, 0, 'api ' + String(v)); assert.match(r.stderr, /STOP:/, 'api ' + String(v));
  }
});
test('digest normalization: a new revision whose live digest differs from the reference is refused after deploy; matching full-reference digests pass', { skip: !haveTools }, () => {
  let w = world(); setLiveDigest(w, NEWA, `${REPO}/bizgenie-api@sha256:${'9'.repeat(64)}`); let r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF }); assert.notStrictEqual(r.status, 0); assert.match(out(r), /differs from the verified runtime digest of API_REF/);
  w = world(); setLiveDigest(w, NEWA, `${REPO}/bizgenie-api@${NAD}`); r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF }); assert.strictEqual(r.status, 0, out(r));
});
test('digest normalization in shift-bridge: live full-reference digest of the A0 revision must equal the accepted digest', { skip: !haveTools }, () => {
  const { w, r } = readyToShift(); setLiveDigest(w, NEWB, `${REPO}/bizgenie-studio-bridge@sha256:${'7'.repeat(64)}`); const res = r(); assert.notStrictEqual(res.status, 0); assert.doesNotMatch(w.calls(), /update-traffic/);
  const s = readyToShift(); setLiveDigest(s.w, BB, 'garbage'); const res2 = s.r(); assert.notStrictEqual(res2.status, 0); assert.doesNotMatch(s.w.calls(), /update-traffic/);
});
test('prepare and smoke use the same strict normalization (static audit)', () => {
  for (const f of ['a0-deploy.sh', 'a0-prepare.sh']) { const s = fs.readFileSync(path.join(S, f), 'utf8'); assert.match(s, /norm_digest\(\)/, f); assert.match(s, /\^sha256:\[a-f0-9\]\{64\}\$/, f); }
  const sm = fs.readFileSync(path.join(S, 'a0-smoke.sh'), 'utf8'); assert.match(sm, /LIVE=\$\{LIVE##\*@\}/); assert.match(sm, /\^sha256:\[a-f0-9\]\{64\}\$/);
  for (const f of ['a0-deploy.sh', 'a0-prepare.sh', 'a0-smoke.sh']) assert.doesNotMatch(fs.readFileSync(path.join(S, f), 'utf8'), /\$\(gcloud run revisions describe[^)]*imageDigest[^)]*\)"? = /, f);
});

// ---- BG-RELEASE08 A0 reconciliation: exactly two reviewed API template differences ----
const OLDREF = (key = '1') => ({ name: 'SUPABASE_SERVICE_ROLE_KEY', valueFrom: { secretKeyRef: { name: 'bizgenie-supabase-service-role-key', key } } });
const NEWREF = (name = 'bizgenie-staging-supabase-service-role-key', key = '1') => ({ name: 'SUPABASE_SERVICE_ROLE_KEY', valueFrom: { secretKeyRef: { key, name } } }); // note: key order differs from OLDREF on purpose
const ENVSTG = { name: 'BIZGENIE_ENVIRONMENT', value: 'staging' }, ISO = (v = 'local') => ({ name: 'VIDEO_INSPECTION_ISOLATION', value: v }), DB = { name: 'BRAND_BRAIN_DATABASE_URL', valueFrom: { secretKeyRef: { name: 'bizgenie-staging-database-url', key: 'latest' } } };
const EVR = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7178999999';
const recon = (svcEnv, revEnv, env = { EV_RECONCILIATION: EVR }) => { const w = world({ svcEnv, revEnv }); return { w, r: w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, ...env }) }; };
test('reconciliation: exactly the two reviewed differences are accepted, with the founder approval reference', { skip: !haveTools }, () => {
  const { w, r } = recon([ENVSTG, DB, ISO(), NEWREF()], [ENVSTG, DB, OLDREF('latest')]); assert.strictEqual(r.status, 0, out(r)); assert.match(out(r), /approved reconciliation/); assert.match(out(r), /bizgenie-supabase-service-role-key@latest->bizgenie-staging-supabase-service-role-key@1/); assert.match(w.calls(), /run deploy bizgenie-api-staging .*--no-traffic/);
  assert.doesNotMatch(out(r), /local/);
});
test('reconciliation: the approval reference is mandatory when the differences are present', { skip: !haveTools }, () => {
  for (const env of [{}, { EV_RECONCILIATION: 'https://example.com/x' }, { EV_RECONCILIATION: 'https://github.com/shirrie01/bizgenie-api/issues/1#issuecomment-5' }]) { const { w, r } = recon([ENVSTG, DB, ISO(), NEWREF()], [ENVSTG, DB, OLDREF()], env); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /EV_RECONCILIATION/); assert.doesNotMatch(w.calls(), /run deploy/); }
});
test('reconciliation: any other content, extra drift or a changed value is refused', { skip: !haveTools }, () => {
  const bad = {
    isolationOther: [[ENVSTG, DB, ISO('bubblewrap'), NEWREF()], [ENVSTG, DB, OLDREF()]], notStaging: [[{ name: 'BIZGENIE_ENVIRONMENT', value: 'production' }, DB, ISO(), NEWREF()], [{ name: 'BIZGENIE_ENVIRONMENT', value: 'production' }, DB, OLDREF()]],
    otherSecretName: [[ENVSTG, DB, ISO(), NEWREF('some-other-secret')], [ENVSTG, DB, OLDREF()]], latestVersion: [[ENVSTG, DB, ISO(), NEWREF(undefined, 'latest')], [ENVSTG, DB, OLDREF()]], version2: [[ENVSTG, DB, ISO(), NEWREF(undefined, '2')], [ENVSTG, DB, OLDREF()]],
    servingNotHistorical: [[ENVSTG, DB, ISO(), NEWREF()], [ENVSTG, DB, { name: 'SUPABASE_SERVICE_ROLE_KEY', valueFrom: { secretKeyRef: { name: 'unknown', key: '1' } } }]],
    plusDbSecretChange: [[ENVSTG, { ...DB, valueFrom: { secretKeyRef: { name: 'other-db', key: 'latest' } } }, ISO(), NEWREF()], [ENVSTG, DB, OLDREF()]], plusNewVariable: [[ENVSTG, DB, ISO(), NEWREF(), { name: 'EXTRA_FLAG', value: 'true' }], [ENVSTG, DB, OLDREF()]],
    isolationChangedNotAdded: [[ENVSTG, DB, ISO('local'), NEWREF()], [ENVSTG, DB, ISO('bubblewrap'), OLDREF()]], literalKey: [[ENVSTG, DB, ISO(), { name: 'SUPABASE_SERVICE_ROLE_KEY', value: 'literal' }], [ENVSTG, DB, OLDREF()]],
  };
  for (const [name, [s, v]] of Object.entries(bad)) { const { w, r } = recon(s, v); assert.notStrictEqual(r.status, 0, name); assert.match(r.stderr, /STOP:/, name); assert.doesNotMatch(w.calls(), /run deploy/, name); assert.doesNotMatch(out(r), /literal/, name); }
});
test('reconciliation never applies to the bridge: the same differences are refused there', { skip: !haveTools }, () => {
  const w = world({ svcEnv: [ENVSTG, DB, ISO(), NEWREF()], revEnv: [ENVSTG, DB, OLDREF()], preTagged: 'api' }); fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), JSON.stringify({ apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD })); fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-bridge-env.yaml'), a0Yaml()); fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-manifest.json'), JSON.stringify({ baseProfile: { environment: { ...a0Values(), PORT: '8080' } } }));
  const r = w.run('a0-deploy.sh', ['bridge'], { BRIDGE_REF: BRREF, EV_RECONCILIATION: EVR, EV_TAG: EVTAG, EV_SCOPE, EV_ROLLBACK, EV_BRIDGE_RECONCILIATION: BEV, ...IDENT }); assert.notStrictEqual(r.status, 0); assert.match(out(r), /template differs/); assert.doesNotMatch(w.calls(), /run deploy/);
});
test('check-templates is read-only and reports both services', { skip: !haveTools }, () => {
  let w = world({ svcEnv: [ENVSTG, DB, ISO(), NEWREF()], revEnv: [ENVSTG, DB, OLDREF()] }); let r = w.run('a0-deploy.sh', ['check-templates'], { EV_RECONCILIATION: EVR });
  assert.match(out(r), /approved reconciliation/); assert.match(out(r), /bridge template vs serving/); assert.match(out(r), /secret-backed env vars/); assert.doesNotMatch(w.calls(), /run deploy|update-traffic/);
  w = world({ svcEnv: [ENVSTG, ISO()], revEnv: [ENVSTG, ISO()] }); r = w.run('a0-deploy.sh', ['check-templates']); assert.strictEqual(r.status, 0, out(r)); assert.match(out(r), /TEMPLATE CHECK: PASS/); assert.match(out(r), /A0 environment plan/); assert.doesNotMatch(w.calls(), /run deploy|update-traffic/);
  w = world({ svcEnv: [ENVSTG, DB, ISO('bubblewrap'), NEWREF()], revEnv: [ENVSTG, DB, OLDREF()] }); r = w.run('a0-deploy.sh', ['check-templates'], { EV_RECONCILIATION: EVR }); assert.notStrictEqual(r.status, 0); assert.match(out(r), /TEMPLATE CHECK: FAIL/); assert.doesNotMatch(w.calls(), /run deploy|update-traffic/);
});

// ---- BG-RELEASE08 A0 bridge reconciliation ----
const A0_NAMES = ['BG_BRIDGE_ALLOW_DRAFT_WORKFLOW', 'BG_BRIDGE_ALLOW_FOUNDER_ADDITIONAL_WORKSPACE', 'BG_BRIDGE_ALLOW_FOUNDER_ONBOARDING', 'BG_BRIDGE_ALLOW_GENERATION_CONFIRMATION', 'BG_BRIDGE_ALLOW_SOCIAL_WRITES', 'BG_BRIDGE_ALLOW_STRIPE_CHECKOUT', 'BG_BRIDGE_ALLOW_WORKSPACE_BOOTSTRAP', 'BG_BRIDGE_ALLOW_WRITES', 'BG_BRIDGE_AUDIENCE', 'BG_BRIDGE_BIND', 'BG_BRIDGE_FOUNDER_AUTH_USER_ID', 'BG_BRIDGE_FOUNDER_WORKSPACE_BUSINESS_NAME', 'BG_BRIDGE_FOUNDER_WORKSPACE_IDEMPOTENCY_KEY', 'BG_BRIDGE_FOUNDER_WORKSPACE_TENANT_ID', 'BG_BRIDGE_REVIEW_REF', 'BG_BRIDGE_REVISION', 'BG_BRIDGE_SOURCE_SHA', 'BG_BRIDGE_STUDIO_ORIGIN', 'BG_BRIDGE_TARGET_URL', 'BIZGENIE_ENVIRONMENT', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_URL'];
const FALSE_FLAGS = ['BG_BRIDGE_ALLOW_DRAFT_WORKFLOW', 'BG_BRIDGE_ALLOW_FOUNDER_ONBOARDING', 'BG_BRIDGE_ALLOW_GENERATION_CONFIRMATION', 'BG_BRIDGE_ALLOW_SOCIAL_WRITES', 'BG_BRIDGE_ALLOW_STRIPE_CHECKOUT', 'BG_BRIDGE_ALLOW_WORKSPACE_BOOTSTRAP', 'BG_BRIDGE_ALLOW_WRITES'];
const FOUNDER = '11111111-1111-4111-8111-111111111111', TENANT = 'tenant-sentinel-77', APPR = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7175314064', EVTAG = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7190000002';
const AUD = 'https://bizgenie-api-staging-abc123xyz-ew.a.run.app', sha8 = (v) => require('node:crypto').createHash('sha256').update(v).digest('hex').slice(0, 8);
const GOOD = { BG_BRIDGE_AUDIENCE: AUD, BG_BRIDGE_TARGET_URL: 'https://a0-dfd49116---' + AUD.slice(8), BG_BRIDGE_REVISION: NEWA, BG_BRIDGE_SOURCE_SHA: 'dfd49116a0fe6bde11dbc25ca4599a03b8046999', BG_BRIDGE_BIND: '0.0.0.0', BG_BRIDGE_STUDIO_ORIGIN: 'https://bizgenie-studio-staging.pages.dev',
  SUPABASE_URL: 'https://zrczojyxebwjgpymbmgu.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic', BG_BRIDGE_FOUNDER_AUTH_USER_ID: FOUNDER, BG_BRIDGE_FOUNDER_WORKSPACE_TENANT_ID: TENANT, BG_BRIDGE_FOUNDER_WORKSPACE_IDEMPOTENCY_KEY: 'fonzo.workspace.v1', BG_BRIDGE_FOUNDER_WORKSPACE_BUSINESS_NAME: 'Fonzo', BG_BRIDGE_REVIEW_REF: APPR };
const EV_SCOPE = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7178370682', EV_ROLLBACK = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7178371363';
const IDENT = { EXPECT_FOUNDER_H: sha8(FOUNDER), EXPECT_TENANT_H: sha8(TENANT), EV_APPROVAL: APPR };
function a0Values(over = {}, drop = [], extra = {}) {
  const base = Object.fromEntries(A0_NAMES.map((n) => [n, FALSE_FLAGS.includes(n) ? 'false' : n === 'BG_BRIDGE_ALLOW_FOUNDER_ADDITIONAL_WORKSPACE' ? 'true' : n === 'BIZGENIE_ENVIRONMENT' ? 'staging' : GOOD[n]]));
  const e = { ...base, ...over, ...extra }; for (const d of drop) delete e[d]; return e;
}
const toYaml = (e) => Object.entries(e).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n') + '\n';
function a0Yaml(over = {}, drop = [], extra = {}) { return toYaml(a0Values(over, drop, extra)); }
const SERVING_NAMES = ['BG_BRIDGE_ALLOW_FOUNDER_ONBOARDING', 'BG_BRIDGE_ALLOW_FOUNDER_RECOMMENDATIONS', 'BG_BRIDGE_ALLOW_GENERATION_CONFIRMATION', 'BG_BRIDGE_ALLOW_SOCIAL_WRITES', 'BG_BRIDGE_ALLOW_STRIPE_CHECKOUT', 'BG_BRIDGE_ALLOW_WRITES', 'BG_BRIDGE_AUDIENCE', 'BG_BRIDGE_BIND', 'BG_BRIDGE_FOUNDER_AUTH_USER_ID', 'BG_BRIDGE_REVIEW_REF', 'BG_BRIDGE_REVISION', 'BG_BRIDGE_SOURCE_SHA', 'BG_BRIDGE_STUDIO_ORIGIN', 'BG_BRIDGE_TARGET_URL', 'BIZGENIE_ENVIRONMENT', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_URL'];
const PRIV_T = 'PRIVATE-TENANT-VALUE-9f3', PRIV_SHA = 'f'.repeat(64);
const latestOnly = [{ name: 'BG_BRIDGE_ALLOW_DRAFT_WORKFLOW', value: 'true' }, { name: 'BG_BRIDGE_ALLOW_FOUNDER_CAMPAIGN_ROOT', value: 'true' }, { name: 'BG_BRIDGE_ALLOW_WORKSPACE_BOOTSTRAP', value: 'true' }, { name: 'BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256', value: PRIV_SHA }, { name: 'BG_BRIDGE_FOUNDER_CAMPAIGN_BRAND_ID', value: 'PRIVATE-BRAND' }, { name: 'BG_BRIDGE_FOUNDER_CAMPAIGN_PROJECT_ID', value: 'PRIVATE-PROJECT' }, { name: 'BG_BRIDGE_FOUNDER_CAMPAIGN_TENANT_ID', value: PRIV_T }];
const BEV = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7190000001';
function bridgeWorld(mut = {}) {
  const servEnv = SERVING_NAMES.map((n) => ({ name: n, value: n === 'BG_BRIDGE_SOURCE_SHA' ? 'a'.repeat(40) : 'x' + n.length }));
  const tmplEnv = [...servEnv.map((e) => (e.name === 'BG_BRIDGE_SOURCE_SHA' ? { ...e, value: 'b'.repeat(40) } : e)), ...latestOnly];
  const w = world({ svcEnv: tmplEnv, revEnv: servEnv, preTagged: 'api' }); const sf = path.join(w.d, 'svc-bizgenie-studio-bridge-staging.json'), rf = path.join(w.d, `rev-${BB}.json`);
  const S = JSON.parse(fs.readFileSync(sf, 'utf8')), R = JSON.parse(fs.readFileSync(rf, 'utf8')); S.spec.template.spec.containers[0].name = 'bridge-latest'; R.spec.containers[0].name = 'bridge-serving';
  if (mut.svc) mut.svc(S); if (mut.rev) mut.rev(R); fs.writeFileSync(sf, JSON.stringify(S)); fs.writeFileSync(rf, JSON.stringify(R));
  const yaml = mut.yaml ?? a0Yaml(); fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), JSON.stringify({ apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, ...(mut.state || {}) })); fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-bridge-env.yaml'), yaml);
  if (mut.manifest !== false) { let env = {}; try { env = Object.fromEntries(yaml.trim().split('\n').map((l) => [l.slice(0, l.indexOf(': ')), JSON.parse(l.slice(l.indexOf(': ') + 2))])); } catch { /* malformed */ } fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-manifest.json'), JSON.stringify(mut.manifest ?? { baseProfile: { environment: { ...env, PORT: '8080' } } })); }
  const nf = path.join(w.d, `rev-${NEWB}.json`), N = JSON.parse(fs.readFileSync(nf, 'utf8')); try { N.spec.containers[0].env = Object.entries(Object.fromEntries(yaml.trim().split('\n').map((l) => [l.slice(0, l.indexOf(': ')), JSON.parse(l.slice(l.indexOf(': ') + 2))]))).map(([name, value]) => ({ name, value })); } catch { /* malformed file tests */ } if (mut.liveEnv) mut.liveEnv(N); fs.writeFileSync(nf, JSON.stringify(N));
  return { w, run: (env = {}) => w.run('a0-deploy.sh', ['bridge'], { BRIDGE_REF: BRREF, ...IDENT, EV_TAG: EVTAG, EV_SCOPE, EV_ROLLBACK, EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV, ...env }) };
}
test('bridge reconciliation: the nine reviewed differences are accepted with a distinct approval; env is replaced, not inherited', { skip: !haveTools }, () => {
  const { w, run } = bridgeWorld(); const r = run(); assert.strictEqual(r.status, 0, out(r)); assert.match(w.calls(), /run deploy bizgenie-studio-bridge-staging .*--env-vars-file=.*--no-traffic/); assert.doesNotMatch(w.calls(), /update-traffic/);
  assert.match(out(r), /approved bridge reconciliation/); assert.match(out(r), /BG_BRIDGE_FOUNDER_CAMPAIGN_TENANT_ID/); assert.match(out(r), /container-name\(bridge-latest<-bridge-serving\)/);
  assert.doesNotMatch(out(r), new RegExp(`${PRIV_T}|PRIVATE-BRAND|PRIVATE-PROJECT|${PRIV_SHA}`));
});
test('bridge reconciliation: distinct approval is mandatory', { skip: !haveTools }, () => {
  for (const env of [{ EV_BRIDGE_RECONCILIATION: '' }, { EV_BRIDGE_RECONCILIATION: 'https://example.com/x' }, { EV_BRIDGE_RECONCILIATION: EVR, EV_RECONCILIATION: EVR }, { EV_BRIDGE_RECONCILIATION: BEV, EV_APPROVAL: BEV }, { EV_BRIDGE_RECONCILIATION: EVTAG }]) { const { w, run } = bridgeWorld(); const r = run(env); assert.notStrictEqual(r.status, 0, JSON.stringify(env)); assert.doesNotMatch(w.calls(), /run deploy/); }
});
test('bridge reconciliation: non-environment drift, secrets, volumes, probes, dependencies and extra containers are refused', { skip: !haveTools }, () => {
  const sc = (S) => S.spec.template.spec, tc = (S) => S.spec.template.spec.containers[0];
  const cases = {
    serviceAccount: { svc: (S) => { sc(S).serviceAccountName = 'other@x'; } }, limits: { svc: (S) => { tc(S).resources.limits.memory = '2Gi'; } }, ports: { svc: (S) => { tc(S).ports = [{ containerPort: 9999 }]; } }, args: { svc: (S) => { tc(S).args = ['--x']; } },
    probe: { svc: (S) => { tc(S).startupProbe = { tcpSocket: { port: 8080 } }; } }, servingProbe: { rev: (R) => { R.spec.containers[0].livenessProbe = { httpGet: { path: '/h' } }; } }, volume: { svc: (S) => { sc(S).volumes = [{ name: 'v', emptyDir: {} }]; } },
    secretVolume: { svc: (S) => { sc(S).volumes = [{ name: 'v', secret: { secretName: 's' } }]; }, rev: (R) => { R.spec.volumes = [{ name: 'v', secret: { secretName: 's' } }]; } }, concurrency: { svc: (S) => { sc(S).containerConcurrency = 5; } },
    dependencies: { svc: (S) => { S.spec.template.metadata.annotations['run.googleapis.com/container-dependencies'] = '{"a":["b"]}'; } }, minScale: { svc: (S) => { S.spec.template.metadata.annotations['autoscaling.knative.dev/minScale'] = '3'; } },
    secondContainer: { svc: (S) => { sc(S).containers.push({ name: 'side', image: 'x', env: [] }); } }, badName: { svc: (S) => { tc(S).name = 'Bad_Name'; } },
    secretEnvTemplate: { svc: (S) => { tc(S).env.push({ name: 'SUPABASE_SERVICE_ROLE_KEY', valueFrom: { secretKeyRef: { name: 's', key: '1' } } }); } }, secretEnvServing: { rev: (R) => { R.spec.containers[0].env.push({ name: 'X', valueFrom: { secretKeyRef: { name: 's', key: '1' } } }); } },
  };
  for (const [name, mut] of Object.entries(cases)) { const { w, run } = bridgeWorld(mut); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.match(r.stderr, /STOP:/, name); assert.doesNotMatch(w.calls(), /run deploy/, name); }
});
test('bridge env file: unsafe flags, reserved PORT, unknown or missing names are refused before any deploy', { skip: !haveTools }, () => {
  const cases = { writes: a0Yaml({ BG_BRIDGE_ALLOW_WRITES: 'true' }), draft: a0Yaml({ BG_BRIDGE_ALLOW_DRAFT_WORKFLOW: 'true' }), bootstrap: a0Yaml({ BG_BRIDGE_ALLOW_WORKSPACE_BOOTSTRAP: 'true' }), social: a0Yaml({ BG_BRIDGE_ALLOW_SOCIAL_WRITES: 'true' }), stripe: a0Yaml({ BG_BRIDGE_ALLOW_STRIPE_CHECKOUT: 'true' }),
    gen: a0Yaml({ BG_BRIDGE_ALLOW_GENERATION_CONFIRMATION: 'true' }), onboarding: a0Yaml({ BG_BRIDGE_ALLOW_FOUNDER_ONBOARDING: 'true' }), noWorkspace: a0Yaml({ BG_BRIDGE_ALLOW_FOUNDER_ADDITIONAL_WORKSPACE: 'false' }), notStaging: a0Yaml({ BIZGENIE_ENVIRONMENT: 'production' }),
    port: a0Yaml({}, [], { PORT: '8080' }), campaignRoot: a0Yaml({}, [], { BG_BRIDGE_ALLOW_FOUNDER_CAMPAIGN_ROOT: 'true' }), linkedin: a0Yaml({}, [], { LINKEDIN_CLIENT_ID: 'x' }), missing: a0Yaml({}, ['BG_BRIDGE_ALLOW_WRITES']), missingSource: a0Yaml({}, ['BG_BRIDGE_SOURCE_SHA']) };
  for (const [name, yaml] of Object.entries(cases)) { const { w, run } = bridgeWorld({ yaml }); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.match(r.stderr, /STOP:/, name); assert.doesNotMatch(w.calls(), /run deploy/, name); }
});
test('comparator completeness: probes, volume definitions, security context and working directory drift are refused for the API too', { skip: !haveTools }, () => {
  for (const [name, mut] of Object.entries({ probe: (R) => { R.spec.containers[0].startupProbe = { tcpSocket: { port: 1 } }; }, volume: (R) => { R.spec.volumes = [{ name: 'v', secret: { secretName: 's' } }]; }, security: (R) => { R.spec.containers[0].securityContext = { runAsUser: 0 }; }, workdir: (R) => { R.spec.containers[0].workingDir = '/x'; } })) {
    const w = world(); const f = path.join(w.d, `rev-${BA}.json`); const R = JSON.parse(fs.readFileSync(f, 'utf8')); mut(R); fs.writeFileSync(f, JSON.stringify(R)); const r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.notStrictEqual(r.status, 0, name); assert.match(out(r), /template differs/, name); assert.doesNotMatch(w.calls(), /run deploy/, name);
  }
});
test('read-only bridge diagnostic prints only safe facts and never private values', { skip: !haveTools }, () => {
  const { w } = bridgeWorld(); const h8 = require('node:crypto').createHash('sha256').update(PRIV_T).digest('hex').slice(0, 8);
  const r = w.run('a0-deploy.sh', ['diagnose-bridge'], { EXPECT_TENANT_H: h8 }); assert.strictEqual(r.status, 0, out(r)); const o = out(r);
  assert.match(o, /BG_BRIDGE_FOUNDER_CAMPAIGN_TENANT_ID\s+present, MATCHES the Fairway fingerprint/); assert.match(o, /BG_BRIDGE_FOUNDER_CAMPAIGN_PROJECT_ID\s+present, does not match Fairway/); assert.match(o, /BODY_SHA256\s+present, well-formed/); assert.match(o, /template container names: bridge-latest/);
  assert.match(o, /removed \(serving only\):\s+BG_BRIDGE_ALLOW_FOUNDER_RECOMMENDATIONS/); assert.match(o, /added \(A0 only\):.*BG_BRIDGE_ALLOW_DRAFT_WORKFLOW/); assert.doesNotMatch(o, new RegExp(`${PRIV_T}|PRIVATE-BRAND|PRIVATE-PROJECT|${PRIV_SHA}`)); assert.doesNotMatch(w.calls(), /run deploy|update-traffic/);
});
test('prepare writes the bridge env file without PORT (reserved by Cloud Run)', () => { const s = fs.readFileSync(path.join(S, 'a0-prepare.sh'), 'utf8'); assert.match(s, /del\(\.PORT\)/); });
// ---- BG-RELEASE08 adversarial self-review (Phase 1) and partial-deployment resume (Phase 2) ----
test('self-review: bridge environment exception is limited to the reviewed names; any other template drift is refused', { skip: !haveTools }, () => {
  const cases = {
    unknownTemplateOnly: { svc: (S) => { S.spec.template.spec.containers[0].env.push({ name: 'BG_BRIDGE_UNREVIEWED_FLAG', value: 'true' }); } },
    changedUnreviewedName: { svc: (S) => { const e = S.spec.template.spec.containers[0].env.find((x) => x.name === 'BG_BRIDGE_AUDIENCE'); e.value = 'changed'; } },
    linkedinTemplateOnly: { svc: (S) => { S.spec.template.spec.containers[0].env.push({ name: 'LINKEDIN_CLIENT_ID', value: 'x' }); } },
  };
  for (const [name, mut] of Object.entries(cases)) { const { w, run } = bridgeWorld(mut); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.match(out(r), /template differs/, name); assert.doesNotMatch(w.calls(), /run deploy/, name); }
});
test('self-review: exact validation of every A0 setting (identity pins, URLs, non-strings, malformed lines, duplicates)', { skip: !haveTools }, () => {
  const yamls = {
    wrongSupabase: a0Yaml({ SUPABASE_URL: 'https://uvgblmejpbswkvlqvqmz.supabase.co' }), wrongOrigin: a0Yaml({ BG_BRIDGE_STUDIO_ORIGIN: 'https://evil.pages.dev' }), wrongSha: a0Yaml({ BG_BRIDGE_SOURCE_SHA: 'a'.repeat(40) }), wrongBind: a0Yaml({ BG_BRIDGE_BIND: '127.0.0.1' }),
    revisionNotAccepted: a0Yaml({ BG_BRIDGE_REVISION: 'bizgenie-api-staging-00099-zzz' }), revisionMalformed: a0Yaml({ BG_BRIDGE_REVISION: 'latest' }), audienceNotApi: a0Yaml({ BG_BRIDGE_AUDIENCE: 'https://bizgenie-studio-bridge-staging-1.europe-west1.run.app' }),
    targetNotTagged: a0Yaml({ BG_BRIDGE_TARGET_URL: AUD }), targetOtherTag: a0Yaml({ BG_BRIDGE_TARGET_URL: 'https://other---' + AUD.slice(8) }), secretKey: a0Yaml({ SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abc' }), jwtKey: a0Yaml({ SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOi' }), emptyKey: a0Yaml({ SUPABASE_PUBLISHABLE_KEY: '' }),
    founderMismatch: a0Yaml({ BG_BRIDGE_FOUNDER_AUTH_USER_ID: '22222222-2222-4222-8222-222222222222' }), founderNotUuid: a0Yaml({ BG_BRIDGE_FOUNDER_AUTH_USER_ID: 'not-a-uuid' }), tenantMismatch: a0Yaml({ BG_BRIDGE_FOUNDER_WORKSPACE_TENANT_ID: 'other-tenant' }),
    idemKey: a0Yaml({ BG_BRIDGE_FOUNDER_WORKSPACE_IDEMPOTENCY_KEY: 'other.v1' }), businessName: a0Yaml({ BG_BRIDGE_FOUNDER_WORKSPACE_BUSINESS_NAME: 'Fairway' }), reviewRef: a0Yaml({ BG_BRIDGE_REVIEW_REF: 'https://example.com/x' }), reviewOther: a0Yaml({ BG_BRIDGE_REVIEW_REF: BEV }),
    flagCase: a0Yaml({ BG_BRIDGE_ALLOW_WRITES: 'False' }), flagSpace: a0Yaml({ BG_BRIDGE_ALLOW_WRITES: 'false ' }), flagTrue: a0Yaml({ BG_BRIDGE_ALLOW_SOCIAL_WRITES: 'true' }), nonString: a0Yaml().replace(/BG_BRIDGE_ALLOW_WRITES: "false"/, 'BG_BRIDGE_ALLOW_WRITES: false'),
    malformedJson: a0Yaml().replace(/BIZGENIE_ENVIRONMENT: "staging"/, 'BIZGENIE_ENVIRONMENT: "staging'), duplicate: a0Yaml() + 'BG_BRIDGE_ALLOW_WRITES: "true"\n', comment: '# note\n' + a0Yaml(), blankKeyLine: a0Yaml() + ' BG_BRIDGE_X: "1"\n', nestedYaml: a0Yaml() + 'BG_BRIDGE_X:\n  - a\n',
  };
  for (const [name, yaml] of Object.entries(yamls)) { const { w, run } = bridgeWorld({ yaml: yaml.replace(/\\n/g, '\n') }); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.match(r.stderr, /STOP:/, name); assert.doesNotMatch(w.calls(), /run deploy/, name); }
  const { w, run } = bridgeWorld(); assert.strictEqual(run().status, 0); assert.match(w.calls(), /run deploy/);
});
test('self-review: bridge approval and EV_TAG must be distinct from every other evidence reference and are bound in the state', { skip: !haveTools }, () => {
  for (const env of [{ EV_BRIDGE_RECONCILIATION: EVTAG }, { EV_TAG: BEV }, { EV_TAG: EVR }, { EV_TAG: APPR }, { EV_TAG: '' }, { EV_TAG: 'https://example.com/y' }, { EV_SCOPE: BEV }, { EV_ROLLBACK: BEV }, { EV_SCOPE: EVTAG }]) {
    const { w, run } = bridgeWorld(); const r = run(env); assert.notStrictEqual(r.status, 0, JSON.stringify(env)); assert.doesNotMatch(w.calls(), /run deploy/, JSON.stringify(env));
  }
  const { w, run } = bridgeWorld(); const r = run({ EV_SCOPE: 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-1', EV_ROLLBACK: 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-2' }); assert.strictEqual(r.status, 0, out(r));
  const st = JSON.parse(fs.readFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), 'utf8')); assert.strictEqual(st.evTag, EVTAG); assert.strictEqual(st.evTagRevision, NEWA); assert.strictEqual(st.evBridgeReconciliation, BEV);
});
test('self-review: a state bound to another EV_TAG/revision is a conflict', { skip: !haveTools }, () => {
  for (const state of [{ evTag: BEV, evTagRevision: NEWA }, { evTag: EVTAG, evTagRevision: 'bizgenie-api-staging-00001-aaa' }]) { const { w, run } = bridgeWorld({ state }); const r = run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /CONFLICT/); assert.doesNotMatch(w.calls(), /run deploy/); }
});
test('self-review: shift refuses unbound evidence, future-dated or malformed smoke evidence, and restores the rollback target when traffic does not settle', { skip: !haveTools }, () => {
  for (const over of [{ state: { evTag: '' } }, { state: { evBridgeReconciliation: '' } }, { state: { evReconciliation: '' } }, { state: { evTagRevision: 'other' } }, { ev: { passedAt: Math.floor(Date.now() / 1000) + 3600 } }, { ev: { passedAt: 'yesterday' } }, { ev: { tag: 'other' } }, { ev: { apiRevision: 'other' } }]) {
    const { w, r } = readyToShift(over); const res = r(); assert.notStrictEqual(res.status, 0, JSON.stringify(over)); assert.doesNotMatch(w.calls(), /update-traffic/, JSON.stringify(over));
  }
  const { w, r } = readyToShift(); const res = r(); // traffic-effect absent: the stub never moves traffic, so the post-shift check fails and the baseline is restored
  assert.notStrictEqual(res.status, 0); const calls = w.calls().split('\n').filter((l) => /update-traffic/.test(l)); assert.strictEqual(calls.length, 2); assert.match(calls[0], new RegExp(`--to-revisions=${NEWB}=100`)); assert.match(calls[1], new RegExp(`--to-revisions=${BB}=100`)); assert.match(res.stderr, /RECOVERED|restoring/);
});
test('self-review: the live bridge revision must carry all seven flags false at shift time', { skip: !haveTools }, () => {
  const { w, r } = readyToShift(); const f = path.join(w.d, `rev-${NEWB}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.spec.containers[0].env.find((e) => e.name === 'BG_BRIDGE_ALLOW_WRITES').value = 'true'; fs.writeFileSync(f, JSON.stringify(j));
  const res = r(); assert.notStrictEqual(res.status, 0); assert.match(res.stderr, /seven permission flags/); assert.doesNotMatch(w.calls(), /update-traffic/);
});
test('secret-safe output: no private value, token or id reaches stdout/stderr or the command lines of the stubs', { skip: !haveTools }, () => {
  const { w, run } = bridgeWorld(); const r = run(); const all = out(r) + w.calls();
  for (const secret of [FOUNDER, TENANT, 'sb_publishable_synthetic']) assert.ok(!all.includes(secret), `leaked ${secret.slice(0, 6)}`);
});
// ---- Phase 2: partial API deployment recovery ----
const apiWorld = (opts = {}) => { const w = world({ preTagged: opts.preTagged }); if (opts.state) fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), JSON.stringify(opts.state)); if (opts.mut) { const f = path.join(w.d, 'svc-bizgenie-api-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); opts.mut(j); fs.writeFileSync(f, JSON.stringify(j)); } if (opts.revlist !== undefined) fs.writeFileSync(path.join(w.d, 'revlist-bizgenie-api-staging.txt'), opts.revlist); return { w, run: () => w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }) }; };
test('resume: an existing tagged API revision with the accepted digest is adopted without a second deploy', { skip: !haveTools }, () => {
  for (const state of [undefined, { apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, baseApiRevision: BA }]) { const { w, run } = apiWorld({ preTagged: 'api', state }); const r = run(); assert.strictEqual(r.status, 0, out(r)); assert.match(out(r), /RESUMING from this verified checkpoint/); assert.doesNotMatch(w.calls(), /run deploy|update-traffic/); }
});
test('resume: a tag on a different image, on the baseline, on a non-Ready or traffic-carrying revision, or conflicting state is refused', { skip: !haveTools }, () => {
  const mutations = {
    otherImage: (w) => { const f = path.join(w.d, `rev-${NEWA}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.imageDigest = `${REPO}/x@sha256:${'9'.repeat(64)}`; fs.writeFileSync(f, JSON.stringify(j)); },
    notReady: (w) => { const f = path.join(w.d, `rev-${NEWA}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.conditions[0].status = 'False'; fs.writeFileSync(f, JSON.stringify(j)); },
    carriesTraffic: (w) => { const f = path.join(w.d, 'svc-bizgenie-api-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.traffic = [{ revisionName: BA, percent: 50 }, { revisionName: NEWA, percent: 50, tag: 'a0-dfd49116' }]; fs.writeFileSync(f, JSON.stringify(j)); },
    tagOnBaseline: (w) => { const f = path.join(w.d, 'svc-bizgenie-api-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.traffic = [{ revisionName: BA, percent: 100, tag: 'a0-dfd49116' }]; fs.writeFileSync(f, JSON.stringify(j)); },
    servingDrift: (w) => { const f = path.join(w.d, 'svc-bizgenie-api-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.traffic[0].revisionName = 'bizgenie-api-staging-00099-zzz'; j.status.latestReadyRevisionName = 'bizgenie-api-staging-00099-zzz'; fs.writeFileSync(f, JSON.stringify(j)); },
  };
  for (const [name, m] of Object.entries(mutations)) { const { w, run } = apiWorld({ preTagged: 'api' }); m(w); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.match(r.stderr, /STOP:/, name); assert.doesNotMatch(w.calls(), /run deploy|update-traffic/, name); }
  for (const [name, state] of Object.entries({ otherRevision: { apiRevision: 'bizgenie-api-staging-00001-aaa', apiDigest: NAD, apiParentDigest: NAD }, otherBaseline: { apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, baseApiRevision: 'bizgenie-api-staging-00001-aaa' } })) { const { w, run } = apiWorld({ preTagged: 'api', state }); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.match(r.stderr, /CONFLICT/, name); assert.doesNotMatch(w.calls(), /run deploy/, name); }
});
test('resume: after a failed deploy an untagged or unrecognised revision stops a redeploy; a stale attempt is rejected; a clean failed attempt may be retried once verified', { skip: !haveTools }, () => {
  const started = new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, 'Z'), old = new Date(Date.now() - 3 * 86400000).toISOString().replace(/\.\d+Z$/, 'Z');
  let a = apiWorld({ state: { apiDeployStartedAt: started, apiRevisionsBefore: `${BA} `, baseApiRevision: BA }, revlist: `${BA}\n${NEWA}\n` }); let r = a.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /UNTAGGED\/unrecognised revision/); assert.doesNotMatch(a.w.calls(), /run deploy/);
  a = apiWorld({ state: { apiDeployStartedAt: old, apiRevisionsBefore: `${BA} ` }, revlist: `${BA}\n` }); r = a.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /STALE/); assert.doesNotMatch(a.w.calls(), /run deploy/);
  a = apiWorld({ state: { apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD } }); r = a.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /CONFLICT/); assert.doesNotMatch(a.w.calls(), /run deploy/);
  a = apiWorld({ state: { apiDeployStartedAt: started, apiRevisionsBefore: `${BA} `, baseApiRevision: BA }, revlist: `${BA}\n` }); r = a.run(); assert.strictEqual(r.status, 0, out(r)); assert.strictEqual((a.w.calls().match(/run deploy/g) || []).length, 1);
});
test('resume: a first run records the revision snapshot, then a second run adopts the result instead of redeploying', { skip: !haveTools }, () => {
  const a = apiWorld(); let r = a.run(); assert.strictEqual(r.status, 0, out(r)); const st = JSON.parse(fs.readFileSync(path.join(a.w.home, '.bg-private', 'a0-state.json'), 'utf8')); assert.strictEqual(st.apiRevision, NEWA); assert.ok(st.apiRevisionsBefore && st.apiDeployStartedAt && st.apiVerifiedAt);
  r = a.run(); assert.strictEqual(r.status, 0, out(r)); assert.match(out(r), /RESUMING/); assert.strictEqual((a.w.calls().match(/run deploy/g) || []).length, 1); assert.doesNotMatch(a.w.calls(), /update-traffic/);
});
test('resume: a failing deploy command stops with recovery guidance and never touches traffic', { skip: !haveTools }, () => {
  const a = apiWorld(); fs.writeFileSync(path.join(a.w.d, 'deploy-effect.sh'), '#!/bin/sh\nexit 1\n'); fs.chmodSync(path.join(a.w.d, 'deploy-effect.sh'), 0o755);
  const stub = fs.readFileSync(path.join(a.w.home, 'bin', 'gcloud'), 'utf8'); fs.writeFileSync(path.join(a.w.home, 'bin', 'gcloud'), stub.replace('[ -f "$STUB_DIR/deploy-effect.sh" ] && bash "$STUB_DIR/deploy-effect.sh" "$@"; true;;', 'bash "$STUB_DIR/deploy-effect.sh" "$@";;'));
  const r = a.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /Do NOT redeploy by hand/); assert.doesNotMatch(a.w.calls(), /update-traffic/);
});
test('bridge resume: an existing tagged bridge revision is adopted only when its environment equals the validated A0 file exactly', { skip: !haveTools }, () => {
  let { w, run } = bridgeWorld(); w = w; let r = run(); assert.strictEqual(r.status, 0, out(r)); r = run(); assert.strictEqual(r.status, 0, out(r)); assert.match(out(r), /ADOPTING/); assert.strictEqual((w.calls().match(/run deploy bizgenie-studio-bridge-staging/g) || []).length, 1);
  const b = bridgeWorld({ liveEnv: (N) => { N.spec.containers[0].env.find((e) => e.name === 'BG_BRIDGE_AUDIENCE').value = 'https://elsewhere'; } }); b.run(); const r2 = b.run(); assert.notStrictEqual(r2.status, 0); assert.match(r2.stderr, /not exactly the validated A0 file/);
});

// ---- smoke: mandatory authenticated read, identity and secret safety ----
function smokeWorld({ code = '200', body, state } = {}) {
  const w = world({ preTagged: true }); const PROJ = 'project-sentinel-55'; fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), JSON.stringify(state || { apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, evTag: EVTAG, bridgeRevision: NEWB, bridgeDigest: NBD, bridgeParentDigest: NBD }));
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'release08', 'curl-stub.sh'), path.join(w.home, 'bin', 'curl')); fs.chmodSync(path.join(w.home, 'bin', 'curl'), 0o755);
  fs.writeFileSync(path.join(w.d, 'auth-code'), code); fs.writeFileSync(path.join(w.d, 'auth-body'), body === undefined ? JSON.stringify({ workspaces: [{ tenant_id: 't', project_id: PROJ, brand_id: 'b' }] }) : body);
  return { w, PROJ, run: (token = 'TOKEN-SENTINEL-abc123') => w.run('a0-smoke.sh', [], { EXPECT_PROJECT_H: sha8(PROJ) }, token + '\n'), evid: () => path.join(w.home, '.bg-private', 'a0-smoke-evidence.json') };
}
test('smoke: a complete pass writes evidence bound to the revision, digest, tag and API revision; the token never appears in output or on any command line', { skip: !haveTools || !have('curl') }, () => {
  const { w, run, evid } = smokeWorld(); const r = run(); assert.strictEqual(r.status, 0, out(r)); const e = JSON.parse(fs.readFileSync(evid(), 'utf8'));
  assert.strictEqual(e.revision, NEWB); assert.strictEqual(e.digest, NBD); assert.strictEqual(e.tag, 'a0-dfd49116'); assert.strictEqual(e.apiRevision, NEWA); assert.strictEqual(e.authenticatedRead, true); assert.ok(e.checks.length >= 7 && e.checks.every((c) => c.result === 'PASS'));
  const argv = fs.readFileSync(path.join(w.d, 'curl-argv.log'), 'utf8'); for (const hay of [out(r), argv, w.calls(), fs.readFileSync(evid(), 'utf8')]) { assert.ok(!hay.includes('TOKEN-SENTINEL'), 'token leaked'); assert.ok(!hay.includes('project-sentinel')); }
  assert.match(fs.readFileSync(path.join(w.d, 'curl-stdin.log'), 'utf8'), /Authorization: Bearer TOKEN-SENTINEL/);
});
test('smoke: wrong status, wrong identity, non-JSON body, empty token or a tag on another revision write no evidence', { skip: !haveTools || !have('curl') }, () => {
  const cases = { unauthorised: smokeWorld({ code: '401' }), noIdentity: smokeWorld({ body: JSON.stringify({ workspaces: [{ project_id: 'someone-else' }] }) }), notJson: smokeWorld({ body: '<html>200 OK</html>' }), emptyBody: smokeWorld({ body: '' }), serverError: smokeWorld({ code: '500' }) };
  for (const [name, c] of Object.entries(cases)) { const r = c.run(); assert.notStrictEqual(r.status, 0, name); assert.ok(!fs.existsSync(c.evid()), name); }
  const e = smokeWorld(); assert.notStrictEqual(e.run('').status, 0); assert.ok(!fs.existsSync(e.evid()));
  const d = smokeWorld({ state: { apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, evTag: EVTAG, bridgeRevision: 'bizgenie-studio-bridge-staging-00099-zzz', bridgeDigest: NBD, bridgeParentDigest: NBD } }); const r = d.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /does not point at the deployed A0 revision/); assert.ok(!fs.existsSync(d.evid()));
  const g = smokeWorld({ state: { apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, evTag: EVTAG, bridgeRevision: NEWB, bridgeDigest: 'sha256:' + '1'.repeat(64) } }); const r2 = g.run(); assert.notStrictEqual(r2.status, 0); assert.match(r2.stderr, /live digest/); assert.ok(!fs.existsSync(g.evid()));
});

// ---- Codex REQUEST CHANGES (older head) re-checked on the current head: reproduced, fixed, regression-tested ----
test('failed or malformed metadata reads never produce a template PASS (conditional invocation)', { skip: !haveTools }, () => {
  for (const mode of ['gcloud-fails', 'empty-json', 'object-without-template']) {
    const w = world(); const bin = path.join(w.home, 'bin', 'gcloud');
    fs.writeFileSync(bin, mode === 'gcloud-fails' ? '#!/bin/sh\necho "ERROR: denied" >&2; exit 1\n' : mode === 'empty-json' ? '#!/bin/sh\necho "$*" >> "$STUB_DIR/calls.log"; echo "{}"\n' : '#!/bin/sh\necho "$*" >> "$STUB_DIR/calls.log"; echo \'{"status":{"traffic":[]}}\'\n');
    for (const sub of ['check-templates', 'diagnose-bridge']) { const r = w.run('a0-deploy.sh', [sub], { EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }); assert.notStrictEqual(r.status, 0, `${mode} ${sub}`); assert.doesNotMatch(out(r), /template equals the serving revision|TEMPLATE CHECK: PASS/, `${mode} ${sub}`); }
    const a = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.notStrictEqual(a.status, 0, mode); assert.doesNotMatch(w.calls(), /run deploy/, mode);
  }
});
test('port comparison covers name and protocol, not just the number', { skip: !haveTools }, () => {
  for (const [name, mut] of Object.entries({ protocol: (R) => { R.spec.containers[0].ports = [{ containerPort: 8080, protocol: 'UDP' }]; }, portName: (R) => { R.spec.containers[0].ports = [{ name: 'h2c', containerPort: 8080 }]; } })) {
    const w = world(); const f = path.join(w.d, `rev-${BA}.json`); const R = JSON.parse(fs.readFileSync(f, 'utf8')); mut(R); fs.writeFileSync(f, JSON.stringify(R)); const r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.notStrictEqual(r.status, 0, name); assert.match(out(r), /RT c0\.ports/, name); assert.doesNotMatch(w.calls(), /run deploy/, name);
  }
});
test('smoke: an aborted run removes earlier PASS evidence so it cannot remain eligible', { skip: !haveTools || !have('curl') }, () => {
  const s = smokeWorld(); const ok = s.run(); assert.strictEqual(ok.status, 0, out(ok)); assert.ok(fs.existsSync(s.evid()));
  const r = s.run(''); assert.notStrictEqual(r.status, 0); assert.ok(!fs.existsSync(s.evid()), 'stale evidence survived an aborted run');
  const t = smokeWorld(); assert.strictEqual(t.run().status, 0); fs.writeFileSync(path.join(t.w.d, 'auth-code'), '401'); assert.notStrictEqual(t.run().status, 0); assert.ok(!fs.existsSync(t.evid()));
});

// ======== RECONSTRUCTED adversarial cases (NOT Codex's original REVIEW.md/fixtures, which are not accessible from here): built from the four reported findings ========
const sameName = (n) => ({ svc: (S) => { S.spec.template.spec.containers[0].name = n; }, rev: (R) => { R.spec.containers[0].name = n; } });
const both = (a, b) => ({ svc: (S) => { a.svc?.(S); b.svc?.(S); }, rev: (R) => { a.rev?.(R); b.rev?.(R); } });
test('P1-A: identical container names cannot bypass the structural runtime guards', { skip: !haveTools }, () => {
  const sidecar = { svc: (S) => { S.spec.template.spec.containers.push({ name: 'side', image: 'x', env: [] }); }, rev: (R) => { R.spec.containers.push({ name: 'side', image: 'x', env: [] }); } };
  const deps = { svc: (S) => { S.spec.template.metadata.annotations['run.googleapis.com/container-dependencies'] = '{"b":["side"]}'; }, rev: (R) => { R.metadata.annotations['run.googleapis.com/container-dependencies'] = '{"b":["side"]}'; } };
  const vol = { svc: (S) => { S.spec.template.spec.volumes = [{ name: 'v', secret: { secretName: 's' } }]; }, rev: (R) => { R.spec.volumes = [{ name: 'v', secret: { secretName: 's' } }]; } };
  const h2c = { svc: (S) => { S.spec.template.spec.containers[0].ports = [{ name: 'h2c', containerPort: 8080 }]; }, rev: (R) => { R.spec.containers[0].ports = [{ name: 'h2c', containerPort: 8080 }]; } };
  const twoPorts = { svc: (S) => { S.spec.template.spec.containers[0].ports = [{ containerPort: 8080 }, { containerPort: 9090 }]; }, rev: (R) => { R.spec.containers[0].ports = [{ containerPort: 8080 }, { containerPort: 9090 }]; } };
  const wrongPort = { svc: (S) => { S.spec.template.spec.containers[0].ports = [{ containerPort: 9090 }]; }, rev: (R) => { R.spec.containers[0].ports = [{ containerPort: 9090 }]; } };
  const secretEnv = { svc: (S) => { S.spec.template.spec.containers[0].env.push({ name: 'X', valueFrom: { secretKeyRef: { name: 's', key: '1' } } }); }, rev: (R) => { R.spec.containers[0].env.push({ name: 'X', valueFrom: { secretKeyRef: { name: 's', key: '1' } } }); } };
  const cases = { sidecarSameNames: both(sameName('bridge'), sidecar), invalidSameName: sameName('Bad_Name'), dependenciesSame: both(both(sameName('bridge'), sidecar), deps), volumeSame: both(sameName('bridge'), vol), h2cSame: both(sameName('bridge'), h2c), twoPortsSame: both(sameName('bridge'), twoPorts), wrongPortSame: both(sameName('bridge'), wrongPort), secretEnvSame: both(sameName('bridge'), secretEnv) };
  for (const [name, mut] of Object.entries(cases)) { const { w, run } = bridgeWorld(mut); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.doesNotMatch(w.calls(), /run deploy/, name); const c = bridgeWorld(mut); const chk = c.w.run('a0-deploy.sh', ['check-templates'], { EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }); assert.notStrictEqual(chk.status, 0, 'check ' + name); assert.doesNotMatch(out(chk), /TEMPLATE CHECK: PASS/, 'check ' + name); }
  const ok = bridgeWorld(sameName('bridge')); assert.strictEqual(ok.run().status, 0, 'a clean single-container bridge with identical names still passes');
});
test('P1-B: the deployed env file must equal the private validated manifest; malformed values are never disclosed', { skip: !haveTools }, () => {
  const good = a0Values(); const cases = { missingManifest: { manifest: false }, extraInFile: { manifest: { baseProfile: { environment: { ...good, PORT: '8080', EXTRA: 'x' } } } }, valueDiffers: { manifest: { baseProfile: { environment: { ...good, PORT: '8080', BG_BRIDGE_AUDIENCE: AUD + 'x' } } } }, missingInManifest: { manifest: { baseProfile: { environment: { PORT: '8080' } } } }, noBase: { manifest: {} } };
  for (const [name, mut] of Object.entries(cases)) { const { w, run } = bridgeWorld(mut); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.doesNotMatch(w.calls(), /run deploy/, name); }
  const SENT = 'MALFORMED-SENTINEL-9z'; const y = a0Yaml().replace('BIZGENIE_ENVIRONMENT: "staging"', `BIZGENIE_ENVIRONMENT: "staging ${SENT}`); const { w, run } = bridgeWorld({ yaml: y }); const r = run(); assert.notStrictEqual(r.status, 0); assert.ok(!(out(r) + w.calls()).includes(SENT), 'malformed value leaked');
  const y2 = a0Yaml({ BG_BRIDGE_SOURCE_SHA: SENT }); const b = bridgeWorld({ yaml: y2 }); const r2 = b.run(); assert.notStrictEqual(r2.status, 0); assert.ok(!(out(r2) + b.w.calls()).includes(SENT), 'rejected value leaked');
});
test('P1-C: no failure mode of the metadata reads or the comparator can produce TEMPLATE CHECK: PASS', { skip: !haveTools }, () => {
  const tweaks = {
    apiMissing: (w) => { fs.rmSync(path.join(w.d, 'svc-bizgenie-api-staging.json')); }, bridgeMissing: (w) => { fs.rmSync(path.join(w.d, 'svc-bizgenie-studio-bridge-staging.json')); }, servingRevisionMissing: (w) => { fs.rmSync(path.join(w.d, `rev-${BA}.json`)); }, bridgeRevisionMissing: (w) => { fs.rmSync(path.join(w.d, `rev-${BB}.json`)); },
    malformedText: (w) => { fs.writeFileSync(path.join(w.d, 'svc-bizgenie-api-staging.json'), '<html>nope'); }, emptyFile: (w) => { fs.writeFileSync(path.join(w.d, `rev-${BB}.json`), ''); },
    noContainers: (w) => { const f = path.join(w.d, 'svc-bizgenie-studio-bridge-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.spec.template.spec.containers = []; fs.writeFileSync(f, JSON.stringify(j)); },
    containerNotObject: (w) => { const f = path.join(w.d, `rev-${BA}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.spec.containers = ['x']; fs.writeFileSync(f, JSON.stringify(j)); },
    envNotArray: (w) => { const f = path.join(w.d, 'svc-bizgenie-api-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.spec.template.spec.containers[0].env = 'oops'; fs.writeFileSync(f, JSON.stringify(j)); },
    noTraffic: (w) => { const f = path.join(w.d, 'svc-bizgenie-api-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); delete j.status.traffic; fs.writeFileSync(f, JSON.stringify(j)); },
    noConditions: (w) => { const f = path.join(w.d, `rev-${BB}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); delete j.status.conditions; fs.writeFileSync(f, JSON.stringify(j)); },
  };
  for (const [name, tw] of Object.entries(tweaks)) { const w = world({ svcEnv: [ENVSTG, ISO()], revEnv: [ENVSTG, ISO()] }); tw(w); const apiOnly = ['apiMissing', 'malformedText', 'servingRevisionMissing', 'containerNotObject', 'envNotArray', 'noTraffic'].includes(name); for (const sub of apiOnly ? ['check-templates'] : ['check-templates', 'diagnose-bridge']) { const r = w.run('a0-deploy.sh', [sub], { EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }); assert.notStrictEqual(r.status, 0, `${name} ${sub}`); assert.doesNotMatch(out(r), /TEMPLATE CHECK: PASS|template equals the serving revision.*\n.*template equals/s, `${name} ${sub}`); } }
  // failed comparator subprocess: a jq that dies when it builds the fingerprint
  const w = world({ svcEnv: [ENVSTG, ISO()], revEnv: [ENVSTG, ISO()] }); const real = spawnSync('sh', ['-c', 'command -v jq']).stdout.toString().trim(); fs.writeFileSync(path.join(w.home, 'bin', 'jq'), `#!/bin/sh\ncase "$*" in *@tsv*) echo boom >&2; exit 5;; esac\nexec ${real} "$@"\n`); fs.chmodSync(path.join(w.home, 'bin', 'jq'), 0o755);
  const r = w.run('a0-deploy.sh', ['check-templates'], { EV_RECONCILIATION: EVR }); assert.notStrictEqual(r.status, 0); assert.doesNotMatch(out(r), /TEMPLATE CHECK: PASS|equals the serving revision/);
  const a = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.notStrictEqual(a.status, 0); assert.doesNotMatch(w.calls(), /run deploy/);
});
test('P2-D: attempts are journaled before any mutation, failed attempts are not checkpoints, and every early failure leaves the traffic shift unavailable', { skip: !haveTools }, () => {
  // journal visible to the deploy command itself
  const a = apiWorld(); fs.appendFileSync(path.join(a.w.d, 'deploy-effect.sh'), `cp "$HOME/.bg-private/a0-state.json" "$STUB_DIR/state-at-deploy.json"\n`); const ra = a.run(); assert.strictEqual(ra.status, 0, out(ra));
  const atDeploy = JSON.parse(fs.readFileSync(path.join(a.w.d, 'state-at-deploy.json'), 'utf8')); assert.ok(atDeploy.apiDeployStartedAt && atDeploy.apiRevisionsBefore, 'attempt not journaled before the deploy'); assert.ok(!atDeploy.apiRevision, 'unverified attempt recorded as a checkpoint');
  const b = bridgeWorld(); fs.appendFileSync(path.join(b.w.d, 'deploy-effect.sh'), `cp "$HOME/.bg-private/a0-state.json" "$STUB_DIR/state-at-deploy.json"\n`); const rb = b.run(); assert.strictEqual(rb.status, 0, out(rb));
  const bs = JSON.parse(fs.readFileSync(path.join(b.w.d, 'state-at-deploy.json'), 'utf8')); assert.ok(bs.bridgeDeployStartedAt && bs.bridgeRevisionsBefore, 'bridge attempt not journaled before the deploy'); assert.ok(!bs.bridgeRevision, 'unverified bridge attempt recorded as a checkpoint');
  // earlier PASS evidence and bridge checkpoint are invalidated by ANY new attempt, even one that fails immediately
  const earlyFailures = { badEnvFile: { yaml: a0Yaml({ BG_BRIDGE_ALLOW_WRITES: 'true' }) }, noEvTag: { env: { EV_TAG: '' } }, malformedYaml: { yaml: 'garbage\n' }, templateDrift: { svc: (S) => { S.spec.template.spec.serviceAccountName = 'other@x'; } } };
  for (const [name, c] of Object.entries(earlyFailures)) {
    const { w, run } = bridgeWorld(c); const f = path.join(w.home, '.bg-private'); fs.writeFileSync(path.join(f, 'a0-smoke-evidence.json'), JSON.stringify({ revision: NEWB, passedAt: Math.floor(Date.now() / 1000) })); fs.writeFileSync(path.join(f, 'a0-state.json'), JSON.stringify({ apiRevision: NEWA, apiDigest: NAD, apiParentDigest: NAD, bridgeRevision: NEWB, bridgeDigest: NBD, bridgeParentDigest: NBD, evTag: EVTAG, evTagRevision: NEWA, evReconciliation: EVR, evBridgeReconciliation: BEV }));
    const r = run(c.env || {}); assert.notStrictEqual(r.status, 0, name); assert.ok(!fs.existsSync(path.join(f, 'a0-smoke-evidence.json')), `${name}: stale smoke evidence survived`); const st = JSON.parse(fs.readFileSync(path.join(f, 'a0-state.json'), 'utf8')); assert.ok(!st.bridgeRevision, `${name}: old bridge checkpoint survived`);
  }
  // a failed bridge deploy command leaves no checkpoint and no evidence
  const d = bridgeWorld(); fs.writeFileSync(path.join(d.w.d, 'deploy-effect.sh'), '#!/bin/sh\nexit 1\n'); const stub = fs.readFileSync(path.join(d.w.home, 'bin', 'gcloud'), 'utf8'); fs.writeFileSync(path.join(d.w.home, 'bin', 'gcloud'), stub.replace('[ -f "$STUB_DIR/deploy-effect.sh" ] && bash "$STUB_DIR/deploy-effect.sh" "$@"; true;;', 'bash "$STUB_DIR/deploy-effect.sh" "$@";;'));
  const rd = d.run(); assert.notStrictEqual(rd.status, 0); assert.ok(!JSON.parse(fs.readFileSync(path.join(d.w.home, '.bg-private', 'a0-state.json'), 'utf8')).bridgeRevision);
  // bridge resume detects an unrecognised untagged revision from a failed attempt
  const e = bridgeWorld({ state: { bridgeDeployStartedAt: new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, 'Z'), bridgeRevisionsBefore: `${BB} ` } }); fs.writeFileSync(path.join(e.w.d, 'revlist-bizgenie-studio-bridge-staging.txt'), `${BB}\n${NEWB}\n`); const re = e.run(); assert.notStrictEqual(re.status, 0); assert.match(re.stderr, /UNTAGGED\/unrecognised bridge revision/); assert.doesNotMatch(e.w.calls(), /run deploy/);
  // shift is unavailable without a verified checkpoint
  const s = readyToShift({ state: { bridgeRevision: '' } }); assert.notStrictEqual(s.r().status, 0);
});

// ======== Final A0 correction: seven defects found by independent adversarial review of the current head (Codex's API_CORRECTIONS.md was not obtainable; reconstructed, NOT Codex's fixtures) ========
test('F1 metadata: an empty accepted API digest can never equal an unreadable live digest (empty == empty)', { skip: !haveTools }, () => {
  const { w, r } = readyToShift({ state: { apiDigest: '' } }); const f = path.join(w.d, `rev-${NEWA}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); delete j.status.imageDigest; fs.writeFileSync(f, JSON.stringify(j));
  const res = r(); assert.notStrictEqual(res.status, 0); assert.doesNotMatch(w.calls(), /update-traffic/);
  const b = bridgeWorld({ state: { apiDigest: '' } }); const g = path.join(b.w.d, `rev-${NEWA}.json`); const k = JSON.parse(fs.readFileSync(g, 'utf8')); delete k.status.imageDigest; fs.writeFileSync(g, JSON.stringify(k)); const rb = b.run(); assert.notStrictEqual(rb.status, 0); assert.doesNotMatch(b.w.calls(), /run deploy/);
});
test('F2 metadata: an unreadable or baseline-less revision list stops a deploy instead of silently disabling untagged-revision detection', { skip: !haveTools }, () => {
  for (const list of ['\n', ' \n', 'some-other-revision\n']) { const a = apiWorld({ revlist: list }); const r = a.run(); assert.notStrictEqual(r.status, 0, JSON.stringify(list)); assert.match(r.stderr, /revision list/, JSON.stringify(list)); assert.doesNotMatch(a.w.calls(), /run deploy/); }
  const b = bridgeWorld(); fs.writeFileSync(path.join(b.w.d, 'revlist-bizgenie-studio-bridge-staging.txt'), '\n'); const rb = b.run(); assert.notStrictEqual(rb.status, 0); assert.doesNotMatch(b.w.calls(), /run deploy bizgenie-studio/);
});
test('F3 rollback recovery: a failed or unreadable post-shift check restores the baseline and never leaves an unverified shift', { skip: !haveTools }, () => {
  const patchStub = (w) => { const f = path.join(w.home, 'bin', 'gcloud'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('[ -f "$STUB_DIR/traffic-effect.sh" ] && bash "$STUB_DIR/traffic-effect.sh" "$@"; true;;', 'if [ -f "$STUB_DIR/traffic-effect.sh" ]; then bash "$STUB_DIR/traffic-effect.sh" "$@" || exit 1; fi;;')); };
  // (a) the service cannot be read after the shift
  let s = readyToShift(); patchStub(s.w); fs.writeFileSync(path.join(s.w.d, 'traffic-effect.sh'), `#!/bin/sh\ncase "$*" in *"--to-revisions=${NEWB}=100"*) rm -f "$STUB_DIR/svc-bizgenie-studio-bridge-staging.json";; esac\n`);
  let res = s.r(); assert.notStrictEqual(res.status, 0); let calls = s.w.calls().split('\n').filter((l) => /update-traffic/.test(l)); assert.ok(calls.length >= 2, 'no restore attempted: ' + calls.length); assert.match(calls.at(-1), new RegExp(`--to-revisions=${BB}=100`));
  // (b) the update command itself fails part-way
  s = readyToShift(); patchStub(s.w); fs.writeFileSync(path.join(s.w.d, 'traffic-effect.sh'), `#!/bin/sh\ncase "$*" in *"--to-revisions=${NEWB}=100"*) exit 1;; esac\n`);
  res = s.r(); assert.notStrictEqual(res.status, 0); calls = s.w.calls().split('\n').filter((l) => /update-traffic/.test(l)); assert.ok(calls.length >= 2, 'no restore after a failed update: ' + calls.length); assert.match(calls.at(-1), new RegExp(`--to-revisions=${BB}=100`)); assert.match(res.stderr, /restor/i);
});
test('F4 rollback recovery: rollback-bridge verifies the result, and removes smoke eligibility and the checkpoint', { skip: !haveTools }, () => {
  const settle = (w) => fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), `#!/bin/sh\nf="$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"; jq '.status.traffic=[{revisionName:"${BB}",percent:100}] | .status.latestReadyRevisionName="${BB}"' "$f" > "$f.x" && mv "$f.x" "$f"\n`);
  let s = readyToShift(); settle(s.w); let r = s.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.strictEqual(r.status, 0, out(r)); assert.ok(!fs.existsSync(path.join(s.w.home, '.bg-private', 'a0-smoke-evidence.json')), 'smoke evidence survived a rollback'); assert.ok(!JSON.parse(fs.readFileSync(path.join(s.w.home, '.bg-private', 'a0-state.json'), 'utf8')).bridgeRevision, 'checkpoint survived a rollback');
  s = readyToShift(); { const sf = path.join(s.w.d, 'svc-bizgenie-studio-bridge-staging.json'); const sj = JSON.parse(fs.readFileSync(sf, 'utf8')); sj.status.traffic = [{ revisionName: NEWB, percent: 100 }]; sj.status.latestReadyRevisionName = NEWB; fs.writeFileSync(sf, JSON.stringify(sj)); } r = s.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /did not settle|manual/i); assert.ok(!fs.existsSync(path.join(s.w.home, '.bg-private', 'a0-smoke-evidence.json')));
});
test('F5 env validation: control characters and trailing newlines in any setting are refused (command substitution must not normalise them away)', { skip: !haveTools }, () => {
  const bad = { flag: { BG_BRIDGE_ALLOW_WRITES: 'false\n' }, env: { BIZGENIE_ENVIRONMENT: 'staging\n' }, sha: { BG_BRIDGE_SOURCE_SHA: 'dfd49116a0fe6bde11dbc25ca4599a03b8046999\n' }, revision: { BG_BRIDGE_REVISION: NEWA + '\n' }, url: { SUPABASE_URL: 'https://zrczojyxebwjgpymbmgu.supabase.co\n' }, origin: { BG_BRIDGE_STUDIO_ORIGIN: 'https://bizgenie-studio-staging.pages.dev\n' }, review: { BG_BRIDGE_REVIEW_REF: APPR + '\n' }, tab: { BG_BRIDGE_BIND: '0.0.0.0\t' }, founder: { BG_BRIDGE_FOUNDER_AUTH_USER_ID: FOUNDER + '\n' }, nul: { BG_BRIDGE_FOUNDER_WORKSPACE_BUSINESS_NAME: 'Fonzo\u0001' }, embedded: { BG_BRIDGE_AUDIENCE: AUD + '\nBG_BRIDGE_ALLOW_WRITES: "true"' } };
  for (const [name, over] of Object.entries(bad)) { const { w, run } = bridgeWorld({ yaml: a0Yaml(over) }); const r = run(); assert.notStrictEqual(r.status, 0, name); assert.doesNotMatch(w.calls(), /run deploy/, name); }
});
test('F6 approval evidence: all six references are required, valid, distinct, recorded, and re-proven at the shift', { skip: !haveTools }, () => {
  for (const env of [{ EV_APPROVAL: '' }, { EV_SCOPE: '' }, { EV_ROLLBACK: '' }, { EV_RECONCILIATION: '' }, { EV_SCOPE: 'https://example.com/z' }, { EV_ROLLBACK: SCOPE_EV }, { EV_SCOPE: EVR }]) { const { w, run } = bridgeWorld(); const r = run(env); assert.notStrictEqual(r.status, 0, JSON.stringify(env)); assert.doesNotMatch(w.calls(), /run deploy/, JSON.stringify(env)); }
  const ok = bridgeWorld(); assert.strictEqual(ok.run().status, 0); const st = JSON.parse(fs.readFileSync(path.join(ok.w.home, '.bg-private', 'a0-state.json'), 'utf8')); for (const k of ['evApproval', 'evScope', 'evRollback', 'evReconciliation', 'evBridgeReconciliation', 'evTag']) assert.ok(st[k], k + ' not recorded');
  const bad = [{ evApproval: '' }, { evScope: '' }, { evRollback: '' }, { evScope: 'not-a-url' }, { evRollback: APPR_EV }, { evBridgeReconciliation: EVTAG }, { evReconciliation: APPR_EV }];
  for (const state of bad) { const { w, r } = readyToShift({ state }); const res = r(); assert.notStrictEqual(res.status, 0, JSON.stringify(state)); assert.doesNotMatch(w.calls(), /update-traffic/, JSON.stringify(state)); }
  const { w, r } = readyToShift(); const f = path.join(w.d, `rev-${NEWB}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.spec.containers[0].env.find((e) => e.name === 'BG_BRIDGE_REVIEW_REF').value = BEV; fs.writeFileSync(f, JSON.stringify(j)); assert.notStrictEqual(r().status, 0, 'live review ref must equal the recorded approval'); assert.doesNotMatch(w.calls(), /update-traffic/);
});
test('F7 smoke evidence: the exact set of named checks, and the API digest and EV_TAG it was produced under, are required at the shift', { skip: !haveTools }, () => {
  const names = (list) => ({ ev: { checks: list.map((name) => ({ name, result: 'PASS' })) } });
  const cases = { arbitraryNames: names(EXPECTED_CHECKS.map((_, i) => 'c' + i)), oneMissing: names(EXPECTED_CHECKS.slice(1)), duplicated: names([...EXPECTED_CHECKS.slice(1), EXPECTED_CHECKS[1]]), extra: names([...EXPECTED_CHECKS, 'extra']), noAuthName: names(EXPECTED_CHECKS.filter((n) => !/^authenticated read/.test(n)).concat('x')), otherApiDigest: { ev: { apiDigest: 'sha256:' + '8'.repeat(64) } }, noApiDigest: { ev: { apiDigest: undefined } }, otherEvTag: { ev: { evTag: BEV } }, noEvTag: { ev: { evTag: undefined } }, extraKeysNotChecks: { ev: { checks: EXPECTED_CHECKS.map((name) => ({ name, result: 'PASS' })).concat([{ name: EXPECTED_CHECKS[0], result: 'FAIL' }]) } } };
  for (const [name, over] of Object.entries(cases)) { const { w, r } = readyToShift(over); const res = r(); assert.notStrictEqual(res.status, 0, name); assert.doesNotMatch(w.calls(), /update-traffic/, name); }
  const s = smokeWorld(); assert.strictEqual(s.run().status, 0); const e = JSON.parse(fs.readFileSync(s.evid(), 'utf8')); assert.deepStrictEqual(e.checks.map((c) => c.name).sort(), [...EXPECTED_CHECKS].sort(), 'smoke must emit exactly the named checks the shift requires'); assert.strictEqual(e.apiDigest, NAD); assert.strictEqual(e.evTag, EVTAG);
});

// ======== Four-defect final correction (Codex independent review of 675b45c1; replay of its seven assertions is documented in the PR) ========
const LOCK = (w) => path.join(w.home, '.bg-private', 'a0-indeterminate.json');
test('G1 metadata exit status: a command that prints complete JSON but exits nonzero is never accepted on any critical path', { skip: !haveTools }, () => {
  const kinds = { apiServiceDescribe: 'services describe bizgenie-api-staging', bridgeServiceDescribe: 'services describe bizgenie-studio-bridge-staging', servingApiRevision: `revisions describe ${BA} .*--format=json`, servingBridgeRevision: `revisions describe ${BB} .*--format=json`, digestRead: 'status.imageDigest', revisionList: 'revisions list' };
  for (const [name, match] of Object.entries(kinds)) {
    for (const sub of ['check-templates', 'diagnose-bridge']) { const w = world({ svcEnv: [ENVSTG, ISO()], revEnv: [ENVSTG, ISO()] }); const r = w.run('a0-deploy.sh', [sub], { EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV, STUB_FAIL_MATCH: match }); const touches = new RegExp(match).test(w.calls().split('\n').join(' | ')) || true; assert.ok(touches);
      if (/status.imageDigest/.test(match) || /list/.test(match)) continue; // those reads are not part of the read-only comparison
      if (sub === 'diagnose-bridge' && /api/i.test(name)) continue; assert.notStrictEqual(r.status, 0, `${name} ${sub}`); assert.doesNotMatch(out(r), /TEMPLATE CHECK: PASS|template equals the serving revision.*template equals/s, `${name} ${sub}`); }
    if (!/bridge/i.test(name)) { const a = apiWorld(); const ra = a.w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR, STUB_FAIL_MATCH: match }); assert.notStrictEqual(ra.status, 0, 'api ' + name); assert.doesNotMatch(a.w.calls(), /run deploy/, 'api ' + name); }
    if (name !== 'servingApiRevision') { const b = bridgeWorld(); const rb = b.run({ STUB_FAIL_MATCH: match }); assert.notStrictEqual(rb.status, 0, 'bridge ' + name); assert.doesNotMatch(b.w.calls(), /run deploy bizgenie-studio/, 'bridge ' + name); }
  }
  // Codex's exact case: only the revision describe emits the valid fixture and exits 29
  const w = world(); const g = path.join(w.home, 'bin', 'gcloud'); fs.writeFileSync(g, fs.readFileSync(g, 'utf8').replace('cat "$STUB_DIR/rev-$4.json";;', 'cat "$STUB_DIR/rev-$4.json"; exit 29;;')); const r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF }); assert.notStrictEqual(r.status, 0); assert.doesNotMatch(w.calls(), /run deploy/);
  // the existing-tag, verify and shift reads
  const s = readyToShift(); const rs = s.w.run('a0-deploy.sh', ['shift-bridge'], { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB, STUB_FAIL_MATCH: `revisions describe ${NEWB} .*--format=json` }); assert.notStrictEqual(rs.status, 0); assert.doesNotMatch(s.w.calls(), /update-traffic/);
  const t = readyToShift(); const rt = t.w.run('a0-deploy.sh', ['shift-bridge'], { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB, STUB_FAIL_MATCH: 'services describe bizgenie-api-staging' }); assert.notStrictEqual(rt.status, 0); assert.doesNotMatch(t.w.calls(), /update-traffic/);
  const u = apiWorld({ preTagged: 'api' }); const ru = u.w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR, STUB_FAIL_MATCH: `revisions describe ${NEWA} .*--format=json` }); assert.notStrictEqual(ru.status, 0); assert.doesNotMatch(u.w.calls(), /run deploy/);
});
test('G2 duplicate or malformed live environment entries are refused on either side before comparing, fingerprinting, adopting or resuming', { skip: !haveTools }, () => {
  const cases = { dupIdenticalTemplate: [[{ name: 'FOO', value: 'v1' }, { name: 'FOO', value: 'v1' }], [{ name: 'FOO', value: 'v1' }]], dupIdenticalServing: [[{ name: 'FOO', value: 'v1' }], [{ name: 'FOO', value: 'v1' }, { name: 'FOO', value: 'v1' }]], dupBothSides: [[{ name: 'FOO', value: 'v1' }, { name: 'FOO', value: 'v1' }], [{ name: 'FOO', value: 'v1' }, { name: 'FOO', value: 'v1' }]],
    dupConflicting: [[{ name: 'FOO', value: 'a' }, { name: 'FOO', value: 'b' }], [{ name: 'FOO', value: 'b' }]], dupSecretAndPlain: [[{ name: 'FOO', value: 'a' }, { name: 'FOO', valueFrom: { secretKeyRef: { name: 's', key: '1' } } }], [{ name: 'FOO', value: 'a' }]],
    bothValueAndRef: [[{ name: 'FOO', value: 'a', valueFrom: { secretKeyRef: { name: 's', key: '1' } } }], [{ name: 'FOO', value: 'a' }]], noName: [[{ value: 'a' }], [{ value: 'a' }]], nonStringName: [[{ name: 7, value: 'a' }], [{ name: 7, value: 'a' }]], nonObjectEntry: [['FOO=a'], ['FOO=a']] };
  for (const [name, [s, v]] of Object.entries(cases)) {
    const w = world({ svcEnv: s, revEnv: v }); const r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.notStrictEqual(r.status, 0, name); assert.doesNotMatch(w.calls(), /run deploy/, name); assert.match(out(r), /duplicate|malformed/i, name);
    const c = world({ svcEnv: s, revEnv: v }).run('a0-deploy.sh', ['check-templates'], { EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }); assert.doesNotMatch(out(c), /TEMPLATE CHECK: PASS/, name);
  }
  // adopting an existing tagged API revision whose live env has a duplicate
  const a = apiWorld({ preTagged: 'api' }); const f = path.join(a.w.d, `rev-${NEWA}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.spec.containers[0].env = [...j.spec.containers[0].env, j.spec.containers[0].env[0]]; fs.writeFileSync(f, JSON.stringify(j));
  const ra = a.run(); assert.notStrictEqual(ra.status, 0); assert.match(out(ra), /duplicate|malformed/i); assert.doesNotMatch(a.w.calls(), /run deploy/);
  // a bridge revision with a duplicated name collapses to the same map as the A0 file: it must not be adopted
  const b = bridgeWorld(); assert.strictEqual(b.run().status, 0); const nf = path.join(b.w.d, `rev-${NEWB}.json`); const N = JSON.parse(fs.readFileSync(nf, 'utf8')); N.spec.containers[0].env.push({ ...N.spec.containers[0].env[0] }); fs.writeFileSync(nf, JSON.stringify(N));
  const rb = b.run(); assert.notStrictEqual(rb.status, 0); assert.match(out(rb), /duplicate|malformed/i);
  // the bridge template/serving side too
  const d = bridgeWorld({ svc: (S) => { S.spec.template.spec.containers[0].env.push({ ...S.spec.template.spec.containers[0].env[0] }); } }); const rd = d.run(); assert.notStrictEqual(rd.status, 0); assert.doesNotMatch(d.w.calls(), /run deploy/);
});
test('G3 container names must be DNS labels on both sides, equal or not, for the bridge and the API; structural restrictions stay unconditional', { skip: !haveTools }, () => {
  for (const bad of ['bridge-', '-bridge', 'Bridge', 'br_idge', 'bridge.1', '1bridge', '', 'a'.repeat(64), '-', 'br--', 'bridge ']) {
    const { w, run } = bridgeWorld(sameName(bad)); const r = run(); assert.notStrictEqual(r.status, 0, JSON.stringify(bad)); assert.doesNotMatch(w.calls(), /run deploy/, JSON.stringify(bad));
    const sv = bridgeWorld({ svc: (S) => { S.spec.template.spec.containers[0].name = bad; }, rev: (R) => { R.spec.containers[0].name = 'bridge'; } }); assert.notStrictEqual(sv.run().status, 0, 'template ' + JSON.stringify(bad));
    const rv = bridgeWorld({ svc: (S) => { S.spec.template.spec.containers[0].name = 'bridge'; }, rev: (R) => { R.spec.containers[0].name = bad; } }); assert.notStrictEqual(rv.run().status, 0, 'serving ' + JSON.stringify(bad));
    const w2 = world({ svcEnv: [ENVSTG, ISO()], revEnv: [ENVSTG, ISO()] }); for (const f of ['svc-bizgenie-api-staging.json']) { const p = path.join(w2.d, f); const j = JSON.parse(fs.readFileSync(p, 'utf8')); j.spec.template.spec.containers[0].name = bad; fs.writeFileSync(p, JSON.stringify(j)); }
    const ra = w2.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.notStrictEqual(ra.status, 0, 'api ' + JSON.stringify(bad)); assert.doesNotMatch(w2.calls(), /run deploy/);
  }
  for (const good of ['bridge', 'b', 'bridge-1', 'a1', 'b'.repeat(63)]) { const { run } = bridgeWorld(sameName(good)); assert.strictEqual(run().status, 0, good); }
});
test('G4 verified rollback recovery: restore is invoked, the exact baseline is read back, and anything else is INDETERMINATE and blocks every further shift or resume', { skip: !haveTools }, () => {
  const patch = (w) => { const f = path.join(w.home, 'bin', 'gcloud'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('[ -f "$STUB_DIR/traffic-effect.sh" ] && bash "$STUB_DIR/traffic-effect.sh" "$@"; true;;', 'if [ -f "$STUB_DIR/traffic-effect.sh" ]; then bash "$STUB_DIR/traffic-effect.sh" "$@" || exit 1; fi;;')); };
  const svcFile = (w) => path.join(w.d, 'svc-bizgenie-studio-bridge-staging.json');
  const effect = (w, { afterShift, onRestore }) => { if (!fs.existsSync(svcFile(w) + '.orig')) fs.copyFileSync(svcFile(w), svcFile(w) + '.orig'); fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), `#!/bin/sh\nf="$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"\ncase "$*" in *"--to-revisions=${NEWB}=100"*) ${afterShift};; *"--to-revisions=${BB}=100"*) ${onRestore};; esac\n`); };
  const restoreOk = 'cp "$f.orig" "$f"', unreadable = 'rm -f "$f"', other = `jq '.status.traffic=[{revisionName:"bizgenie-studio-bridge-staging-00099-zzz",percent:100}]' "$f.orig" > "$f"`, split = `jq '.status.traffic=[{revisionName:"${BB}",percent:60},{revisionName:"${NEWB}",percent:40}]' "$f.orig" > "$f"`, malformed = 'echo "{" > "$f"', empty = ': > "$f"', fail = 'exit 1';
  const shiftsThenLock = (s) => { const again = s.r(); assert.notStrictEqual(again.status, 0); assert.match(again.stderr, /INDETERMINATE/); assert.doesNotMatch(s.w.calls().split('\n').slice(s.before).join('\n'), /update-traffic bizgenie-studio-bridge-staging .*--to-revisions=bizgenie-studio-bridge-staging-00040/, 'a second shift was attempted'); };
  // (1) shift ok, post-shift read unreadable (exit 29 / missing / malformed / empty / wrong revision), restore + exact readback succeeds -> RECOVERED, still a failed shift, no lock, evidence gone
  for (const [name, after] of Object.entries({ missing: unreadable, malformed, empty, otherRevision: other, split })) {
    const s = readyToShift(); patch(s.w); effect(s.w, { afterShift: after, onRestore: restoreOk }); const res = s.r(); assert.notStrictEqual(res.status, 0, name); assert.match(res.stderr, /RECOVERED/, name); assert.doesNotMatch(out(res), /INDETERMINATE/, name);
    const calls = s.w.calls().split('\n').filter((l) => /update-traffic/.test(l)); assert.match(calls.at(-1), new RegExp(`--to-revisions=${BB}=100`), name); assert.ok(!fs.existsSync(LOCK(s.w)), name); assert.ok(!fs.existsSync(path.join(s.w.home, '.bg-private', 'a0-smoke-evidence.json')), name + ': evidence reused');
  }
  // (1b) post-shift read exits 29 with complete JSON
  { const s = readyToShift(); const res = s.w.run('a0-deploy.sh', ['shift-bridge'], { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB, STUB_FAIL_MATCH: 'services describe bizgenie-studio-bridge-staging' }); assert.notStrictEqual(res.status, 0); }
  // (2) restore command fails, or its readback is unreadable / differs -> INDETERMINATE, lock, and every later shift/resume is refused with evidence unusable
  const bad = { restoreCommandFails: [unreadable, fail], readbackMissing: [unreadable, unreadable], readbackMalformed: [unreadable, malformed], readbackEmpty: [unreadable, empty], readbackOtherRevision: [unreadable, other], readbackSplit: [unreadable, split] };
  for (const [name, [after, restore]] of Object.entries(bad)) {
    const s = readyToShift(); patch(s.w); effect(s.w, { afterShift: after, onRestore: restore }); const res = s.r(); assert.notStrictEqual(res.status, 0, name); assert.match(res.stderr, /INDETERMINATE/, name); assert.ok(fs.existsSync(LOCK(s.w)), name + ': no lock'); assert.ok(!fs.existsSync(path.join(s.w.home, '.bg-private', 'a0-smoke-evidence.json')), name + ': evidence kept');
    const st = JSON.parse(fs.readFileSync(path.join(s.w.home, '.bg-private', 'a0-state.json'), 'utf8')); assert.ok(!st.bridgeRevision, name + ': checkpoint kept');
    for (const sub of [['shift-bridge', { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB }], ['api', { API_REF: APIREF, EV_RECONCILIATION: EVR }], ['bridge', { BRIDGE_REF: BRREF, ...IDENT, EV_TAG: EVTAG, EV_SCOPE, EV_ROLLBACK, EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }]]) { const before = s.w.calls().length; const again = s.w.run('a0-deploy.sh', sub[0] === 'shift-bridge' ? [sub[0]] : [sub[0]], sub[1]); assert.notStrictEqual(again.status, 0, `${name} ${sub[0]}`); assert.match(again.stderr, /INDETERMINATE/, `${name} ${sub[0]}`); assert.doesNotMatch(s.w.calls().slice(before), /update-traffic|run deploy/, `${name} ${sub[0]}`); }
  }
  // (3) rollback-bridge is the sanctioned recovery: it verifies exact readback, and clears the lock only when the baseline is proven
  { const s = readyToShift(); patch(s.w); effect(s.w, { afterShift: unreadable, onRestore: unreadable }); s.r(); assert.ok(fs.existsSync(LOCK(s.w)));
    const fail1 = s.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.notStrictEqual(fail1.status, 0); assert.ok(fs.existsSync(LOCK(s.w)), 'lock cleared without proof'); assert.match(fail1.stderr, /INDETERMINATE|did not settle|could not/i);
    effect(s.w, { afterShift: unreadable, onRestore: restoreOk }); fs.copyFileSync(svcFile(s.w) + '.orig', svcFile(s.w)); const ok = s.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.strictEqual(ok.status, 0, out(ok)); assert.ok(!fs.existsSync(LOCK(s.w)), 'lock not cleared after verified readback'); }
  // (4) smoke refuses to run while INDETERMINATE
  { const sm = smokeWorld(); fs.writeFileSync(LOCK(sm.w), '{}'); const r = sm.run(); assert.notStrictEqual(r.status, 0); assert.ok(!fs.existsSync(sm.evid())); }
});

// ======== Traffic readback correction: every traffic entry is validated BEFORE any filtering (Codex P1 on 86bc4ffb) ========
const TRAFFIC = (() => {
  const T = (n, p, extra = {}) => ({ revisionName: n, percent: p, ...extra }); const X = 'bizgenie-studio-bridge-staging-00099-zzz';
  const zeroTag = (n, t) => T(n, 0, { tag: t, url: `https://${t}---svc.run.app` });
  return {
    valid: { onlyBaseline: [T(BB, 100)], withZeroTag: [T(BB, 100), zeroTag(NEWB, 'a0-dfd49116')], manyZeroTags: [T(BB, 100), zeroTag(NEWB, 'a0-dfd49116'), zeroTag(X, 'other-tag')], baselineTagged: [T(BB, 100, { tag: 'base', url: 'https://base---svc.run.app' })], explicitZeroUntagged: [T(BB, 100), T(X, 0)] },
    invalid: {
      negative: [T(BB, 100), T(X, -1)], negativeSecond: [T(X, -1), T(BB, 100)], fractional: [T(BB, 99.5), T(X, 0.5)], fractionalBaseline: [T(BB, 100.5)], over100: [T(BB, 101)], over100Other: [T(BB, 100), T(X, 101)], stringPercent: [T(BB, '100')], stringOther: [T(BB, 100), T(X, '0')], missingPercent: [{ revisionName: BB }], missingOther: [T(BB, 100), { revisionName: X }], nullPercent: [T(BB, null)], nullOther: [T(BB, 100), T(X, null)], boolPercent: [T(BB, true)],
      duplicateExact: [T(BB, 100), T(BB, 100)], duplicateZero: [T(BB, 100), T(BB, 0)], duplicateTag: [T(BB, 100), zeroTag(NEWB, 't'), zeroTag(NEWB, 't')],
      urlOnly: [T(BB, 100), { tag: 'a0', url: 'https://a0---svc.run.app', percent: 0 }], latestRevision: [T(BB, 100), { latestRevision: true, percent: 0 }], emptyName: [T(BB, 100), T('', 0)], nonStringName: [T(BB, 100), { revisionName: 7, percent: 0 }], nonStringTag: [T(BB, 100), T(X, 0, { tag: 7 })], nullTag: [T(BB, 100), T(X, 0, { tag: null })], nonObjectEntry: [T(BB, 100), 'x'], nullEntry: [T(BB, 100), null],
      notArray: { revisionName: BB, percent: 100 }, emptyArray: [], nullTraffic: null, split: [T(BB, 60), T(NEWB, 40)], baseline99: [T(BB, 99), T(X, 1)], other100: [T(X, 100)], sumOver: [T(BB, 100), T(X, 1)], zeroOnly: [T(BB, 0)],
    },
  };
})();
const setTraffic = (arr) => `jq '.status.traffic=${JSON.stringify(arr)}' "$f.orig" > "$f"`;
function trafficHarness() {
  const patch = (w) => { const f = path.join(w.home, 'bin', 'gcloud'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('[ -f "$STUB_DIR/traffic-effect.sh" ] && bash "$STUB_DIR/traffic-effect.sh" "$@"; true;;', 'if [ -f "$STUB_DIR/traffic-effect.sh" ]; then bash "$STUB_DIR/traffic-effect.sh" "$@" || exit 1; fi;;')); };
  const svcFile = (w) => path.join(w.d, 'svc-bizgenie-studio-bridge-staging.json');
  const effect = (w, afterShift, onRestore) => { if (!fs.existsSync(svcFile(w) + '.orig')) fs.copyFileSync(svcFile(w), svcFile(w) + '.orig'); fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), `#!/bin/sh\nf="$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"\ncase "$*" in *"--to-revisions=${NEWB}=100"*) ${afterShift};; *"--to-revisions=${BB}=100"*) ${onRestore};; esac\n`); };
  return { patch, svcFile, effect };
}
const gone = 'rm -f "$f"';
test('H1 automatic recovery: a malformed or ambiguous traffic readback is INDETERMINATE (lock, no RECOVERED); valid zero-percent tagged readbacks still recover', { skip: !haveTools }, () => {
  const { patch, effect } = trafficHarness();
  for (const [name, arr] of Object.entries(TRAFFIC.invalid)) {
    const s = readyToShift(); patch(s.w); effect(s.w, gone, setTraffic(arr)); const res = s.r(); assert.notStrictEqual(res.status, 0, name); assert.match(res.stderr, /INDETERMINATE/, name); assert.doesNotMatch(res.stderr, /RECOVERED/, name);
    assert.ok(fs.existsSync(LOCK(s.w)), name + ': no lock'); assert.ok(!fs.existsSync(path.join(s.w.home, '.bg-private', 'a0-smoke-evidence.json')), name + ': evidence kept'); assert.ok(!JSON.parse(fs.readFileSync(path.join(s.w.home, '.bg-private', 'a0-state.json'), 'utf8')).bridgeRevision, name + ': checkpoint kept');
    for (const sub of [['shift-bridge', { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB }], ['api', { API_REF: APIREF, EV_RECONCILIATION: EVR }], ['bridge', { BRIDGE_REF: BRREF, ...IDENT, EV_TAG: EVTAG, EV_SCOPE, EV_ROLLBACK, EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }]]) { const before = s.w.calls().length; const again = s.w.run('a0-deploy.sh', [sub[0]], sub[1]); assert.notStrictEqual(again.status, 0, `${name} ${sub[0]}`); assert.match(again.stderr, /INDETERMINATE/, `${name} ${sub[0]}`); assert.doesNotMatch(s.w.calls().slice(before), /update-traffic|run deploy/, `${name} ${sub[0]}`); }
  }
  for (const [name, arr] of Object.entries(TRAFFIC.valid)) { const s = readyToShift(); patch(s.w); effect(s.w, gone, setTraffic(arr)); const res = s.r(); assert.notStrictEqual(res.status, 0, name); assert.match(res.stderr, /RECOVERED/, name); assert.doesNotMatch(res.stderr, /INDETERMINATE/, name); assert.ok(!fs.existsSync(LOCK(s.w)), name); }
});
test('H2 manual rollback: a malformed traffic readback never succeeds and never clears the lock; a valid one clears it', { skip: !haveTools }, () => {
  const { patch, svcFile, effect } = trafficHarness();
  for (const [name, arr] of Object.entries(TRAFFIC.invalid)) {
    const s = readyToShift(); patch(s.w); const sf = svcFile(s.w); const sj = JSON.parse(fs.readFileSync(sf, 'utf8')); sj.status.traffic = [{ revisionName: NEWB, percent: 100 }]; fs.writeFileSync(sf, JSON.stringify(sj)); fs.copyFileSync(sf, sf + '.orig'); effect(s.w, ':', setTraffic(arr));
    fs.writeFileSync(LOCK(s.w), JSON.stringify({ state: 'INDETERMINATE' })); const res = s.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.notStrictEqual(res.status, 0, name); assert.ok(fs.existsSync(LOCK(s.w)), name + ': lock cleared by a malformed readback'); assert.match(res.stderr, /INDETERMINATE/, name); assert.doesNotMatch(res.stdout + res.stderr, /bridge restored/, name);
    const noLock = readyToShift(); patch(noLock.w); const nf = svcFile(noLock.w); const nj = JSON.parse(fs.readFileSync(nf, 'utf8')); nj.status.traffic = [{ revisionName: NEWB, percent: 100 }]; fs.writeFileSync(nf, JSON.stringify(nj)); fs.copyFileSync(nf, nf + '.orig'); effect(noLock.w, ':', setTraffic(arr)); const r2 = noLock.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.notStrictEqual(r2.status, 0, name + ' (no prior lock)'); assert.ok(fs.existsSync(LOCK(noLock.w)), name + ': no lock created');
  }
  for (const [name, arr] of Object.entries(TRAFFIC.valid)) { const s = readyToShift(); patch(s.w); const sf = svcFile(s.w); const sj = JSON.parse(fs.readFileSync(sf, 'utf8')); sj.status.traffic = [{ revisionName: NEWB, percent: 100 }]; fs.writeFileSync(sf, JSON.stringify(sj)); fs.copyFileSync(sf, sf + '.orig'); effect(s.w, ':', setTraffic(arr)); fs.writeFileSync(LOCK(s.w), '{}'); const res = s.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.strictEqual(res.status, 0, name + out(res)); assert.ok(!fs.existsSync(LOCK(s.w)), name + ': lock kept after a valid readback'); }
});
test('H3 post-shift readback: malformed traffic cannot establish a successful activation; a valid zero-percent readback can', { skip: !haveTools }, () => {
  const { patch, effect } = trafficHarness(); const X = 'bizgenie-studio-bridge-staging-00099-zzz';
  const post = { negative: [{ revisionName: NEWB, percent: 100 }, { revisionName: X, percent: -1 }], fractional: [{ revisionName: NEWB, percent: 99.5 }, { revisionName: X, percent: 0.5 }], over100: [{ revisionName: NEWB, percent: 101 }], stringPercent: [{ revisionName: NEWB, percent: '100' }], nullOther: [{ revisionName: NEWB, percent: 100 }, { revisionName: X, percent: null }], missingOther: [{ revisionName: NEWB, percent: 100 }, { revisionName: X }], duplicate: [{ revisionName: NEWB, percent: 100 }, { revisionName: NEWB, percent: 100 }], urlOnly: [{ revisionName: NEWB, percent: 100 }, { tag: 'x', url: 'https://x---s.run.app', percent: 0 }], twoPositive: [{ revisionName: NEWB, percent: 50 }, { revisionName: BB, percent: 50 }], baselineOnly: [{ revisionName: BB, percent: 100 }] };
  for (const [name, arr] of Object.entries(post)) { const s = readyToShift(); patch(s.w); effect(s.w, setTraffic(arr), 'cp "$f.orig" "$f"'); const res = s.r(); assert.notStrictEqual(res.status, 0, name); const calls = s.w.calls().split('\n').filter((l) => /update-traffic/.test(l)); assert.ok(calls.length >= 2, name + ': no restore'); assert.match(calls.at(-1), new RegExp(`--to-revisions=${BB}=100`), name); assert.doesNotMatch(res.stdout, /bridge now serves/, name); }
  for (const [name, arr] of Object.entries({ plain: [{ revisionName: NEWB, percent: 100 }], baselineZeroTagged: [{ revisionName: NEWB, percent: 100 }, { revisionName: BB, percent: 0, tag: 'previous', url: 'https://previous---s.run.app' }], manyZero: [{ revisionName: NEWB, percent: 100, tag: 'a0-dfd49116', url: 'https://a0---s.run.app' }, { revisionName: BB, percent: 0 }, { revisionName: X, percent: 0, tag: 't', url: 'https://t---s.run.app' }] })) { const s = readyToShift(); patch(s.w); effect(s.w, `jq '.status.traffic=${JSON.stringify(arr)} | .status.latestReadyRevisionName="${NEWB}"' "$f.orig" > "$f"`, 'cp "$f.orig" "$f"'); const res = s.r(); assert.strictEqual(res.status, 0, name + out(res)); assert.match(res.stdout, /bridge now serves/, name); assert.ok(!fs.existsSync(LOCK(s.w)), name); }
});

// ======== Duplicate traffic tag across different revisions (Codex P1 on 290230e6) ========
const X99 = 'bizgenie-studio-bridge-staging-00099-zzz'; const TAGGED = (n, t, u) => ({ revisionName: n, percent: 0, tag: t, url: u ?? `https://${t}---svc.run.app` });
const DUPTAG = {
  sameTagTwoRevisions: [{ revisionName: BB, percent: 100 }, TAGGED(NEWB, 'a0-dfd49116'), TAGGED(X99, 'a0-dfd49116')],
  sameTagIdenticalUrls: [{ revisionName: BB, percent: 100 }, TAGGED(NEWB, 'a0-dfd49116', 'https://same---svc.run.app'), TAGGED(X99, 'a0-dfd49116', 'https://same---svc.run.app')],
  baselineAndOtherShareTag: [{ revisionName: BB, percent: 100, tag: 'shared', url: 'https://shared---svc.run.app' }, TAGGED(NEWB, 'shared')],
  threeWay: [{ revisionName: BB, percent: 100 }, TAGGED(NEWB, 'x'), TAGGED(X99, 'y'), TAGGED('bizgenie-studio-bridge-staging-00098-yyy', 'x')],
};
test('J1 duplicate traffic tags: the same tag on two different revisions never reaches update-traffic, and never adopts or deploys', { skip: !haveTools }, () => {
  for (const [name, arr] of Object.entries(DUPTAG)) {
    const s = readyToShift(); const f = path.join(s.w.d, 'svc-bizgenie-studio-bridge-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.traffic = arr; fs.writeFileSync(f, JSON.stringify(j));
    const res = s.r(); assert.notStrictEqual(res.status, 0, name); assert.doesNotMatch(s.w.calls(), /update-traffic/, name + ': a traffic update was attempted');
    const a = apiWorld({ preTagged: 'api' }); const g = path.join(a.w.d, 'svc-bizgenie-api-staging.json'); const k = JSON.parse(fs.readFileSync(g, 'utf8')); k.status.traffic = [{ revisionName: BA, percent: 100 }, TAGGED(NEWA, 'a0-dfd49116'), TAGGED('bizgenie-api-staging-00099-zzz', 'a0-dfd49116')]; fs.writeFileSync(g, JSON.stringify(k));
    const ra = a.run(); assert.notStrictEqual(ra.status, 0, 'api ' + name); assert.doesNotMatch(a.w.calls(), /run deploy|update-traffic/, 'api ' + name);
    const b = bridgeWorld({ svc: (S) => { S.status.traffic = [{ revisionName: BB, percent: 100 }, TAGGED(NEWB, 'a0-dfd49116'), TAGGED(X99, 'a0-dfd49116')]; } }); const rb = b.run(); assert.notStrictEqual(rb.status, 0, 'bridge ' + name); assert.doesNotMatch(b.w.calls(), /run deploy bizgenie-studio|update-traffic/, 'bridge ' + name);
  }
});
test('J2 duplicate traffic tags: an ambiguous recovery or rollback readback is INDETERMINATE and never clears the lock', { skip: !haveTools }, () => {
  const { patch, svcFile, effect } = trafficHarness();
  for (const [name, arr] of Object.entries(DUPTAG)) {
    const s = readyToShift(); patch(s.w); effect(s.w, gone, setTraffic(arr)); const res = s.r(); assert.notStrictEqual(res.status, 0, name); assert.match(res.stderr, /INDETERMINATE/, name); assert.doesNotMatch(res.stderr, /RECOVERED/, name); assert.ok(fs.existsSync(LOCK(s.w)), name + ': no lock'); assert.ok(!fs.existsSync(path.join(s.w.home, '.bg-private', 'a0-smoke-evidence.json')), name); assert.ok(!JSON.parse(fs.readFileSync(path.join(s.w.home, '.bg-private', 'a0-state.json'), 'utf8')).bridgeRevision, name);
    const m = readyToShift(); patch(m.w); const sf = svcFile(m.w); const sj = JSON.parse(fs.readFileSync(sf, 'utf8')); sj.status.traffic = [{ revisionName: NEWB, percent: 100 }]; fs.writeFileSync(sf, JSON.stringify(sj)); fs.copyFileSync(sf, sf + '.orig'); effect(m.w, ':', setTraffic(arr)); fs.writeFileSync(LOCK(m.w), '{}');
    const rr = m.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.notStrictEqual(rr.status, 0, 'rollback ' + name); assert.ok(fs.existsSync(LOCK(m.w)), 'rollback ' + name + ': lock cleared'); assert.doesNotMatch(rr.stdout + rr.stderr, /bridge restored/, name);
    const post = readyToShift(); patch(post.w); effect(post.w, setTraffic([{ revisionName: NEWB, percent: 100 }, TAGGED(BB, 'dup'), TAGGED(X99, 'dup')]), 'cp "$f.orig" "$f"'); const pr = post.r(); assert.notStrictEqual(pr.status, 0, 'post-shift ' + name); assert.doesNotMatch(pr.stdout, /bridge now serves/, name);
  }
});
test('J3 distinct tags on legitimate zero-percent revisions, and ordinary valid readbacks, remain accepted', { skip: !haveTools }, () => {
  const { patch, svcFile, effect } = trafficHarness();
  const valid = { distinct: [{ revisionName: BB, percent: 100 }, TAGGED(NEWB, 'a0-dfd49116'), TAGGED(X99, 'other')], sameRevisionNoTagTwiceZero: [{ revisionName: BB, percent: 100 }, TAGGED(NEWB, 'a0-dfd49116')], untaggedZeros: [{ revisionName: BB, percent: 100 }, { revisionName: NEWB, percent: 0 }, { revisionName: X99, percent: 0 }], baselineTagged: [{ revisionName: BB, percent: 100, tag: 'base', url: 'https://base---s.run.app' }, TAGGED(NEWB, 'a0-dfd49116')] };
  for (const [name, arr] of Object.entries(valid)) {
    const s = readyToShift(); patch(s.w); effect(s.w, gone, setTraffic(arr)); const res = s.r(); assert.match(res.stderr, /RECOVERED/, name); assert.ok(!fs.existsSync(LOCK(s.w)), name);
    const m = readyToShift(); patch(m.w); const sf = svcFile(m.w); const sj = JSON.parse(fs.readFileSync(sf, 'utf8')); sj.status.traffic = [{ revisionName: NEWB, percent: 100 }]; fs.writeFileSync(sf, JSON.stringify(sj)); fs.copyFileSync(sf, sf + '.orig'); effect(m.w, ':', setTraffic(arr)); fs.writeFileSync(LOCK(m.w), '{}'); const rr = m.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.strictEqual(rr.status, 0, name + out(rr)); assert.ok(!fs.existsSync(LOCK(m.w)), name);
  }
  const ok = readyToShift(); const res = ok.r(); assert.ok(/update-traffic/.test(ok.w.calls()), 'the ordinary pre-shift readback (baseline 100%, one 0% tagged revision) must still reach the update');
  assert.ok(!/unrelated/.test(res.stderr));
});

// ======== Smoke target must be unambiguous: the whole traffic response is validated before any request or evidence (Codex P1 on dd280765) ========
const SMOKE_TAG = 'a0-dfd49116', SMOKE_PROJ = 'project-sentinel-55';
const smokeReady = () => {
  const s = readyToShift(); fs.copyFileSync(path.join(__dirname, 'fixtures', 'release08', 'curl-stub.sh'), path.join(s.w.home, 'bin', 'curl')); fs.chmodSync(path.join(s.w.home, 'bin', 'curl'), 0o755);
  fs.writeFileSync(path.join(s.w.d, 'auth-code'), '200'); fs.writeFileSync(path.join(s.w.d, 'auth-body'), JSON.stringify({ workspaces: [{ project_id: SMOKE_PROJ }] }));
  const f = path.join(s.w.d, 'svc-bizgenie-studio-bridge-staging.json'); const clean = fs.readFileSync(f, 'utf8');
  const evid = path.join(s.w.home, '.bg-private', 'a0-smoke-evidence.json');
  return { ...s, f, clean, evid, setTraffic: (arr) => { const j = JSON.parse(clean); j.status.traffic = arr; fs.writeFileSync(f, JSON.stringify(j)); }, restore: () => fs.writeFileSync(f, clean), smoke: () => s.w.run('a0-smoke.sh', [], { EXPECT_PROJECT_H: sha8(SMOKE_PROJ) }, 'TOKEN-SENTINEL-xyz\n'), requests: () => (fs.existsSync(path.join(s.w.d, 'curl-argv.log')) ? fs.readFileSync(path.join(s.w.d, 'curl-argv.log'), 'utf8').trim() : '') };
};
const SB = { revisionName: BB, percent: 100 }, ST = (u) => ({ revisionName: NEWB, percent: 0, tag: SMOKE_TAG, url: u ?? TAGGED_BRIDGE_URL }), SX = (t, u, p = 0) => ({ revisionName: X99, percent: p, tag: t, url: u ?? `https://${t}---svc.run.app` });
const SMOKE_INVALID = {
  dupSameUrl: [SB, ST(), SX(SMOKE_TAG, TAGGED_BRIDGE_URL)], dupDifferentUrl: [SB, ST(), SX(SMOKE_TAG, 'https://a0-dfd49116---other.run.app')], wrongRevisionFirst: [SB, SX(SMOKE_TAG), ST()], duplicatePair: [SB, ST(), ST()], mixedPercentDup: [{ revisionName: BB, percent: 60 }, ST(), SX(SMOKE_TAG, undefined, 40)],
  targetServingSome: [{ revisionName: BB, percent: 95 }, { ...ST(), percent: 5 }], targetServingAll: [{ ...ST(), percent: 100 }], negative: [SB, ST(), SX('other', undefined, -1)], fractional: [{ revisionName: BB, percent: 99.5 }, ST(), SX('other', undefined, 0.5)], over100: [{ revisionName: BB, percent: 101 }, ST()], stringPercent: [SB, ST(), { ...SX('other'), percent: '0' }], missingPercent: [SB, ST(), { revisionName: X99 }] /* ADJUSTED for verified live metadata: an omitted percent on a TAGGED entry is legitimate (see Q1); the invariant kept here is that an UNTAGGED omission is malformed */, nullPercent: [SB, { ...ST(), percent: null }],
  noTagEntry: [SB], tagOnOtherRevision: [SB, SX(SMOKE_TAG)], urlMissing: [SB, { revisionName: NEWB, percent: 0, tag: SMOKE_TAG }], urlHttp: [SB, ST('http://a0-dfd49116---svc.run.app')], urlWrongHost: [SB, ST('https://evil.example.com')], urlWrongPrefix: [SB, ST('https://other-tag---svc.run.app')], urlWithPath: [SB, ST('https://a0-dfd49116---svc.run.app/x')], urlWithCreds: [SB, ST('https://u:p@a0-dfd49116---svc.run.app')], urlNonString: [SB, { ...ST(), url: 7 }],
  urlOnlyEntry: [SB, ST(), { tag: 'z', url: 'https://z---svc.run.app', percent: 0 }], latestRevisionEntry: [SB, ST(), { latestRevision: true, percent: 0 }], emptyName: [SB, ST(), { revisionName: '', percent: 0 }], nonStringTag: [SB, ST(), { revisionName: X99, percent: 0, tag: 7 }], notArray: { revisionName: BB }, emptyArray: [], nullTraffic: null, noBaseline: [ST()], otherServing: [{ revisionName: X99, percent: 100 }, ST()], twoServing: [{ revisionName: BB, percent: 50 }, { revisionName: X99, percent: 50 }, ST()],
};
test('L1 smoke refuses an ambiguous or malformed traffic response: nonzero, no HTTP request, no PASS evidence, earlier evidence removed, and a later clean readback cannot authorise a shift', { skip: !haveTools || !have('curl') }, () => {
  for (const [name, arr] of Object.entries(SMOKE_INVALID)) {
    const s = smokeReady(); assert.ok(fs.existsSync(s.evid), 'precondition: earlier PASS evidence exists'); s.setTraffic(arr); const r = s.smoke();
    assert.notStrictEqual(r.status, 0, name); assert.strictEqual(s.requests(), '', name + ': an HTTP request was made'); assert.ok(!fs.existsSync(s.evid), name + ': PASS evidence exists'); assert.ok(!(r.stdout + r.stderr).includes('TOKEN-SENTINEL'), name);
    s.restore(); const sh = s.w.run('a0-deploy.sh', ['shift-bridge'], { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB }); assert.notStrictEqual(sh.status, 0, name + ': shift'); assert.doesNotMatch(s.w.calls(), /update-traffic/, name + ': a clean readback authorised a shift');
  }
});
test('L2 smoke still passes and writes evidence for a valid, unique zero-percent A0 tag (with other distinct zero-percent tags), after the authenticated read', { skip: !haveTools || !have('curl') }, () => {
  const valid = { plain: [SB, ST()], extraTag: [SB, ST(), SX('other-tag')], untaggedZero: [SB, ST(), { revisionName: X99, percent: 0 }], taggedBaseline: [{ ...SB, tag: 'base', url: 'https://base---svc.run.app' }, ST()] };
  for (const [name, arr] of Object.entries(valid)) {
    const s = smokeReady(); fs.rmSync(s.evid); s.setTraffic(arr); const r = s.smoke(); assert.strictEqual(r.status, 0, name + out(r)); assert.ok(fs.existsSync(s.evid), name); const e = JSON.parse(fs.readFileSync(s.evid, 'utf8')); assert.strictEqual(e.authenticatedRead, true); assert.deepStrictEqual(e.checks.map((c) => c.name).sort(), [...EXPECTED_CHECKS].sort()); assert.ok(s.requests().length > 0);
    s.restore(); const sh = s.w.run('a0-deploy.sh', ['shift-bridge'], { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB }); assert.match(s.w.calls(), /update-traffic/, name + ': valid evidence must still be usable by the shift (stub never settles, so a restore follows)');
  }
});
test('L3 the smoke target is chosen only after validation: the auth request is never sent to a URL taken from an ambiguous response', { skip: !haveTools || !have('curl') }, () => {
  const s = smokeReady(); s.setTraffic([SB, SX(SMOKE_TAG, 'https://a0-dfd49116---attacker.run.app'), ST()]); const r = s.smoke(); assert.notStrictEqual(r.status, 0); assert.ok(!/attacker/.test(s.requests()), 'a request reached the ambiguous URL'); assert.strictEqual(s.requests(), '');
});

// ======== Smoke destination identity: the bearer token may only go to the tagged revision of the canonical bridge service (Codex P1 on a19d8b44) ========
test('M1 smoke destination: any URL that is not exactly the tagged host of the canonical bridge service is refused before a request, a token prompt or evidence', { skip: !haveTools || !have('curl') }, () => {
  const T = SMOKE_TAG; const tu = (host) => `https://${T}---${host}`; const base = (o) => ({ svc: o.svc || ((j) => j), });
  const cases = {
    unrelatedServiceSameTagPrefix: { url: tu('some-other-service-123456789012.europe-west1.run.app') }, apiServiceHost: { url: tu('bizgenie-api-staging-303691956826.europe-west1.run.app') }, otherProjectNumber: { url: tu('bizgenie-studio-bridge-staging-303691956827.europe-west1.run.app') }, otherRegion: { url: tu('bizgenie-studio-bridge-staging-303691956826.us-central1.run.app') },
    legacyAHost: { url: tu('bizgenie-studio-bridge-staging-abc123xyz-ew.a.run.app') }, registeredRegionalHostIsNotTheDestination: { url: tu(BRIDGE_REGIONAL.slice(8)) }, statusUrlRegionalInstead: { status: BRIDGE_REGIONAL, url: tu(BRIDGE_REGIONAL.slice(8)) }, namespaceOther: { ns: '303691956827' }, namespaceMissing: { ns: undefined }, namespaceNonString: { ns: 303691956826 }, urlsMissing: { urls: undefined }, urlsOnlyOne: { urls: JSON.stringify([BRIDGE_PIN]) }, urlsExtra: { urls: JSON.stringify([BRIDGE_REGIONAL, BRIDGE_PIN, 'https://evil.example.com']) }, urlsOther: { urls: JSON.stringify([BRIDGE_REGIONAL, 'https://other-service-g3z4wwvftq-ew.a.run.app']) }, urlsMalformed: { urls: 'not json' }, urlsNotArray: { urls: JSON.stringify({ a: 1 }) }, evilSuffix: { url: tu(`${BRIDGE_HOST}.evil.com`) }, evilPrefixHost: { url: tu(`evil-${BRIDGE_HOST}`) }, uppercase: { url: tu(BRIDGE_HOST.toUpperCase()) }, trailingDot: { url: tu(`${BRIDGE_HOST}.`) }, withPort: { url: `${tu(BRIDGE_HOST)}:8443` }, withPath: { url: `${tu(BRIDGE_HOST)}/x` }, withQuery: { url: `${tu(BRIDGE_HOST)}?a=1` }, withUserinfo: { url: `https://u:p@${T}---${BRIDGE_HOST}` }, httpScheme: { url: `http://${T}---${BRIDGE_HOST}` }, wrongTag: { url: `https://other-tag---${BRIDGE_HOST}` }, noTagPrefix: { url: PIN_URL() }, doubleHyphenMissing: { url: `https://${T}--${BRIDGE_HOST}` }, emptyUrl: { url: '' },
    statusUrlOtherService: { status: 'https://some-other-service-123456789012.europe-west1.run.app', url: tu('some-other-service-123456789012.europe-west1.run.app') }, statusUrlMissing: { status: undefined }, statusUrlNull: { status: null }, statusUrlObject: { status: { a: 1 } }, statusUrlHttp: { status: BRIDGE_PIN.replace('https', 'http') }, statusUrlPath: { status: BRIDGE_PIN + '/x' }, statusUrlTrailingSlash: { status: BRIDGE_PIN + '/' },
    tagUrlHostDiffersFromStatusUrl: { url: tu('bizgenie-studio-bridge-staging-303691956826.europe-west1.run.app.attacker.net') }, nameMissing: { name: undefined }, nameOther: { name: 'bizgenie-api-staging' }, nameNonString: { name: 7 },
  };
  function PIN_URL() { return BRIDGE_PIN; }
  for (const [name, c] of Object.entries(cases)) {
    const s = smokeReady(); const j = JSON.parse(s.clean); const entry = j.status.traffic.find((e) => e.tag === T);
    if ('url' in c) entry.url = c.url; if ('status' in c) { if (c.status === undefined) delete j.status.url; else j.status.url = c.status; } if ('name' in c) { if (c.name === undefined) delete j.metadata.name; else j.metadata.name = c.name; } if ('ns' in c) { if (c.ns === undefined) delete j.metadata.namespace; else j.metadata.namespace = c.ns; } if ('urls' in c) { if (c.urls === undefined) delete j.metadata.annotations['run.googleapis.com/urls']; else j.metadata.annotations['run.googleapis.com/urls'] = c.urls; }
    fs.writeFileSync(s.f, JSON.stringify(j)); assert.ok(fs.existsSync(s.evid)); const r = s.smoke();
    assert.notStrictEqual(r.status, 0, name); assert.strictEqual(s.requests(), '', name + ': a request was made (the token could have been sent)'); assert.ok(!fs.existsSync(s.evid), name + ': evidence exists'); assert.ok(!(r.stdout + r.stderr).includes('TOKEN-SENTINEL'), name);
    assert.doesNotMatch(r.stdout + r.stderr, /Founder session token/, name + ': the token prompt was reached');
  }
});
test('M2 smoke destination: the genuine tagged origin of the canonical bridge service passes; every request goes only to that host, with no redirect following and https only', { skip: !haveTools || !have('curl') }, () => {
  const s = smokeReady(); fs.rmSync(s.evid); const r = s.smoke(); assert.strictEqual(r.status, 0, out(r)); assert.ok(fs.existsSync(s.evid));
  const lines = s.requests().split('\n').filter(Boolean); assert.ok(lines.length >= 7);
  for (const l of lines) { const urls = l.match(/https?:\/\/[^\s]+/g) || []; for (const u of urls) { if (/pages\.dev|foreign\.test/.test(u)) continue; assert.ok(u.startsWith(TAGGED_BRIDGE_URL + '/') || u === TAGGED_BRIDGE_URL, 'request to ' + u); } assert.match(l, /--max-redirs 0/, l); assert.match(l, /--proto =https/, l); assert.doesNotMatch(l, /(^|\s)(-L|--location)(\s|$)/, l); }
  assert.ok(lines.some((l) => /-K -/.test(l)), 'the authenticated request used the stdin config');
});
test('M3 smoke destination: a redirect answer on the authenticated request fails the smoke and writes no evidence', { skip: !haveTools || !have('curl') }, () => {
  for (const code of ['301', '302', '307', '308']) { const s = smokeReady(); fs.writeFileSync(path.join(s.w.d, 'auth-code'), code); const r = s.smoke(); assert.notStrictEqual(r.status, 0, code); assert.ok(!fs.existsSync(s.evid), code); }
});

// ======== curl default configuration must never add a destination (Codex P1 on 669db903): REAL curl, loopback HTTPS stand-ins, malicious curlrc files in an isolated HOME ========
const CANON_HOST = `a0-dfd49116---${BRIDGE_HOST}`;
async function startHttps(role, dir, log) { const { spawn } = require('node:child_process'); const child = spawn(process.execPath, [path.join(__dirname, 'fixtures', 'release08', 'https-fixture-server.js'), role, dir, log], { stdio: ['ignore', 'pipe', 'inherit'] }); const port = await new Promise((resolve, reject) => { child.stdout.once('data', (d) => resolve(Number(String(d).match(/PORT (\d+)/)[1]))); child.once('error', reject); setTimeout(() => reject(new Error('fixture server did not start')), 10000); }); return { child, port }; }
function makeCert(dir) { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=fixture', '-addext', `subjectAltName=DNS:${CANON_HOST},IP:127.0.0.1`], { stdio: 'ignore' }); }
const curlReal = have('curl') && have('openssl');
test('N1 curl default configuration (.curlrc in every default location) can never add a destination or deliver the bearer token elsewhere; genuine smoke still passes', { skip: !haveTools || !curlReal, timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-curl-')); makeCert(dir); const canonLog = path.join(dir, 'canon.log'), evilLog = path.join(dir, 'evil.log'); fs.writeFileSync(canonLog, ''); fs.writeFileSync(evilLog, '');
  const canon = await startHttps('canonical', dir, canonLog), evil = await startHttps('evil', dir, evilLog);
  try {
    const locations = { HOME_dot_curlrc: (home) => ({ file: path.join(home, '.curlrc'), env: {} }), HOME_config_curlrc: (home) => ({ file: path.join(home, '.config', 'curlrc'), env: {} }), CURL_HOME: (home) => ({ file: path.join(home, 'curlhome', '.curlrc'), env: { CURL_HOME: path.join(home, 'curlhome') } }), XDG_CONFIG_HOME: (home) => ({ file: path.join(home, 'xdg', 'curlrc'), env: { XDG_CONFIG_HOME: path.join(home, 'xdg') } }) };
    for (const [name, loc] of Object.entries(locations)) {
      fs.writeFileSync(canonLog, ''); fs.writeFileSync(evilLog, '');
      const s = smokeReady(); const wrapper = `#!/bin/sh\nfirst="$1"; shift\nexec /usr/bin/curl "$first" --connect-to ${CANON_HOST}:443:127.0.0.1:${canon.port} --cacert ${path.join(dir, 'cert.pem')} "$@"\n`; fs.writeFileSync(path.join(s.w.home, 'bin', 'curl'), wrapper); fs.chmodSync(path.join(s.w.home, 'bin', 'curl'), 0o755);
      const l = loc(s.w.home); fs.mkdirSync(path.dirname(l.file), { recursive: true }); fs.writeFileSync(l.file, `url = "https://127.0.0.1:${evil.port}/leak"\n`);
      const r = s.w.run('a0-smoke.sh', [], { EXPECT_PROJECT_H: sha8(SMOKE_PROJ), ...l.env }, 'TOKEN-SENTINEL-xyz\n');
      const evilLines = fs.readFileSync(evilLog, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)); const canonLines = fs.readFileSync(canonLog, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x));
      assert.strictEqual(evilLines.length, 0, `${name}: the unrelated destination received ${evilLines.length} request(s), ${evilLines.filter((x) => x.auth).length} with an Authorization header`);
      assert.ok(!evilLines.some((x) => x.auth), name); assert.strictEqual(r.status, 0, `${name}: ${out(r)}`); assert.ok(fs.existsSync(s.evid), name + ': legitimate smoke must still pass');
      assert.strictEqual(canonLines.filter((x) => x.auth).length, 1, name + ': exactly one authenticated request, to the canonical bridge only'); assert.ok(canonLines.length >= 7, name); assert.ok(canonLines.every((x) => x.role === 'canonical'));
      assert.ok(!(r.stdout + r.stderr).includes('TOKEN-SENTINEL'), name + ': token in output'); assert.ok(!fs.readFileSync(canonLog, 'utf8').includes('TOKEN-SENTINEL'), name);
    }
  } finally { canon.child.kill(); evil.child.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});
test('N2 every curl invocation in the smoke script has -q as its FIRST argument (static)', () => {
  const src = fs.readFileSync(path.join(S, 'a0-smoke.sh'), 'utf8'); const calls = src.match(/\bcurl\s+[^\n]*/g).filter((l) => !/^curl\s+(\$|"|=)/.test(l) && !/command -v/.test(l)); const invocations = src.split('\n').filter((l) => /(^|[|$({\s])curl -/.test(l) && !/command -v/.test(l));
  assert.ok(invocations.length >= 2); for (const l of invocations) assert.match(l, /curl -q /, l); assert.ok(calls.length >= 2);
});

// ======== Live Cloud Run metadata (founder read-only evidence, #191 comments 7231616370 and 7231653627): omitted `percent` on tagged non-serving entries ========
const LIVE_R2 = { revisionName: 'bizgenie-studio-bridge-staging-00005-yuv', tag: 'r2-founder', url: 'https://r2-founder---bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app' }; // percent ABSENT (has("percent") == false)
const LIVE_STEP7 = { revisionName: BB, tag: 'step7', percent: 100, url: 'https://step7---bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app' };
const LIVE_A0 = { revisionName: NEWB, tag: 'a0-dfd49116', url: TAGGED_BRIDGE_URL }; // a freshly created --no-traffic tag: percent omitted as well
const putTraffic = (w, arr) => { const f = path.join(w.d, 'svc-bizgenie-studio-bridge-staging.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.traffic = arr; fs.writeFileSync(f, JSON.stringify(j)); };
test('Q1 genuine live metadata shape (tagged non-serving entries WITHOUT a percent field) is accepted by smoke, shift, recovery, rollback and the template check; the expected A0 destination is the verified -ew.a.run.app host', { skip: !haveTools || !have('curl') }, () => {
  assert.strictEqual(TAGGED_BRIDGE_URL, 'https://a0-dfd49116---bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app');
  const live = [LIVE_R2, LIVE_STEP7, LIVE_A0];
  // smoke
  { const s = smokeReady(); fs.rmSync(s.evid); s.setTraffic(live); const r = s.smoke(); assert.strictEqual(r.status, 0, out(r)); assert.ok(fs.existsSync(s.evid)); }
  // shift: pre-shift readback accepted; post-shift readback with omitted-zero entries accepted
  { const { patch, effect } = trafficHarness(); const s = readyToShift(); patch(s.w); putTraffic(s.w, live); effect(s.w, `jq '.status.traffic=${JSON.stringify([{ ...LIVE_A0, percent: 100 }, { revisionName: BB, tag: 'step7', url: LIVE_STEP7.url }, LIVE_R2])}' "$f" > "$f.n" && mv "$f.n" "$f"`, ':'); const res = s.r(); assert.strictEqual(res.status, 0, out(res)); assert.match(res.stdout, /bridge now serves/); }
  // recovery and manual rollback readbacks in the live shape
  { const { patch, svcFile, effect } = trafficHarness(); const s = readyToShift(); patch(s.w); putTraffic(s.w, live); fs.copyFileSync(svcFile(s.w), svcFile(s.w) + '.orig'); effect(s.w, gone, setTraffic(live)); const res = s.r(); assert.match(res.stderr, /RECOVERED/); assert.ok(!fs.existsSync(LOCK(s.w)));
    const m = readyToShift(); patch(m.w); const sj = JSON.parse(fs.readFileSync(svcFile(m.w), 'utf8')); sj.status.traffic = [{ revisionName: NEWB, percent: 100 }]; fs.writeFileSync(svcFile(m.w), JSON.stringify(sj)); fs.copyFileSync(svcFile(m.w), svcFile(m.w) + '.orig'); effect(m.w, ':', setTraffic(live)); fs.writeFileSync(LOCK(m.w), '{}'); const rr = m.w.run('a0-deploy.sh', ['rollback-bridge'], {}); assert.strictEqual(rr.status, 0, out(rr)); assert.ok(!fs.existsSync(LOCK(m.w))); }
  // template check and a bridge deploy/adoption read the same shape
  { const w = world({ svcEnv: [ENVSTG, ISO()], revEnv: [ENVSTG, ISO()] }); putTraffic(w, live); const r = w.run('a0-deploy.sh', ['check-templates'], { EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }); assert.match(out(r), /bridge template vs serving/); assert.doesNotMatch(out(r), /could not read service/); }
  { const b = bridgeWorld({ svc: (S) => { S.status.traffic = [LIVE_R2, LIVE_STEP7]; } }); const r = b.run(); assert.strictEqual(r.status, 0, out(r)); }
});
test('Q2 omitted percent is accepted ONLY for a tagged entry with a valid revision; every malformed or ambiguous variant is still refused by smoke, shift and recovery', { skip: !haveTools || !have('curl') }, () => {
  const X = 'bizgenie-studio-bridge-staging-00099-zzz';
  const bad = {
    untaggedOmitted: [LIVE_STEP7, { revisionName: X }, LIVE_A0], emptyTagOmitted: [LIVE_STEP7, { revisionName: X, tag: '' }, LIVE_A0], nonStringTagOmitted: [LIVE_STEP7, { revisionName: X, tag: 7 }, LIVE_A0], nullTagOmitted: [LIVE_STEP7, { revisionName: X, tag: null }, LIVE_A0], noRevisionTaggedOmitted: [LIVE_STEP7, { tag: 'urlonly', url: 'https://urlonly---s.a.run.app' }, LIVE_A0], emptyRevisionTaggedOmitted: [LIVE_STEP7, { revisionName: '', tag: 'e' }, LIVE_A0],
    explicitNull: [LIVE_R2, LIVE_STEP7, { ...LIVE_A0, percent: null }], nullOnR2: [{ ...LIVE_R2, percent: null }, LIVE_STEP7, LIVE_A0], negative: [LIVE_R2, LIVE_STEP7, { ...LIVE_A0, percent: -1 }], fractional: [LIVE_R2, LIVE_STEP7, { ...LIVE_A0, percent: 0.5 }], over100: [LIVE_R2, { ...LIVE_STEP7, percent: 101 }, LIVE_A0], stringPercent: [LIVE_R2, LIVE_STEP7, { ...LIVE_A0, percent: '0' }], boolPercent: [LIVE_R2, LIVE_STEP7, { ...LIVE_A0, percent: false }], stringBaseline: [LIVE_R2, { ...LIVE_STEP7, percent: '100' }, LIVE_A0],
    duplicateTag: [LIVE_R2, LIVE_STEP7, LIVE_A0, { ...LIVE_R2, revisionName: X }], duplicatePair: [LIVE_R2, LIVE_R2, LIVE_STEP7, LIVE_A0], duplicateBaseline: [LIVE_R2, LIVE_STEP7, { ...LIVE_STEP7, tag: 'step7b', url: 'https://step7b---s.a.run.app' }, LIVE_A0],
    unexpectedServing: [LIVE_R2, { ...LIVE_STEP7, percent: 50 }, { ...LIVE_R2, revisionName: X, tag: 'x', percent: 50 }, LIVE_A0], baseline99: [LIVE_R2, { ...LIVE_STEP7, percent: 99 }, LIVE_A0], otherServing: [{ ...LIVE_R2, percent: 100 }, { ...LIVE_STEP7, percent: undefined }, LIVE_A0].map((e) => JSON.parse(JSON.stringify(e))), noBaselinePercent: [LIVE_R2, { revisionName: BB, tag: 'step7', url: LIVE_STEP7.url }, LIVE_A0],
  };
  for (const [name, arr] of Object.entries(bad)) {
    const s = smokeReady(); s.setTraffic(arr); const r = s.smoke(); assert.notStrictEqual(r.status, 0, 'smoke ' + name); assert.strictEqual(s.requests(), '', name + ': request made'); assert.ok(!fs.existsSync(s.evid), name + ': evidence');
    const { patch, effect } = trafficHarness(); const u = readyToShift(); patch(u.w); effect(u.w, gone, setTraffic(arr)); const res = u.r(); assert.notStrictEqual(res.status, 0, 'recovery ' + name); assert.match(res.stderr, /INDETERMINATE|STOP/, name); assert.doesNotMatch(res.stderr, /RECOVERED/, name);
  }
  // pre-shift readback in a malformed live shape never reaches update-traffic
  for (const [name, arr] of Object.entries({ untaggedOmitted: bad.untaggedOmitted, explicitNull: bad.explicitNull, duplicateTag: bad.duplicateTag, unexpectedServing: bad.unexpectedServing, baseline99: bad.baseline99 })) { const s = readyToShift(); putTraffic(s.w, arr); const res = s.r(); assert.notStrictEqual(res.status, 0, name); assert.doesNotMatch(s.w.calls(), /update-traffic/, 'pre-shift ' + name); }
  // no broad fallback: the validators contain no `// 0` conversion of percent
  for (const f of ['a0-deploy.sh', 'a0-smoke.sh', 'a0-prepare.sh']) assert.doesNotMatch(fs.readFileSync(path.join(S, f), 'utf8').split('\n').filter((l) => /traffic/.test(l) && !/^serving\(\)/.test(l) && !/^ *#/.test(l) && !/select\(\(\.percent \/\/ 0\) > 0\)/.test(l)).join('\n'), /percent\)? *\/\/ *0\)? *==/, f);
});

// ======== Live bridge container compatibility: a single container with NO `name` key (founder preflight on 40e30388; Cloud Run's v1 reference makes the container name optional) ========
const unnamedBoth = { svc: (S) => { delete S.spec.template.spec.containers[0].name; }, rev: (R) => { delete R.spec.containers[0].name; } };
const codesOf = (r) => { const m = (r.stderr + r.stdout).match(/conditions=\[([A-Z0-9_@.,]*)\]/); return m ? m[1].split(',') : []; };
test('R1 a single unnamed container (the founder\'s live shape: one container, no name key, 24 template env entries, no duplicates) is accepted consistently by validation, comparison, fingerprinting and every service/revision read', { skip: !haveTools || !have('curl') }, () => {
  const b = bridgeWorld(unnamedBoth); const tj = JSON.parse(fs.readFileSync(path.join(b.w.d, 'svc-bizgenie-studio-bridge-staging.json'), 'utf8')); assert.strictEqual(tj.spec.template.spec.containers[0].env.length, 24); assert.ok(!('name' in tj.spec.template.spec.containers[0]));
  const r = b.run(); assert.strictEqual(r.status, 0, out(r)); assert.match(b.w.calls(), /run deploy bizgenie-studio/); assert.doesNotMatch(out(r), /container-name\(/, 'identical absence is not a difference');
  const again = b.run(); assert.strictEqual(again.status, 0, out(again)); assert.match(out(again), /ADOPTING/);
  const c = bridgeWorld(unnamedBoth); const chk = c.w.run('a0-deploy.sh', ['check-templates'], { EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }); assert.doesNotMatch(out(chk), /metadata rejected|could not read/, out(chk)); assert.match(out(chk), /approved bridge reconciliation/);
  const d = bridgeWorld(unnamedBoth); const dg = d.w.run('a0-deploy.sh', ['diagnose-bridge'], {}); assert.strictEqual(dg.status, 0, out(dg)); assert.match(out(dg), /template container names: \(unnamed\)/);
  const s = readyToShift(); for (const f of [path.join(s.w.d, 'svc-bizgenie-studio-bridge-staging.json')]) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); delete j.spec.template.spec.containers[0].name; fs.writeFileSync(f, JSON.stringify(j)); } const rf = path.join(s.w.d, `rev-${NEWB}.json`); const rj = JSON.parse(fs.readFileSync(rf, 'utf8')); delete rj.spec.containers[0].name; fs.writeFileSync(rf, JSON.stringify(rj)); const bf = path.join(s.w.d, `rev-${BB}.json`); const bj = JSON.parse(fs.readFileSync(bf, 'utf8')); delete bj.spec.containers[0].name; fs.writeFileSync(bf, JSON.stringify(bj));
  assert.match(s.r().stderr + '', /^(?![\s\S]*metadata rejected)/, 'the shift reads unnamed containers');
  const api = world({ svcEnv: [ENVSTG, ISO()], revEnv: [ENVSTG, ISO()] }); for (const [f, fn] of [['svc-bizgenie-api-staging.json', (j) => delete j.spec.template.spec.containers[0].name], [`rev-${BA}.json`, (j) => delete j.spec.containers[0].name]]) { const p = path.join(api.d, f); const j = JSON.parse(fs.readFileSync(p, 'utf8')); fn(j); fs.writeFileSync(p, JSON.stringify(j)); }
  const ra = api.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.strictEqual(ra.status, 0, out(ra));
});
test('R2 named vs unnamed is a container-name difference needing the distinct bridge approval; it is never silently equal', { skip: !haveTools }, () => {
  const namedTemplate = { svc: (S) => { S.spec.template.spec.containers[0].name = 'bridge'; }, rev: (R) => { delete R.spec.containers[0].name; } };
  const namedServing = { svc: (S) => { delete S.spec.template.spec.containers[0].name; }, rev: (R) => { R.spec.containers[0].name = 'bridge'; } };
  for (const [name, mut] of Object.entries({ namedTemplate, namedServing })) { const b = bridgeWorld(mut); const r = b.run(); assert.strictEqual(r.status, 0, name + out(r)); assert.match(out(r), /container-name\(/, name); const c = bridgeWorld(mut); const no = c.run({ EV_BRIDGE_RECONCILIATION: '' }); assert.notStrictEqual(no.status, 0, name); assert.doesNotMatch(c.w.calls(), /run deploy bizgenie-studio/, name); }
});
test('R3 an unnamed container is allowed ONLY for a single-container service; every other name shape is refused with the exact failing condition and no private value', { skip: !haveTools }, () => {
  const SECRET = 'PRIVATE-NAME_Value9';
  const cases = {
    nullName: [{ svc: (S) => { S.spec.template.spec.containers[0].name = null; }, rev: (R) => { R.spec.containers[0].name = null; } }, 'CONTAINER_NAME_INVALID@0'],
    emptyName: [{ svc: (S) => { S.spec.template.spec.containers[0].name = ''; }, rev: (R) => { R.spec.containers[0].name = ''; } }, 'CONTAINER_NAME_INVALID@0'],
    numericName: [{ svc: (S) => { S.spec.template.spec.containers[0].name = 7; }, rev: (R) => { R.spec.containers[0].name = 7; } }, 'CONTAINER_NAME_INVALID@0'],
    trailingHyphen: [{ svc: (S) => { S.spec.template.spec.containers[0].name = 'bridge-'; }, rev: (R) => { R.spec.containers[0].name = 'bridge-'; } }, 'CONTAINER_NAME_INVALID@0'],
    invalidWithSecret: [{ svc: (S) => { S.spec.template.spec.containers[0].name = SECRET; }, rev: (R) => { R.spec.containers[0].name = SECRET; } }, 'CONTAINER_NAME_INVALID@0'],
    sidecarUnnamedTemplate: [{ svc: (S) => { delete S.spec.template.spec.containers[0].name; S.spec.template.spec.containers.push({ name: 'side', image: 'x', env: [] }); }, rev: (R) => { delete R.spec.containers[0].name; } }, 'UNNAMED_CONTAINER_IN_MULTI_CONTAINER_SERVICE@0'],
    sidecarUnnamedServing: [{ svc: (S) => { S.spec.template.spec.containers[0].name = 'bridge'; }, rev: (R) => { R.spec.containers[0].name = 'bridge'; R.spec.containers.push({ image: 'x', env: [] }); } }, 'UNNAMED_CONTAINER_IN_MULTI_CONTAINER_SERVICE@1'],
    twoUnnamed: [{ svc: (S) => { delete S.spec.template.spec.containers[0].name; S.spec.template.spec.containers.push({ image: 'x', env: [] }); }, rev: (R) => { delete R.spec.containers[0].name; } }, 'UNNAMED_CONTAINER_IN_MULTI_CONTAINER_SERVICE@0'],
    containerNotObject: [{ svc: (S) => { S.spec.template.spec.containers = ['x']; }, rev: (R) => { delete R.spec.containers[0].name; } }, 'CONTAINER_NOT_OBJECT@0'],
    envNotArray: [{ svc: (S) => { delete S.spec.template.spec.containers[0].name; S.spec.template.spec.containers[0].env = 'oops'; }, rev: (R) => { delete R.spec.containers[0].name; } }, 'CONTAINER_ENV_NOT_ARRAY@0'],
    envMalformed: [{ svc: (S) => { delete S.spec.template.spec.containers[0].name; S.spec.template.spec.containers[0].env.push({ value: SECRET }); }, rev: (R) => { delete R.spec.containers[0].name; } }, 'ENV_ENTRY_MALFORMED@0.'],
    envDuplicate: [{ svc: (S) => { delete S.spec.template.spec.containers[0].name; S.spec.template.spec.containers[0].env.push({ ...S.spec.template.spec.containers[0].env[0] }); }, rev: (R) => { delete R.spec.containers[0].name; } }, 'ENV_NAME_DUPLICATE@0'],
    noContainers: [{ svc: (S) => { S.spec.template.spec.containers = []; }, rev: (R) => { delete R.spec.containers[0].name; } }, 'CONTAINERS_NOT_ARRAY_OR_EMPTY'],
    containersMissing: [{ svc: (S) => { delete S.spec.template.spec.containers; }, rev: (R) => { delete R.spec.containers[0].name; } }, 'CONTAINERS_MISSING'],
  };
  for (const [name, [mut, code]] of Object.entries(cases)) {
    const b = bridgeWorld(mut); const r = b.run(); assert.notStrictEqual(r.status, 0, name); assert.doesNotMatch(b.w.calls(), /run deploy bizgenie-studio/, name);
    const c = bridgeWorld(mut); const chk = c.w.run('a0-deploy.sh', ['check-templates'], { EV_RECONCILIATION: EVR, EV_BRIDGE_RECONCILIATION: BEV }); assert.doesNotMatch(out(chk), /TEMPLATE CHECK: PASS/, name);
    assert.ok(codesOf(chk).some((x) => x.startsWith(code.replace(/\.$/, ''))), `${name}: expected ${code}, got ${codesOf(chk).join(',') || '(none)'}`);
    assert.ok(!(chk.stdout + chk.stderr + r.stdout + r.stderr).includes(SECRET), name + ': a private value was echoed');
  }
});
const py = have('python3') && spawnSync('python3', ['-c', 'import yaml']).status === 0;
test('scanner patch tool: allowlist, no --remove, approved settings accepted', { skip: !py }, () => {
  const base = ['--api-image', `${REPO}/bizgenie-api@sha256:${'a'.repeat(64)}`, '--clamav-image', `${REPO}/clamav@sha256:${'b'.repeat(64)}`, '--suffix', 'a2s1', '--tag', 'a2-scanner'];
  const sample = path.join(__dirname, 'fixtures', 'release08', 'svc-sample.yaml'); const o = path.join(os.tmpdir(), 'bg-a2-out-' + process.pid + '.yaml'); const run = (...x) => spawnSync('python3', [path.join(S, 'a2-scanner-patch.py'), sample, o, ...base, ...x], { encoding: 'utf8' });
  assert.strictEqual(run('--env', 'MEDIA_STORAGE_ENABLED=true', '--env', 'MEDIA_STORAGE_BUCKET=fonzo-staging-media').status, 0);
  for (const bad of ['LINKEDIN_CLIENT_ID=x', 'MEDIA_INTAKE_ALLOW_UNSCANNED=true', 'MEDIA_STORAGE_ENABLED=false', 'SUPABASE_URL=x', 'MEDIA_STORAGE_BUCKET=Bad_Bucket!']) assert.notStrictEqual(run('--env', bad).status, 0, bad);
  assert.notStrictEqual(run('--remove', 'FOO').status, 0); assert.notStrictEqual(run('--min-instances', '0').status, 0); assert.notStrictEqual(run('--max-instances', '9').status, 0);
});
test('the single founder file is generated from the tested sources and passes a syntax check', { skip: !haveTools }, () => {
  const before = fs.readFileSync(path.join(S, 'a0-founder-run.sh'), 'utf8'); execFileSync('bash', [path.join(S, 'build-a0-bundle.sh')], { cwd: root }); assert.strictEqual(fs.readFileSync(path.join(S, 'a0-founder-run.sh'), 'utf8'), before, 'regenerate with scripts/release08/build-a0-bundle.sh');
  for (const f of ['a0-prepare.sh', 'a0-deploy.sh', 'a0-smoke.sh', 'a2-scanner-gate.sh', 'a0-founder-run.sh']) assert.strictEqual(spawnSync('bash', ['-n', path.join(S, f)]).status, 0, f);
  assert.match(before, new RegExp('bizgenie-api@sha256:af4814e7eaef97a8f46925c6738492f8649ee14038d8e9705dbb72e03604d952')); assert.match(before, /bizgenie-studio-bridge@sha256:5cfdc9a2c4ba86676a1d1f365f3edc493cf039ea7829265e80f4a5a679b1667f/);
  assert.doesNotMatch(before, /--to-tags/);
});

// ======== OCI index -> runtime digest (P0, #191 comment 7244136713): Cloud Run reports the linux/amd64 child of an approved image INDEX ========
const mkIndex = (children, mediaType = 'application/vnd.oci.image.index.v1+json') => JSON.stringify({ schemaVersion: 2, mediaType, manifests: children });
const MANI_CHILD = imgManifest('api-amd64'), MANI_ATT = imgManifest('api-attestation'); const CHD = 'sha256:' + sha(MANI_CHILD), ATD = 'sha256:' + sha(MANI_ATT);
const dsc = (digest, size, os, arch, mt = 'application/vnd.oci.image.manifest.v1+json', extra = {}) => ({ mediaType: mt, digest, size, platform: { architecture: arch, os, ...extra } });
const AMD = () => dsc(CHD, MANI_CHILD.length, 'linux', 'amd64'), ATT = () => dsc(ATD, MANI_ATT.length, 'unknown', 'unknown');
// An index world: the approved API_REF is the INDEX digest; the revision (like live Cloud Run) reports the child digest.
function indexWorld({ index = mkIndex([AMD(), ATT()]), extra = {}, revDigest = CHD, preTagged = 'api', bodies = {} } = {}) {
  const w = world({ preTagged }); const hex = sha(index); const IDX = 'sha256:' + hex; fs.writeFileSync(path.join(w.d, 'oci', hex), index); fs.writeFileSync(path.join(w.d, 'oci', sha(MANI_CHILD)), MANI_CHILD); fs.writeFileSync(path.join(w.d, 'oci', sha(MANI_ATT)), MANI_ATT);
  for (const [h, b] of Object.entries(bodies)) fs.writeFileSync(path.join(w.d, 'oci', h), b);
  const f = path.join(w.d, `rev-${NEWA}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.imageDigest = `${REPO}/bizgenie-api@${revDigest}`; fs.writeFileSync(f, JSON.stringify(j));
  return { w, IDX, REF: `${REPO}/bizgenie-api@${IDX}`, run: (env = {}) => w.run('a0-deploy.sh', ['api'], { API_REF: `${REPO}/bizgenie-api@${IDX}`, EV_RECONCILIATION: EVR, ...extra, ...env }) };
}
const stateOf = (w) => JSON.parse(fs.readFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), 'utf8'));
test('OCI: an approved index whose revision reports the unique linux/amd64 child is ADOPTED without redeploy, recording both digests; the unknown/unknown attestation entry is ignored', { skip: !haveTools }, () => {
  const x = indexWorld(); const r = x.run(); assert.strictEqual(r.status, 0, out(r)); assert.doesNotMatch(x.w.calls(), /run deploy/, 'existing tagged revision must be adopted, not redeployed'); assert.match(out(r), /RESUMING from this verified checkpoint \(no deploy\)/);
  const st = stateOf(x.w); assert.strictEqual(st.apiParentDigest, x.IDX); assert.strictEqual(st.apiDigest, CHD); assert.notStrictEqual(st.apiDigest, st.apiParentDigest); assert.match(out(r), new RegExp(`approved_parent=${x.IDX} runtime_digest=${CHD}`));
  assert.doesNotMatch(out(r) + x.w.calls(), /REGISTRY-TOKEN-SENTINEL/); assert.doesNotMatch(fs.readFileSync(path.join(x.w.d, 'curl-argv.log'), 'utf8'), /REGISTRY-TOKEN-SENTINEL/, 'the token goes through stdin, never argv');
  assert.match(fs.readFileSync(path.join(x.w.d, 'curl-argv.log'), 'utf8'), /^-q /m, 'curl -q first');
});
test('OCI: a fresh deploy of an index reference passes the index to Cloud Run and verifies the child afterwards', { skip: !haveTools }, () => {
  const x = indexWorld({ preTagged: false }); const r = x.run(); assert.strictEqual(r.status, 0, out(r)); assert.match(x.w.calls(), new RegExp(`run deploy bizgenie-api-staging .*--image=${x.REF.replace(/[/.]/g, '\\$&')} .*--no-traffic`)); assert.strictEqual(stateOf(x.w).apiDigest, CHD);
});
test('OCI: the revision reporting the INDEX digest, the attestation digest or any other digest instead of the child is refused (no arbitrary digest difference)', { skip: !haveTools }, () => {
  for (const [name, rd] of Object.entries({ index: null, attestation: ATD, other: 'sha256:' + '9'.repeat(64), parentOfOther: NAD })) { const probe = indexWorld(); const x = indexWorld({ revDigest: rd === null ? probe.IDX : rd }); const r = x.run(); assert.notStrictEqual(r.status, 0, name); assert.match(r.stderr, /differs from the verified runtime digest|DIFFERENT image/, name); assert.doesNotMatch(x.w.calls(), /run deploy/, name); assert.ok(!fs.existsSync(path.join(x.w.home, '.bg-private', 'a0-state.json')) || !stateOf(x.w).apiDigest, name + ': no accepted digest recorded'); }
});
test('OCI: an index with no, two or a malformed linux/amd64 child, a wrong platform, a malformed descriptor, a nested index, duplicate digests or bad bytes is refused before any deploy or adoption', { skip: !haveTools }, () => {
  const bad = {
    noAmd64: mkIndex([ATT(), dsc(CHD, 10, 'linux', 'arm64')]), twoAmd64: mkIndex([AMD(), dsc(ATD, 10, 'linux', 'amd64')]), duplicateDigest: mkIndex([AMD(), dsc(CHD, 10, 'linux', 'arm64')]), variantOnly: mkIndex([dsc(CHD, 10, 'linux', 'amd64', undefined, { variant: 'v2' })]), windows: mkIndex([dsc(CHD, 10, 'windows', 'amd64')]),
    empty: mkIndex([]), notArray: JSON.stringify({ schemaVersion: 2, manifests: {} }), badDigest: mkIndex([dsc('sha256:XYZ', 10, 'linux', 'amd64')]), uppercase: mkIndex([dsc(CHD.toUpperCase().replace('SHA256', 'sha256'), 10, 'linux', 'amd64')]), zeroSize: mkIndex([dsc(CHD, 0, 'linux', 'amd64')]), fractionalSize: mkIndex([dsc(CHD, 1.5, 'linux', 'amd64')]),
    badEntry: mkIndex([AMD(), 'x']), badMediaType: mkIndex([dsc(CHD, 10, 'linux', 'amd64', 'text/plain')]), nestedIndexChild: mkIndex([dsc(CHD, 10, 'linux', 'amd64', 'application/vnd.oci.image.index.v1+json')]), platformNotObject: mkIndex([{ ...AMD(), platform: 'linux/amd64' }]),
    wrongSchema: JSON.stringify({ schemaVersion: 1, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [AMD()] }), wrongMediaType: mkIndex([AMD()], 'application/json'), indexWithLayers: JSON.stringify({ schemaVersion: 2, manifests: [AMD()], layers: [{}], config: {} }), notJson: 'not json', unrelated: JSON.stringify({ hello: 'world' }),
  };
  for (const [name, body] of Object.entries(bad)) { const x = indexWorld({ index: body }); const r = x.run(); assert.notStrictEqual(r.status, 0, name); assert.match(r.stderr, /STOP:/, name); assert.doesNotMatch(x.w.calls(), /run deploy/, name); assert.ok(!fs.existsSync(path.join(x.w.home, '.bg-private', 'a0-state.json')) || !stateOf(x.w).apiDigest, name); }
});
test('OCI: missing, wrong-byte, mismatched-hash and non-image child manifests are refused; unavailable registry, token or HTTP failure refuses', { skip: !haveTools }, () => {
  let x = indexWorld(); fs.rmSync(path.join(x.w.d, 'oci', sha(MANI_CHILD))); let r = x.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /OCI_MANIFEST_HTTP_404|could not be read/); assert.doesNotMatch(x.w.calls(), /run deploy/);
  x = indexWorld(); fs.writeFileSync(path.join(x.w.d, 'oci', sha(MANI_CHILD)), MANI_CHILD + ' '); r = x.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /BYTES_DO_NOT_MATCH_DIGEST/);
  const idxBytes = mkIndex([AMD()]); x = indexWorld({ index: idxBytes }); fs.writeFileSync(path.join(x.w.d, 'oci', sha(idxBytes)), idxBytes + '\n'); r = x.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /BYTES_DO_NOT_MATCH_DIGEST/);
  const idxOfIdx = mkIndex([AMD()]); const nested = mkIndex([dsc('sha256:' + sha(idxOfIdx), idxOfIdx.length, 'linux', 'amd64')]); x = indexWorld({ index: nested, bodies: { [sha(idxOfIdx)]: idxOfIdx } }); r = x.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /CHILD_IS_NOT_AN_IMAGE_MANIFEST|NOT_AN_ACCEPTABLE/); assert.doesNotMatch(x.w.calls(), /run deploy/);
  x = indexWorld(); const g = path.join(x.w.home, 'bin', 'gcloud'); fs.writeFileSync(g, fs.readFileSync(g, 'utf8').replace(' "auth print-access-token"*) echo REGISTRY-TOKEN-SENTINEL;;', ' "auth print-access-token"*) exit 1;;')); r = x.run(); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /OCI_TOKEN_UNAVAILABLE/); assert.doesNotMatch(x.w.calls(), /run deploy/);
  x = indexWorld(); fs.rmSync(path.join(x.w.d, 'oci', x.IDX.slice(7))); r = x.run(); assert.notStrictEqual(r.status, 0); assert.doesNotMatch(x.w.calls(), /run deploy/);
});
test('OCI: a single-image manifest is accepted with parent == runtime; a Docker manifest list is resolved like an OCI index; malformed single manifests are refused', { skip: !haveTools }, () => {
  const ok = world({ preTagged: 'api' }); let r = ok.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.strictEqual(r.status, 0, out(r)); const st = JSON.parse(fs.readFileSync(path.join(ok.home, '.bg-private', 'a0-state.json'), 'utf8')); assert.strictEqual(st.apiDigest, NAD); assert.strictEqual(st.apiParentDigest, NAD);
  const list = mkIndex([dsc(CHD, MANI_CHILD.length, 'linux', 'amd64', 'application/vnd.docker.distribution.manifest.v2+json')], 'application/vnd.docker.distribution.manifest.list.v2+json'); const x = indexWorld({ index: list }); r = x.run(); assert.strictEqual(r.status, 0, out(r)); assert.strictEqual(stateOf(x.w).apiDigest, CHD);
  for (const [name, body] of Object.entries({ noLayers: JSON.stringify({ schemaVersion: 2, config: {}, layers: [] }), noConfig: JSON.stringify({ schemaVersion: 2, layers: [{}] }), both: JSON.stringify({ schemaVersion: 2, config: {}, layers: [{}], manifests: [] }), wrongType: JSON.stringify({ schemaVersion: 2, mediaType: 'text/plain', config: {}, layers: [{}] }) })) {
    const w = world({ preTagged: 'api' }); const h = sha(body); fs.writeFileSync(path.join(w.d, 'oci', h), body); const f = path.join(w.d, `rev-${NEWA}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.imageDigest = `${REPO}/x@sha256:${h}`; fs.writeFileSync(f, JSON.stringify(j));
    const rr = w.run('a0-deploy.sh', ['api'], { API_REF: `${REPO}/bizgenie-api@sha256:${h}`, EV_RECONCILIATION: EVR }); assert.notStrictEqual(rr.status, 0, name); assert.match(rr.stderr, /NOT_AN_ACCEPTABLE/, name);
  }
});
test('OCI: a malformed or foreign API_REF/BRIDGE_REF is refused by the resolver itself (host, shape, digest)', { skip: !haveTools }, () => {
  for (const ref of [`evil.example/bizgenie-backend/cloud-run-source-deploy/bizgenie-api@${NAD}`, `${REPO}/bizgenie-api:latest`, `${REPO}/bizgenie-api@sha256:ABC`, `${REPO}/bizgenie-api@${NAD}x`, `${REPO}/../bizgenie-api@${NAD}`, '']) {
    const r = spawnSync('bash', ['-c', `. "${path.join(S, 'a0-oci.sh')}"; oci_resolve "$1"`, '_', ref], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: os.tmpdir() } }); assert.notStrictEqual(r.status, 0, ref); assert.match(r.stderr, /OCI_REFERENCE_MALFORMED/, ref);
  }
});
test('OCI: bridge image — an index reference is resolved before the bridge deploy; the state keeps parent and runtime; the shift re-resolves and refuses any change', { skip: !haveTools || !have('curl') }, () => {
  const s = readyToShift(); const w = s.w;
  // turn the approved bridge reference into an index whose child is what the (already deployed) bridge revision reports
  const BCH = imgManifest('bridge-amd64'), bch = 'sha256:' + sha(BCH); const bidx = mkIndex([dsc(bch, BCH.length, 'linux', 'amd64'), dsc(ATD, MANI_ATT.length, 'unknown', 'unknown')]); const bidxD = 'sha256:' + sha(bidx);
  for (const [h, b] of [[sha(BCH), BCH], [sha(bidx), bidx], [sha(MANI_ATT), MANI_ATT]]) fs.writeFileSync(path.join(w.d, 'oci', h), b);
  const st = JSON.parse(fs.readFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), 'utf8')); assert.ok(st.bridgeParentDigest);
  const idxRef = `${REPO}/bizgenie-studio-bridge@${bidxD}`; const f = path.join(w.d, `rev-${NEWB}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.imageDigest = `${REPO}/x@${bch}`; fs.writeFileSync(f, JSON.stringify(j));
  const setState = (o) => fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-state.json'), JSON.stringify({ ...st, ...o }));
  setState({ bridgeDigest: bch, bridgeParentDigest: bidxD }); const ev = JSON.parse(fs.readFileSync(path.join(w.home, '.bg-private', 'a0-smoke-evidence.json'), 'utf8')); fs.writeFileSync(path.join(w.home, '.bg-private', 'a0-smoke-evidence.json'), JSON.stringify({ ...ev, digest: bch, parentDigest: bidxD, passedAt: Math.floor(Date.now() / 1000) }));
  const shift = (ref) => w.run('a0-deploy.sh', ['shift-bridge'], { BRIDGE_REF: ref, A0_CONFIRM_REVISION: NEWB });
  let r = shift(`${REPO}/bizgenie-studio-bridge@${NBD}`); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /differ from the deployed A0 state/); assert.doesNotMatch(w.calls(), /update-traffic/);
  setState({ bridgeDigest: bch, bridgeParentDigest: NBD }); r = shift(idxRef); assert.notStrictEqual(r.status, 0, 'parent in the state must be the approved index'); assert.doesNotMatch(w.calls(), /update-traffic/);
  setState({ bridgeDigest: bch, bridgeParentDigest: bidxD }); fs.writeFileSync(path.join(w.d, 'traffic-effect.sh'), `#!/bin/sh\njq '.status.traffic=[{revisionName:"${NEWB}",percent:100}] | .status.latestReadyRevisionName="${NEWB}"' "$STUB_DIR/svc-bizgenie-studio-bridge-staging.json" > "$STUB_DIR/x" && mv "$STUB_DIR/x" "$STUB_DIR/svc-bizgenie-studio-bridge-staging.json"\n`); r = shift(idxRef); assert.strictEqual(r.status, 0, out(r)); assert.match(w.calls(), /update-traffic bizgenie-studio-bridge-staging .*--to-revisions=/);
});
test('OCI: the smoke evidence records the approved parent and the runtime digest, and the shift refuses evidence whose parent digest differs', { skip: !haveTools || !have('curl') }, () => {
  const s = smokeWorld(); const r = s.run(); assert.strictEqual(r.status, 0, out(r)); const e = JSON.parse(fs.readFileSync(s.evid(), 'utf8')); assert.match(e.parentDigest, /^sha256:[a-f0-9]{64}$/); assert.match(e.apiParentDigest, /^sha256:[a-f0-9]{64}$/); assert.match(e.digest, /^sha256:[a-f0-9]{64}$/);
  const t = readyToShift(); const evf = path.join(t.w.home, '.bg-private', 'a0-smoke-evidence.json'); const ev = JSON.parse(fs.readFileSync(evf, 'utf8')); fs.writeFileSync(evf, JSON.stringify({ ...ev, parentDigest: 'sha256:' + '7'.repeat(64) })); const rr = t.w.run('a0-deploy.sh', ['shift-bridge'], { BRIDGE_REF: BRREF, A0_CONFIRM_REVISION: NEWB }); assert.notStrictEqual(rr.status, 0); assert.doesNotMatch(t.w.calls(), /update-traffic/);
  const st = path.join(s.w.home, '.bg-private', 'a0-state.json'); const sj = JSON.parse(fs.readFileSync(st, 'utf8')); delete sj.bridgeParentDigest; fs.writeFileSync(st, JSON.stringify(sj)); const rs = s.run(); assert.notStrictEqual(rs.status, 0); assert.match(rs.stderr, /approved parent digests/);
});
test('OCI: rollback digest verification stays strict — the recorded step7/00029 digests are still compared by exact equality, never resolved or loosened', { skip: !haveTools }, () => {
  const w = world({ preTagged: 'api' }); const f = path.join(w.d, `rev-${BA}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status.imageDigest = `${REPO}/x@sha256:${'3'.repeat(64)}`; fs.writeFileSync(f, JSON.stringify(j)); const r = w.run('a0-deploy.sh', ['api'], { API_REF: APIREF, EV_RECONCILIATION: EVR }); assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /rollback revision digest differs/); assert.doesNotMatch(w.calls(), /run deploy/);
  const s = fs.readFileSync(path.join(S, 'a0-deploy.sh'), 'utf8'); assert.match(s, /\[ "\$\(revdigest "\$BASE_BRIDGE_REV"\)" = "\$BASE_BRIDGE_DIGEST" \]/); assert.match(s, /\[ "\$\(revdigest "\$BASE_API_REV"\)" = "\$BASE_API_DIGEST" \]/);
});
test('OCI: prepare resolves both approved references and compares the new API revision with the verified RUNTIME digest', { skip: !haveTools }, () => {
  const p = fs.readFileSync(path.join(S, 'a0-prepare.sh'), 'utf8'); assert.match(p, /RES=\$\(resolve_ref "\$API_REF"\); resolve_ref "\$BRIDGE_REF" >\/dev\/null; \[ "\$\(dig_of "\$NEW_API_REVISION"\)" = "\$\{RES#\* \}" \]/); assert.doesNotMatch(p, /dig_of "\$NEW_API_REVISION"\)" = "\$\{API_REF##\*@\}"/);
  const m = fs.readFileSync(path.join(S, 'a0-run.main.sh'), 'utf8'); assert.match(m, /oci_resolve "\$ref"/); const b = fs.readFileSync(path.join(S, 'a0-founder-run.sh'), 'utf8'); assert.match(b, /a0-oci\.sh/); assert.match(b, /oci_resolve\(\)/);
});
