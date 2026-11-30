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

// ---- the safe wrapper ----
const jwt = (o) => `${Buffer.from(JSON.stringify({ alg: 'ES256' })).toString('base64url')}.${Buffer.from(JSON.stringify(o)).toString('base64url')}.${'S'.repeat(43)}`;
function wrapperWorld({ state } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-a1w-')); fs.mkdirSync(path.join(home, '.bg-private'), { recursive: true });
  fs.writeFileSync(path.join(home, '.bg-private', 'a1-state.json'), JSON.stringify(state || { bodySha256: PIN, fonzoTenantH: h8(FONZO.tenant_id), fonzoProjectH: h8(FONZO.project_id), fonzoBrandH: h8(FONZO.brand_id) }));
  const logs = []; const env = (over = {}) => ({ T: jwt({ sub: 's' }), A1_TENANT_ID: FONZO.tenant_id, A1_PROJECT_ID: FONZO.project_id, A1_BRAND_ID: FONZO.brand_id, A1_NAME: NAME, A1_GOAL: GOAL, A1_TZ: TZ, A1_APPROVAL_URL: ref(7300000001), ...over });
  return { home, logs, env, marker: path.join(home, '.bg-private', 'a1-campaign-create-attempt.json'), log: (l) => logs.push(l) };
}
// The wrapper authenticates with a real JWT-shaped token; the bridge test double accepts it as the founder.
async function wrapperServer(fn, { campaignsBefore = [] } = {}) {
  const calls = []; const real = productionBridge(profile.deployEnv, calls);
  const svc = require('../src/studio-bridge/service'); void svc;
  // bridge doubles recognise literal tokens; map the JWT-shaped token to the founder for the wrapper
  const app = (req, res) => { if (/^Bearer eyJ/.test(req.headers.authorization || '')) req.headers.authorization = 'Bearer founder'; return real(req, res); };
  const server = await new Promise((r) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r(s)); });
  try { return await fn(`http://127.0.0.1:${server.address().port}`, calls); } finally { await new Promise((r) => server.close(r)); }
}
test('wrapper CHECK mode: body must hash to the pin, bytes re-parse to the pin, baseline read must be empty; nothing is POSTed', async () => {
  await wrapperServer(async (base, calls) => {
    const w = wrapperWorld(); const r = await wrapper.run({ env: w.env({ A1_BASE_URL: base }), mode: 'check', log: w.log, allowedBases: [base], home: w.home }); assert.strictEqual(r.ok, true); assert.strictEqual(r.sent, false);
    assert.ok(w.logs.some((l) => /MATCH: yes/.test(l) && /re-parse to the pin: yes/.test(l))); assert.ok(w.logs.some((l) => /campaigns in the Fonzo scope = 0/.test(l))); assert.strictEqual(calls.filter((c) => c.method === 'POST').length, 0); assert.ok(!fs.existsSync(w.marker));
    const out = w.logs.join('\n'); for (const secret of [NAME, GOAL, FONZO.project_id, 'jwt', w.env().T]) assert.ok(!out.includes(secret), 'nothing sensitive is printed');
  });
});
test('wrapper refuses BEFORE sending: wrong text, wrong ids, malformed token, unpinned origin, missing/foreign approval, missing state; the bridge sees no POST', async () => {
  await wrapperServer(async (base, calls) => {
    const base_ = (over, o = {}) => { const w = wrapperWorld(o); return wrapper.run({ env: w.env({ A1_BASE_URL: base, ...over }), mode: 'create', log: w.log, allowedBases: [base], home: w.home }).then((r) => ({ r, w })); };
    for (const [name, over] of Object.entries({ mangled: { A1_NAME: NAME.replace('—', 'u2014') }, enDash: { A1_NAME: 'Fonzo – UK Launch Campaign' }, space: { A1_GOAL: GOAL + ' ' }, tz: { A1_TZ: 'UTC' }, idWrong: { A1_PROJECT_ID: 'project_fairway_synth' }, tokenQuote: { T: 'a"b.c.d' }, tokenBearer: { T: 'Bearer ' + jwt({}) }, tokenShort: { T: 'a.b' }, noApproval: { A1_APPROVAL_URL: '' }, foreignApproval: { A1_APPROVAL_URL: 'https://example.com/x' }, badBase: { A1_BASE_URL: 'https://evil.example' } })) { const { r, w } = await base_(over); assert.strictEqual(r.ok, false, name); assert.strictEqual(r.sent, false, name); assert.ok(!fs.existsSync(w.marker), name + ': no marker without a send'); }
    const { r } = await base_({}, { state: { bodySha256: 'f'.repeat(64), fonzoTenantH: h8(FONZO.tenant_id), fonzoProjectH: h8(FONZO.project_id), fonzoBrandH: h8(FONZO.brand_id) } }); assert.strictEqual(r.ok, false);
    assert.strictEqual(calls.filter((c) => c.method === 'POST').length, 0);
  });
});
test('wrapper CREATE: one POST of the exact approved body, marker written BEFORE the send and finalised, sanitised outcome only, and a second run is refused by the marker (no duplicate)', async () => {
  await wrapperServer(async (base, calls) => {
    const w = wrapperWorld(); let seenMarkerAtSend = null; const transport = async (req) => { if (req.method === 'POST') seenMarkerAtSend = JSON.parse(fs.readFileSync(w.marker, 'utf8')).state; const url = new URL(req.url); const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body }); return { status: r.status, headers: {}, text: await r.text() }; void url; };
    const r = await wrapper.run({ env: w.env({ A1_BASE_URL: base }), mode: 'create', log: w.log, transport, allowedBases: [base], home: w.home });
    assert.strictEqual(r.sent, true); assert.strictEqual(r.status, 201); assert.strictEqual(seenMarkerAtSend, 'in_flight', 'the marker exists before the request leaves');
    const posts = calls.filter((c) => c.method === 'POST'); assert.strictEqual(posts.length, 1); assert.deepStrictEqual(JSON.parse(posts[0].body), BODY); assert.strictEqual(apiBodyHash(JSON.parse(posts[0].body)), PIN);
    const marker = JSON.parse(fs.readFileSync(w.marker, 'utf8')); assert.strictEqual(marker.state, 'created'); assert.strictEqual(marker.http_status, 201); assert.strictEqual(marker.approval, ref(7300000001)); assert.strictEqual(marker.body_h8, PIN.slice(0, 8)); assert.strictEqual(fs.statSync(w.marker).mode & 0o777, 0o600);
    assert.ok(w.logs.some((l) => /POST \/customer\/campaigns -> HTTP 201/.test(l))); const out = w.logs.join('\n'); for (const secret of [NAME, GOAL, FONZO.tenant_id, FONZO.project_id, w.env().T]) assert.ok(!out.includes(secret), 'sanitised output');
    const again = await wrapper.run({ env: w.env({ A1_BASE_URL: base }), mode: 'create', log: w.log, transport, allowedBases: [base], home: w.home }); assert.strictEqual(again.sent, false); assert.match(w.logs.join('\n'), /an attempt marker already exists \(state: created/); assert.strictEqual(calls.filter((c) => c.method === 'POST').length, 1);
  });
});
test('wrapper handles refusal and uncertainty without retrying: a 403 is recorded with its sanitised code; a transport failure is UNKNOWN and followed by a readback; an existing campaign blocks the send', async () => {
  const w = wrapperWorld(); let posts = 0; const calls = [];
  const refusing = async (req) => { if (req.method === 'POST') { posts++; return { status: 403, headers: {}, text: JSON.stringify({ error: { code: 'STAGING_WRITES_DISABLED', message: 'secret-looking text' } }) }; } return { status: 200, headers: {}, text: JSON.stringify({ campaigns: [] }) }; };
  const r = await wrapper.run({ env: w.env({ A1_BASE_URL: 'https://a1-dfd49116---bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app' }), mode: 'create', log: w.log, transport: refusing, home: w.home }); assert.strictEqual(r.ok, false); assert.strictEqual(posts, 1);
  const m = JSON.parse(fs.readFileSync(w.marker, 'utf8')); assert.strictEqual(m.state, 'refused_or_failed'); assert.strictEqual(m.http_status, 403); assert.strictEqual(m.error_code, 'STAGING_WRITES_DISABLED'); assert.ok(!w.logs.join('\n').includes('secret-looking text'));
  const w2 = wrapperWorld(); const flaky = async (req) => { if (req.method === 'POST') { posts++; throw new Error('TIMEOUT'); } return { status: 200, headers: {}, text: JSON.stringify({ campaigns: [] }) }; };
  const r2 = await wrapper.run({ env: w2.env({ A1_BASE_URL: 'https://bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app' }), mode: 'create', log: w2.log, transport: flaky, home: w2.home }); assert.strictEqual(r2.outcome, 'unknown'); assert.strictEqual(JSON.parse(fs.readFileSync(w2.marker, 'utf8')).state, 'unknown_transport_error'); assert.ok(w2.logs.some((l) => /outcome is UNKNOWN. Do not retry/.test(l))); assert.strictEqual(posts, 2, 'exactly one POST per run, never retried');
  const w3 = wrapperWorld(); let p3 = 0; const existing = async (req) => { if (req.method === 'POST') p3++; return { status: 200, headers: {}, text: JSON.stringify({ campaigns: [{ campaign_id: 'x' }] }) }; };
  const r3 = await wrapper.run({ env: w3.env({ A1_BASE_URL: 'https://bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app' }), mode: 'create', log: w3.log, transport: existing, home: w3.home }); assert.strictEqual(r3.sent, false); assert.strictEqual(p3, 0); assert.match(w3.logs.join('\n'), /a campaign already exists in this scope/); void calls;
});
test('the generated A1 runner exposes campaign-check / campaign-create, embeds the wrapper byte for byte, and keeps the isolation launcher', () => {
  const runner = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'release08', 'profile-founder-run.sh'), 'utf8'); const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'release08', 'a1-campaign-create.js'), 'utf8');
  assert.ok(runner.includes(src), 'wrapper embedded unchanged'); assert.match(runner, /campaign-check\|campaign-create\)/); assert.match(runner, /\[ "\$PROFILE" = A1 \] \|\| die "the pinned founder campaign request exists only at A1"/); assert.match(runner, /env -i HOME=/);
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
