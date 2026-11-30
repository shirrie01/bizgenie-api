#!/usr/bin/env node
'use strict';
// BG-A1-CAMPAIGN-403: safe execution wrapper for the ONE pinned founder campaign request through the A1 bridge.
// Why a wrapper: the first attempt returned 403 STAGING_WRITES_DISABLED-class refusals that cannot be told apart from outside (gate, identity and body-hash refusals share one code), and the request
// was serialised through a generated curl configuration whose backslash/escape handling can silently change the body (see test/a1-campaign-create-contract.test.js). This tool sends the body from
// memory with node (no curl configuration, no argv secrets), refuses to send anything whose canonical hash differs from the pin recorded at A1 prepare, records an attempt marker BEFORE sending,
// reads the campaign list before and after, and prints only sanitised outcomes (status, allow-listed error code, fingerprints) — never the token, ids, name, goal or response body.
// It never retries. The API is idempotent on the fixed key, and the baseline read must show zero campaigns before a send.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const KEY = 'bg-r2-founder-campaign-v1';
const CANONICAL_BASES = Object.freeze(['https://bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app', 'https://a1-dfd49116---bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app']);
const ORIGIN = 'https://bizgenie-studio-staging.pages.dev';
const COMMENT_RE = /^https:\/\/github\.com\/shirrie01\/bizgenie-api\/issues\/191#issuecomment-[0-9]+$/;
const CODES = new Set(['AUTHENTICATION_REQUIRED', 'ORIGIN_FORBIDDEN', 'STAGING_WRITES_DISABLED', 'RESOURCE_NOT_AVAILABLE', 'PRIVATE_API_UNAVAILABLE', 'BRIDGE_RATE_LIMITED', 'STUDIO_BRIDGE_TIMEOUT', 'VALIDATION_ERROR', 'JSON_REQUIRED', 'BRIDGE_REQUEST_TOO_LARGE', 'SERVER_HEADERS_FORBIDDEN']);
const h8 = (v) => crypto.createHash('sha256').update(v).digest('hex').slice(0, 8);
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

// Same canonical form as src/campaigns/schema.js (keys sorted recursively, JSON string escaping, UTF-8).
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
const bodyHash = (body) => sha256(canonical(body));
const tokenShapeProblems = (t) => {
  const bad = []; if (typeof t !== 'string' || !t) return ['empty'];
  if (t.length > 8192) bad.push('too_long'); if (/\s/.test(t)) bad.push('has_whitespace'); if (/["'\\]/.test(t)) bad.push('has_quote_or_backslash'); if (/^bearer/i.test(t)) bad.push('starts_with_Bearer');
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t)) bad.push('not_three_base64url_parts');
  if (!bad.length) { for (const [i, s] of t.split('.').slice(0, 2).entries()) { try { const j = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); if (!j || typeof j !== 'object' || Array.isArray(j) || (i === 0 && typeof j.alg !== 'string')) bad.push(i ? 'payload_not_object' : 'header_not_object_with_alg'); } catch { bad.push(i ? 'payload_not_json' : 'header_not_json'); } } }
  return bad;
};

function realTransport({ url, method, headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); const lib = require(u.protocol === 'https:' ? 'node:https' : 'node:http');
    const req = lib.request({ protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method, headers: { ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) }, timeout: timeoutMs }, (res) => {
      const chunks = []; let size = 0; res.on('data', (c) => { size += c.length; if (size <= 262144) chunks.push(c); }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('TIMEOUT'))); req.on('error', (e) => reject(e)); if (body) req.write(body); req.end();
  });
}
const classify = (res) => { let code = null; try { const j = JSON.parse(res.text); const c = j && j.error && j.error.code; code = typeof c === 'string' && CODES.has(c) ? c : (c ? '(other)' : null); } catch { code = res.text ? '(non-JSON)' : null; } return code; };

// mode: 'check' (everything except the POST) | 'create'
async function run({ env = process.env, mode = 'check', log = console.log, transport = realTransport, allowedBases = CANONICAL_BASES, home = require('node:os').homedir(), now = () => new Date() } = {}) {
  const fail = (m) => { log('STOP: ' + m); return { ok: false, sent: false }; };
  const priv = path.join(home, '.bg-private'); const statePath = path.join(priv, 'a1-state.json'); const markerPath = path.join(priv, 'a1-campaign-create-attempt.json');
  const base = env.A1_BASE_URL || ''; if (!allowedBases.includes(base)) return fail('A1_BASE_URL is not one of the pinned A1 bridge origins');
  const bad = tokenShapeProblems(env.T); if (bad.length) return fail(`token shape check FAILED (${bad.join(' ')}): the token was NOT sent anywhere`);
  let state; try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { return fail('the A1 state file is missing or unreadable'); }
  if (!/^[a-f0-9]{64}$/.test(state.bodySha256 || '') || !state.fonzoTenantH || !state.fonzoProjectH || !state.fonzoBrandH) return fail('the A1 state lacks the pinned body hash or the Fonzo fingerprints');
  const ids = { tenant_id: env.A1_TENANT_ID, project_id: env.A1_PROJECT_ID, brand_id: env.A1_BRAND_ID };
  if (Object.values(ids).some((v) => typeof v !== 'string' || !v) || h8(ids.tenant_id) !== state.fonzoTenantH || h8(ids.project_id) !== state.fonzoProjectH || h8(ids.brand_id) !== state.fonzoBrandH) return fail('the entered tenant/project/brand do not match the fingerprints recorded at A1 prepare: nothing was sent');
  const body = { ...ids, name: env.A1_NAME, goal: env.A1_GOAL, display_timezone: env.A1_TZ, idempotency_key: KEY };
  if (Object.values(body).some((v) => typeof v !== 'string' || !v.trim() || (typeof v.isWellFormed === 'function' && !v.isWellFormed()))) return fail('the campaign name, goal and timezone must be non-empty, well-formed text');
  const pinMatch = bodyHash(body) === state.bodySha256;
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  // The hash is over the parsed value, so re-parsing the exact bytes that would be sent must give the same hash (proves serialisation cannot change the body).
  const reparsedMatch = bodyHash(JSON.parse(bytes.toString('utf8'))) === state.bodySha256;
  log(`pinned body hash (first 8): ${state.bodySha256.slice(0, 8)} | this body: ${bodyHash(body).slice(0, 8)} | MATCH: ${pinMatch ? 'yes' : 'NO'} | serialised bytes re-parse to the pin: ${reparsedMatch ? 'yes' : 'NO'} | request bytes sha (first 8): ${sha256(bytes).slice(0, 8)} | key: ${KEY}`);
  if (!pinMatch || !reparsedMatch) return fail('this body does not hash to the approved pin: nothing was sent (check the exact name, goal and timezone text and Unicode normalisation)');
  const headers = (extra = {}) => ({ authorization: 'Bearer ' + env.T, origin: ORIGIN, ...extra });
  const list = async () => {
    const q = new URLSearchParams({ tenant_id: ids.tenant_id, project_id: ids.project_id });
    const r = await transport({ url: `${base}/customer/campaigns?${q}`, method: 'GET', headers: headers(), timeoutMs: 20000 });
    if (r.status !== 200) return { ok: false, status: r.status, code: classify(r) };
    try { const j = JSON.parse(r.text); if (!Array.isArray(j.campaigns)) return { ok: false, status: r.status, code: '(shape)' }; return { ok: true, campaigns: j.campaigns }; } catch { return { ok: false, status: r.status, code: '(non-JSON)' }; }
  };
  let before; try { before = await list(); } catch { return fail('the baseline campaign read could not be completed: nothing was sent'); }
  if (!before.ok) return fail(`the baseline campaign read returned HTTP ${before.status} ${before.code || ''}: nothing was sent`);
  log(`baseline: campaigns in the Fonzo scope = ${before.campaigns.length}`);
  if (before.campaigns.length !== 0) return fail('a campaign already exists in this scope: do NOT create another; verify it independently instead');
  if (mode !== 'create') { log('CHECK ONLY: the body matches the pin and the baseline is empty; nothing was sent'); return { ok: true, sent: false }; }
  if (!COMMENT_RE.test(env.A1_APPROVAL_URL || '')) return fail('A1_APPROVAL_URL must be the founder approval comment URL in #191 for THIS attempt');
  fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
  const attempt = { attempt_id: crypto.randomBytes(6).toString('hex'), approval: env.A1_APPROVAL_URL, started_at: now().toISOString(), base: new URL(base).host, body_h8: state.bodySha256.slice(0, 8), request_bytes_h8: sha256(bytes).slice(0, 8), state: 'in_flight' };
  let fd; try { fd = fs.openSync(markerPath, 'wx', 0o600); } catch { let prior = {}; try { prior = JSON.parse(fs.readFileSync(markerPath, 'utf8')); } catch {} return fail(`an attempt marker already exists (state: ${prior.state || 'unknown'}, http: ${prior.http_status || 'n/a'}, code: ${prior.error_code || 'n/a'}): archive it deliberately after reading it, then obtain a new founder approval for a new attempt`); }
  fs.writeSync(fd, JSON.stringify(attempt)); fs.closeSync(fd);
  const finish = (patch) => { fs.writeFileSync(markerPath, JSON.stringify({ ...attempt, ...patch, finished_at: now().toISOString() }), { mode: 0o600 }); };
  let res; try { res = await transport({ url: `${base}/customer/campaigns`, method: 'POST', headers: headers({ 'content-type': 'application/json' }), body: bytes, timeoutMs: 30000 }); }
  catch (e) { finish({ state: 'unknown_transport_error', error_code: e && e.message === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK' }); log('POST: transport failure: the outcome is UNKNOWN. Do not retry; read the campaign list first.'); const after = await list().catch(() => null); log(`readback: ${after && after.ok ? `campaigns = ${after.campaigns.length}` : 'unavailable'}`); return { ok: false, sent: true, outcome: 'unknown' }; }
  const code = classify(res); log(`POST /customer/campaigns -> HTTP ${res.status}${code ? ' code=' + code : ''}`);
  let created = null; if (res.status === 201) { try { const j = JSON.parse(res.text); created = j && j.campaign; fs.writeFileSync(path.join(priv, 'a1-campaign-create-response.json'), res.text, { mode: 0o600 }); } catch {} }
  const after = await list().catch(() => null);
  const exact = after && after.ok ? after.campaigns.filter((c) => c && c.name === body.name && c.goal === body.goal && c.display_timezone === body.display_timezone && c.tenant_id === ids.tenant_id && c.project_id === ids.project_id && c.brand_id === ids.brand_id) : [];
  log(`readback: campaigns = ${after && after.ok ? after.campaigns.length : 'unavailable'} | exactly one matching the approved body: ${after && after.ok ? (exact.length === 1 ? 'yes' : 'no') : 'unknown'}${exact.length === 1 && exact[0].campaign_id ? ' | campaign id (first 8): ' + String(exact[0].campaign_id).slice(0, 8) : ''}`);
  finish({ state: res.status === 201 ? 'created' : 'refused_or_failed', http_status: res.status, error_code: code, campaigns_after: after && after.ok ? after.campaigns.length : null });
  return { ok: res.status === 201 && exact.length === 1, sent: true, status: res.status, code, created: !!created };
}

if (require.main === module) {
  const mode = process.argv[2] === 'create' ? 'create' : 'check';
  run({ mode }).then((r) => process.exit(r.ok ? 0 : 1), () => { console.log('STOP: unexpected error; nothing further was sent'); process.exit(1); });
}
module.exports = { run, canonical, bodyHash, tokenShapeProblems, CANONICAL_BASES, KEY };
