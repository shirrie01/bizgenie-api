'use strict';
// BG-A1-CAMPAIGN-403: offline reproduction of the pinned founder campaign request against the REAL bridge (src/studio-bridge/service.js, unchanged since dfd49116) configured exactly as production configures it:
// A1 deploy env (built by the A1 profile builder) -> scripts/staging/studio-bridge.js fromEnv -> real createStudioBridge, with only the token verifier, the IAM provider and the upstream fetch replaced.
// Requests are sent over real HTTP by real curl using Python-generated curl configuration files, and by the safe wrapper. Synthetic identities and a synthetic Unicode (em dash) campaign name only.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http'); const { createHash } = require('node:crypto'); const { spawnSync, execFile } = require('node:child_process');
const h8 = (v) => createHash('sha256').update(v).digest('hex').slice(0, 8);
const FOUNDER = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222', TENANT = 'tenant_owner_synth', FAIRWAY_PROJECT = 'project_fairway_synth', FAIRWAY_BRAND = 'brand_fairway_synth';
Object.assign(process.env, { EXPECT_TENANT_H: h8(TENANT), EXPECT_PROJECT_H: h8(FAIRWAY_PROJECT), EXPECT_BRAND_H: h8(FAIRWAY_BRAND), EXPECT_FOUNDER_H: h8(FOUNDER) });
const { buildProfile } = require('../scripts/release08/profile-prepare'); const { bodyHash: apiBodyHash } = require('../src/studio-bridge/founderCampaign'); const wrapper = require('../scripts/release08/a1-campaign-create');
const have = (c) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0; const tools = have('curl') && have('python3');
const ref = (n) => `https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-${n}`;
const FONZO = { tenant_id: TENANT, project_id: 'project_fonzo_synth', brand_id: 'brand_fonzo_synth' };
const NAME = 'Fonzo — UK Launch Campaign', GOAL = 'Launch the sugar-free range — win stockists', TZ = 'Europe/London', KEY = 'bg-r2-founder-campaign-v1';
const BODY = { ...FONZO, name: NAME, goal: GOAL, display_timezone: TZ, idempotency_key: KEY };
const servingEnv = { BIZGENIE_ENVIRONMENT: 'staging', SUPABASE_URL: 'https://zrczojyxebwjgpymbmgu.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic', BG_BRIDGE_STUDIO_ORIGIN: 'https://bizgenie-studio-staging.pages.dev', BG_BRIDGE_TARGET_URL: 'https://a0-dfd49116---bizgenie-api-staging-synthetic-ew.a.run.app', BG_BRIDGE_AUDIENCE: 'https://bizgenie-api-staging-synthetic-ew.a.run.app', BG_BRIDGE_REVISION: 'bizgenie-api-staging-00035-juq', BG_BRIDGE_SOURCE_SHA: 'd'.repeat(40), BG_BRIDGE_BIND: '0.0.0.0', BG_BRIDGE_FOUNDER_AUTH_USER_ID: FOUNDER, BG_BRIDGE_ALLOW_WRITES: 'false' };
const refs = { approval: ref(1), scope: ref(2), rollback: ref(3), tag: ref(4), pool: ref(5), auth: ref(6), campaignBinding: ref(7), campaignRepository: ref(8), provenance: ref(9) };
const IMG = 'europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy/bizgenie-studio-bridge@sha256:' + 'b'.repeat(64);
const profile = buildProfile({ profile: 'A1', serving: { environment: servingEnv }, sourceSha: 'a'.repeat(40), image: IMG, refs, fonzo: FONZO, campaignBody: BODY });
const PIN = profile.manifest.environment.BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256;

// Production mapping: capture the exact { target } fromEnv hands to createStudioBridge, then build the real bridge from it with test doubles.
function productionBridge(env, calls) {
  const svc = require('../src/studio-bridge/service'); const real = svc.createStudioBridge; let captured; svc.createStudioBridge = (a) => { captured = a; return {}; };
  const scriptPath = require.resolve('../scripts/staging/studio-bridge.js'); delete require.cache[scriptPath]; let target;
  try { require(scriptPath).fromEnv(env); target = captured.target; } finally { svc.createStudioBridge = real; delete require.cache[scriptPath]; }
  const scope = { tenant_id: FONZO.tenant_id, project_id: FONZO.project_id, brand_id: FONZO.brand_id };
  const verify = async (t) => { if (t === 'founder') return { kind: 'customer', auth_user_id: FOUNDER, trusted_scope: scope }; if (t === 'other') return { kind: 'customer', auth_user_id: OTHER, trusted_scope: scope }; if (t === 'foreign-scope') return { kind: 'customer', auth_user_id: FOUNDER, trusted_scope: { ...scope, project_id: FAIRWAY_PROJECT } }; throw Error('invalid'); };
  return real({ target, tokenVerifier: { verifyIdentityAccessToken: verify, verifyAccessToken: verify }, iamTokenProvider: async () => 'iam-token', fetchImpl: async (u, i) => { calls.push({ method: i.method, path: new URL(u).pathname + new URL(u).search, body: i.body ? Buffer.from(i.body).toString('utf8') : null, headers: i.headers }); if (i.method === 'GET') return Response.json({ campaigns: [] }, { status: 200 }); return Response.json({ result: { campaign_version: 1 }, campaign: { campaign_id: '33333333-3333-4333-8333-333333333333', ...JSON.parse(Buffer.from(i.body).toString('utf8')) } }, { status: 201 }); } });
}
async function withServer(fn) { const calls = []; const app = productionBridge(profile.deployEnv, calls); const server = await new Promise((r) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r(s)); }); try { return await fn(`http://127.0.0.1:${server.address().port}`, calls); } finally { await new Promise((r) => server.close(r)); } }

// Generators for the curl configuration file, as a Python wrapper would produce it.
const PY = `import json,sys\nbody=json.loads(sys.stdin.read()); mode=sys.argv[1]; url=sys.argv[2]; opt=sys.argv[3]\nraw=json.dumps(body,separators=(',',':'),ensure_ascii=(mode in ('ascii-escaped','ascii-naive')))\nif mode.endswith('naive'): esc=raw.replace('"','\\\\"')\nelse: esc=raw.replace('\\\\','\\\\\\\\').replace('"','\\\\"')\nprint('url = "%s"\\nrequest = "POST"\\nheader = "Content-Type: application/json"\\nheader = "Origin: https://bizgenie-studio-staging.pages.dev"\\nheader = "Authorization: Bearer founder"\\n%s = "%s"'%(url,opt,esc))`;
async function curlCreate(base, body, mode, { opt = 'data-binary', urlPath = '/customer/campaigns', extraHeaders = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-a1c-')); const cfg = path.join(dir, 'c.cfg');
  const gen = spawnSync('python3', ['-c', PY, mode, base + urlPath, opt], { input: JSON.stringify(body), encoding: 'utf8' }); assert.strictEqual(gen.status, 0, gen.stderr);
  fs.writeFileSync(cfg, gen.stdout + extraHeaders.map((h) => `\nheader = "${h}"`).join(''), { mode: 0o600 });
  // asynchronous on purpose: the bridge under test runs in THIS process, so a blocking spawn would deadlock it
  return new Promise((resolve) => execFile('curl', ['-q', '-sS', '-K', cfg, '-w', '\n%{http_code}'], { encoding: 'utf8' }, (err, stdout) => { fs.rmSync(dir, { recursive: true, force: true }); const cut = stdout.lastIndexOf('\n'); let json = null; try { json = JSON.parse(stdout.slice(0, cut)); } catch {} resolve({ status: Number(stdout.slice(cut + 1)), json, code: json && json.error && json.error.code }); }));
}

test('the A1 deploy env pins exactly the approved body; the bridge hash function equals the pin for the em-dash body whatever the key order or JSON escaping', () => {
  assert.strictEqual(apiBodyHash(BODY), PIN); assert.strictEqual(wrapper.bodyHash(BODY), PIN, 'the wrapper hashes exactly like the bridge');
  assert.strictEqual(apiBodyHash(Object.fromEntries(Object.entries(BODY).reverse())), PIN); assert.strictEqual(apiBodyHash(JSON.parse(JSON.stringify(BODY).replace(/—/g, '\\u2014'))), PIN);
  assert.notStrictEqual(apiBodyHash({ ...BODY, name: NAME.replace('—', 'u2014') }), PIN, 'a mangled escape changes the hash'); assert.notStrictEqual(apiBodyHash({ ...BODY, name: 'Fonzo – UK Launch Campaign' }), PIN, 'en dash is a different name');
  assert.notStrictEqual(apiBodyHash({ ...BODY, name: 'Café'.normalize('NFC') }), apiBodyHash({ ...BODY, name: 'Café'.normalize('NFD') }), 'NFC and NFD differ');
  assert.strictEqual(NAME.normalize('NFD'), NAME); assert.strictEqual(NAME.normalize('NFC'), NAME); // the approved name has no composable characters: Unicode normalisation cannot be the cause of a refusal
  for (const [i, v] of ['campaign root', 'onboarding', 'recommendations'].entries()) assert.strictEqual(profile.deployEnv[['BG_BRIDGE_ALLOW_FOUNDER_CAMPAIGN_ROOT', 'BG_BRIDGE_ALLOW_FOUNDER_ONBOARDING', 'BG_BRIDGE_ALLOW_FOUNDER_RECOMMENDATIONS'][i]], 'true', v);
});
test('SUCCESS under the real A1 production configuration: the exact pinned body, sent by real curl with a CORRECT Python-generated configuration (escaped or raw Unicode, data or data-binary), is admitted and forwarded byte-faithfully', { skip: !tools }, async () => {
  await withServer(async (base, calls) => {
    for (const mode of ['ascii-escaped', 'raw-utf8']) for (const opt of ['data', 'data-binary']) {
      calls.length = 0; const r = await curlCreate(base, BODY, mode, { opt }); assert.strictEqual(r.status, 201, `${mode}/${opt} ${JSON.stringify(r.json)}`); assert.strictEqual(calls.length, 1); assert.strictEqual(calls[0].method, 'POST'); assert.strictEqual(calls[0].path, '/customer/campaigns');
      const forwarded = JSON.parse(calls[0].body); assert.deepStrictEqual(forwarded, BODY); assert.strictEqual(apiBodyHash(forwarded), PIN); assert.strictEqual(forwarded.idempotency_key, KEY); assert.strictEqual(forwarded.name, NAME);
      assert.ok(calls[0].headers['X-Serverless-Authorization'] && calls[0].headers.Authorization === 'Bearer founder' && calls[0].headers['content-type'] === 'application/json');
    }
  });
});
test('REPRODUCED 403: a Python generator that escapes quotes but not backslashes makes curl deliver a DIFFERENT body (\\u2014 becomes u2014); the bridge refuses it with 403 STAGING_WRITES_DISABLED and nothing reaches the API', { skip: !tools }, async () => {
  await withServer(async (base, calls) => {
    const r = await curlCreate(base, BODY, 'ascii-naive'); assert.strictEqual(r.status, 403); assert.strictEqual(r.code, 'STAGING_WRITES_DISABLED'); assert.strictEqual(calls.length, 0, 'the bridge refused before any upstream call');
    // names whose escapes survive curl unchanged still pass: the defect is specific to escape sequences, which is why an ASCII-only name would have worked
    calls.length = 0; const ascii = { ...BODY, name: 'Fonzo - UK Launch Campaign' }; assert.notStrictEqual(apiBodyHash(ascii), PIN); assert.strictEqual((await curlCreate(base, ascii, 'ascii-naive')).status, 403);
    // a goal with a newline or quote under the naive generator is invalid JSON on the wire
    const multi = await curlCreate(base, { ...BODY, goal: 'line1\nline2 "q"' }, 'ascii-naive'); assert.ok([400, 403].includes(multi.status)); assert.strictEqual(calls.length, 0);
  });
});
test('EVERY 403 path of the pinned request, with the response code each one returns: the gate, the identity check and the hash check are indistinguishable from outside (all STAGING_WRITES_DISABLED); origin has its own code; the API is never reached', { skip: !tools }, async () => {
  await withServer(async (base, calls) => {
    const sendRaw = async (opts) => { const r = await fetch(base + (opts.path || '/customer/campaigns'), { method: opts.method || 'POST', headers: { 'content-type': 'application/json', origin: opts.origin === undefined ? 'https://bizgenie-studio-staging.pages.dev' : opts.origin, ...(opts.token === null ? {} : { authorization: 'Bearer ' + (opts.token || 'founder') }), ...(opts.headers || {}) }, body: opts.body === undefined ? JSON.stringify(BODY) : opts.body }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, code: j && j.error && j.error.code }; };
    const cases = {
      'founder + exact body (control)': [await sendRaw({}), 201, undefined],
      'query string on the URL (gate: originalUrl must equal /customer/campaigns)': [await sendRaw({ path: '/customer/campaigns?x=1' }), 403, 'STAGING_WRITES_DISABLED'],
      'trailing slash (route not found)': [await sendRaw({ path: '/customer/campaigns/' }), 404, 'RESOURCE_NOT_AVAILABLE'],
      'a different authenticated identity (handler: founder pin)': [await sendRaw({ token: 'other' }), 403, 'STAGING_WRITES_DISABLED'],
      'body not equal to the pin (handler: body hash)': [await sendRaw({ body: JSON.stringify({ ...BODY, name: 'Fonzo UK Launch' }) }), 403, 'STAGING_WRITES_DISABLED'],
      'mangled escape (name with u2014)': [await sendRaw({ body: JSON.stringify({ ...BODY, name: NAME.replace('—', 'u2014') }) }), 403, 'STAGING_WRITES_DISABLED'],
      'foreign Origin': [await sendRaw({ origin: 'https://evil.example' }), 403, 'ORIGIN_FORBIDDEN'],
      'token scope for another project (handler: scope check)': [await sendRaw({ token: 'foreign-scope' }), 404, 'RESOURCE_NOT_AVAILABLE'],
      'no token': [await sendRaw({ token: null }), 401, 'AUTHENTICATION_REQUIRED'],
      'invalid body shape (extra key)': [await sendRaw({ body: JSON.stringify({ ...BODY, extra: 1 }) }), 400, 'VALIDATION_ERROR'],
      'different idempotency key': [await sendRaw({ body: JSON.stringify({ ...BODY, idempotency_key: 'rec:x:campaign' }) }), 400, 'VALIDATION_ERROR'],
      'not JSON content type': [await sendRaw({ headers: { 'content-type': 'application/x-www-form-urlencoded' } }), 415, 'JSON_REQUIRED'],
    };
    for (const [name, [got, status, code]] of Object.entries(cases)) { assert.strictEqual(got.status, status, name); if (code) assert.strictEqual(got.code, code, name); }
    assert.strictEqual(calls.filter((c) => c.method === 'POST').length, 1, 'only the control request reached the API');
    assert.ok(Object.values(cases).filter(([, s, c]) => s === 403 && c === 'STAGING_WRITES_DISABLED').length >= 4, 'several distinct causes share one 403 code');
  });
});
test('the production mapping keeps every non-campaign write closed under the A1 profile', { skip: !tools }, async () => {
  await withServer(async (base, calls) => {
    for (const p of ['/customer/workspace/brands', '/customer/generation-quotes', '/customer/assets/uploads', '/customer/social/dispatches']) { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://bizgenie-studio-staging.pages.dev', authorization: 'Bearer founder' }, body: '{}' }); assert.strictEqual(r.status, 403, p); }
    assert.strictEqual(calls.length, 0);
  });
});

// ---- the safe wrapper (private body file, two marker names, live-verified elsewhere) ----
const jwt = (o) => `${Buffer.from(JSON.stringify({ alg: 'ES256' })).toString('base64url')}.${Buffer.from(JSON.stringify(o)).toString('base64url')}.${'S'.repeat(43)}`;
const MAIN = wrapper.CANONICAL_BASES[0], TAGGED = wrapper.CANONICAL_BASES[1];
function wrapperWorld({ state, body = BODY, bodyMode = 0o600, noBody = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-a1w-')); const priv = path.join(home, '.bg-private'); fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(priv, 'a1-state.json'), JSON.stringify(state || { bodySha256: PIN, fonzoTenantH: h8(FONZO.tenant_id), fonzoProjectH: h8(FONZO.project_id), fonzoBrandH: h8(FONZO.brand_id) }));
  if (!noBody) fs.writeFileSync(path.join(priv, wrapper.BODY_FILE), typeof body === 'string' ? body : JSON.stringify(body), { mode: bodyMode }), fs.chmodSync(path.join(priv, wrapper.BODY_FILE), bodyMode);
  const logs = []; const env = (over = {}) => ({ T: jwt({ sub: 's' }), A1_BASE_URL: MAIN, A1_APPROVAL_URL: ref(7300000001), ...over });
  const marker = (k) => path.join(priv, wrapper.MARKERS[k]);
  return { home, priv, logs, env, marker, log: (l) => logs.push(l), go: (mode, over = {}, extra = {}) => wrapper.run({ env: env(over), mode, log: (l) => logs.push(l), home, allowedBases: [MAIN, TAGGED], approvedBodySha256: PIN, ...extra }), out: () => logs.join('\n') };
}
const jsonRes = (status, obj) => ({ status, headers: {}, text: JSON.stringify(obj) });
// scripted transport: GET list answers come from `lists` in order; POST answer from `post`
const scripted = ({ lists = [[], []], post = jsonRes(201, { campaign: {} }) } = {}) => { const log = []; let g = 0; const fn = async (req) => { log.push(req.method); if (req.method === 'GET') { const l = lists[Math.min(g++, lists.length - 1)]; return typeof l === 'function' ? l() : jsonRes(200, { campaigns: l }); } return typeof post === 'function' ? post(req) : post; }; fn.log = log; return fn; };
const MATCHING = { ...BODY, campaign_id: '33333333-3333-4333-8333-333333333333' };
const markerBytes = (k) => JSON.stringify({ legacy: k, note: 'synthetic failed attempt' });

test('wrapper CHECK: loads the private body (nothing re-entered), verifies the approved hash and the re-parsed bytes, reads the baseline, reports both markers by SHA-256 and sends nothing; both markers are preserved untouched', async () => {
  const w = wrapperWorld(); fs.writeFileSync(w.marker('legacy'), markerBytes('l')); fs.writeFileSync(w.marker('current'), markerBytes('c')); const before = [w.marker('legacy'), w.marker('current')].map((f) => fs.readFileSync(f, 'utf8'));
  const t = scripted({ lists: [[]] }); const r = await w.go('check', {}, { transport: t }); assert.strictEqual(r.ok, true); assert.deepStrictEqual(t.log, ['GET']);
  const out = w.out(); assert.match(out, /MATCH: yes/); assert.match(out, /re-parse to the approved hash: yes/); assert.match(out, /a1-fonzo-campaign-attempt\.json: PRESENT \(sha256 first 8: [0-9a-f]{8}/); assert.match(out, /a1-campaign-create-attempt\.json: PRESENT/); assert.match(out, /CHECK ONLY.*Unresolved markers: a1-fonzo-campaign-attempt\.json, a1-campaign-create-attempt\.json/);
  assert.deepStrictEqual([w.marker('legacy'), w.marker('current')].map((f) => fs.readFileSync(f, 'utf8')), before, 'markers preserved byte for byte');
  for (const secret of [BODY.name, BODY.goal, FONZO.project_id, FONZO.tenant_id, w.env().T]) assert.ok(!out.includes(secret), 'nothing sensitive is printed');
});
test('wrapper CREATE refuses while EITHER marker exists (legacy, current or both), sends nothing, and leaves them untouched; with neither it sends exactly once', async () => {
  for (const present of [['legacy'], ['current'], ['legacy', 'current']]) {
    const w = wrapperWorld(); for (const k of present) fs.writeFileSync(w.marker(k), markerBytes(k)); const t = scripted({ lists: [[]] }); const r = await w.go('create', {}, { transport: t });
    assert.strictEqual(r.ok, false, present.join()); assert.strictEqual(r.sent, false); assert.ok(!t.log.includes('POST'), 'no POST'); assert.match(w.out(), /unresolved attempt marker\(s\) present/); for (const k of present) assert.strictEqual(fs.readFileSync(w.marker(k), 'utf8'), markerBytes(k));
    if (!present.includes('current')) assert.ok(!fs.existsSync(w.marker('current')), 'no new marker was created');
  }
  const w = wrapperWorld(); const t = scripted({ lists: [[], [MATCHING]], post: jsonRes(201, { campaign: MATCHING }) }); const r = await w.go('create', {}, { transport: t }); assert.strictEqual(r.ok, true); assert.deepStrictEqual(t.log, ['GET', 'POST', 'GET']);
});
test('wrapper refuses BEFORE any request and creates no marker for a bad private body file, wrong pin, wrong ids, bad token or unpinned origin', async () => {
  const cases = { missing: { noBody: true }, groupReadable: { bodyMode: 0o644 }, worldReadable: { bodyMode: 0o666 }, notJson: { body: 'not json' }, array: { body: '[]' }, extraKey: { body: { ...BODY, extra: 1 } }, missingKey: { body: Object.fromEntries(Object.entries(BODY).filter(([k]) => k !== 'goal')) }, wrongKey: { body: { ...BODY, idempotency_key: 'rec:x:campaign' } }, nameChanged: { body: { ...BODY, name: 'Fonzo – UK Launch Campaign' } }, mangled: { body: { ...BODY, name: NAME.replace('—', 'u2014') } }, trailingSpace: { body: { ...BODY, goal: GOAL + ' ' } }, wrongProject: { body: { ...BODY, project_id: FAIRWAY_PROJECT } }, emptyField: { body: { ...BODY, goal: ' ' } }, nonString: { body: { ...BODY, goal: 5 } },
    statePinDiffers: { state: { bodySha256: 'f'.repeat(64), fonzoTenantH: h8(FONZO.tenant_id), fonzoProjectH: h8(FONZO.project_id), fonzoBrandH: h8(FONZO.brand_id) } }, stateMissingH: { state: { bodySha256: PIN } } };
  for (const [name, opts] of Object.entries(cases)) for (const mode of ['check', 'create']) { const w = wrapperWorld(opts); const t = scripted(); const r = await w.go(mode, {}, { transport: t }); assert.strictEqual(r.ok, false, `${name}/${mode}`); assert.deepStrictEqual(t.log, [], `${name}/${mode}: no request of any kind`); assert.ok(!fs.existsSync(w.marker('current')), `${name}/${mode}: no marker`); }
  for (const [name, over] of Object.entries({ tokenQuote: { T: 'a"b.c.d' }, tokenBearer: { T: 'Bearer ' + jwt({}) }, tokenShort: { T: 'a.b' }, badBase: { A1_BASE_URL: 'https://evil.example' }, noApproval: { A1_APPROVAL_URL: '' }, foreignApproval: { A1_APPROVAL_URL: 'https://example.com/x' } })) { const w = wrapperWorld(); const t = scripted({ lists: [[]] }); const r = await w.go('create', over, { transport: t }); assert.strictEqual(r.ok, false, name); assert.ok(!t.log.includes('POST'), name); assert.ok(!fs.existsSync(w.marker('current')), name); }
  const pinParam = wrapperWorld(); assert.strictEqual((await pinParam.go('check', {}, { transport: scripted(), approvedBodySha256: 'a'.repeat(64) })).ok, false, 'the approved pin constant must match the state and body');
  assert.strictEqual(wrapper.APPROVED_BODY_SHA256, 'e6efb9c8ede23190651e72cd15d4053576126f0ae9d00e818239ac34bb9d14a6');
});
test('success requires EXACTLY ONE matching campaign AND EXACTLY ONE campaign in total in the readback; every other readback is reported as not verified', async () => {
  const other = { ...MATCHING, campaign_id: '44444444-4444-4444-8444-444444444444', name: 'Another' };
  for (const [name, readback, verified, state] of [['one matching, one total', [MATCHING], true, 'created_verified'], ['one matching plus one other', [MATCHING, other], false, 'created_unverified'], ['two matching', [MATCHING, { ...MATCHING, campaign_id: '5' }], false, 'created_unverified'], ['zero returned', [], false, 'created_unverified'], ['one total but not matching', [other], false, 'created_unverified']]) {
    const w = wrapperWorld(); const r = await w.go('create', {}, { transport: scripted({ lists: [[], readback], post: jsonRes(201, { campaign: MATCHING }) }) }); assert.strictEqual(r.ok, verified, name); const m = JSON.parse(fs.readFileSync(w.marker('current'), 'utf8')); assert.strictEqual(m.state, state, name); assert.match(w.out(), new RegExp(`VERIFIED \\(exactly one matching AND exactly one in total\\): ${verified ? 'yes' : 'NO'}`), name);
  }
  const w = wrapperWorld(); const r = await w.go('create', {}, { transport: scripted({ lists: [[], () => jsonRes(503, {})], post: jsonRes(201, {}) }) }); assert.strictEqual(r.ok, false); assert.match(w.out(), /total campaigns = unavailable/);
});
test('sanitised error evidence is preserved for EVERY response status and shape: allow-listed code or class, size and fingerprint; never the text', async () => {
  const responses = [[400, { error: { code: 'VALIDATION_ERROR', message: 'LEAK-1 secret' } }], [401, { error: { code: 'AUTHENTICATION_REQUIRED', message: 'LEAK-2' } }], [403, { error: { code: 'STAGING_WRITES_DISABLED', message: 'LEAK-3' } }], [403, { error: { code: 'ORIGIN_FORBIDDEN', message: 'LEAK-4' } }], [404, { error: { code: 'RESOURCE_NOT_AVAILABLE', message: 'LEAK-5' } }], [415, { error: { code: 'JSON_REQUIRED' } }], [429, { error: { code: 'BRIDGE_RATE_LIMITED' } }], [500, { error: { code: 'SOMETHING_UNLISTED', message: 'LEAK-6' } }], [502, { error: { code: 'PRIVATE_API_UNAVAILABLE' } }], [503, {}], [504, { error: { code: 'STUDIO_BRIDGE_TIMEOUT' } }]];
  for (const [status, obj] of responses) { const w = wrapperWorld(); const r = await w.go('create', {}, { transport: scripted({ lists: [[], []], post: jsonRes(status, obj) }) }); assert.strictEqual(r.ok, false, String(status)); const m = JSON.parse(fs.readFileSync(w.marker('current'), 'utf8')); const post = m.steps.find((x) => x.step === 'post'); assert.strictEqual(post.http_status, status); const want = obj.error && obj.error.code ? (['SOMETHING_UNLISTED'].includes(obj.error.code) ? '(other)' : obj.error.code) : null; assert.strictEqual(post.error_code, want, String(status)); assert.ok(Number.isInteger(post.bytes) && /^[0-9a-f]{8}$/.test(post.body_h8)); assert.deepStrictEqual(m.steps.map((x) => x.step), ['baseline_list', 'post', 'readback_list']); assert.ok(!(w.out() + JSON.stringify(m)).includes('LEAK-'), 'no response text is kept'); assert.strictEqual(m.state, 'refused_or_failed'); assert.strictEqual(m.error_code, want); }
  for (const text of ['<html>Forbidden LEAK-7</html>', '', 'plain text LEAK-8']) { const w = wrapperWorld(); await w.go('create', {}, { transport: scripted({ lists: [[], []], post: { status: 403, headers: {}, text } }) }); const m = JSON.parse(fs.readFileSync(w.marker('current'), 'utf8')); assert.strictEqual(m.steps.find((x) => x.step === 'post').error_code, text ? '(non-JSON)' : null); assert.ok(!JSON.stringify(m).includes('LEAK-')); }
  const w = wrapperWorld(); const r = await w.go('create', {}, { transport: scripted({ lists: [[], []], post: () => { throw new Error('TIMEOUT'); } }) }); assert.strictEqual(r.outcome, 'unknown'); const m = JSON.parse(fs.readFileSync(w.marker('current'), 'utf8')); assert.strictEqual(m.state, 'unknown_transport_error'); assert.strictEqual(m.steps.find((x) => x.step === 'post').error_code, 'TIMEOUT');
});
test('marker is written BEFORE the single POST and a second run is refused by it (never a second request)', async () => {
  const w = wrapperWorld(); let stateAtSend = null; const t = scripted({ lists: [[], [MATCHING]], post: () => { stateAtSend = JSON.parse(fs.readFileSync(w.marker('current'), 'utf8')).state; return jsonRes(201, { campaign: MATCHING }); } });
  const r = await w.go('create', {}, { transport: t }); assert.strictEqual(r.ok, true); assert.strictEqual(stateAtSend, 'in_flight'); assert.strictEqual(fs.statSync(w.marker('current')).mode & 0o777, 0o600);
  const m = JSON.parse(fs.readFileSync(w.marker('current'), 'utf8')); assert.strictEqual(m.state, 'created_verified'); assert.strictEqual(m.approval, ref(7300000001)); assert.strictEqual(m.body_h8, PIN.slice(0, 8));
  const t2 = scripted({ lists: [[MATCHING]] }); const again = await w.go('create', {}, { transport: t2 }); assert.strictEqual(again.sent, false); assert.ok(!t2.log.includes('POST'));
});
test('approval-bound archival of the original failed-attempt marker preserves its content byte for byte with SHA-256 evidence, removes the original only after a verified copy, and is refused without approval, confirmation or a marker', async () => {
  const w = wrapperWorld(); const content = '{"original":"first attempt","http":403,"note":"raw bytes \\u2014 kept"}'; fs.writeFileSync(w.marker('legacy'), content, { mode: 0o600 }); const sha = createHash('sha256').update(content).digest('hex');
  const arch = (over = {}) => w.go('archive', { A1_ARCHIVE_APPROVAL_URL: ref(7300000009), A1_ARCHIVE_CONFIRM_SHA8: sha.slice(0, 8), ...over });
  for (const [name, over] of Object.entries({ noApproval: { A1_ARCHIVE_APPROVAL_URL: '' }, badApproval: { A1_ARCHIVE_APPROVAL_URL: 'https://example.com/x' }, noConfirm: { A1_ARCHIVE_CONFIRM_SHA8: '' }, wrongConfirm: { A1_ARCHIVE_CONFIRM_SHA8: 'deadbeef' }, currentAbsent: { A1_ARCHIVE_MARKER: 'current' } })) { const r = await arch(over); assert.strictEqual(r.ok, false, name); assert.strictEqual(fs.readFileSync(w.marker('legacy'), 'utf8'), content, name + ': original untouched'); assert.ok(!fs.existsSync(path.join(w.priv, 'archive')) || fs.readdirSync(path.join(w.priv, 'archive')).length === 0, name + ': nothing archived'); }
  const r = await arch(); assert.strictEqual(r.ok, true); assert.strictEqual(r.sha256, sha); assert.ok(!fs.existsSync(w.marker('legacy')), 'original removed after the verified copy');
  const files = fs.readdirSync(path.join(w.priv, 'archive')); const copy = files.find((f) => !f.endsWith('.evidence.json')), evFile = files.find((f) => f.endsWith('.evidence.json')); assert.ok(copy && evFile); assert.match(copy, /^a1-fonzo-campaign-attempt\.[0-9a-f]{8}\.\d{8}T\d{6}Z\.json$/);
  assert.strictEqual(fs.readFileSync(path.join(w.priv, 'archive', copy), 'utf8'), content, 'content preserved byte for byte'); const ev = JSON.parse(fs.readFileSync(path.join(w.priv, 'archive', evFile), 'utf8')); assert.strictEqual(ev.sha256, sha); assert.strictEqual(ev.bytes, Buffer.byteLength(content)); assert.strictEqual(ev.approval, ref(7300000009)); assert.strictEqual(fs.statSync(path.join(w.priv, 'archive', copy)).mode & 0o777, 0o600);
  assert.match(w.out(), new RegExp(`ARCHIVED a1-fonzo-campaign-attempt\\.json.*sha256 ${sha}`)); assert.ok(!w.out().includes('first attempt'), 'content is not printed');
  assert.strictEqual((await arch()).ok, false, 'a second archive finds nothing to archive');
  // archival is the ONLY way past the legacy marker: afterwards create is allowed (current marker absent), and the legacy marker never comes back
  const t = scripted({ lists: [[], [MATCHING]], post: jsonRes(201, { campaign: MATCHING }) }); assert.strictEqual((await w.go('create', {}, { transport: t })).ok, true);
});
test('real production-mapped bridge + wrapper end to end: the private body file reaches the API unchanged and the readback verifies exactly one campaign', { skip: !tools }, async () => {
  const calls = []; const real = productionBridge(profile.deployEnv, calls);
  const app = (req, res) => { if (/^Bearer eyJ/.test(req.headers.authorization || '')) req.headers.authorization = 'Bearer founder'; return real(req, res); };
  const server = await new Promise((r) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r(s)); }); const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const w = wrapperWorld(); let created = null;
    const transport = async (req) => { const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body }); const text = await r.text(); if (req.method === 'POST' && r.status === 201) created = JSON.parse(text).campaign; if (req.method === 'GET' && created) return { status: 200, headers: {}, text: JSON.stringify({ campaigns: [created] }) }; return { status: r.status, headers: {}, text }; };
    const r = await w.go('create', { A1_BASE_URL: base }, { transport, allowedBases: [base] }); assert.strictEqual(r.ok, true, w.out()); const posts = calls.filter((c) => c.method === 'POST'); assert.strictEqual(posts.length, 1); assert.deepStrictEqual(JSON.parse(posts[0].body), BODY); assert.strictEqual(apiBodyHash(JSON.parse(posts[0].body)), PIN);
    assert.strictEqual(JSON.parse(fs.readFileSync(w.marker('current'), 'utf8')).state, 'created_verified');
  } finally { await new Promise((r) => server.close(r)); }
});
// Item 9: the ORIGINAL Python curl-configuration generator was only ever in memory and was not retained, so it is NOT in this repository and nothing here pretends to be it.
// This harness runs a generator exactly as supplied (A1_ORIGINAL_GENERATOR=<file.py>; it receives the approved body JSON on stdin and the target URL as argv[1] and prints the curl configuration)
// through real curl against the production-mapped bridge. It is skipped, visibly, until that text exists.
test('ORIGINAL generator harness: a generator supplied as-is is run through real curl against the production-mapped A1 bridge (skipped until the original text is supplied)', { skip: !tools || !process.env.A1_ORIGINAL_GENERATOR }, async () => {
  const src = fs.readFileSync(process.env.A1_ORIGINAL_GENERATOR, 'utf8');
  await withServer(async (base, calls) => {
    const gen = spawnSync('python3', ['-I', '-c', src, base + '/customer/campaigns'], { input: JSON.stringify(BODY), encoding: 'utf8' }); assert.strictEqual(gen.status, 0, gen.stderr);
    const cfg = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bg-a1o-')), 'c.cfg'); fs.writeFileSync(cfg, gen.stdout, { mode: 0o600 });
    const res = await new Promise((resolve) => execFile('curl', ['-q', '-sS', '-K', cfg, '-w', '\n%{http_code}'], { encoding: 'utf8' }, (e, out) => resolve(out)));
    const status = Number(res.slice(res.lastIndexOf('\n') + 1)); const posts = calls.filter((c) => c.method === 'POST');
    console.log(`original generator outcome: HTTP ${status}, bodyHashMatchesPin=${posts.length ? apiBodyHash(JSON.parse(posts[0].body)) === PIN : 'no upstream call'}`); assert.ok([201, 403].includes(status));
  });
});
test('the generated A1 runner exposes campaign-check / campaign-create, embeds the wrapper byte for byte, and keeps the isolation launcher', () => {
  const runner = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'release08', 'profile-founder-run.sh'), 'utf8'); const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'release08', 'a1-campaign-create.js'), 'utf8');
  assert.ok(runner.includes(src), 'wrapper embedded unchanged'); assert.match(runner, /campaign-check\|campaign-create\|campaign-archive-marker\)/); assert.match(runner, /\"\$\{DEPLOY\[@\]\}\" verify-live/); const block = runner.slice(runner.indexOf(' campaign-check|campaign-create|campaign-archive-marker)'), runner.indexOf('\n shift)') > 0 ? runner.indexOf('\n shift)') : undefined); assert.ok(block.length > 200 && !/askv \"Campaign|ask \"Fonzo/.test(block), 'no private text or ids are re-entered in the campaign subcommands'); assert.match(runner, /a1-campaign-body\.private\.json/); assert.match(runner, /\[ "\$PROFILE" = A1 \] \|\| die "the pinned founder campaign request exists only at A1"/); assert.match(runner, /env -i HOME=/);
  assert.strictEqual(spawnSync('bash', ['-n', path.join(__dirname, '..', 'scripts', 'release08', 'profile-founder-run.sh')]).status, 0);
});
test('the offline curl-configuration checker reproduces real curl: unescape rules agree with curl on a fuzz of escape sequences, and it classifies correct, mangled and invalid retained configs', { skip: !tools }, async () => {
  const { unquote, check } = require('../scripts/release08/a1-curl-config-check');
  // ground truth: real curl against a local echo server, for one config value
  const received = []; const srv = await new Promise((r) => { const s = http.createServer((q, res) => { const c = []; q.on('data', (d) => c.push(d)); q.on('end', () => { received.push(Buffer.concat(c).toString('utf8')); res.end('ok'); }); }).listen(0, '127.0.0.1', () => r(s)); });
  const viaCurl = (value) => new Promise((resolve) => { const cfg = path.join(os.tmpdir(), `bg-cfg-${process.pid}-${Math.random().toString(36).slice(2)}`); fs.writeFileSync(cfg, `url = "http://127.0.0.1:${srv.address().port}/x"\nrequest = "POST"\ndata-binary = "${value}"\n`); execFile('curl', ['-q', '-sS', '-K', cfg], () => { fs.rmSync(cfg, { force: true }); resolve(received.pop()); }); });
  try {
    const samples = ['plain', 'a\\\\b', 'say \\"hi\\"', 'tab\\there', 'nl\\nx', 'cr\\ry', 'vt\\vz', '\\u2014 dash', '\\/slash', '\\x41', '\\0', 'trail\\\\', 'mixed \\u00e9 \\" \\\\ \\n end', 'é — ü raw', '100\\% sure', '\\ space', '\\.dot'];
    for (const v of samples) assert.strictEqual(await viaCurl(v), unquote(v), JSON.stringify(v));
  } finally { await new Promise((r) => srv.close(r)); }
  const cfgFor = (value, opt = 'data-binary') => `url = "https://x/y"\nrequest = "POST"\nheader = "Authorization: Bearer SECRET-TOKEN"\n${opt} = "${value}"\n`;
  const pyEscape = (raw, doubleBackslash) => (doubleBackslash ? raw.replace(/\\/g, '\\\\') : raw).replace(/"/g, '\\"');
  const rawAscii = JSON.stringify(BODY).replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  assert.deepStrictEqual(check(cfgFor(pyEscape(rawAscii, true)), PIN), { ok: true, option: 'data-binary', valid_json: true, matches_pin: true, hash8: PIN.slice(0, 8), pin8: PIN.slice(0, 8) });
  const mangled = check(cfgFor(pyEscape(rawAscii, false)), PIN); assert.strictEqual(mangled.valid_json, true); assert.strictEqual(mangled.matches_pin, false);
  const invalid = check(cfgFor(pyEscape(JSON.stringify({ ...BODY, goal: 'a\nb "c"' }), false)), PIN); assert.strictEqual(invalid.matches_pin, false);
  assert.strictEqual(check(cfgFor(pyEscape(JSON.stringify(BODY), false)), PIN).matches_pin, true, 'raw UTF-8 survives without backslash doubling');
  assert.strictEqual(check('url = "x"\n', PIN).ok, false); assert.strictEqual(check(cfgFor('@file.json'), PIN).ok, false);
  const cli = spawnSync('node', [path.join(__dirname, '..', 'scripts', 'release08', 'a1-curl-config-check.js'), (() => { const f = path.join(os.tmpdir(), 'bg-retained.cfg'); fs.writeFileSync(f, cfgFor(pyEscape(rawAscii, false))); return f; })(), PIN], { encoding: 'utf8' });
  assert.strictEqual(cli.status, 1); assert.match(cli.stdout, /valid JSON: yes \| hash matches the pin: NO/); assert.ok(!/SECRET-TOKEN|Fonzo|project_fonzo/.test(cli.stdout + cli.stderr), 'prints neither the token nor any body text');
});
