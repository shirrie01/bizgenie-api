'use strict';
// BG-ACC-01 C6: licence record for narration / music / sfx assets: { licence_type, licensor, term, territory, proof_ref } (stored through the C5 licence_ref fields by the intake lane).
// Pure and fail-closed: an asset with no record, an unknown licence type, an expired or not-yet-valid term, a territory that does not cover the use, or a missing proof reference is REFUSED.
// Which licence types a real provider/library may use is UNRESOLVED (founder decision); 'fixture' licences are accepted only when the caller passes allowFixture: true (tests and offline rehearsal).
const AUDIO_ASSET_KINDS = Object.freeze(['narration', 'music', 'sfx']);
const LICENCE_TYPES = Object.freeze(['owned', 'commissioned', 'licensed_commercial', 'public_domain', 'fixture']);
const KEYS = ['licence_type', 'licensor', 'term', 'territory', 'proof_ref'];
class AudioLicenceError extends Error { constructor(code, status = 422) { super(code); this.name = 'AudioLicenceError'; this.code = code; this.status = status; } }
const bad = (code) => { throw new AudioLicenceError(code); };
const DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?$/;
const when = (v) => { if (typeof v !== 'string' || !DATE.test(v)) return bad('AUDIO_LICENCE_TERM_INVALID'); const t = Date.parse(v); return Number.isFinite(t) ? t : bad('AUDIO_LICENCE_TERM_INVALID'); };
// Returns a normalised frozen record or throws AudioLicenceError. term: { start, end } where end may be null for a perpetual licence.
function validateLicenceRecord(rec, { now = new Date(), territory = 'GB', allowFixture = false } = {}) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return bad('AUDIO_LICENCE_REQUIRED');
  if (Object.keys(rec).some((k) => !KEYS.includes(k))) return bad('AUDIO_LICENCE_INVALID');
  if (!LICENCE_TYPES.includes(rec.licence_type)) return bad('AUDIO_LICENCE_TYPE_INVALID');
  if (rec.licence_type === 'fixture' && allowFixture !== true) return bad('AUDIO_LICENCE_FIXTURE_NOT_ALLOWED');
  if (typeof rec.licensor !== 'string' || !/^[\p{L}\p{N} .,&'()-]{2,200}$/u.test(rec.licensor) || !rec.licensor.trim()) return bad('AUDIO_LICENSOR_INVALID');
  if (typeof rec.proof_ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$/.test(rec.proof_ref) || /\.\./.test(rec.proof_ref)) return bad('AUDIO_LICENCE_PROOF_REQUIRED');
  const term = rec.term; if (!term || typeof term !== 'object' || Object.keys(term).some((k) => !['start', 'end'].includes(k))) return bad('AUDIO_LICENCE_TERM_INVALID');
  const start = when(term.start); const end = term.end === null ? null : when(term.end); if (end !== null && end <= start) return bad('AUDIO_LICENCE_TERM_INVALID');
  const at = now instanceof Date ? now.getTime() : NaN; if (!Number.isFinite(at)) return bad('AUDIO_LICENCE_TERM_INVALID');
  if (at < start) return bad('AUDIO_LICENCE_NOT_YET_VALID'); if (end !== null && at > end) return bad('AUDIO_LICENCE_EXPIRED');
  const terr = rec.territory; if (!Array.isArray(terr) || terr.length < 1 || terr.length > 250 || terr.some((c) => typeof c !== 'string' || !/^(?:[A-Z]{2}|WORLDWIDE)$/.test(c))) return bad('AUDIO_LICENCE_TERRITORY_INVALID');
  if (!/^[A-Z]{2}$/.test(territory)) return bad('AUDIO_LICENCE_TERRITORY_INVALID');
  if (!terr.includes('WORLDWIDE') && !terr.includes(territory)) return bad('AUDIO_LICENCE_TERRITORY_NOT_COVERED');
  return Object.freeze({ licence_type: rec.licence_type, licensor: rec.licensor.trim(), term: Object.freeze({ start: term.start, end: term.end }), territory: Object.freeze([...terr]), proof_ref: rec.proof_ref });
}
// An asset descriptor { kind, licence } must carry a valid record for its kind; returns the frozen record.
function assertAssetLicensed(asset, opts) {
  if (!asset || typeof asset !== 'object' || !AUDIO_ASSET_KINDS.includes(asset.kind)) return bad('AUDIO_ASSET_KIND_INVALID');
  return validateLicenceRecord(asset.licence, opts);
}
module.exports = { validateLicenceRecord, assertAssetLicensed, AudioLicenceError, AUDIO_ASSET_KINDS, LICENCE_TYPES };
