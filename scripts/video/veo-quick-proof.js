'use strict';
// BG-VIDEO-QUICK-PROOF-01 — isolated, single-attempt proof of the EXISTING Veo adapter (src/video-generation/googleVeoProvider.js). Not the hosted pipeline.
// No database, no worker, no Cloud Run change, no Fonzo/Fairway record. Modes: check (read-only), run (ONE paid submit), resume (poll/download only, never submits).
// Fixed: project bizgenie-backend, us-central1, veo-3.1-fast-generate-001 (quality "normal"), 4 s, 9:16, 720p, no audio, sampleCount 1. Nothing here is configurable except the prompt file.
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { createHash } = require('node:crypto'); const { execFile } = require('node:child_process');
const { GoogleVertexRestTransport, GoogleVertexVeoProvider } = require('../../src/video-generation/googleVeoProvider');
const PROJECT = 'bizgenie-backend', APPROVED_API_SERVICE = 'bizgenie-api-staging', REGION = 'europe-west1';
const CAP_GBP = 5, POLL_MIN_MS = 25_000, MAX_POLLS = 20, STATUS_BOUND_USD = 0.01, SECONDS = 4, MAX_SKU_USD = 0.5;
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
async function skuCheck(ctx) { // authoritative price from the Cloud Billing catalogue, read-only. Conservative: the highest non-4k Veo 3.1 Fast unit price is assumed to be PER SECOND.
  const t = await ctx.token(); const H = { authorization: `Bearer ${t}` }; const j = async (u) => { const r = await ctx.fetchImpl(u, { headers: H }); if (!r.ok) throw new Error(`catalogue request failed (${r.status})`); return r.json(); };
  const svc = (await j('https://cloudbilling.googleapis.com/v1/services?pageSize=5000')).services.find((s) => s.displayName === 'Vertex AI'); if (!svc) throw new Error('Vertex AI billing service not found');
  const skus = []; let tok = ''; do { const r = await j(`https://cloudbilling.googleapis.com/v1/${svc.name}/skus?currencyCode=USD&pageSize=5000${tok ? `&pageToken=${tok}` : ''}`); skus.push(...(r.skus || [])); tok = r.nextPageToken || ''; } while (tok);
  const hit = skus.filter((s) => /veo\s*3\.1\s*fast/i.test(s.description) && !/4k/i.test(s.description)).map((s) => { const pe = s.pricingInfo?.[0]?.pricingExpression || {}; const r = pe.tieredRates?.slice(-1)[0]?.unitPrice || {}; return { id: s.skuId, desc: s.description, unit: pe.usageUnitDescription || pe.usageUnit, usd: Number(r.units || 0) + Number(r.nanos || 0) / 1e9 }; });
  if (!hit.length) throw new Error('no Veo 3.1 Fast SKU found: price NOT verified'); const maxUsd = Math.max(...hit.map((h) => h.usd)); if (!(maxUsd > 0) || maxUsd > MAX_SKU_USD) throw new Error('catalogue price outside the sanity range: stop');
  return { hit, maxUsd, boundUsd: maxUsd * SECONDS + STATUS_BOUND_USD * MAX_POLLS };
}
async function modelCheck(ctx) { const r = await ctx.fetchImpl('https://us-central1-aiplatform.googleapis.com/v1/publishers/google/models/veo-3.1-fast-generate-001', { headers: { authorization: `Bearer ${await ctx.token()}` } }); if (!r.ok) throw new Error(`model access check failed (${r.status})`); const m = await r.json(); return { name: m.name, versionId: m.versionId, launchStage: m.launchStage }; }
async function bucketCheck(ctx, prefix) {
  if (!/^gs:\/\/[a-z0-9][a-z0-9._-]{1,220}\/(?:[^/]+\/)*$/.test(prefix || '')) throw new Error('the deployed API has no valid VIDEO_PROVIDER_OUTPUT_STORAGE_URI');
  const bucket = prefix.slice(5).split('/')[0]; const H = { authorization: `Bearer ${await ctx.token()}` };
  const b = await (await ctx.fetchImpl(`https://storage.googleapis.com/storage/v1/b/${bucket}?fields=iamConfiguration,location`, { headers: H })).json(); const pap = b.iamConfiguration?.publicAccessPrevention; const ubla = b.iamConfiguration?.uniformBucketLevelAccess?.enabled;
  if (pap !== 'enforced' || ubla !== true) throw new Error('output bucket is not private (public access prevention must be enforced and uniform access on): stop'); return { bucket, location: b.location };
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
  if (!r.ok) throw new Error(`download failed (${r.status})`); const buf = Buffer.from(await r.arrayBuffer()); const dir = path.join(home, '.bg-private', 'veo-quick-proof'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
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
  const sku = await skuCheck(ctx); for (const h of sku.hit) log(`SKU ${h.id}  ${h.desc}  [${h.unit}]  USD ${h.usd}`);
  const boundGbp = sku.boundUsd; log(`price: highest non-4k Veo 3.1 Fast SKU USD ${sku.maxUsd} assumed PER SECOND x ${SECONDS} s + ${MAX_POLLS} status bounds of USD ${STATUS_BOUND_USD} = USD ${sku.boundUsd.toFixed(2)} (treated 1:1 as GBP, conservative) <= cap GBP ${CAP_GBP}: ${boundGbp <= CAP_GBP ? 'OK' : 'EXCEEDED'}`); if (boundGbp > CAP_GBP) throw new Error('spend bound exceeds the cap');
  const model = await modelCheck(ctx); log(`model access: ${model.name} version ${model.versionId} (${model.launchStage})`);
  const prefix = await ctx.outputPrefix(); const b = await bucketCheck(ctx, prefix); log(`output: private bucket ${b.bucket} (public access prevention enforced, uniform access on, ${b.location}); prefix hash ${sha(prefix).slice(0, 8)}`);
  log('Quota: Vertex AI does not expose a pre-submit quota reservation; a quota/permission refusal arrives as the single submit response and is final (no retry). Server-side spend enforcement does not exist for this standalone path: exposure is limited by ONE operation of 4 s, 1 sample, 720p, no audio.');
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
