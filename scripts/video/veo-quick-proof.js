'use strict';
// BG-VIDEO-QUICK-PROOF-01 — isolated, single-attempt proof of the EXISTING Veo adapter (src/video-generation/googleVeoProvider.js). Not the hosted pipeline.
// No database, no worker, no Cloud Run change, no Fonzo/Fairway record. Modes: check (read-only), run (ONE paid submit), resume (poll/download only, never submits).
// Fixed: project bizgenie-backend, us-central1, veo-3.1-fast-generate-001 (quality "normal"), 4 s, 9:16, 720p, no audio, sampleCount 1. Nothing here is configurable except the prompt file.
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { createHash } = require('node:crypto'); const { execFile } = require('node:child_process');
const { GoogleVertexRestTransport, GoogleVertexVeoProvider } = require('../../src/video-generation/googleVeoProvider');
const PROJECT = 'bizgenie-backend', APPROVED_API_SERVICE = 'bizgenie-api-staging', REGION = 'europe-west1';
const CAP_GBP = 5, POLL_MIN_MS = 25_000, MAX_POLLS = 20, STATUS_BOUND_USD = 0.01, SECONDS = 4;
const APPROVAL_RE = /^https:\/\/github\.com\/shirrie01\/bizgenie-api\/issues\/191#issuecomment-\d{6,}$/;
const REQUEST = Object.freeze({ quality: 'normal', aspect_ratio: '9:16', duration_seconds: SECONDS });
const sha = (v) => createHash('sha256').update(v).digest('hex');
const sh = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 20, timeout: 60_000 }, (e, out) => (e ? rej(new Error(`${cmd} failed`)) : res(out.trim()))));
const defaults = { fetchImpl: globalThis.fetch, token: () => sh('gcloud', ['auth', 'print-access-token']), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(), runId: () => new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z', outputPrefix: async () => { const e = JSON.parse(await sh('gcloud', ['run', 'services', 'describe', APPROVED_API_SERVICE, `--project=${PROJECT}`, `--region=${REGION}`, '--format=json'])).spec.template.spec.containers[0].env || []; return (e.find((x) => x.name === 'VIDEO_PROVIDER_OUTPUT_STORAGE_URI') || {}).value; } };

function loadPrompt(home, log) {
  const f = path.join(home, '.bg-private', 'veo-quick-proof-prompt.txt'); let st; try { st = fs.statSync(f); } catch { throw new Error(`prompt file missing: ${f} (mode 600, one prompt)`); }
  if (!st.isFile() || (st.mode & 0o077) !== 0) throw new Error('prompt file must be a regular file with mode 600');
  const prompt = fs.readFileSync(f, 'utf8').trim(); if (prompt.length < 20 || prompt.length > 1500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(prompt)) throw new Error('prompt must be 20-1500 characters of plain text');
  const h = sha(prompt); log(`prompt: ${prompt.length} characters, sha256 first 8 ${h.slice(0, 8)} (the text is never printed or logged)`); return { prompt, h };
}
// Endpoints below are taken from Google's published API discovery documents (see test/fixtures/veo-quick-proof/google-api-contracts.json): Cloud Billing v1 has ONLY services.list and services.skus.list (no service GET);
// Model Garden publisher-model GET exists only in aiplatform v1beta1 and is DISCOVERY metadata, not a generation prerequisite; the generation permission is tested with projects.testIamPermissions (read-only).
const BILLING_SERVICE_ID = 'C7E2-9256-1C43', FAST_SKU = /^Veo 3(?:\.1)? Fast\b/i, UNITS = /^(s|second|seconds|count|request)$/i, PUBLISHED_MAX_USD = 0.15, INFERENCE_PERMISSION = 'aiplatform.endpoints.predict';
// Sanitised Google error: HTTP status, google.rpc status, reason/domain/service from ErrorInfo, and a short message with emails and long numbers redacted. Never headers, tokens or bodies.
async function googleError(r) { let j = null; try { j = await r.json(); } catch { /* non-JSON body */ } const e = j && j.error ? j.error : {}; const info = (e.details || []).find((d) => d && d.reason) || {}; const msg = String(e.message || '').replace(/[\w.+-]+@[\w.-]+/g, '<email>').replace(/\d{6,}/g, '<n>').replace(/\s+/g, ' ').slice(0, 180);
  return `HTTP ${r.status}${e.status ? ` ${e.status}` : ''}${info.reason ? ` reason=${info.reason}` : ''}${info.domain ? ` domain=${info.domain}` : ''}${info.metadata && info.metadata.service ? ` service=${info.metadata.service}` : ''}${msg ? ` :: ${msg}` : ''}`; }
function gget(ctx) { return async (u, what) => { const r = await ctx.fetchImpl(u, { headers: { authorization: `Bearer ${await ctx.token()}` } }); if (!r.ok) throw new Error(`${what}: ${await googleError(r)}`); return r.json(); }; }
async function skuCheck(ctx) {
  const j = gget(ctx); const services = []; let tok = '', n = 0; do { const r = await j(`https://cloudbilling.googleapis.com/v1/services?pageSize=5000${tok ? `&pageToken=${encodeURIComponent(tok)}` : ''}`, 'billing services.list'); services.push(...(r.services || [])); tok = r.nextPageToken || ''; n++; } while (tok && n < 50);
  const svc = services.find((x) => x.serviceId === BILLING_SERVICE_ID); if (!svc || svc.displayName !== 'Vertex AI') throw new Error(`Vertex AI billing service ${BILLING_SERVICE_ID} not found among ${services.length} services`);
  const skus = []; tok = ''; let pages = 0; do { const r = await j(`https://cloudbilling.googleapis.com/v1/${svc.name}/skus?currencyCode=USD&pageSize=5000${tok ? `&pageToken=${encodeURIComponent(tok)}` : ''}`, 'billing skus.list'); skus.push(...(r.skus || [])); tok = r.nextPageToken || ''; pages++; } while (tok && pages < 50);
  const hit = skus.filter((x) => FAST_SKU.test((x.description || '').trim()) && !/4k/i.test(x.description)).map((x) => { const pe = x.pricingInfo?.[0]?.pricingExpression || {}; const r = pe.tieredRates?.slice(-1)[0]?.unitPrice || {}; return { id: x.skuId, desc: x.description, unit: pe.usageUnit || '', cur: r.currencyCode || '', usd: Number(r.units || 0) + Number(r.nanos || 0) / 1e9, audio: /audio/i.test(x.description) }; });
  if (!hit.length) throw new Error(`no Veo (3/3.1) Fast SKU found in ${skus.length} catalogue SKUs over ${pages} page(s): price NOT verified`);
  for (const h of hit) { if (h.cur !== 'USD') throw new Error(`SKU ${h.id} is not priced in USD: stop`); if (!UNITS.test(h.unit)) throw new Error(`SKU ${h.id} has an unexpected billing unit "${h.unit}": stop`); if (!(h.usd > 0) || h.usd > PUBLISHED_MAX_USD) throw new Error(`SKU ${h.id} price ${h.usd} is outside the published range: stop`); }
  const maxUsd = Math.max(...hit.map((h) => h.usd)); return { hit, maxUsd, pages, total: skus.length, boundUsd: maxUsd * SECONDS + STATUS_BOUND_USD * MAX_POLLS };
}
async function inferenceCheck(ctx) { // generation permission for THIS identity on THIS project (the identity the adapter will use), read-only; plus whether the API is enabled
  const t = await ctx.token(); const r = await ctx.fetchImpl(`https://cloudresourcemanager.googleapis.com/v1/projects/${PROJECT}:testIamPermissions`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: JSON.stringify({ permissions: [INFERENCE_PERMISSION] }) });
  if (!r.ok) throw new Error(`projects.testIamPermissions: ${await googleError(r)}`); const granted = ((await r.json()).permissions || []).includes(INFERENCE_PERMISSION); if (!granted) throw new Error(`the signed-in identity does NOT hold ${INFERENCE_PERMISSION} on ${PROJECT} (generation would be refused; granting a role such as Vertex AI User needs your separate approval)`);
  let api = 'unknown'; try { const s = await gget(ctx)(`https://serviceusage.googleapis.com/v1/projects/${PROJECT}/services/aiplatform.googleapis.com`, 'serviceusage services.get'); api = s.state; } catch (e) { return { api: `not readable (${e.message})` }; } if (api !== 'ENABLED') throw new Error(`aiplatform.googleapis.com state is ${api}: enabling it needs your separate approval`); return { api };
}
async function modelMetadata(ctx) { const m = await gget(ctx)('https://aiplatform.googleapis.com/v1beta1/publishers/google/models/veo-3.1-fast-generate-001', 'Model Garden publishers.models.get (v1beta1)'); return { name: m.name, versionId: m.versionId, launchStage: m.launchStage }; }
async function bucketCheck(ctx, prefix) {
  if (!/^gs:\/\/[a-z0-9][a-z0-9._-]{1,220}\/(?:[^/]+\/)*$/.test(prefix || '')) throw new Error('the deployed API has no valid VIDEO_PROVIDER_OUTPUT_STORAGE_URI');
  const bucket = prefix.slice(5).split('/')[0]; const b = await gget(ctx)(`https://storage.googleapis.com/storage/v1/b/${bucket}?fields=iamConfiguration,location`, 'storage buckets.get'); const pap = b.iamConfiguration?.publicAccessPrevention; const ubla = b.iamConfiguration?.uniformBucketLevelAccess?.enabled;
  if (pap !== 'enforced' || ubla !== true) throw new Error('output bucket is not private (public access prevention must be enforced and uniform access on): stop'); return { bucket, location: b.location };
}
async function quotaInfo(ctx) { // informational ONLY: a Veo-named metric or nothing. AutoML, Gemini and other video-input quotas are NOT Veo generation quota and are never reported as such.
  const j = gget(ctx); const out = []; let tok = '', n = 0; do { const r = await j(`https://serviceusage.googleapis.com/v1beta1/projects/${PROJECT}/services/aiplatform.googleapis.com/consumerQuotaMetrics?pageSize=500${tok ? `&pageToken=${encodeURIComponent(tok)}` : ''}`, 'serviceusage consumerQuotaMetrics.list'); out.push(...(r.metrics || [])); tok = r.nextPageToken || ''; n++; } while (tok && n < 20);
  return out.filter((m) => /\bveo\b/i.test(`${m.displayName} ${m.metric}`)).map((m) => `${m.displayName}: ${m.consumerQuotaLimits?.[0]?.quotaBuckets?.[0]?.effectiveLimit ?? '?'} ${m.unit || ''}`.trim());
}
function marker(home) { return path.join(home, '.bg-private', 'veo-quick-proof-attempt.json'); }
function readMarker(home) { try { return JSON.parse(fs.readFileSync(marker(home), 'utf8')); } catch { return null; } }
function writeMarker(home, m) { const f = marker(home), t = `${f}.tmp`; fs.writeFileSync(t, JSON.stringify(m, null, 1), { mode: 0o600 }); fs.renameSync(t, f); }

function guard(home, ctx, { allowSubmit }) { // the local dispatch admission handed to the EXISTING transport: one submit ever, paced and bounded polls, nothing else
  let last = 0; return async (operation, dispatch) => {
    const m = readMarker(home); if (!m) throw new Error('no attempt marker');
    if (operation.includes('.submit.')) {
      if (!allowSubmit || m.state !== 'approved' || m.operation) throw new Error('submit refused: already attempted or not approved');
      if (operation !== 'vertex.video.veo-3.1-fast-generate-001.submit.4.720p.false') throw new Error('submit refused: unexpected request shape');
      writeMarker(home, { ...m, state: 'submit_sent_unconfirmed', submit_at: new Date(ctx.now()).toISOString() }); return dispatch();
    }
    if (operation.includes('.reconcile.')) {
      if ((m.polls || 0) >= MAX_POLLS) throw new Error('poll limit reached'); const wait = last ? POLL_MIN_MS - (ctx.now() - last) : 0; if (wait > 0) await ctx.sleep(wait); last = ctx.now();
      writeMarker(home, { ...m, polls: (m.polls || 0) + 1 }); return dispatch();
    }
    throw new Error('operation refused');
  };
}
async function download(ctx, home, uri, runId, log) {
  const [, bucket, obj] = /^gs:\/\/([^/]+)\/(.+)$/.exec(uri); const r = await ctx.fetchImpl(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(obj)}?alt=media`, { headers: { authorization: `Bearer ${await ctx.token()}` } });
  if (!r.ok) throw new Error(`download failed: ${await googleError(r)}. The generated file is safe in the private bucket; fetch it with: gcloud storage cp ${uri} ~/.bg-private/veo-quick-proof/`); const buf = Buffer.from(await r.arrayBuffer()); const dir = path.join(home, '.bg-private', 'veo-quick-proof'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, `fonzo-veo-${runId}.mp4`); fs.writeFileSync(f, buf, { mode: 0o600 }); const ftyp = buf.slice(4, 8).toString() === 'ftyp';
  log(`DOWNLOADED ${f} (${buf.length} bytes, sha256 ${sha(buf).slice(0, 16)}, mp4 container signature: ${ftyp ? 'yes' : 'NO'})`); return { f, ftyp, size: buf.length };
}
async function pollLoop(ctx, home, provider, m, log) {
  for (;;) {
    const cur = readMarker(home); if ((cur.polls || 0) >= MAX_POLLS) { log(`STOP: still pending after ${MAX_POLLS} observations. Nothing resubmitted. Resume later (poll only):  node scripts/video/veo-quick-proof.js resume`); return { ok: false, state: 'pending' }; }
    const r = await provider.poll({ provider_job_id: cur.operation, quality: 'normal', aspect_ratio: '9:16', duration_seconds: SECONDS });
    if (r.status === 'processing') { log(`status: processing (observation ${(readMarker(home).polls)})`); continue; }
    if (r.status === 'failed') { writeMarker(home, { ...readMarker(home), state: 'provider_failed' }); log('PROVIDER FAILED the operation (no automatic retry; no second submit).'); return { ok: false, state: 'provider_failed' }; }
    const d = await download(ctx, home, r.asset_source.location, m.run_id, log); writeMarker(home, { ...readMarker(home), state: d.ftyp ? 'completed_downloaded' : 'completed_unverified', output: path.basename(d.f), bytes: d.size }); return { ok: d.ftyp, state: 'completed', file: d.f };
  }
}
async function run({ mode, env = process.env, home = os.homedir(), log = console.log, ...inject }) {
  const ctx = { ...defaults, ...inject }; const transportFor = (g) => new GoogleVertexRestTransport({ accessTokenProvider: ctx.token, fetchImpl: ctx.fetchImpl, dispatchAdmission: g });
  if (mode === 'resume') {
    const m = readMarker(home); if (!m || !m.operation) throw new Error('nothing to resume (no recorded operation); a new submit is never made by resume'); if (['completed_downloaded', 'provider_failed'].includes(m.state)) throw new Error(`already ${m.state}`);
    const provider = new GoogleVertexVeoProvider({ projectId: PROJECT, outputStorageUri: m.output_prefix, transport: transportFor(guard(home, ctx, { allowSubmit: false })) }); return pollLoop(ctx, home, provider, m, log);
  }
  if (!['check', 'run'].includes(mode)) throw new Error('usage: veo-quick-proof.js check|run|resume');
  const p = loadPrompt(home, log); const existing = readMarker(home);
  log(`attempt marker: ${existing ? `PRESENT (state ${existing.state}) — run is refused` : 'absent'}`);
  const fails = []; const step = async (name, fn) => { try { const r = await fn(); log(`PASS  ${name}`); return r; } catch (e) { fails.push(name); log(`FAIL  ${name}: ${e.message}`); return null; } };
  const sku = await step('price (billing catalogue)', async () => { const k = await skuCheck(ctx); log(`catalogue: ${k.total} SKUs over ${k.pages} page(s)`); for (const h of k.hit) log(`  SKU ${h.id}  ${h.desc}  [unit ${h.unit}, ${h.cur}]  ${h.usd}${h.audio ? '  (audio SKU: included only to raise the bound)' : ''}`); log(`  bound: highest included price USD ${k.maxUsd} assumed PER SECOND x ${SECONDS} s + ${MAX_POLLS} status bounds of USD ${STATUS_BOUND_USD} = USD ${k.boundUsd.toFixed(2)} (treated 1:1 as GBP) vs cap GBP ${CAP_GBP}`); if (k.boundUsd > CAP_GBP) throw new Error('spend bound exceeds the cap'); log('  NOTE: the catalogue has no Veo 3.1-named SKU; the model->SKU mapping is confirmed from the billing line after the run.'); return k; });
  await step('generation permission and API (read-only IAM test for the signed-in identity)', async () => { const r = await inferenceCheck(ctx); log(`  ${INFERENCE_PERMISSION} on ${PROJECT}: granted; aiplatform.googleapis.com: ${r.api}`); });
  const prefix = await ctx.outputPrefix().catch(() => null); const b = await step('private output bucket', async () => { const r = await bucketCheck(ctx, prefix); log(`  bucket ${r.bucket} (public access prevention enforced, uniform access on, ${r.location}); prefix hash ${sha(prefix).slice(0, 8)}`); return r; });
  try { const m = await modelMetadata(ctx); log(`INFO  Model Garden metadata (v1beta1, discovery only): ${m.name} version ${m.versionId} (${m.launchStage})`); } catch (e) { log(`INFO  Model Garden metadata not available (${e.message}); this is discovery only and is not a generation prerequisite`); }
  if (b) { try { const pol = await gget(ctx)(`https://storage.googleapis.com/storage/v1/b/${b.bucket}/iam`, 'storage buckets.getIamPolicy'); const ok = (pol.bindings || []).some((x) => /storage\.(objectAdmin|objectCreator|admin|legacyBucketWriter)$/.test(x.role) && (x.members || []).some((m) => /gcp-sa-aiplatform/.test(m))); log(ok ? 'INFO  Vertex AI service agent has a write role on the bucket: yes' : 'INFO  Vertex AI service agent write role NOT VISIBLE in the bucket policy (UNVERIFIED; a failure would arrive as the single submit response)'); } catch (e) { log(`INFO  bucket IAM policy not readable (${e.message}): write access UNVERIFIED`); } }
  try { const q = await quotaInfo(ctx); log(q.length ? `INFO  Veo-named quota metrics (informational): ${q.join('; ')}` : 'INFO  Veo generation quota: NOT VERIFIED (no Veo-named metric readable; other video/AutoML/Gemini metrics are deliberately not used; Vertex AI gives no pre-submit reservation, a quota refusal arrives as the single submit response and is final)'); } catch (e) { log(`INFO  quota not readable (${e.message})`); }
  log('Server-side spend enforcement does not exist for this standalone path: exposure is limited by ONE operation of 4 s, 1 sample, 720p, no audio plus the local admission checks.');
  if (fails.length) throw new Error(`preflight FAILED: ${fails.join('; ')} (nothing was submitted)`);
  if (mode === 'check') { log('CHECK ONLY: nothing was submitted. The paid command requires VEO_APPROVAL_URL, VEO_CONFIRM_SHA8 (prompt hash prefix) and VEO_CONFIRM=SPEND-ONE-4S-VIDEO.'); return { ok: true, sent: false }; }
  if (existing) throw new Error('an attempt marker exists: this proof is single-attempt'); if (!APPROVAL_RE.test(env.VEO_APPROVAL_URL || '')) throw new Error('VEO_APPROVAL_URL must be the founder approval comment URL in #191');
  if (env.VEO_CONFIRM_SHA8 !== p.h.slice(0, 8) || env.VEO_CONFIRM !== 'SPEND-ONE-4S-VIDEO') throw new Error('confirmation does not match the prompt hash or the required phrase');
  const runId = ctx.runId(); const outPrefix = `${prefix}veo-quick-proof/${runId}/`;
  fs.mkdirSync(path.join(home, '.bg-private'), { recursive: true, mode: 0o700 }); const fd = fs.openSync(marker(home), 'wx', 0o600); fs.closeSync(fd);
  const m = { state: 'approved', run_id: runId, approval: env.VEO_APPROVAL_URL, prompt_h8: p.h.slice(0, 8), output_prefix: outPrefix, bound_usd: Number(sku.boundUsd.toFixed(4)), created: new Date(ctx.now()).toISOString(), polls: 0 }; writeMarker(home, m);
  const provider = new GoogleVertexVeoProvider({ projectId: PROJECT, outputStorageUri: outPrefix, transport: transportFor(guard(home, ctx, { allowSubmit: true })) });
  let sub; try { sub = await provider.submit({ prompt: p.prompt, ...REQUEST, metadata: {} }); } catch (e) { writeMarker(home, { ...readMarker(home), state: 'submit_failed_or_uncertain', error: e.name || 'error' }); log(`SUBMIT did not return an operation (${e.name || e.message}). No retry is made. Check the Vertex AI operations/billing for an unconfirmed operation before any decision.`); return { ok: false, state: 'submit_uncertain' }; }
  writeMarker(home, { ...readMarker(home), state: 'submitted', operation: sub.provider_job_id }); log(`SUBMITTED one operation (id hash ${sha(sub.provider_job_id).slice(0, 8)}). Polling every >=25 s, at most ${MAX_POLLS}.`);
  return pollLoop(ctx, home, provider, readMarker(home), log);
}
module.exports = { run, skuCheck, guard, CAP_GBP, MAX_POLLS, POLL_MIN_MS, REQUEST };
if (require.main === module) run({ mode: process.argv[2] }).then((r) => { process.exitCode = r.ok ? 0 : 1; }).catch((e) => { console.error(`STOP: ${e.message}`); process.exitCode = 1; });
