'use strict';
// BG-VIDEO-QUALITY-20261201 — ONE bounded, read-only observation of the EXISTING operation recorded by the standalone proof, to capture the real fetchPredictOperation response SCHEMA.
// Never submits. Never modifies the attempt marker (preserved). Uses the existing transport + (corrected) adapter for exactly one status call, counted in a SEPARATE file against the remaining observation budget.
// Prints and stores structure only: key names, types, booleans, counts. No operation id, URI, bucket, prompt, token or provider text is printed or stored.
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os'); const { execFile } = require('node:child_process');
const { GoogleVertexRestTransport, GoogleVertexVeoProvider } = require('../../src/video-generation/googleVeoProvider');
const TOTAL_BUDGET = 20, PROJECT = 'bizgenie-backend';
const token = () => new Promise((res, rej) => execFile('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8', timeout: 60_000 }, (e, o) => (e ? rej(new Error('gcloud token failed')) : res(o.trim()))));
const type = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const shape = (v, depth = 0) => (v && typeof v === 'object' && depth < 4 ? (Array.isArray(v) ? { _array: v.length, _item: v.length ? shape(v[0], depth + 1) : null } : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x, depth + 1)]))) : type(v));
async function run({ home = os.homedir(), fetchImpl = globalThis.fetch, accessToken = token, log = console.log } = {}) {
  const dir = path.join(home, '.bg-private'); const mk = path.join(dir, 'veo-quick-proof-attempt.json'); const dg = path.join(dir, 'veo-quick-proof-diagnostics.json');
  const m = JSON.parse(fs.readFileSync(mk, 'utf8')); if (!m.operation || !m.output_prefix) throw new Error('the attempt marker has no recorded operation');
  const d = fs.existsSync(dg) ? JSON.parse(fs.readFileSync(dg, 'utf8')) : { observations: 0 }; const used = (m.polls || 0) + d.observations; if (used >= TOTAL_BUDGET) throw new Error(`observation budget exhausted (${used}/${TOTAL_BUDGET})`);
  fs.writeFileSync(dg, JSON.stringify({ observations: d.observations + 1, at: new Date().toISOString() }), { mode: 0o600 }); // counted BEFORE the call
  let seen = null, called = 0;
  const admission = async (operation, dispatch) => { if (!operation.includes('.reconcile.') || ++called > 1) throw new Error('only one status observation is allowed'); return dispatch(); };
  const real = new GoogleVertexRestTransport({ accessTokenProvider: accessToken, fetchImpl, dispatchAdmission: admission });
  const transport = { post: async (u, b) => { const r = await real.post(u, b); seen = r && Object.hasOwn(r, 'payload') ? r.payload : r; return r; } };
  const provider = new GoogleVertexVeoProvider({ projectId: PROJECT, outputStorageUri: m.output_prefix, transport });
  let verdict; try { const r = await provider.poll({ provider_job_id: m.operation, quality: 'normal', aspect_ratio: '9:16', duration_seconds: 4 }); verdict = `corrected adapter result: ${r.status}`; } catch (e) { verdict = `corrected adapter REJECTED: ${e.code || e.name}`; }
  const p = seen && typeof seen === 'object' ? seen : {}; const res = p.response && typeof p.response === 'object' ? p.response : null; const vids = res && Array.isArray(res.videos) ? res.videos : [];
  const out = { captured_at: new Date().toISOString(), top_level_keys: Object.keys(p).sort(), schema: shape(p), done_present: Object.hasOwn(p, 'done'), done_type: type(p.done), done_value: p.done === undefined ? null : p.done, name_matches_recorded: p.name === m.operation, has_error: p.error !== undefined, error_code_numeric: p.error ? p.error.code : null,
    response_keys: res ? Object.keys(res).sort() : null, videos_count: vids.length, video_keys: vids[0] && typeof vids[0] === 'object' ? Object.keys(vids[0]).sort() : null, gcsUri_under_recorded_prefix: vids[0] ? String(vids[0].gcsUri || '').startsWith(m.output_prefix) : null, gcsUri_ends_mp4: vids[0] ? /\.mp4$/.test(String(vids[0].gcsUri || '')) : null, mimeType: vids[0] ? vids[0].mimeType ?? null : null, raiMediaFilteredCount: res ? res.raiMediaFilteredCount ?? null : null, verdict };
  const f = path.join(dir, 'veo-response-schema.captured.json'); fs.writeFileSync(f, JSON.stringify(out, null, 1), { mode: 0o600 });
  log(JSON.stringify(out, null, 1)); log(`observations used: ${used + 1}/${TOTAL_BUDGET}; sanitised schema saved to ${f}; marker untouched; nothing submitted.`); return out;
}
module.exports = { run, shape };
if (require.main === module) run().then(() => { process.exitCode = 0; }).catch((e) => { console.error(`STOP: ${e.message}`); process.exitCode = 1; });
