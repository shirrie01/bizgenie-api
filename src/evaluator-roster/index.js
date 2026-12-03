'use strict';
// FD-08 version-controlled TRUSTED EVALUATOR ROSTER (mechanism only). Which real people, models or checkers may attest quality evidence is a founder decision that is NOT approved:
// the production file config/evaluator-roster.json ships status "unapproved" with no evaluators, and the loader FAILS CLOSED on it (ROSTER_UNAPPROVED). Nothing here names a real evaluator.
// Trust model: the roster document is read ONCE, parsed, validated against a strict schema, and its canonical SHA-256 must equal the digest pinned by the server environment
// (EVALUATOR_ROSTER_SHA256, plus EVALUATOR_ROSTER_VERSION), exactly like the quality policy digest. Any edit to the file (including flipping status to "approved") changes the digest and is refused.
// An evaluator outside the roster, revoked, outside its validity window, or used for a criterion it is not allowed for is UNTRUSTED. Pure: no clock of its own (now is injected), no network, no database.
const fs = require('node:fs'); const path = require('node:path');
const { canonical, sha, CRITERIA, CEILING, EVALUATORS, instant } = require('../quality/creativeAcceptance');
const SCHEMA = 'bg-evaluator-roster.v1';
const REF = /^[A-Za-z0-9_.:-]{1,120}$/; const HEX = /^[0-9a-f]{64}$/;
const DISCRIMINATOR = Object.freeze({ human: 'role', model: 'model_id', deterministic: 'checker_version' });
const ENTRY_KEYS = ['id', 'kind', 'allowed_criteria', 'valid_from', 'valid_until', 'status'];
const DOC_KEYS = ['schema', 'version', 'status', 'approved_by_ref', 'evaluators'];
const MAX_EVALUATORS = 500;
class RosterError extends Error { constructor(code, detail) { super(code); this.name = 'RosterError'; this.code = code; if (detail) this.detail = detail; } }
const plainObject = (o) => !!o && typeof o === 'object' && !Array.isArray(o) && (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null);
const exactKeys = (o, keys) => plainObject(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

// Returns the list of schema problems (empty when valid). Strict: exact key sets, no duplicates, criteria within the immutable evaluator ceiling.
function validateRosterDocument(doc) {
  const p = [];
  if (!exactKeys(doc, DOC_KEYS)) return ['ROSTER_SHAPE'];
  if (doc.schema !== SCHEMA) p.push('ROSTER_SCHEMA');
  if (typeof doc.version !== 'string' || !REF.test(doc.version)) p.push('ROSTER_VERSION');
  if (!['unapproved', 'approved'].includes(doc.status)) p.push('ROSTER_STATUS');
  if (!(doc.approved_by_ref === null || (typeof doc.approved_by_ref === 'string' && REF.test(doc.approved_by_ref)))) p.push('ROSTER_APPROVAL_REF');
  if (!Array.isArray(doc.evaluators) || doc.evaluators.length > MAX_EVALUATORS) return [...p, 'ROSTER_EVALUATORS'];
  const seen = new Set();
  doc.evaluators.forEach((e, i) => {
    const bad = (c) => p.push(`${c}:${i}`);
    if (!plainObject(e) || !EVALUATORS.includes(e.kind)) return bad('ROSTER_ENTRY_SHAPE');
    const keys = [...ENTRY_KEYS, DISCRIMINATOR[e.kind]];
    if (!exactKeys(e, keys)) return bad('ROSTER_ENTRY_SHAPE');
    if (typeof e.id !== 'string' || !REF.test(e.id) || typeof e[DISCRIMINATOR[e.kind]] !== 'string' || !REF.test(e[DISCRIMINATOR[e.kind]])) return bad('ROSTER_ENTRY_IDENTITY');
    const k = `${e.kind}|${e.id}`; if (seen.has(k)) return bad('ROSTER_ENTRY_DUPLICATE'); seen.add(k);
    if (!Array.isArray(e.allowed_criteria) || e.allowed_criteria.length === 0 || new Set(e.allowed_criteria).size !== e.allowed_criteria.length || e.allowed_criteria.some((c) => !CRITERIA.includes(c) || !CEILING[c].includes(e.kind))) return bad('ROSTER_ENTRY_CRITERIA');
    const from = instant(e.valid_from), until = instant(e.valid_until); if (from === null || until === null || until <= from) return bad('ROSTER_ENTRY_VALIDITY');
    if (!['active', 'revoked'].includes(e.status)) return bad('ROSTER_ENTRY_STATUS');
  });
  return p;
}
const rosterDigest = (doc) => sha(doc);

// Builds a frozen roster from a parsed document and the pins the server holds. Throws RosterError (fail closed) unless: the schema is valid, a version and digest pin are present and match,
// the document is "approved" with an approval reference, and it lists at least one evaluator.
function createRoster(doc, { pinnedVersion, pinnedSha256 } = {}) {
  const problems = validateRosterDocument(doc); if (problems.length) throw new RosterError('ROSTER_INVALID', problems.slice(0, 5));
  if (typeof pinnedVersion !== 'string' || !REF.test(pinnedVersion) || typeof pinnedSha256 !== 'string' || !HEX.test(pinnedSha256)) throw new RosterError('ROSTER_PIN_MISSING');
  if (doc.version !== pinnedVersion) throw new RosterError('ROSTER_VERSION_MISMATCH');
  const digest = rosterDigest(doc); if (digest !== pinnedSha256) throw new RosterError('ROSTER_DIGEST_MISMATCH');
  if (doc.status !== 'approved' || doc.approved_by_ref === null) throw new RosterError('ROSTER_UNAPPROVED');
  if (doc.evaluators.length === 0) throw new RosterError('ROSTER_EMPTY');
  const entries = JSON.parse(canonical(doc.evaluators.map((e) => e))); // detached copy (canonical is plain JSON)
  const byKey = new Map(entries.map((e) => [`${e.kind}|${e.id}`, Object.freeze({ ...e, allowed_criteria: Object.freeze([...e.allowed_criteria]), from: instant(e.valid_from), until: instant(e.valid_until) })]));
  const deny = (reason) => ({ ok: false, reason });
  // trusts(identity, criterion, { now: Date, issuedAt?: Date }) -> { ok, reason }. identity is the evaluator object carried in the evidence ({ kind, id, role | model_id | checker_version }).
  function trusts(identity, criterion, { now, issuedAt } = {}) {
    if (!plainObject(identity) || !EVALUATORS.includes(identity.kind)) return deny('EVALUATOR_IDENTITY_INVALID'); // a bare legacy string can never be trusted
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return deny('CLOCK_INVALID');
    const e = byKey.get(`${identity.kind}|${identity.id}`);
    if (!e || e[DISCRIMINATOR[e.kind]] !== identity[DISCRIMINATOR[e.kind]]) return deny('EVALUATOR_NOT_IN_ROSTER');
    if (e.status !== 'active') return deny('EVALUATOR_REVOKED');
    const t = now.getTime(); if (t < e.from || t >= e.until) return deny('EVALUATOR_OUTSIDE_VALIDITY');
    if (issuedAt !== undefined) { const i = issuedAt instanceof Date ? issuedAt.getTime() : NaN; if (!Number.isFinite(i) || i < e.from || i >= e.until) return deny('EVALUATOR_OUTSIDE_VALIDITY'); }
    if (!e.allowed_criteria.includes(criterion)) return deny('EVALUATOR_CRITERION_NOT_ALLOWED');
    return { ok: true, reason: null };
  }
  return Object.freeze({ version: doc.version, sha256: digest, size: byKey.size, trusts, describe: () => ({ version: doc.version, sha256: digest, evaluators: byKey.size }) });
}

const DEFAULT_PATH = path.resolve(__dirname, '..', '..', 'config', 'evaluator-roster.json');
// Reads the roster file exactly ONCE (read-once: no later re-read, so a swap after load cannot change decisions) and builds the roster against the pins in env.
// The path comes from server configuration (EVALUATOR_ROSTER_PATH) or the repository default, never from a request.
function loadRoster({ env = process.env, readFile = (p) => fs.readFileSync(p, 'utf8'), file } = {}) {
  const target = file || (env && typeof env.EVALUATOR_ROSTER_PATH === 'string' && env.EVALUATOR_ROSTER_PATH ? env.EVALUATOR_ROSTER_PATH : DEFAULT_PATH);
  let text; try { text = readFile(target); } catch { throw new RosterError('ROSTER_UNREADABLE'); }
  if (typeof text !== 'string' || text.length === 0 || text.length > 1024 * 1024) throw new RosterError('ROSTER_UNREADABLE');
  let doc; try { doc = JSON.parse(text); } catch { throw new RosterError('ROSTER_PARSE'); }
  return createRoster(doc, { pinnedVersion: env && env.EVALUATOR_ROSTER_VERSION, pinnedSha256: env && env.EVALUATOR_ROSTER_SHA256 });
}
module.exports = { SCHEMA, DEFAULT_PATH, RosterError, validateRosterDocument, rosterDigest, createRoster, loadRoster };
