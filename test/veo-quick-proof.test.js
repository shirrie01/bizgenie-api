'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createHash } = require('node:crypto'); const qp = require('../scripts/video/veo-quick-proof');
const PROMPT = 'A calm, bright cafe counter at golden hour, steam rising from a fresh coffee, slow push-in, warm natural colours, vertical framing.';
const APPROVAL = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7296063892'; const H8 = createHash('sha256').update(PROMPT).digest('hex').slice(0, 8);
const OP = 'projects/bizgenie-backend/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001/operations/op-1';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(40)]);
const CONTRACTS = require('./fixtures/veo-quick-proof/google-api-contracts.json');
const tpl = (path) => new RegExp('^' + path.split(/(\{\+?[a-zA-Z]+\})/).map((x) => (x.startsWith('{+') ? '.+' : x.startsWith('{') ? '[^/:]+' : x.replace(/[.*+?^$()|[\]\\]/g, '\\$&'))).join('') + '$');
const HOSTS = { 'cloudbilling.googleapis.com': ['billing.services.list', 'billing.services.skus.list'], 'us-central1-aiplatform.googleapis.com': ['aiplatform.predictLongRunning', 'aiplatform.fetchPredictOperation'], 'aiplatform.googleapis.com': ['aiplatform.publishers.models.get'], 'cloudresourcemanager.googleapis.com': ['crm.projects.testIamPermissions'], 'serviceusage.googleapis.com': ['serviceusage.services.get', 'serviceusage.consumerQuotaMetrics.list'], 'storage.googleapis.com': ['storage.buckets.get', 'storage.buckets.getIamPolicy', 'storage.objects.get'] };
function documented(url, method) { const u = new URL(url); const keys = HOSTS[u.host] || []; return keys.some((k) => { const c = CONTRACTS[k]; const path = u.host === 'storage.googleapis.com' ? '/storage/v1/' + c.path : '/' + c.path; return c.method === method && tpl(path).test(u.pathname); }); }
const svc = (id, name) => ({ name: `services/${id}`, serviceId: id, displayName: name, businessEntityName: 'businessEntities/GCP' });
const sku = (id, description, unit, units, nanos, cur = 'USD') => ({ name: `services/C7E2-9256-1C43/skus/${id}`, skuId: id, description, pricingInfo: [{ pricingExpression: { usageUnit: unit, usageUnitDescription: 'second', tieredRates: [{ startUsageAmount: 0, unitPrice: { currencyCode: cur, units, nanos } }] } }] });
const gerr = (status, code, reason, message, service = 'x.googleapis.com') => ({ error: { code, status, message, details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com', metadata: { service } }] } });
function world({ prompt = PROMPT, mode = 0o600, price = { units: '0', nanos: 80000000 }, bucket = { iamConfiguration: { publicAccessPrevention: 'enforced', uniformBucketLevelAccess: { enabled: true } }, location: 'US-CENTRAL1' }, pendingPolls = 2, submitStatus = 200, finalError = false, noSku = false, unit = 's', cur = 'USD', granted = ['aiplatform.endpoints.predict'], apiState = 'ENABLED', fail = {}, quota } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-veo-')); fs.mkdirSync(path.join(home, '.bg-private'), { mode: 0o700 }); const pf = path.join(home, '.bg-private', 'veo-quick-proof-prompt.txt'); fs.writeFileSync(pf, prompt, { mode }); fs.chmodSync(pf, mode);
  const calls = []; let polls = 0; let t = 1_000_000; const sleeps = [];
  const fetchImpl = async (url, opt = {}) => { const u = String(url); const method = opt.method || 'GET'; calls.push({ url: u, method, body: opt.body }); if (!documented(u, method)) throw new Error(`NOT A DOCUMENTED GOOGLE API CONTRACT: ${method} ${u}`);
    const J = (o, s = 200) => ({ ok: s < 300, status: s, headers: { get: () => undefined }, json: async () => o, arrayBuffer: async () => MP4 });
    const key = Object.keys(fail).find((k) => u.includes(k)); if (key) return J(fail[key].body, fail[key].status);
    if (u.includes('cloudbilling.googleapis.com/v1/services?')) return u.includes('pageToken=S2') ? J({ services: [svc('C7E2-9256-1C43', 'Vertex AI')] }) : J({ services: [svc('AAAA-0000-0000', 'Other')], nextPageToken: 'S2' });
    if (u.includes('cloudbilling') && u.includes('/skus')) { expectSkuPath(u); const p1 = [sku('A', 'Veo 3 Video Generation', 's', '0', 200000000), sku('B', 'Veo 3 Fast 4k Video Generation', 's', '0', 250000000)]; const p2 = noSku ? [] : [sku('7DE3-56E5-CE6C', 'Veo 3 Fast Video 720p Generation', unit, price.units, price.nanos, cur), sku('A9F8-76D1-003D', 'Veo 3 Fast 720p Audio Video Generation', unit, '0', 100000000), sku('D679', 'Veo 3 Fast 1080p Video Generation', unit, '0', 100000000)]; return u.includes('pageToken=P2') ? J({ skus: p2 }) : J({ skus: p1, nextPageToken: 'P2' }); }
    if (u.includes('cloudresourcemanager')) return J({ permissions: granted });
    if (u.includes('serviceusage.googleapis.com/v1/')) return J({ name: 'projects/1/services/aiplatform.googleapis.com', state: apiState });
    if (u.includes('consumerQuotaMetrics')) return J({ metrics: quota || [{ displayName: 'AutoML video input requests', metric: 'aiplatform.googleapis.com/automl_video', unit: '1/min', consumerQuotaLimits: [{ quotaBuckets: [{ effectiveLimit: '600' }] }] }, { displayName: 'Gemini video input tokens per minute', metric: 'aiplatform.googleapis.com/gemini_video', unit: '1/min', consumerQuotaLimits: [{ quotaBuckets: [{ effectiveLimit: '9999' }] }] }] });
    if (u.endsWith('/v1beta1/publishers/google/models/veo-3.1-fast-generate-001')) return J({ name: 'publishers/google/models/veo-3.1-fast-generate-001', versionId: '001', launchStage: 'GA' });
    if (u.includes('/b/') && u.endsWith('/iam')) return J({ bindings: [{ role: 'roles/storage.objectAdmin', members: ['serviceAccount:service-1@gcp-sa-aiplatform.iam.gserviceaccount.com'] }] });
    if (u.includes('storage.googleapis.com/storage/v1/b/') && u.includes('fields=')) return J(bucket);
    if (u.endsWith(':predictLongRunning')) return submitStatus === 200 ? J({ name: OP }) : J({}, submitStatus);
    if (u.endsWith(':fetchPredictOperation')) { polls++; if (polls <= pendingPolls) return J({ name: OP, done: false }); return finalError ? J({ name: OP, done: true, error: { code: 3 } }) : J({ name: OP, done: true, response: { videos: [{ gcsUri: 'gs://bg-out/vid/veo-quick-proof/run/sample_0.mp4', mimeType: 'video/mp4' }] } }); }
    if (u.includes('alt=media')) return J({}); throw new Error('unexpected url ' + u); };
  const expectSkuPath = (u) => assert.match(new URL(u).pathname, /^\/v1\/services\/C7E2-9256-1C43\/skus$/);
  const inject = { fetchImpl, token: async () => 'tok', sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => (t += 1000), runId: () => '20261201T100000Z', outputPrefix: async () => 'gs://bg-out/vid/' };
  const logs = []; const go = (mode, env = {}) => qp.run({ mode, env, home, log: (l) => { logs.push(l); if (process.env.DBG) console.error(l); }, ...inject });
  const paid = { VEO_APPROVAL_URL: APPROVAL, VEO_CONFIRM_SHA8: H8, VEO_CONFIRM: 'SPEND-ONE-4S-VIDEO' };
  const count = (re) => calls.filter((c) => re.test(c.url)).length; const marker = () => JSON.parse(fs.readFileSync(path.join(home, '.bg-private', 'veo-quick-proof-attempt.json'), 'utf8'));
  return { home, go, paid, calls, logs, sleeps, count, marker, out: () => logs.join('\n'), hasMarker: () => fs.existsSync(path.join(home, '.bg-private', 'veo-quick-proof-attempt.json')) };
}
test('check is read-only: price, model access and bucket privacy verified, no submit, no marker, prompt never printed', async () => {
  const w = world(); const r = await w.go('check'); assert.strictEqual(r.sent, false); assert.strictEqual(w.count(/predictLongRunning|fetchPredictOperation/), 0); assert.ok(!w.hasMarker());
  assert.match(w.out(), /catalogue: 5 SKUs over 2 page\(s\)/); assert.match(w.out(), /PASS  generation permission/); assert.match(w.out(), /aiplatform\.endpoints\.predict on bizgenie-backend: granted; aiplatform\.googleapis\.com: ENABLED/); assert.match(w.out(), /INFO  Model Garden metadata \(v1beta1, discovery only\)/); assert.match(w.out(), /SKU 7DE3-56E5-CE6C  Veo 3 Fast Video 720p Generation  \[unit s, USD\]  0\.08/); assert.match(w.out(), /USD 0\.1 assumed PER SECOND x 4 s \+ 20 status bounds of USD 0\.01 = USD 0\.60/); assert.match(w.out(), /PASS  private output bucket/); assert.match(w.out(), /service agent has a write role on the bucket: yes/); assert.match(w.out(), /Veo generation quota: NOT VERIFIED/); assert.ok(!/ 600|9999/.test(w.out()), 'unrelated AutoML/Gemini video quotas are never reported as Veo quota'); assert.ok(w.calls.every((c) => documented(c.url, c.method))); assert.ok(!/4k/i.test(w.out().split('SKU 7DE3')[1].split('bound')[0])); assert.ok(!w.out().includes('cafe counter')); assert.ok(w.calls.every((c) => c.method === 'GET' || /testIamPermissions/.test(c.url)), 'the only POST is the read-only IAM test');
});
test('run: exactly ONE submit with the fixed request, paced polls, private MP4 downloaded, marker records the outcome', async () => {
  const w = world(); const r = await w.go('run', w.paid); assert.strictEqual(r.ok, true, w.out()); assert.strictEqual(w.count(/predictLongRunning/), 1); assert.strictEqual(w.count(/fetchPredictOperation/), 3);
  const sub = JSON.parse(w.calls.find((c) => /predictLongRunning/.test(c.url)).body); assert.deepStrictEqual({ ...sub.parameters, storageUri: undefined }, { storageUri: undefined, sampleCount: 1, aspectRatio: '9:16', durationSeconds: 4, resolution: '720p', generateAudio: false });
  assert.match(sub.parameters.storageUri, /^gs:\/\/bg-out\/vid\/veo-quick-proof\/20261201T100000Z\/$/); assert.match(w.calls.find((c) => /predictLongRunning/.test(c.url)).url, /us-central1-aiplatform.*veo-3\.1-fast-generate-001:predictLongRunning/);
  assert.ok(w.sleeps.length >= 2 && w.sleeps.every((s) => s <= 25_000), 'polls are paced'); const m = w.marker(); assert.strictEqual(m.state, 'completed_downloaded'); assert.strictEqual(m.polls, 3);
  const f = path.join(w.home, '.bg-private', 'veo-quick-proof', 'fonzo-veo-20261201T100000Z.mp4'); assert.ok(fs.statSync(f).isFile()); assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600); assert.ok(!JSON.stringify(m).includes('cafe counter'));
});
test('single attempt: a second run is refused by the marker and sends nothing; a marker from any state blocks', async () => {
  const w = world(); await w.go('run', w.paid); const n = w.count(/predictLongRunning/); await assert.rejects(() => w.go('run', w.paid), /marker exists/); assert.strictEqual(w.count(/predictLongRunning/), n);
});
test('approval binding: missing/foreign approval URL, wrong prompt hash or phrase refuse BEFORE any marker or provider call', async () => {
  for (const bad of [{ VEO_APPROVAL_URL: '' }, { VEO_APPROVAL_URL: 'https://example.com/x' }, { VEO_CONFIRM_SHA8: 'deadbeef' }, { VEO_CONFIRM: 'yes' }, { VEO_APPROVAL_URL: APPROVAL.replace('191', '190') }]) { const w = world(); await assert.rejects(() => w.go('run', { ...w.paid, ...bad })); assert.ok(!w.hasMarker()); assert.strictEqual(w.count(/predictLongRunning/), 0); }
});
test('refuses before any paid call: weak prompt file permissions, short prompt, public bucket, no SKU, price above the cap or sanity range', async () => {
  for (const o of [{ mode: 0o644 }, { prompt: 'short' }, { bucket: { iamConfiguration: { publicAccessPrevention: 'inherited', uniformBucketLevelAccess: { enabled: true } } } }, { noSku: true }, { price: { units: '5', nanos: 0 } }, { unit: 'h' }, { cur: 'EUR' }, { granted: [] }, { apiState: 'DISABLED' }]) { const w = world(o); await assert.rejects(() => w.go('run', w.paid)); assert.ok(!w.hasMarker()); assert.strictEqual(w.count(/predictLongRunning/), 0); }
});
test('submit failure is final: marker records it, no second submit, no polls', async () => {
  const w = world({ submitStatus: 503 }); const r = await w.go('run', w.paid); assert.strictEqual(r.ok, false); assert.strictEqual(w.count(/predictLongRunning/), 1); assert.strictEqual(w.count(/fetchPredictOperation/), 0); assert.strictEqual(w.marker().state, 'submit_failed_or_uncertain'); await assert.rejects(() => w.go('resume'), /nothing to resume/);
});
test('provider failure and pending-forever both stop without resubmitting; resume only polls', async () => {
  const f = world({ pendingPolls: 0, finalError: true }); const rf = await f.go('run', f.paid); assert.strictEqual(rf.state, 'provider_failed'); assert.strictEqual(f.count(/predictLongRunning/), 1);
  const p = world({ pendingPolls: 100 }); const rp = await p.go('run', p.paid); assert.strictEqual(rp.state, 'pending'); assert.strictEqual(p.count(/fetchPredictOperation/), qp.MAX_POLLS); assert.strictEqual(p.count(/predictLongRunning/), 1); assert.match(p.out(), /Nothing resubmitted/);
  const m = p.marker(); fs.writeFileSync(path.join(p.home, '.bg-private', 'veo-quick-proof-attempt.json'), JSON.stringify({ ...m, polls: 0 })); const p2 = await (async () => { const w2 = { ...p }; return p.go('resume'); })().catch((e) => e); assert.ok(p2 instanceof Error || p2.state, 'resume runs poll-only'); assert.strictEqual(p.count(/predictLongRunning/), 1, 'resume never submits');
});
test('the standalone path uses the EXISTING adapter and transport unchanged', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'video', 'veo-quick-proof.js'), 'utf8'); assert.match(src, /require\('\.\.\/\.\.\/src\/video-generation\/googleVeoProvider'\)/); assert.ok(!/pg|supabase|database/i.test(src.replace(/no database/gi, '')), 'no database access');
  assert.deepStrictEqual(qp.REQUEST, { quality: 'normal', aspect_ratio: '9:16', duration_seconds: 4 });
});

test('the Veo 3 Fast catalogue SKU (7DE3-56E5-CE6C) is found across pages and no Veo 3.1-named SKU is required; one consolidated check reports every failing prerequisite and still submits nothing', async () => {
  const w = world({ noSku: true, bucket: { iamConfiguration: { publicAccessPrevention: 'inherited' } } }); await assert.rejects(() => w.go('check'), /preflight FAILED: price \(billing catalogue\); private output bucket/); assert.match(w.out(), /PASS  generation permission/); assert.match(w.out(), /FAIL  price .*no Veo \(3\/3\.1\) Fast SKU found in 2 catalogue SKUs over 2 page/); assert.strictEqual(w.count(/predictLongRunning/), 0); assert.ok(!w.hasMarker());
  const ok = world(); const r = await ok.go('check'); assert.strictEqual(r.ok, true); assert.match(ok.out(), /model->SKU mapping is confirmed from the billing line after the run/);
});

test('contract: the driver never calls the unsupported Billing v1 service GET or a v1 publisher-model GET; the fixture records Google\'s discovery documents', async () => {
  assert.strictEqual(CONTRACTS['billing.noServiceGetInV1'], true); assert.strictEqual(CONTRACTS['aiplatform.v1.hasPublisherModelGet'], false); assert.strictEqual(CONTRACTS['aiplatform.publishers.models.get'].path, 'v1beta1/{+name}');
  assert.strictEqual(documented('https://cloudbilling.googleapis.com/v1/services/C7E2-9256-1C43', 'GET'), false); assert.strictEqual(documented('https://us-central1-aiplatform.googleapis.com/v1/publishers/google/models/veo-3.1-fast-generate-001', 'GET'), false);
  assert.strictEqual(documented('https://us-central1-aiplatform.googleapis.com/v1/projects/bizgenie-backend/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001:predictLongRunning', 'POST'), true);
  const w = world(); await w.go('run', w.paid); assert.ok(w.calls.length > 8 && w.calls.every((c) => documented(c.url, c.method)), 'every request of a full run is a documented contract');
});
test('Google errors are reported sanitised: status, rpc status, reason, domain, service and a redacted short message; never headers or bodies', async () => {
  const w = world({ fail: { 'cloudbilling.googleapis.com/v1/services?': { status: 403, body: gerr('PERMISSION_DENIED', 403, 'SERVICE_DISABLED', 'Cloud Billing API has not been used in project 123456789012 before; contact founder@example.com', 'cloudbilling.googleapis.com') } } });
  await assert.rejects(() => w.go('check'), /preflight FAILED: price/); const o = w.out(); assert.match(o, /billing services\.list: HTTP 403 PERMISSION_DENIED reason=SERVICE_DISABLED domain=googleapis\.com service=cloudbilling\.googleapis\.com ::/); assert.ok(!o.includes('founder@example.com') && !o.includes('123456789012') && !/tok/.test(o.replace(/token/gi, '')), 'redacted');
});
test('permission diagnostics: a missing generation permission blocks and says approval is needed; model metadata failure is informational only', async () => {
  const w = world({ granted: [], fail: { '/v1beta1/publishers/google/models/': { status: 403, body: gerr('PERMISSION_DENIED', 403, 'IAM_PERMISSION_DENIED', 'Permission denied on resource') } } }); await assert.rejects(() => w.go('check'), /preflight FAILED: generation permission/); assert.match(w.out(), /does NOT hold aiplatform\.endpoints\.predict.*needs your separate approval/); assert.match(w.out(), /INFO  Model Garden metadata not available \(Model Garden publishers\.models\.get \(v1beta1\): HTTP 403 PERMISSION_DENIED reason=IAM_PERMISSION_DENIED/); assert.strictEqual(w.count(/predictLongRunning/), 0);
  const ok = world({ fail: { '/v1beta1/publishers/google/models/': { status: 403, body: gerr('PERMISSION_DENIED', 403, 'IAM_PERMISSION_DENIED', 'x') } } }); assert.strictEqual((await ok.go('check')).ok, true, 'metadata discovery failure does not block when generation permission is granted');
});
test('quota: only Veo-named metrics are reported; others never count', async () => {
  const w = world({ quota: [{ displayName: 'Veo 3.1 Fast generate requests per minute per region', metric: 'aiplatform.googleapis.com/veo_fast', unit: '1/min', consumerQuotaLimits: [{ quotaBuckets: [{ effectiveLimit: '10' }] }] }, { displayName: 'AutoML video', metric: 'a/automl_video', consumerQuotaLimits: [{ quotaBuckets: [{ effectiveLimit: '600' }] }] }] }); await w.go('check'); assert.match(w.out(), /Veo-named quota metrics \(informational\): Veo 3\.1 Fast generate requests per minute per region: 10 1\/min/); assert.ok(!/AutoML/.test(w.out()));
});
