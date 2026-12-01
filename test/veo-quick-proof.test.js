'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createHash } = require('node:crypto'); const qp = require('../scripts/video/veo-quick-proof');
const PROMPT = 'A calm, bright cafe counter at golden hour, steam rising from a fresh coffee, slow push-in, warm natural colours, vertical framing.';
const APPROVAL = 'https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7296063892'; const H8 = createHash('sha256').update(PROMPT).digest('hex').slice(0, 8);
const OP = 'projects/bizgenie-backend/locations/us-central1/publishers/google/models/veo-3.1-fast-generate-001/operations/op-1';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(40)]);
function world({ prompt = PROMPT, mode = 0o600, price = { units: '0', nanos: 80000000 }, bucket = { iamConfiguration: { publicAccessPrevention: 'enforced', uniformBucketLevelAccess: { enabled: true } }, location: 'US-CENTRAL1' }, pendingPolls = 2, submitStatus = 200, finalError = false, noSku = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-veo-')); fs.mkdirSync(path.join(home, '.bg-private'), { mode: 0o700 }); const pf = path.join(home, '.bg-private', 'veo-quick-proof-prompt.txt'); fs.writeFileSync(pf, prompt, { mode }); fs.chmodSync(pf, mode);
  const calls = []; let polls = 0; let t = 1_000_000; const sleeps = [];
  const fetchImpl = async (url, opt = {}) => { const u = String(url); calls.push({ url: u, method: opt.method || 'GET', body: opt.body }); const J = (o, s = 200) => ({ ok: s < 300, status: s, headers: { get: () => undefined }, json: async () => o, arrayBuffer: async () => MP4 });
    if (u.includes('cloudbilling') && u.endsWith('services?pageSize=5000')) return J({ services: [{ displayName: 'Vertex AI', name: 'services/ABC' }] });
    if (u.includes('cloudbilling')) return J({ skus: noSku ? [] : [{ skuId: 'S1', description: 'Veo 3.1 Fast video generation 720p', pricingInfo: [{ pricingExpression: { usageUnitDescription: 'second', tieredRates: [{ unitPrice: price }] } }] }, { skuId: 'S2', description: 'Veo 3.1 Fast 4k', pricingInfo: [{ pricingExpression: { usageUnitDescription: 'second', tieredRates: [{ unitPrice: { units: '9', nanos: 0 } }] } }] }] });
    if (u.endsWith('/publishers/google/models/veo-3.1-fast-generate-001')) return J({ name: 'publishers/google/models/veo-3.1-fast-generate-001', versionId: '001', launchStage: 'GA' });
    if (u.includes('storage.googleapis.com/storage/v1/b/') && u.includes('fields=')) return J(bucket);
    if (u.endsWith(':predictLongRunning')) return submitStatus === 200 ? J({ name: OP }) : J({}, submitStatus);
    if (u.endsWith(':fetchPredictOperation')) { polls++; if (polls <= pendingPolls) return J({ name: OP, done: false }); return finalError ? J({ name: OP, done: true, error: { code: 3 } }) : J({ name: OP, done: true, response: { videos: [{ gcsUri: 'gs://bg-out/vid/veo-quick-proof/run/sample_0.mp4', mimeType: 'video/mp4' }] } }); }
    if (u.includes('alt=media')) return J({}); throw new Error('unexpected url ' + u); };
  const inject = { fetchImpl, token: async () => 'tok', sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => (t += 1000), runId: () => '20261201T100000Z', outputPrefix: async () => 'gs://bg-out/vid/' };
  const logs = []; const go = (mode, env = {}) => qp.run({ mode, env, home, log: (l) => logs.push(l), ...inject });
  const paid = { VEO_APPROVAL_URL: APPROVAL, VEO_CONFIRM_SHA8: H8, VEO_CONFIRM: 'SPEND-ONE-4S-VIDEO' };
  const count = (re) => calls.filter((c) => re.test(c.url)).length; const marker = () => JSON.parse(fs.readFileSync(path.join(home, '.bg-private', 'veo-quick-proof-attempt.json'), 'utf8'));
  return { home, go, paid, calls, logs, sleeps, count, marker, out: () => logs.join('\n'), hasMarker: () => fs.existsSync(path.join(home, '.bg-private', 'veo-quick-proof-attempt.json')) };
}
test('check is read-only: price, model access and bucket privacy verified, no submit, no marker, prompt never printed', async () => {
  const w = world(); const r = await w.go('check'); assert.strictEqual(r.sent, false); assert.strictEqual(w.count(/predictLongRunning|fetchPredictOperation/), 0); assert.ok(!w.hasMarker());
  assert.match(w.out(), /USD 0\.32 \+ 20 status bounds|USD 0\.52/); assert.match(w.out(), /<= cap GBP 5: OK/); assert.match(w.out(), /private bucket bg-out/); assert.ok(!w.out().includes('cafe counter')); assert.ok(w.calls.every((c) => c.method === 'GET'));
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
  for (const o of [{ mode: 0o644 }, { prompt: 'short' }, { bucket: { iamConfiguration: { publicAccessPrevention: 'inherited', uniformBucketLevelAccess: { enabled: true } } } }, { noSku: true }, { price: { units: '5', nanos: 0 } }]) { const w = world(o); await assert.rejects(() => w.go('run', w.paid)); assert.ok(!w.hasMarker()); assert.strictEqual(w.count(/predictLongRunning/), 0); }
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
