// FD-07 verified commercial audio rights only. Licence evidence must be verified, commercial, bound to the actual asset bytes (asset_sha256) and to the PERMITTED USAGE
// (territory, term, media types, derivative/mix rights, attribution); an explicit usage request is checked against the RESOLVED record. Synthetic data only; no network, no ffmpeg.
const assert = require('node:assert/strict'); const { test } = require('node:test'); const { createHash } = require('node:crypto');
const L = require('../src/media/audioLicence'); const { validateMix, AudioMixer } = require('../src/media/audioMix');
const { FixtureAudioGenerationProvider } = require('../src/audio-generation');
const NOW = new Date('2026-12-04T10:00:00Z'); const sha = (b) => createHash('sha256').update(b).digest('hex');
const A = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.from('synthetic-a')]); const B = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.from('synthetic-b')]);
const base = (bytes = A, o = {}) => ({ licence_type: 'licensed_commercial', licensor: 'Synthetic Licensor Ltd', term: { start: '2026-01-01T00:00:00Z', end: '2027-01-01T00:00:00Z' }, territory: ['GB', 'IE'], proof_ref: 'synthetic:proof-001', asset_sha256: sha(bytes),
  commercial_use: true, verification: { status: 'verified', verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'synthetic:verifier-001' }, usage: { media_types: ['organic_social', 'paid_social'], derivative_rights: true, mix_rights: true, attribution: { required: false, text: null } }, ...o });
const REQ = { commercial: true, territory: 'GB', media_type: 'organic_social', derivative: true, mix: true };
const run = async (rec, o = {}) => { const { claim = rec, audio = A, resolver, opts = {} } = o; const usage = Object.hasOwn(o, 'usage') ? o.usage : REQ; try { await L.resolveAssetLicence({ kind: 'music', audio, licence: claim }, { now: NOW, resolver: resolver || (async () => rec), usage, ...opts }); return 'OK'; } catch (e) { assert.ok(e instanceof L.AudioLicenceError, String(e && e.stack)); return e.code; } };

test('a verified, commercial, in-term, byte-bound, usage-covering record is accepted and returned frozen with its usage', async () => {
  const r = await L.resolveAssetLicence({ kind: 'music', audio: A, licence: base() }, { now: NOW, resolver: async () => base(), usage: REQ });
  assert.equal(r.asset_sha256, sha(A)); assert.ok(Object.isFrozen(r.licence) && Object.isFrozen(r.licence.usage) && Object.isFrozen(r.licence.verification)); assert.equal(r.licence.commercial_use, true); assert.equal(r.usage.media_type, 'organic_social'); assert.equal(r.usage.territory, 'GB'); assert.equal(r.usage.mix, true);
});
test('UNVERIFIED, non-commercial and malformed verification are denied', async () => {
  assert.equal(await run(base(A, { verification: { status: 'pending', verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'synthetic:verifier-001' } })), 'AUDIO_LICENCE_UNVERIFIED');
  for (const v of [undefined, null, 'verified', [], {}, { status: 'verified', verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'synthetic:verifier-001', extra: 1 }, { status: 'VERIFIED', verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'synthetic:verifier-001' }]) assert.ok(['AUDIO_LICENCE_UNVERIFIED', 'AUDIO_LICENCE_VERIFICATION_INVALID'].includes(await run(base(A, { verification: v }))), JSON.stringify(v));
  for (const v of [{ verified_at: '2026-06-01T00:00:00Z', verifier_ref: '' }, { verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'a..b' }, { verified_at: 'soon', verifier_ref: 'synthetic:verifier-001' }, { verified_at: '2026-12-04T10:00:01Z', verifier_ref: 'synthetic:verifier-001' }]) {
    const c = await run(base(A, { verification: { status: 'verified', ...v } })); assert.ok(['AUDIO_LICENCE_VERIFICATION_INVALID', 'AUDIO_LICENCE_TERM_INVALID'].includes(c), `${JSON.stringify(v)} -> ${c}`); }
  assert.equal(await run(base(A, { verification: { status: 'verified', verified_at: '2026-12-04T10:00:01Z', verifier_ref: 'synthetic:verifier-001' } })), 'AUDIO_LICENCE_VERIFICATION_INVALID', 'verified in the future');
  for (const c of [false, undefined, null, 'true', 1, 'yes']) assert.equal(await run(base(A, { commercial_use: c })), 'AUDIO_LICENCE_NONCOMMERCIAL', String(c));
});
test('bound to the ACTUAL bytes: other bytes with a valid record are denied; a resolved record for other bytes is denied', async () => {
  assert.equal(await run(base(A), { audio: B }), 'AUDIO_LICENCE_ASSET_MISMATCH');
  assert.equal(await run(base(A), { resolver: async () => base(B) }), 'AUDIO_LICENCE_ASSET_MISMATCH');
  assert.equal(await run(base(A, { asset_sha256: undefined })), 'AUDIO_LICENCE_ASSET_BINDING_REQUIRED'); assert.equal(await run(base(A, { asset_sha256: 'A'.repeat(64) })), 'AUDIO_LICENCE_ASSET_BINDING_REQUIRED');
});
test('EXPIRED, not yet valid and impossible terms are denied; the exact end instant is already expired and the exact start instant is valid', async () => {
  const at = async (term, now) => { try { await L.resolveAssetLicence({ kind: 'music', audio: A, licence: base(A, { term }) }, { now, resolver: async () => base(A, { term }), usage: REQ }); return 'OK'; } catch (e) { return e.code; } };
  const term = { start: '2026-12-04T10:00:00Z', end: '2026-12-04T11:00:00Z' };
  assert.equal(await at(term, new Date('2026-12-04T09:59:59.999Z')), 'AUDIO_LICENCE_NOT_YET_VALID'); assert.equal(await at(term, new Date('2026-12-04T10:00:00Z')), 'OK'); assert.equal(await at(term, new Date('2026-12-04T10:59:59.999Z')), 'OK');
  assert.equal(await at(term, new Date('2026-12-04T11:00:00Z')), 'AUDIO_LICENCE_EXPIRED'); assert.equal(await at(term, new Date('2026-12-04T11:00:00.001Z')), 'AUDIO_LICENCE_EXPIRED');
  assert.equal(await at({ start: '2026-01-01', end: '2026-02-31' }, NOW), 'AUDIO_LICENCE_TERM_INVALID'); assert.equal(await at({ start: '2026-01-01', end: null }, NOW), 'OK');
});
test('WRONG USAGE is denied: territory, media type, derivative, mix, attribution, commercial flag', async () => {
  const rec = base(A, { usage: { media_types: ['organic_social'], derivative_rights: false, mix_rights: false, attribution: { required: true, text: 'Music by Synthetic Licensor' } } });
  assert.equal(await run(base(), { usage: { ...REQ, territory: 'US' } }), 'AUDIO_LICENCE_TERRITORY_NOT_COVERED'); assert.equal(await run(base(A, { territory: ['WORLDWIDE'] }), { usage: { ...REQ, territory: 'US' } }), 'OK');
  assert.equal(await run(base(), { usage: { ...REQ, media_type: 'broadcast' } }), 'AUDIO_USAGE_MEDIA_NOT_PERMITTED'); assert.equal(await run(base(), { usage: { ...REQ, media_type: 'paid_social' } }), 'OK');
  assert.equal(await run(rec, { usage: { ...REQ, mix: false } }), 'AUDIO_USAGE_DERIVATIVE_NOT_PERMITTED');
  assert.equal(await run(base(A, { usage: { ...rec.usage, derivative_rights: true } }), { usage: REQ }), 'AUDIO_USAGE_MIX_NOT_PERMITTED');
  const attr = base(A, { usage: { ...base().usage, attribution: { required: true, text: 'Music by Synthetic Licensor' } } });
  assert.equal(await run(attr, { usage: REQ }), 'AUDIO_USAGE_ATTRIBUTION_REQUIRED'); assert.equal(await run(attr, { usage: { ...REQ, attribution: 'Music by someone else' } }), 'AUDIO_USAGE_ATTRIBUTION_REQUIRED'); assert.equal(await run(attr, { usage: { ...REQ, attribution: 'Music by Synthetic Licensor' } }), 'OK');
  assert.equal(await run(base(), { usage: { ...REQ, derivative: false, mix: false } }), 'OK', 'a narrower request is allowed');
});
test('the usage request is mandatory and strict: missing, non-commercial, unknown keys, bad enumerations and junk types are denied', async () => {
  assert.equal(await run(base(), { usage: undefined }), 'AUDIO_USAGE_REQUEST_REQUIRED'); assert.equal(await run(base(), { usage: null }), 'AUDIO_USAGE_REQUEST_REQUIRED');
  for (const u of ['x', 5, [], { ...REQ, commercial: false }, { ...REQ, commercial: 'true' }, { ...REQ, extra: 1 }, { ...REQ, territory: 'gb' }, { ...REQ, territory: 'GBR' }, { ...REQ, media_type: 'tv' }, { ...REQ, derivative: 'yes' }, { ...REQ, mix: undefined }, { ...REQ, attribution: 5 }, { ...REQ, attribution: 'x'.repeat(201) }, { territory: 'GB' }]) assert.equal(await run(base(), { usage: u }), 'AUDIO_USAGE_REQUEST_INVALID', JSON.stringify(u));
});
test('usage block of the record is strict: unknown media type, duplicates, non-boolean rights, malformed attribution and extra keys are invalid', async () => {
  const u = base().usage;
  for (const bad of [undefined, null, [], { ...u, extra: 1 }, { ...u, media_types: [] }, { ...u, media_types: ['tv'] }, { ...u, media_types: ['web', 'web'] }, { ...u, media_types: 'web' }, { ...u, derivative_rights: 'yes' }, { ...u, mix_rights: 1 }, { ...u, attribution: { required: true, text: null } }, { ...u, attribution: { required: false, text: 'x' } }, { ...u, attribution: { required: true } }, { ...u, attribution: { required: true, text: '<b>x</b>' } }, { media_types: u.media_types }]) assert.equal(await run(base(A, { usage: bad })), 'AUDIO_LICENCE_USAGE_INVALID', JSON.stringify(bad));
});
test('the caller claim must MATCH the resolved record on usage, verification and rights; the resolved record is authoritative', async () => {
  const rec = base(); const wider = base(A, { usage: { ...rec.usage, media_types: ['organic_social', 'paid_social', 'broadcast'] } });
  assert.equal(await run(rec, { claim: wider }), 'AUDIO_LICENCE_MISMATCH', 'a customer cannot claim more than the stored record'); assert.equal(await run(rec, { claim: wider, usage: { ...REQ, media_type: 'broadcast' } }), 'AUDIO_LICENCE_MISMATCH');
  assert.equal(await run(rec, { claim: base(A, { verification: { ...rec.verification, verifier_ref: 'synthetic:other' } }) }), 'AUDIO_LICENCE_MISMATCH'); assert.equal(await run(rec, { claim: base(A, { licence_type: 'owned' }) }), 'AUDIO_LICENCE_MISMATCH');
  const narrower = base(A, { usage: { ...rec.usage, media_types: ['organic_social'], mix_rights: false } }); assert.equal(await run(narrower, { claim: rec }), 'AUDIO_LICENCE_MISMATCH', 'stored record narrower than the claim: denied');
  assert.equal(await run(rec, { resolver: async () => base(A, { commercial_use: false }) }), 'AUDIO_LICENCE_NONCOMMERCIAL', 'stored record is non-commercial although the claim says otherwise');
  assert.equal(await run(rec, { resolver: async () => base(A, { verification: { status: 'revoked', verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'synthetic:verifier-001' } }) }), 'AUDIO_LICENCE_UNVERIFIED');
});
test('resolver failures: no resolver, null, throw, and key order of the claim do not matter', async () => {
  assert.equal(await run(base(), { resolver: async () => null }), 'AUDIO_LICENCE_NOT_FOUND'); assert.equal(await run(base(), { resolver: async () => { throw new Error('db'); } }), 'AUDIO_LICENCE_RESOLVER_UNAVAILABLE');
  await assert.rejects(L.resolveAssetLicence({ kind: 'music', audio: A, licence: base() }, { now: NOW, usage: REQ }), (e) => e.code === 'AUDIO_LICENCE_RESOLVER_REQUIRED' && e.status === 503);
  const reordered = { usage: { attribution: { text: null, required: false }, mix_rights: true, derivative_rights: true, media_types: ['organic_social', 'paid_social'] }, ...base() }; assert.equal(await run(base(), { claim: reordered }), 'OK');
});
test('fixture licences are refused unless explicitly enabled, and enabling them is refused in production', async () => {
  const fx = base(A, { licence_type: 'fixture' }); assert.equal(await run(fx), 'AUDIO_LICENCE_FIXTURE_NOT_ALLOWED'); assert.equal(await run(fx, { opts: { allowFixture: true } }), 'OK');
  const prev = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  try {
    const stored = L.createStoredMetadataResolver({ load: async () => fx });
    await assert.rejects(L.resolveAssetLicence({ kind: 'music', audio: A, licence: fx }, { now: NOW, resolver: stored, usage: REQ, allowFixture: true }), (e) => e.code === 'AUDIO_FIXTURE_LICENCE_FORBIDDEN_IN_PRODUCTION' && e.status === 503);
    await assert.rejects(L.resolveAssetLicence({ kind: 'music', audio: A, licence: fx }, { now: NOW, resolver: stored, usage: REQ }), (e) => e.code === 'AUDIO_LICENCE_FIXTURE_NOT_ALLOWED');
    await assert.rejects(L.resolveAssetLicence({ kind: 'music', audio: A, licence: base() }, { now: NOW, resolver: async () => base(), usage: REQ }), (e) => e.code === 'AUDIO_LICENCE_RESOLVER_NOT_STORED_METADATA', 'registry/ad-hoc resolvers are test doubles in production');
    const echo = () => L.createEchoResolverForTests({ record: base() }); assert.throws(echo, /ECHO_RESOLVER_TEST_ONLY/);
    const seen = []; const ok = L.createStoredMetadataResolver({ load: async (q) => { seen.push(q); return base(); } });
    assert.equal((await L.resolveAssetLicence({ kind: 'music', audio: A, licence: base() }, { now: NOW, resolver: ok, usage: REQ })).licence.commercial_use, true); assert.deepEqual(seen, [{ kind: 'music', asset_sha256: sha(A), proof_ref: 'synthetic:proof-001' }]);
    assert.throws(() => new AudioMixer({ licenceResolver: async () => null }), /NOT_STORED_METADATA/); assert.throws(() => new AudioMixer({ licenceResolver: ok, licenceOptions: { allowFixture: true } }), /FIXTURE_LICENCE_FORBIDDEN/);
    assert.ok(new AudioMixer({ licenceResolver: ok }));
  } finally { if (prev === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prev; }
});
test('TOCTOU read-once: a getter on the usage request or the verification claim is never invoked', async () => {
  let reads = 0; const evil = { commercial: true, territory: 'GB', media_type: 'organic_social', derivative: true, get mix() { reads += 1; return true; } };
  assert.equal(await run(base(), { usage: evil }), 'AUDIO_USAGE_REQUEST_INVALID'); assert.equal(reads, 0);
  let vr = 0; const claim = base(); Object.defineProperty(claim, 'verification', { enumerable: true, get() { vr += 1; return { status: 'verified', verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'synthetic:verifier-001' }; } });
  assert.equal(await run(base(), { claim }), 'AUDIO_LICENCE_INVALID'); assert.equal(vr, 0);
  const u = { ...REQ }; const p = L.resolveAssetLicence({ kind: 'music', audio: A, licence: base() }, { now: NOW, resolver: async () => { u.media_type = 'broadcast'; return base(); }, usage: u }); const r = await p; assert.equal(r.usage.media_type, 'organic_social', 'mutating the request during the resolver await changes nothing');
});

async function gen(text) { const p = new FixtureAudioGenerationProvider(); const s = { ...(await p.submit({ execution_id: 'e', generation_id: 'g', user_id: 'u', project_id: 'p', kind: 'narration', text, duration_seconds: 2 })), user_id: 'u', project_id: 'p' }; let r; do { r = await p.poll(s); } while (r.status === 'processing'); return r.asset_source.bytes; }
test('mixer: the usage request is mandatory, every stem is checked, denial happens before any process starts, attribution is surfaced', async () => {
  const a = await gen('one'); const m = await gen('two'); const recs = [{ kind: 'narration', record: base(a, { licence_type: 'fixture' }) }, { kind: 'music', record: base(m, { licence_type: 'fixture', proof_ref: 'synthetic:proof-002', usage: { ...base().usage, attribution: { required: true, text: 'Music by Synthetic Licensor' } } }) }];
  const resolver = L.createRegistryResolver(recs); const LO = { allowFixture: true, now: NOW };
  const item = (kind, bytes, i) => ({ audio: bytes, licence: recs[i].record });
  const body = (o = {}) => ({ narration: item('narration', a, 0), music: item('music', m, 1), duration_seconds: 2, usage: { commercial: true, territory: 'GB', media_type: 'organic_social', attribution: 'Music by Synthetic Licensor' }, ...o });
  const code = async (b, lo = LO) => { try { return await validateMix(b, { ...lo, resolver }); } catch (e) { return e.code; } };
  const plan = await code(body()); assert.equal(plan.stems.length, 2); assert.deepEqual(plan.attributions.map((x) => x.text), ['Music by Synthetic Licensor']);
  assert.equal(await code(body({ usage: undefined })), 'AUDIO_USAGE_REQUEST_REQUIRED'); assert.equal(await code(body({ usage: { commercial: true, territory: 'GB', media_type: 'organic_social' } })), 'AUDIO_USAGE_ATTRIBUTION_REQUIRED');
  assert.equal(await code(body({ usage: { commercial: false, territory: 'GB', media_type: 'organic_social' } })), 'AUDIO_USAGE_REQUEST_INVALID'); assert.equal(await code(body({ usage: { commercial: true, territory: 'GB', media_type: 'organic_social', derivative: false } })), 'AUDIO_USAGE_REQUEST_INVALID', 'the caller cannot downgrade the derivative/mix requirement');
  assert.equal(await code(body({ usage: { commercial: true, territory: 'US', media_type: 'organic_social', attribution: 'Music by Synthetic Licensor' } })), 'AUDIO_LICENCE_TERRITORY_NOT_COVERED'); assert.equal(await code(body({ usage: 'x' })), 'AUDIO_USAGE_REQUEST_INVALID');
  const spawned = []; const mixer = new AudioMixer({ isolation: 'local', allowUnsandboxedForTests: true, licenceOptions: LO, licenceResolver: resolver, spawn: (...x) => { spawned.push(x); throw new Error('must not start'); } });
  await assert.rejects(mixer.mix(body({ usage: undefined })), (e) => e.code === 'AUDIO_USAGE_REQUEST_REQUIRED'); await assert.rejects(mixer.mix(body({ music: { audio: m, licence: { ...recs[1].record, commercial_use: false } } })), (e) => e.code === 'AUDIO_LICENCE_NONCOMMERCIAL');
  await assert.rejects(mixer.mix(body({ music: { audio: m, licence: { ...recs[1].record, verification: { status: 'pending', verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'synthetic:verifier-001' } } } })), (e) => e.code === 'AUDIO_LICENCE_UNVERIFIED'); assert.equal(spawned.length, 0, 'no process was started for any denied mix');
});
