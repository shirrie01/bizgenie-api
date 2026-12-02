'use strict';
// BG-ACC-01 C6: licence record for narration / music / sfx assets: { licence_type, licensor, term, territory, proof_ref, asset_sha256 }.
// D-2 (review M-D1): the record is BOUND TO THE AUDIO BYTES (asset_sha256 must equal the SHA-256 the server computes over the actual bytes) and is never trusted from the caller on its own:
// proof_ref and the licence-type roster are resolved by an INJECTED server-side resolver (stored intake / provider metadata); with no resolver every asset is refused (fail closed).
// The caller's record is only a claim that must MATCH the resolved record (type, licensor, proof_ref, asset_sha256); the resolved record is what is validated and returned.
// Pure validation is fail-closed: missing record, unknown type, expired or not-yet-valid term, impossible calendar dates, uncovered territory, missing proof, hash mismatch are REFUSED.
// Which licence types a real provider/library may use is UNRESOLVED (founder decision); 'fixture' is accepted only with allowFixture: true (tests and offline rehearsal; keep it off in production config).
const { createHash } = require('node:crypto');
const AUDIO_ASSET_KINDS = Object.freeze(['narration', 'music', 'sfx']);
const LICENCE_TYPES = Object.freeze(['owned', 'commissioned', 'licensed_commercial', 'public_domain', 'fixture']);
const KEYS = ['licence_type', 'licensor', 'term', 'territory', 'proof_ref', 'asset_sha256'];
class AudioLicenceError extends Error { constructor(code, status = 422) { super(code); this.name = 'AudioLicenceError'; this.code = code; this.status = status; } }
const bad = (code, status) => { throw new AudioLicenceError(code, status); };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z)?$/;
// Strict calendar check: shape AND a real calendar date and time (2026-02-31, 2026-13-01, 24:00:00 and 60 seconds are refused instead of rolling over).
const when = (v) => {
  if (typeof v !== 'string') return bad('AUDIO_LICENCE_TERM_INVALID'); const m = DATE.exec(v); if (!m) return bad('AUDIO_LICENCE_TERM_INVALID');
  const [y, mo, d, h = 0, mi = 0, se = 0] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  const dt = new Date(0); dt.setUTCFullYear(y, mo - 1, d); dt.setUTCHours(h, mi, se, 0);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d || h > 23 || mi > 59 || se > 59) return bad('AUDIO_LICENCE_TERM_INVALID');
  const t = Date.parse(v); return Number.isFinite(t) ? t : bad('AUDIO_LICENCE_TERM_INVALID');
};
// Returns a normalised frozen record or throws AudioLicenceError. term: { start, end } where end may be null for a perpetual licence. expectedSha256 (when given) must equal record.asset_sha256.
function validateLicenceRecord(rec, { now = new Date(), territory = 'GB', allowFixture = false, expectedSha256 } = {}) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return bad('AUDIO_LICENCE_REQUIRED');
  if (Object.keys(rec).some((k) => !KEYS.includes(k))) return bad('AUDIO_LICENCE_INVALID');
  if (!LICENCE_TYPES.includes(rec.licence_type)) return bad('AUDIO_LICENCE_TYPE_INVALID');
  if (rec.licence_type === 'fixture' && allowFixture !== true) return bad('AUDIO_LICENCE_FIXTURE_NOT_ALLOWED');
  if (typeof rec.licensor !== 'string' || !/^[\p{L}\p{N} .,&'()-]{2,200}$/u.test(rec.licensor) || !rec.licensor.trim()) return bad('AUDIO_LICENSOR_INVALID');
  if (typeof rec.proof_ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/.test(rec.proof_ref) || /\.\./.test(rec.proof_ref)) return bad('AUDIO_LICENCE_PROOF_REQUIRED');
  if (typeof rec.asset_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(rec.asset_sha256)) return bad('AUDIO_LICENCE_ASSET_BINDING_REQUIRED');
  if (expectedSha256 !== undefined && rec.asset_sha256 !== expectedSha256) return bad('AUDIO_LICENCE_ASSET_MISMATCH');
  const term = rec.term; if (!term || typeof term !== 'object' || Object.keys(term).some((k) => !['start', 'end'].includes(k))) return bad('AUDIO_LICENCE_TERM_INVALID');
  const start = when(term.start); const end = term.end === null ? null : when(term.end); if (end !== null && end <= start) return bad('AUDIO_LICENCE_TERM_INVALID');
  const at = now instanceof Date ? now.getTime() : NaN; if (!Number.isFinite(at)) return bad('AUDIO_LICENCE_TERM_INVALID');
  if (at < start) return bad('AUDIO_LICENCE_NOT_YET_VALID'); if (end !== null && at > end) return bad('AUDIO_LICENCE_EXPIRED');
  const terr = rec.territory; if (!Array.isArray(terr) || terr.length < 1 || terr.length > 250 || terr.some((c) => typeof c !== 'string' || !/^(?:[A-Z]{2}|WORLDWIDE)$/.test(c))) return bad('AUDIO_LICENCE_TERRITORY_INVALID');
  if (!/^[A-Z]{2}$/.test(territory)) return bad('AUDIO_LICENCE_TERRITORY_INVALID');
  if (!terr.includes('WORLDWIDE') && !terr.includes(territory)) return bad('AUDIO_LICENCE_TERRITORY_NOT_COVERED');
  return Object.freeze({ licence_type: rec.licence_type, licensor: rec.licensor.trim(), term: Object.freeze({ start: term.start, end: term.end }), territory: Object.freeze([...terr]), proof_ref: rec.proof_ref, asset_sha256: rec.asset_sha256 });
}
// Resolves and binds the licence for ONE asset { kind, audio: Buffer, licence }. async. Steps, all fail closed:
//   1. a resolver function is REQUIRED (AUDIO_LICENCE_RESOLVER_REQUIRED, 503); the caller's record alone is never sufficient
//   2. the SHA-256 is computed here over the actual bytes (a private copy, so the caller cannot swap bytes during the awaits)
//   3. the caller's record is validated as a claim, its asset_sha256 must equal the computed digest
//   4. resolver({ kind, asset_sha256, proof_ref }) must return the server-side record (null/undefined/throw = refused); the resolved record is validated, bound to the same bytes, and must
//      match the claim on licence_type, licensor, proof_ref and asset_sha256
// Returns { licence (frozen, resolved), bytes (the private copy that was hashed), asset_sha256 }.
async function resolveAssetLicence(asset, { resolver, ...opts } = {}) {
  if (!asset || typeof asset !== 'object' || !AUDIO_ASSET_KINDS.includes(asset.kind)) return bad('AUDIO_ASSET_KIND_INVALID');
  if (typeof resolver !== 'function') return bad('AUDIO_LICENCE_RESOLVER_REQUIRED', 503);
  if (!Buffer.isBuffer(asset.audio)) return bad('AUDIO_MIX_INPUT_INVALID');
  const bytes = Buffer.from(asset.audio); const digest = sha256(bytes);
  const claim = validateLicenceRecord(asset.licence, { ...opts, expectedSha256: digest });
  let found; try { found = await resolver({ kind: asset.kind, asset_sha256: digest, proof_ref: claim.proof_ref }); } catch { return bad('AUDIO_LICENCE_RESOLVER_UNAVAILABLE', 503); }
  if (found === null || found === undefined) return bad('AUDIO_LICENCE_NOT_FOUND');
  const licence = validateLicenceRecord(found, { ...opts, expectedSha256: digest });
  if (licence.licence_type !== claim.licence_type || licence.licensor !== claim.licensor || licence.proof_ref !== claim.proof_ref || licence.asset_sha256 !== claim.asset_sha256) return bad('AUDIO_LICENCE_MISMATCH');
  return { licence, bytes, asset_sha256: digest };
}
// A server-side registry resolver over an array of trusted records (stored intake / provider metadata loaded by the server, or fixtures in tests). Matches on proof_ref + asset_sha256 + kind.
// The records come from the OPERATOR, never from a request body. Each entry: { kind, record }.
function createRegistryResolver(entries) {
  const list = Array.isArray(entries) ? entries.map((e) => Object.freeze({ kind: e.kind, record: e.record })) : [];
  return async ({ kind, asset_sha256: h, proof_ref: p }) => { const hit = list.find((e) => e.kind === kind && e.record && e.record.asset_sha256 === h && e.record.proof_ref === p); return hit ? hit.record : null; };
}
module.exports = { validateLicenceRecord, resolveAssetLicence, createRegistryResolver, AudioLicenceError, AUDIO_ASSET_KINDS, LICENCE_TYPES, sha256Hex: sha256 };
