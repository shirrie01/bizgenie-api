#!/usr/bin/env node
'use strict';
// BG-A1-CAMPAIGN-403: safe execution wrapper for the ONE pinned founder campaign request through the A1 bridge (modes: check | create | archive).
// The first attempt returned 403 STAGING_WRITES_DISABLED; its three possible causes (gate, identity, body hash) share one code and the request had been serialised through a generated curl
// configuration (see test/a1-campaign-create-contract.test.js). This tool sends from memory with node (no curl configuration, no argv secrets), loads the existing private body file (the founder re-enters
// nothing), refuses to send anything whose canonical hash differs from the approved pin, refuses while EITHER unresolved attempt marker exists, writes its own marker BEFORE the single POST,
// reads the campaign list before and after, and prints only sanitised outcomes. It never retries. Live-state verification (revision, digest, traffic, API pin) is done separately by the runner
// (profile-deploy.sh verify-live) before this program is started.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const KEY = 'bg-r2-founder-campaign-v1';
const APPROVED_BODY_SHA256 = 'e6efb9c8ede23190651e72cd15d4053576126f0ae9d00e818239ac34bb9d14a6';
const MAIN_BASE = 'https://bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app';
const CANONICAL_BASES = Object.freeze([MAIN_BASE, 'https://a1-dfd49116---bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app']);
const ORIGIN = 'https://bizgenie-studio-staging.pages.dev';
const COMMENT_RE = /^https:\/\/github\.com\/shirrie01\/bizgenie-api\/issues\/191#issuecomment-[0-9]+$/;
const BODY_FILE = 'a1-campaign-body.private.json';
// The original failed attempt left the first marker; this wrapper writes the second. EITHER one blocks creation until it has been deliberately archived.
const MARKERS = Object.freeze({ legacy: 'a1-fonzo-campaign-attempt.json', current: 'a1-campaign-create-attempt.json' });
const BODY_KEYS = Object.freeze(['tenant_id', 'project_id', 'brand_id', 'name', 'goal', 'display_timezone', 'idempotency_key']);
const CODES = new Set(['AUTHENTICATION_REQUIRED', 'ORIGIN_FORBIDDEN', 'STAGING_WRITES_DISABLED', 'RESOURCE_NOT_AVAILABLE', 'PRIVATE_API_UNAVAILABLE', 'BRIDGE_RATE_LIMITED', 'STUDIO_BRIDGE_TIMEOUT', 'VALIDATION_ERROR', 'JSON_REQUIRED', 'BRIDGE_REQUEST_TOO_LARGE', 'SERVER_HEADERS_FORBIDDEN', 'HEADERS_FORBIDDEN']);
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const h8 = (v) => sha256(v).slice(0, 8);

// Same canonical form as src/campaigns/schema.js (keys sorted recursively, JSON string escaping, UTF-8).
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
const bodyHash = (body) => sha256(canonical(body));
function tokenShapeProblems(t) {
  const bad = []; if (typeof t !== 'string' || !t) return ['empty'];
  if (t.length > 8192) bad.push('too_long'); if (/\s/.test(t)) bad.push('has_whitespace'); if (/["'\\]/.test(t)) bad.push('has_quote_or_backslash'); if (/^bearer/i.test(t)) bad.push('starts_with_Bearer');
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t)) bad.push('not_three_base64url_parts');
  if (!bad.length) for (const [i, s] of t.split('.').slice(0, 2).entries()) { try { const j = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); if (!j || typeof j !== 'object' || Array.isArray(j) || (i === 0 && typeof j.alg !== 'string')) bad.push(i ? 'payload_not_object' : 'header_not_object_with_alg'); } catch { bad.push(i ? 'payload_not_json' : 'header_not_json'); } }
  return bad;
}
function realTransport({ url, method, headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); const lib = require(u.protocol === 'https:' ? 'node:https' : 'node:http');
    const req = lib.request({ protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method, headers: { ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) }, timeout: timeoutMs }, (res) => {
      const chunks = []; let size = 0; res.on('data', (c) => { size += c.length; if (size <= 262144) chunks.push(c); }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('TIMEOUT'))); req.on('error', (e) => reject(e)); if (body) req.write(body); req.end();
  });
}
// Sanitised evidence for ANY response: status, an allow-listed error code (or a class), size and a fingerprint of the bytes. Never the text.
function evidence(step, res) {
  let code = null; if (res.text) { try { const j = JSON.parse(res.text); const c = j && j.error && j.error.code; code = typeof c === 'string' ? (CODES.has(c) ? c : '(other)') : (c ? '(other)' : null); } catch { code = '(non-JSON)'; } }
  return { step, http_status: res.status, error_code: code, bytes: Buffer.byteLength(res.text || '', 'utf8'), body_h8: res.text ? h8(res.text) : null };
}
const fileInfo = (p) => { try { const b = fs.readFileSync(p); return { present: true, bytes: b.length, sha256: sha256(b), mode: fs.statSync(p).mode & 0o777 }; } catch (e) { return e && e.code === 'ENOENT' ? { present: false } : { present: true, unreadable: true }; } };

// mode: 'check' (no POST, markers only reported) | 'create' | 'archive'
async function run({ env = process.env, mode = 'check', log = console.log, transport = realTransport, allowedBases = CANONICAL_BASES, home = require('node:os').homedir(), now = () => new Date(), approvedBodySha256 = APPROVED_BODY_SHA256 } = {}) {
  const fail = (m) => { log('STOP: ' + m); return { ok: false, sent: false }; };
  const priv = path.join(home, '.bg-private'); const statePath = path.join(priv, 'a1-state.json'); const markerPaths = Object.fromEntries(Object.entries(MARKERS).map(([k, v]) => [k, path.join(priv, v)]));
  const markers = Object.fromEntries(Object.entries(markerPaths).map(([k, p]) => [k, fileInfo(p)]));
  const reportMarkers = () => { for (const [k, i] of Object.entries(markers)) log(`attempt marker ${MARKERS[k]}: ${i.present ? `PRESENT (sha256 first 8: ${i.unreadable ? 'unreadable' : i.sha256.slice(0, 8)}, ${i.bytes ?? '?'} bytes)` : 'absent'}`); };

  if (mode === 'archive') {
    reportMarkers();
    const which = env.A1_ARCHIVE_MARKER === 'current' ? 'current' : 'legacy'; const info = markers[which];
    if (!COMMENT_RE.test(env.A1_ARCHIVE_APPROVAL_URL || '')) return fail('A1_ARCHIVE_APPROVAL_URL must be the founder approval comment URL in #191 that authorises archiving THIS marker');
    if (!info.present || info.unreadable) return fail(`${MARKERS[which]} is not present: nothing to archive`);
    if (env.A1_ARCHIVE_CONFIRM_SHA8 !== info.sha256.slice(0, 8)) return fail('A1_ARCHIVE_CONFIRM_SHA8 must equal the first 8 hex characters of the marker\'s SHA-256 shown by campaign-check (it proves the marker was read before being archived)');
    const dir = path.join(priv, 'archive'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stamp = now().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); const dest = path.join(dir, `${MARKERS[which].replace(/\.json$/, '')}.${info.sha256.slice(0, 8)}.${stamp}.json`);
    const original = fs.readFileSync(markerPaths[which]);
    fs.writeFileSync(dest, original, { flag: 'wx', mode: 0o600 });
    if (sha256(fs.readFileSync(dest)) !== info.sha256 || sha256(original) !== info.sha256) { return fail('the archived copy does not hash to the original: the ORIGINAL marker was left in place'); }
    fs.writeFileSync(`${dest}.evidence.json`, JSON.stringify({ original_path: `~/.bg-private/${MARKERS[which]}`, archive_path: `~/.bg-private/archive/${path.basename(dest)}`, sha256: info.sha256, bytes: info.bytes, approval: env.A1_ARCHIVE_APPROVAL_URL, archived_at: now().toISOString(), tool: 'a1-campaign-create.js archive', note: 'content preserved byte for byte; original removed only after the copy was verified' }), { flag: 'wx', mode: 0o600 });
    fs.unlinkSync(markerPaths[which]);
    log(`ARCHIVED ${MARKERS[which]} -> archive/${path.basename(dest)} | sha256 ${info.sha256} | ${info.bytes} bytes | evidence file written | approval recorded`);
    return { ok: true, sent: false, archived: true, sha256: info.sha256 };
  }

  const base = env.A1_BASE_URL || ''; if (!allowedBases.includes(base)) return fail('A1_BASE_URL is not one of the pinned A1 bridge origins');
  const bad = tokenShapeProblems(env.T); if (bad.length) return fail(`token shape check FAILED (${bad.join(' ')}): the token was NOT sent anywhere`);
  let state; try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { return fail('the A1 state file is missing or unreadable'); }
  if (!/^[a-f0-9]{64}$/.test(state.bodySha256 || '') || !state.fonzoTenantH || !state.fonzoProjectH || !state.fonzoBrandH) return fail('the A1 state lacks the pinned body hash or the Fonzo fingerprints');
  if (state.bodySha256 !== approvedBodySha256) return fail('the A1 state pin is not the approved campaign body hash: nothing was sent');
  // The existing private body: nothing is re-entered. Owner-only file, exact key set, fixed idempotency key, recorded id fingerprints, and the approved hash.
  const bodyPath = path.join(priv, BODY_FILE); let st; try { st = fs.statSync(bodyPath); } catch { return fail(`${BODY_FILE} is missing`); }
  if ((st.mode & 0o077) !== 0) return fail(`${BODY_FILE} must be readable by its owner only (mode 600)`);
  let body; try { body = JSON.parse(fs.readFileSync(bodyPath, 'utf8')); } catch { return fail(`${BODY_FILE} is not valid JSON`); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join(',') !== [...BODY_KEYS].sort().join(',')) return fail(`${BODY_FILE} does not contain exactly the approved body fields`);
  if (BODY_KEYS.some((k) => typeof body[k] !== 'string' || !body[k].trim() || (typeof body[k].isWellFormed === 'function' && !body[k].isWellFormed()))) return fail('every body field must be non-empty, well-formed text');
  if (body.idempotency_key !== KEY) return fail('the idempotency key is not the fixed approved key');
  if (h8(body.tenant_id) !== state.fonzoTenantH || h8(body.project_id) !== state.fonzoProjectH || h8(body.brand_id) !== state.fonzoBrandH) return fail('the body ids do not match the fingerprints recorded at A1 prepare: nothing was sent');
  const pinMatch = bodyHash(body) === approvedBodySha256; const bytes = Buffer.from(JSON.stringify(body), 'utf8'); const reparsedMatch = bodyHash(JSON.parse(bytes.toString('utf8'))) === approvedBodySha256;
  log(`approved body hash (first 8): ${approvedBodySha256.slice(0, 8)} | this body: ${bodyHash(body).slice(0, 8)} | MATCH: ${pinMatch ? 'yes' : 'NO'} | serialised bytes re-parse to the approved hash: ${reparsedMatch ? 'yes' : 'NO'} | request bytes sha (first 8): ${sha256(bytes).slice(0, 8)} | key: ${KEY}`);
  if (!pinMatch || !reparsedMatch) return fail('the private body does not hash to the approved pin: nothing was sent');
  reportMarkers();
  const unresolved = Object.entries(markers).filter(([, i]) => i.present).map(([k]) => MARKERS[k]);
  const steps = []; const headers = (extra = {}) => ({ authorization: 'Bearer ' + env.T, origin: ORIGIN, ...extra });
  const list = async (step) => {
    const q = new URLSearchParams({ tenant_id: body.tenant_id, project_id: body.project_id });
    const r = await transport({ url: `${base}/customer/campaigns?${q}`, method: 'GET', headers: headers(), timeoutMs: 20000 }); steps.push(evidence(step, r));
    if (r.status !== 200) return { ok: false, status: r.status, code: steps[steps.length - 1].error_code };
    try { const j = JSON.parse(r.text); return Array.isArray(j.campaigns) ? { ok: true, campaigns: j.campaigns } : { ok: false, status: r.status, code: '(shape)' }; } catch { return { ok: false, status: r.status, code: '(non-JSON)' }; }
  };
  let before; try { before = await list('baseline_list'); } catch { return fail('the baseline campaign read could not be completed: nothing was sent'); }
  if (!before.ok) return fail(`the baseline campaign read returned HTTP ${before.status} ${before.code || ''}: nothing was sent`);
  log(`baseline: campaigns in the Fonzo scope = ${before.campaigns.length}`);
  if (mode !== 'create') { log(`CHECK ONLY: the private body matches the approved hash and the baseline read succeeded; nothing was sent. Unresolved markers: ${unresolved.length ? unresolved.join(', ') : 'none'}${unresolved.length ? ' (campaign-create will refuse until they are archived with a founder approval)' : ''}${before.campaigns.length ? ' | a campaign already exists: do NOT create another' : ''}`); return { ok: true, sent: false, unresolved }; }
  if (unresolved.length) return fail(`unresolved attempt marker(s) present: ${unresolved.join(', ')}. Creation is refused. Read them with campaign-check and archive deliberately (campaign-archive-marker, with a founder approval) before any new attempt`);
  if (before.campaigns.length !== 0) return fail('a campaign already exists in this scope: do NOT create another; verify it independently instead');
  if (!COMMENT_RE.test(env.A1_APPROVAL_URL || '')) return fail('A1_APPROVAL_URL must be the founder approval comment URL in #191 for THIS attempt');
  fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
  const attempt = { attempt_id: crypto.randomBytes(6).toString('hex'), approval: env.A1_APPROVAL_URL, started_at: now().toISOString(), base: new URL(base).host, body_h8: approvedBodySha256.slice(0, 8), request_bytes_h8: sha256(bytes).slice(0, 8), state: 'in_flight', steps };
  let fd; try { fd = fs.openSync(markerPaths.current, 'wx', 0o600); } catch { return fail('the attempt marker could not be created exclusively: another attempt may be running; nothing was sent'); }
  fs.writeSync(fd, JSON.stringify(attempt)); fs.closeSync(fd);
  const finish = (patch) => fs.writeFileSync(markerPaths.current, JSON.stringify({ ...attempt, ...patch, steps, finished_at: now().toISOString() }), { mode: 0o600 });
  let res; try { res = await transport({ url: `${base}/customer/campaigns`, method: 'POST', headers: headers({ 'content-type': 'application/json' }), body: bytes, timeoutMs: 30000 }); }
  catch (e) { steps.push({ step: 'post', http_status: null, error_code: e && e.message === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK', bytes: 0, body_h8: null }); finish({ state: 'unknown_transport_error' }); log('POST: transport failure: the outcome is UNKNOWN. Do not retry; read the campaign list first.'); const after = await list('readback_list').catch(() => null); finish({ state: 'unknown_transport_error' }); log(`readback: ${after && after.ok ? `campaigns = ${after.campaigns.length}` : 'unavailable'}`); return { ok: false, sent: true, outcome: 'unknown' }; }
  const ev = evidence('post', res); steps.push(ev); log(`POST /customer/campaigns -> HTTP ${res.status}${ev.error_code ? ' code=' + ev.error_code : ''} (${ev.bytes} bytes, body fingerprint ${ev.body_h8 || 'none'})`);
  if (res.status === 201) { try { fs.writeFileSync(path.join(priv, 'a1-campaign-create-response.json'), res.text, { mode: 0o600 }); } catch {} }
  const after = await list('readback_list').catch(() => null);
  const matching = after && after.ok ? after.campaigns.filter((c) => c && c.name === body.name && c.goal === body.goal && c.display_timezone === body.display_timezone && c.tenant_id === body.tenant_id && c.project_id === body.project_id && c.brand_id === body.brand_id) : [];
  const total = after && after.ok ? after.campaigns.length : null;
  const verified = res.status === 201 && total === 1 && matching.length === 1;
  log(`readback: total campaigns = ${total === null ? 'unavailable' : total} | matching the approved body = ${after && after.ok ? matching.length : 'unknown'} | VERIFIED (exactly one matching AND exactly one in total): ${verified ? 'yes' : 'NO'}${verified && matching[0].campaign_id ? ' | campaign id (first 8): ' + String(matching[0].campaign_id).slice(0, 8) : ''}`);
  finish({ state: verified ? 'created_verified' : res.status === 201 ? 'created_unverified' : 'refused_or_failed', http_status: res.status, error_code: ev.error_code, campaigns_after: total, matching_after: after && after.ok ? matching.length : null });
  return { ok: verified, sent: true, status: res.status, code: ev.error_code };
}

if (require.main === module) {
  const mode = ['create', 'archive'].includes(process.argv[2]) ? process.argv[2] : 'check';
  run({ mode }).then((r) => process.exit(r.ok ? 0 : 1), () => { console.log('STOP: unexpected error; nothing further was sent'); process.exit(1); });
}
module.exports = { run, canonical, bodyHash, tokenShapeProblems, evidence, CANONICAL_BASES, MARKERS, KEY, APPROVED_BODY_SHA256, BODY_FILE };
