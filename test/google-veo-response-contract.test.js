'use strict';
const assert = require('node:assert/strict'); const { describe, it } = require('node:test'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { GoogleVertexVeoProvider, GOOGLE_VEO_NORMAL_MODEL, VideoProviderResponseError, InMemoryVideoGenerationRepository, VideoGenerationService } = require('../src/video-generation');
const { InMemoryBrandBrainRepository } = require('../src/brand-brain');
const FIX = require('./fixtures/video/veo-fetch-predict-operation.v1.json'); const diag = require('../scripts/video/veo-response-diagnostic');
const PROJECT = 'bizgenie-backend', PREFIX = 'gs://bizgenie-test/video-output/run-1/', OP = `projects/${PROJECT}/locations/us-central1/publishers/google/models/${GOOGLE_VEO_NORMAL_MODEL}/operations/op-1`;
const fill = (v) => JSON.parse(JSON.stringify(v).replaceAll('{{OP}}', OP).replaceAll('{{PREFIX}}', PREFIX));
const REQ = { provider_job_id: OP, quality: 'normal', aspect_ratio: '9:16', duration_seconds: 4 };
function providerWith(queue) { const calls = []; const q = [...queue]; return { calls, provider: new GoogleVertexVeoProvider({ projectId: PROJECT, outputStorageUri: PREFIX, transport: { async post(url, body) { calls.push({ url, body }); const n = q.shift(); if (n instanceof Error) throw n; return typeof n === 'function' ? n() : n; } } }) }; }
const poll = (resp) => providerWith([resp]).provider.poll(REQ);

describe('fetchPredictOperation response contract (proto3 JSON long-running operation)', () => {
  it('REGRESSION: an in-progress operation whose JSON omits `done` is processing, not an invalid result', async () => {
    for (const k of ['processing_done_omitted', 'processing_done_omitted_with_metadata', 'processing_done_false']) { const r = await poll(fill(FIX[k])); assert.equal(r.status, 'processing', k); assert.equal(r.provider_job_id, OP); assert.equal(r.asset_source, undefined); }
    assert.equal((await poll({ payload: fill(FIX.processing_done_omitted), requestId: 'r1' })).status, 'processing', 'wrapped transport envelope');
  });
  it('completes with exactly one valid private GCS video beneath the configured prefix (videos[] and gcsUris[] forms)', async () => {
    for (const k of ['completed_one_video', 'completed_gcsUris_form']) { const r = await poll(fill(FIX[k])); assert.equal(r.status, 'completed', k); assert.deepEqual(r.asset_source, { location: `${PREFIX}sample_0.mp4`, mime_type: 'video/mp4', width: 720, height: 1280, duration_seconds: 4, container: 'mp4' }); }
  });
  it('provider failure and an all-samples-safety-filtered result are definitive failures with no asset and no provider text', async () => {
    const f = await poll(fill(FIX.provider_failure)); assert.equal(f.status, 'failed'); assert.equal(f.error_code, 'VIDEO_PROVIDER_FAILED'); assert.doesNotMatch(JSON.stringify(f), /internal/);
    const s = await poll(fill(FIX.safety_filtered_no_video)); assert.equal(s.status, 'failed'); assert.equal(s.error_code, 'VIDEO_PROVIDER_FAILED'); assert.equal(s.diagnostics.filtered_count, 1); assert.equal(s.asset_source, undefined);
  });
  it('malformed, ambiguous, multiple, inline or misplaced results are rejected (fail closed)', async () => {
    const done = (response) => ({ name: OP, done: true, response }); const v = (o) => ({ gcsUri: `${PREFIX}sample_0.mp4`, mimeType: 'video/mp4', ...o });
    const bad = { 'wrong operation name': { ...fill(FIX.completed_one_video), name: OP + 'x' }, 'null payload': null, 'done as string': { name: OP, done: 'true' }, 'done as number': { name: OP, done: 1 },
      'response without done': { name: OP, response: { videos: [v()] } }, 'error without done': { name: OP, error: { code: 3 } }, 'done false with response': { name: OP, done: false, response: { videos: [v()] } },
      'done true, no outcome': { name: OP, done: true }, 'response not an object': done('x'), 'response array': done([]), 'empty videos, no filter count': done({ videos: [] }), 'empty videos, zero filtered': done({ raiMediaFilteredCount: 0, videos: [] }),
      'two videos': done({ videos: [v(), v({ gcsUri: `${PREFIX}sample_1.mp4` })] }), 'two gcsUris': done({ gcsUris: [`${PREFIX}a.mp4`, `${PREFIX}b.mp4`] }), 'inline bytes': done({ videos: [v({ bytesBase64Encoded: 'AAAA' })] }),
      'other bucket': done({ videos: [v({ gcsUri: 'gs://other-bucket/video-output/run-1/sample_0.mp4' })] }), 'same bucket other prefix': done({ videos: [v({ gcsUri: 'gs://bizgenie-test/video-output/run-2/sample_0.mp4' })] }), 'prefix lookalike': done({ videos: [v({ gcsUri: 'gs://bizgenie-test/video-output/run-1x/sample_0.mp4' })] }),
      'https location': done({ videos: [v({ gcsUri: 'https://storage.googleapis.com/bizgenie-test/video-output/run-1/sample_0.mp4' })] }), 'query string': done({ videos: [v({ gcsUri: `${PREFIX}sample_0.mp4?x=1` })] }), 'traversal': done({ videos: [v({ gcsUri: `${PREFIX}../run-2/sample_0.mp4` })] }),
      'non-mp4 mime': done({ videos: [v({ mimeType: 'video/webm' })] }), 'missing uri': done({ videos: [{ mimeType: 'video/mp4' }] }), 'video not an object': done({ videos: ['x'] }) };
    for (const [name, resp] of Object.entries(bad)) await assert.rejects(() => poll(resp), VideoProviderResponseError, name);
  });
  it('duplicate completion handling: polling a completed operation again yields the identical result and never a submission', async () => {
    const t = providerWith([fill(FIX.completed_one_video), fill(FIX.completed_one_video)]); const a = await t.provider.poll(REQ); const b = await t.provider.poll(REQ); assert.deepEqual(a, b); assert.ok(t.calls.every((c) => /:fetchPredictOperation$/.test(c.url)), 'only status calls');
  });
});

describe('evidence classes: captured terminal response vs documented-but-uncaptured in-progress response', () => {
  const kind = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  const schemaOf = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? [schemaOf(v[0])] : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, schemaOf(x)]))) : kind(v));
  it('the completed fixture has EXACTLY the schema captured from the real provider (2 Dec 2026), and is accepted by the adapter', async () => {
    const f = fill(FIX.completed_one_video); assert.deepEqual(schemaOf(f), FIX._captured_terminal_schema); assert.equal(f.done, true); assert.equal(f.response.raiMediaFilteredCount, 0); assert.equal(f.response.videos.length, 1); assert.deepEqual(Object.keys(f.response.videos[0]).sort(), ['gcsUri', 'mimeType']); assert.equal((await poll(f)).status, 'completed');
  });
  it('every scenario is labelled; ONLY the terminal-complete scenario claims captured evidence; the in-progress (omitted done) response stays documented-but-uncaptured', () => {
    const names = Object.keys(FIX).filter((k) => !k.startsWith('_')); assert.deepEqual(Object.keys(FIX._verification).sort(), names.sort());
    assert.deepEqual(names.filter((n) => FIX._verification[n] === 'captured-schema'), ['completed_one_video']); for (const n of ['processing_done_omitted', 'processing_done_omitted_with_metadata', 'processing_done_false']) assert.equal(FIX._verification[n], 'documented-uncaptured');
    assert.match(FIX._provenance, /original in-progress response was NOT captured/);
  });
});

describe('service integration with the REAL provider class: job and credit-relevant state transitions', () => {
  function harness(responses) {
    const t = providerWith(responses); const repository = new InMemoryVideoGenerationRepository(); const saves = { n: 0 };
    const submits = { n: 0 }; const orig = t.provider.submit.bind(t.provider); t.provider.submit = async (...a) => { submits.n += 1; return orig(...a); };
    t.provider.transport.post = ((post) => async (url, body) => { if (/predictLongRunning$/.test(url)) { t.calls.push({ url, body }); return { payload: { name: OP } }; } return post(url, body); })(t.provider.transport.post.bind(t.provider.transport));
    const service = new VideoGenerationService({ repository, provider: t.provider, assetStore: { async save({ source }) { saves.n += 1; return { ...source, location: 's3://bizgenie-assets/video/generated.mp4', byte_size: 1024 }; } }, referenceAssetLoader: { async load() { throw new Error('unused'); } }, brandBrainRepository: new InMemoryBrandBrainRepository() });
    const req = { execution_id: 'e1', generation_id: 'g1', transaction_correlation_id: 't1', user_id: 'u1', project_id: 'p1', brand_id: 'b1', campaign_id: 'c1', content_item_id: 'i1', topic: 'Launch', platform: 'TikTok', audience: 'Adults', goal: 'Awareness', intent_stage: 'awareness', product_service_context: 'Approved claims only.', video_purpose: 'Short film', quality: 'normal', aspect_ratio: '9:16', duration_seconds: 4, additional_context: 'Warm light.' };
    return { service, req, calls: t.calls, saves, submits };
  }
  it('omitted-done processing keeps the job processing (no failure), then completes once with ONE submission and ONE persisted asset', async () => {
    const h = harness([fill(FIX.processing_done_omitted), fill(FIX.processing_done_omitted), fill(FIX.completed_one_video)]); const s = await h.service.submit(h.req);
    assert.equal((await h.service.poll(s.generation_id)).status, 'processing'); assert.equal((await h.service.poll(s.generation_id)).status, 'processing'); const c = await h.service.poll(s.generation_id); assert.equal(c.status, 'completed');
    const again = await h.service.poll(s.generation_id); assert.equal(again.status, 'completed'); assert.equal(h.saves.n, 1, 'asset persisted once'); assert.equal(h.submits.n, 1, 'exactly one billable submission'); assert.equal(h.calls.filter((x) => /predictLongRunning$/.test(x.url)).length, 1);
    assert.equal(h.calls.filter((x) => /fetchPredictOperation$/.test(x.url)).length, 3, 'no provider call after terminal state');
  });
  it('a definitive provider failure or safety filter marks the job failed once (credit release is the existing failed-job path); a malformed result stays retryable and never resubmits', async () => {
    for (const k of ['provider_failure', 'safety_filtered_no_video']) { const h = harness([fill(FIX[k])]); const s = await h.service.submit(h.req); await assert.rejects(() => h.service.poll(s.generation_id)); assert.equal((await h.service.get(s.generation_id)).status, 'failed', k); assert.equal(h.submits.n, 1); assert.equal(h.saves.n, 0); }
    const m = harness([{ name: OP, done: true, response: { videos: [] } }, fill(FIX.completed_one_video)]); const s = await m.service.submit(m.req); await assert.rejects(() => m.service.poll(s.generation_id)); assert.notEqual((await m.service.get(s.generation_id)).status, 'failed'); assert.equal((await m.service.poll(s.generation_id)).status, 'completed'); assert.equal(m.submits.n, 1);
  });
});

describe('response-schema diagnostic (read-only, one observation, marker preserved)', () => {
  function world(over = {}) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-diag-')); const dir = path.join(home, '.bg-private'); fs.mkdirSync(dir, { mode: 0o700 }); const mk = path.join(dir, 'veo-quick-proof-attempt.json');
    fs.writeFileSync(mk, JSON.stringify({ state: 'submitted', polls: 1, operation: OP, output_prefix: PREFIX, run_id: 'r', ...over }), { mode: 0o600 }); const before = fs.readFileSync(mk, 'utf8'); const calls = [];
    const fetchImpl = async (url, o) => { calls.push({ url, method: o.method }); return { ok: true, status: 200, headers: { get: () => undefined }, json: async () => fill(FIX.completed_one_video) }; };
    return { home, mk, before, calls, logs: [], run() { return diag.run({ home, fetchImpl, accessToken: async () => 'tok', log: (l) => this.logs.push(l) }); } };
  }
  it('makes exactly one status request, never a submit, preserves the marker, and prints structure only', async () => {
    const w = world(); const r = await w.run(); assert.equal(w.calls.length, 1); assert.match(w.calls[0].url, /:fetchPredictOperation$/); assert.equal(fs.readFileSync(w.mk, 'utf8'), w.before, 'marker byte-identical');
    assert.equal(r.done_present, true); assert.equal(r.done_value, true); assert.equal(r.videos_count, 1); assert.equal(r.gcsUri_under_recorded_prefix, true); assert.equal(r.name_matches_recorded, true); assert.match(r.verdict, /completed/);
    const text = w.logs.join('\n') + fs.readFileSync(path.join(w.home, '.bg-private', 'veo-response-schema.captured.json'), 'utf8'); for (const s of ['op-1', 'bizgenie-test', 'sample_0', 'tok']) assert.ok(!text.includes(s), `no ${s}`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.home, '.bg-private', 'veo-quick-proof-diagnostics.json'), 'utf8')).observations, 1);
  });
  it('counts against the remaining budget (marker polls + diagnostics) and refuses at 20', async () => {
    const w = world({ polls: 19 }); await w.run(); await assert.rejects(() => w.run(), /budget exhausted/); assert.equal(w.calls.length, 1);
    await assert.rejects(() => world({ operation: undefined }).run(), /no recorded operation/);
  });
});
