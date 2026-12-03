'use strict';
// BG-ACC-01 lane D: audio fixture provider, licence validator, inspection and mix. Synthetic audio only (generated in-process by the fixture provider); no provider, no network.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), { spawnSync } = require('node:child_process'), { EventEmitter } = require('node:events');
const { FixtureAudioGenerationProvider, UnconfiguredAudioGenerationProvider, AudioGenerationProvider, normalizePoll, normalizeSubmission, AudioRequestInvalidError } = require('../src/audio-generation');
const { createHash } = require('node:crypto');
const { validateLicenceRecord, resolveAssetLicence, createRegistryResolver, AudioLicenceError } = require('../src/media/audioLicence');
const { AudioInspector, parseLoudness, evaluate, audioKind } = require('../src/media/audioInspection');
const { AudioMixer, buildMixArgs, validateMix } = require('../src/media/audioMix');
const have = fs.existsSync('/usr/bin/ffmpeg') && fs.existsSync('/usr/bin/ffprobe');
const sandboxUsable = have && fs.existsSync('/usr/bin/bwrap') && spawnSync('/usr/bin/bwrap', ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--', '/usr/bin/true'], { stdio: 'ignore' }).status === 0;
const NOW = new Date('2026-12-02T12:00:00Z');
const lic = (o = {}) => ({ licence_type: 'fixture', licensor: 'BizGenie Synthetic Fixture', term: { start: '2026-01-01', end: null }, territory: ['WORLDWIDE'], proof_ref: 'fixture:synthetic-001', asset_sha256: 'a'.repeat(64),
  commercial_use: true, verification: { status: 'verified', verified_at: '2026-06-01T00:00:00Z', verifier_ref: 'synthetic:verifier-001' }, usage: { media_types: ['organic_social', 'paid_social'], derivative_rights: true, mix_rights: true, attribution: { required: false, text: null } }, ...o });
const USE = { commercial: true, territory: 'GB', media_type: 'organic_social' }; const UREQ = { ...USE, derivative: true, mix: true }; // explicit usage request (FD-07)
const sha = (b) => createHash('sha256').update(b).digest('hex');
// server-side registry used as the injected resolver: bound(kind, audio) registers the trusted record for exactly these bytes and returns the request item a caller would send
const ENTRIES = []; const resolver = (q) => createRegistryResolver(ENTRIES)(q);
const bound = (kind, audio, o = {}) => { const licence = lic({ asset_sha256: sha(audio), ...o }); ENTRIES.push({ kind, record: licence }); return { audio, licence }; };
const LO = { allowFixture: true, now: NOW, resolver, usage: UREQ };
const MO = (extra = {}) => ({ licenceOptions: { allowFixture: true, now: NOW }, licenceResolver: resolver, ...extra });
const req = (o = {}) => ({ execution_id: 'e1', generation_id: 'g1', user_id: 'u1', project_id: 'p1', kind: 'narration', text: 'Meet the brand', duration_seconds: 3, ...o });
async function gen(o) { const p = new FixtureAudioGenerationProvider(); const s = { ...(await p.submit(req(o))), user_id: 'u1', project_id: 'p1' }; let r; do { r = await p.poll(s); } while (r.status === 'processing'); return r.asset_source.bytes; }
const local = (o = {}) => ({ isolation: 'local', allowUnsandboxedForTests: true, ...o });

test('fixture provider: provider-neutral submit/poll mirroring video generation; deterministic, synthetic, offline', async () => {
  const p = new FixtureAudioGenerationProvider(); assert.ok(p instanceof AudioGenerationProvider);
  const s0 = await p.submit(req()); const s = { ...s0, user_id: 'u1', project_id: 'p1' }; assert.deepEqual(Object.keys(s0).sort(), ['provider', 'provider_job_id', 'provider_model']); assert.equal((await p.poll(s)).status, 'processing');
  const done = await p.poll(s); assert.equal(done.status, 'completed'); assert.equal(done.asset_source.mime_type, 'audio/wav'); assert.equal(audioKind(done.asset_source.bytes), 'wav'); assert.equal(done.asset_source.bytes.length, 44 + 3 * 48000 * 2);
  const again = await new FixtureAudioGenerationProvider().submit(req()); assert.equal(again.provider_job_id, s.provider_job_id); assert.notEqual((await new FixtureAudioGenerationProvider().submit(req({ user_id: 'u2' }))).provider_job_id, s.provider_job_id, 'job id is tenant-bound'); assert.deepEqual(await gen(), await gen());
  assert.notDeepEqual(await gen(), await gen({ text: 'Another line entirely' })); assert.notDeepEqual(await gen({ kind: 'music' }), await gen({ kind: 'sfx' }));
  for (const kind of ['narration', 'music', 'sfx']) { const b = await gen({ kind }); let peak = 0; for (let i = 44; i < b.length; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i))); assert.ok(peak > 1000 && peak < 32767, kind); }
});
test('fixture provider refuses malformed requests and unknown jobs, bounds its own capacity; the unconfigured provider refuses everything', async () => {
  const p = new FixtureAudioGenerationProvider({ maxJobs: 1 });
  for (const bad of [req({ kind: 'speech' }), req({ duration_seconds: 61 }), req({ duration_seconds: NaN }), req({ text: undefined }), req({ extra: 1 }), null, req({ text: 'x'.repeat(2001) })]) await assert.rejects(p.submit(bad), AudioRequestInvalidError);
  await p.submit(req()); await assert.rejects(p.submit(req({ generation_id: 'g2' })), (e) => e.code === 'AUDIO_FIXTURE_CAPACITY');
  const sub = await p.submit(req({ generation_id: 'g1' })); const other = await p.poll({ ...sub, user_id: 'u2', project_id: 'p1' }); const notenant = await p.poll(sub); const unknown = await p.poll({ provider_job_id: 'nope', user_id: 'u1', project_id: 'p1' });
  assert.equal(other.status, 'failed'); assert.equal(notenant.status, 'failed'); assert.equal(other.error_code, 'AUDIO_PROVIDER_FAILED'); assert.equal((await p.poll({ ...sub, user_id: 'u1', project_id: 'p2' })).status, 'failed', 'another project of the same user'); assert.equal((await p.poll({ ...sub, user_id: 'u1', project_id: 'p1' })).status, 'processing', 'the owner still sees the job'); assert.equal(unknown.status, 'failed');
  const lost = await p.poll({ provider_job_id: 'nope' }); assert.equal(lost.status, 'failed'); assert.equal(lost.error_code, 'AUDIO_PROVIDER_FAILED'); assert.equal((await p.poll(undefined)).status, 'failed');
  const u = new UnconfiguredAudioGenerationProvider(); await assert.rejects(u.submit(), (e) => e.code === 'AUDIO_PROVIDER_SELECTION_REQUIRED'); await assert.rejects(u.poll(), (e) => e.code === 'AUDIO_PROVIDER_SELECTION_REQUIRED');
  assert.throws(() => normalizePoll({ provider: 'x', provider_job_id: 'y', provider_model: 'z', status: 'completed' }), (e) => e.code === 'AUDIO_PROVIDER_RESPONSE_INVALID'); assert.throws(() => normalizeSubmission({}), (e) => e.code === 'AUDIO_PROVIDER_RESPONSE_INVALID');
});
test('licence validator (C6): a complete, in-term, territory-covering, proof-backed record passes; everything else is refused with a stable code', () => {
  const ok = validateLicenceRecord(lic({ licence_type: 'licensed_commercial', territory: ['GB', 'IE'] }), { now: NOW, territory: 'GB' }); assert.ok(Object.isFrozen(ok)); assert.equal(ok.licence_type, 'licensed_commercial');
  const code = (rec, o = { allowFixture: true, now: NOW }) => { try { validateLicenceRecord(rec, o); return 'OK'; } catch (e) { assert.ok(e instanceof AudioLicenceError); return e.code; } };
  assert.equal(code(undefined), 'AUDIO_LICENCE_REQUIRED'); assert.equal(code(null), 'AUDIO_LICENCE_REQUIRED'); assert.equal(code([]), 'AUDIO_LICENCE_REQUIRED'); assert.equal(code({}), 'AUDIO_LICENCE_TYPE_INVALID'); assert.equal(code(lic({ extra: 1 })), 'AUDIO_LICENCE_INVALID');
  assert.equal(code(lic({ licence_type: 'free' })), 'AUDIO_LICENCE_TYPE_INVALID'); assert.equal(code(lic()), 'OK'); assert.equal(code(lic(), { now: NOW }), 'AUDIO_LICENCE_FIXTURE_NOT_ALLOWED');
  assert.equal(code(lic({ licensor: '' })), 'AUDIO_LICENSOR_INVALID'); assert.equal(code(lic({ licensor: 'a<b>' })), 'AUDIO_LICENSOR_INVALID'); assert.equal(code(lic({ proof_ref: '' })), 'AUDIO_LICENCE_PROOF_REQUIRED'); assert.equal(code(lic({ proof_ref: '../etc/passwd' })), 'AUDIO_LICENCE_PROOF_REQUIRED'); assert.equal(code(lic({ proof_ref: undefined })), 'AUDIO_LICENCE_PROOF_REQUIRED');
  assert.equal(code(lic({ term: { start: '2027-01-01', end: null } })), 'AUDIO_LICENCE_NOT_YET_VALID'); assert.equal(code(lic({ term: { start: '2025-01-01', end: '2026-06-30' } })), 'AUDIO_LICENCE_EXPIRED'); assert.equal(code(lic({ term: { start: '2026-05-01', end: '2026-01-01' } })), 'AUDIO_LICENCE_TERM_INVALID');
  assert.equal(code(lic({ term: { start: 'yesterday', end: null } })), 'AUDIO_LICENCE_TERM_INVALID'); assert.equal(code(lic({ term: null })), 'AUDIO_LICENCE_TERM_INVALID'); assert.equal(code(lic({ term: { start: '2026-01-01' } })), 'AUDIO_LICENCE_TERM_INVALID'); assert.equal(code(lic({ term: { start: '2026-01-01', end: null, x: 1 } })), 'AUDIO_LICENCE_TERM_INVALID');
  assert.equal(code(lic({ territory: [] })), 'AUDIO_LICENCE_TERRITORY_INVALID'); assert.equal(code(lic({ territory: ['gb'] })), 'AUDIO_LICENCE_TERRITORY_INVALID'); assert.equal(code(lic({ territory: 'GB' })), 'AUDIO_LICENCE_TERRITORY_INVALID'); assert.equal(code(lic({ territory: ['US'] })), 'AUDIO_LICENCE_TERRITORY_NOT_COVERED');
  assert.equal(code(lic(), { allowFixture: true, now: 'x' }), 'AUDIO_LICENCE_TERM_INVALID'); assert.equal(code(lic(), { allowFixture: true, now: NOW, territory: 'Britain' }), 'AUDIO_LICENCE_TERRITORY_INVALID');
  assert.equal(code(lic({ asset_sha256: undefined })), 'AUDIO_LICENCE_ASSET_BINDING_REQUIRED'); assert.equal(code(lic({ asset_sha256: 'ABC' })), 'AUDIO_LICENCE_ASSET_BINDING_REQUIRED'); assert.equal(code(lic({ asset_sha256: 5 })), 'AUDIO_LICENCE_ASSET_BINDING_REQUIRED');
  assert.throws(() => validateLicenceRecord(lic(), { ...LO, expectedSha256: 'b'.repeat(64) }), (e) => e.code === 'AUDIO_LICENCE_ASSET_MISMATCH');
});
test('inspection helpers are pure: loudness parsing, check evaluation, container sniffing', () => {
  const text = 'Summary:\n\n  Integrated loudness:\n    I:         -16.2 LUFS\n    Threshold: -26.2 LUFS\n\n  Loudness range:\n    LRA:         3.1 LU\n\n  True peak:\n    Peak:       -2.3 dBFS\n'; assert.deepEqual(parseLoudness(text), { integrated_lufs: -16.2, loudness_range_lu: 3.1, true_peak_dbfs: -2.3 });
  assert.equal(parseLoudness('I: -inf LUFS\nPeak: -inf dBFS'), null); assert.equal(parseLoudness(''), null); assert.equal(parseLoudness('nothing'), null);
  const f = { duration_seconds: 3, codec: 'pcm_s16le', sample_rate: 48000, channels: 2, integrated_lufs: -16, true_peak_dbfs: -2 };
  assert.deepEqual(evaluate(f, { min_seconds: 1, max_seconds: 5, expected_seconds: 3, codecs: ['pcm_s16le'], sample_rate: 48000, channels: 2, target_lufs: -16, max_true_peak_dbfs: -1 }), []);
  assert.deepEqual(evaluate(f, { min_seconds: 4, max_seconds: 2, expected_seconds: 9, codecs: ['mp3'], sample_rate: 44100, channels: 1, target_lufs: -23, max_true_peak_dbfs: -3 }).sort(), ['AUDIO_CHANNELS_UNEXPECTED', 'AUDIO_CODEC_UNEXPECTED', 'AUDIO_DURATION_MISMATCH', 'AUDIO_LOUDNESS_OUT_OF_RANGE', 'AUDIO_PEAK_TOO_HIGH', 'AUDIO_SAMPLE_RATE_UNEXPECTED', 'AUDIO_TOO_LONG', 'AUDIO_TOO_SHORT']);
  assert.equal(audioKind(Buffer.from('RIFF....WAVE' + 'x'.repeat(40))), 'wav'); assert.equal(audioKind(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(60)])), 'mp3'); assert.equal(audioKind(Buffer.alloc(100)), null); assert.equal(audioKind('x'), null);
  assert.throws(() => new AudioInspector({ isolation: 'local' }), /AUDIO_SANDBOX_REQUIRED/); assert.throws(() => new AudioInspector({ isolation: 'none' }), /SANDBOX/); assert.throws(() => new AudioInspector({ ffprobe: 'ffprobe' }), /TOOL_PATH/);
});
test('licence term dates are strict calendar dates: impossible dates, hours, minutes and seconds never roll over (review m-D3)', () => {
  const code = (term, now = NOW) => { try { validateLicenceRecord(lic({ term }), { allowFixture: true, now }); return 'OK'; } catch (e) { return e.code; } };
  for (const bad of ['2026-02-31', '2026-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-01-00', '2026-06-15T24:00:00Z', '2026-06-15T23:60:00Z', '2026-06-15T23:59:60Z', '0000-13-01', '2026-1-1', '2026-02-31T10:00:00Z']) assert.equal(code({ start: bad, end: null }), 'AUDIO_LICENCE_TERM_INVALID', bad);
  assert.equal(code({ start: '2026-01-01', end: '2026-02-31' }), 'AUDIO_LICENCE_TERM_INVALID', 'a rolled-over end date is refused instead of extending the licence into March');
  assert.equal(code({ start: '2024-02-29', end: '2026-12-31' }), 'OK', 'a real leap day is accepted'); assert.equal(code({ start: '2026-01-01', end: '2026-12-02T23:59:59Z' }), 'OK');
});
test('licence binds to the bytes and to a server-side resolver (review M-D1): caller-supplied licence alone is never sufficient', async () => {
  const audio = await gen(); const item = { kind: 'music', audio, licence: lic({ asset_sha256: sha(audio) }) }; const reg = createRegistryResolver([{ kind: 'music', record: item.licence }]);
  const code = async (asset, o = {}) => { try { await resolveAssetLicence(asset, { allowFixture: true, now: NOW, resolver: reg, usage: UREQ, ...o }); return 'OK'; } catch (e) { assert.ok(e instanceof AudioLicenceError); return e.code; } };
  assert.equal(await code(item), 'OK'); const r = await resolveAssetLicence(item, { allowFixture: true, now: NOW, resolver: reg, usage: UREQ }); assert.equal(r.asset_sha256, sha(audio)); assert.ok(Object.isFrozen(r.licence)); assert.notEqual(r.bytes, audio, 'a private copy is returned'); assert.deepEqual(r.bytes, audio);
  assert.equal(await code(item, { resolver: undefined }), 'AUDIO_LICENCE_RESOLVER_REQUIRED'); assert.equal(await code(item, { resolver: 'x' }), 'AUDIO_LICENCE_RESOLVER_REQUIRED');
  await assert.rejects(resolveAssetLicence(item, { allowFixture: true, now: NOW, usage: UREQ }), (e) => e.status === 503);
  // other bytes paired with a valid-looking "owned" record: the record's hash does not match the bytes
  const other = await gen({ text: 'Different words entirely' }); assert.equal(await code({ ...item, audio: other }), 'AUDIO_LICENCE_ASSET_MISMATCH');
  // a forged record with the right hash and a made-up proof that the server does not hold
  const forged = { kind: 'music', audio: other, licence: lic({ licence_type: 'owned', asset_sha256: sha(other), proof_ref: 'invented:proof-9' }) }; assert.equal(await code(forged, { allowFixture: false }), 'AUDIO_LICENCE_NOT_FOUND');
  assert.equal(await code(forged), 'AUDIO_LICENCE_NOT_FOUND'); assert.equal(await code({ ...item, kind: 'narration' }), 'AUDIO_LICENCE_NOT_FOUND', 'the registry entry is for another kind');
  // the resolver returns a record that differs from the claim
  const swap = async () => ({ ...item.licence, licensor: 'Somebody Else Ltd' }); assert.equal(await code(item, { resolver: swap }), 'AUDIO_LICENCE_MISMATCH');
  const upgrade = async () => ({ ...item.licence, licence_type: 'owned' }); assert.equal(await code(item, { resolver: upgrade }), 'AUDIO_LICENCE_MISMATCH');
  // the resolver returns a record for different bytes, an expired record, or throws
  assert.equal(await code(item, { resolver: async () => ({ ...item.licence, asset_sha256: 'c'.repeat(64) }) }), 'AUDIO_LICENCE_ASSET_MISMATCH');
  assert.equal(await code(item, { resolver: async () => ({ ...item.licence, term: { start: '2024-01-01', end: '2025-01-01' } }) }), 'AUDIO_LICENCE_EXPIRED');
  assert.equal(await code(item, { resolver: async () => { throw new Error('db down'); } }), 'AUDIO_LICENCE_RESOLVER_UNAVAILABLE'); assert.equal(await code(item, { resolver: async () => null }), 'AUDIO_LICENCE_NOT_FOUND');
  assert.equal(await code({ ...item, licence: undefined }), 'AUDIO_LICENCE_REQUIRED'); assert.equal(await code({ ...item, audio: 'x' }), 'AUDIO_MIX_INPUT_INVALID'); assert.equal(await code({ kind: 'podcast', audio, licence: item.licence }), 'AUDIO_ASSET_KIND_INVALID');
  // mutating the caller's buffer after the call started cannot swap the audio that was hashed
  const mut = Buffer.from(audio); const it2 = { kind: 'music', audio: mut, licence: lic({ asset_sha256: sha(audio) }) }; const res = await resolveAssetLicence(it2, { allowFixture: true, now: NOW, usage: UREQ, resolver: async (q) => { mut[100] ^= 0xff; return createRegistryResolver([{ kind: 'music', record: it2.licence }])(q); } }); assert.equal(sha(res.bytes), sha(audio));
});
test('mix validation is strict before any process: unlicensed or expired assets, bad kinds, bounds, unknown keys', async () => {
  const a = await gen(); const good = bound('narration', a); const code = async (r, lo = LO) => { try { await validateMix(r, lo); return 'OK'; } catch (e) { return e.code; } };
  assert.equal(await code({ narration: good, duration_seconds: 3, usage: USE }), 'OK'); assert.equal(await code({ narration: { audio: a }, duration_seconds: 3, usage: USE }), 'AUDIO_LICENCE_REQUIRED'); assert.equal(await code({ narration: good, duration_seconds: 3, usage: USE }, { now: NOW, resolver }), 'AUDIO_LICENCE_FIXTURE_NOT_ALLOWED');
  assert.equal(await code({ narration: good, duration_seconds: 3, usage: USE }, { allowFixture: true, now: NOW }), 'AUDIO_LICENCE_RESOLVER_REQUIRED', 'no resolver: fail closed even for a well-formed record');
  assert.equal(await code({ music: bound('music', a, { proof_ref: 'fixture:expired-001', term: { start: '2025-01-01', end: '2025-12-31' } }), duration_seconds: 3, usage: USE }), 'AUDIO_LICENCE_EXPIRED'); assert.equal(await code({ narration: { audio: Buffer.from('not audio, but long enough to look like a file ........'), licence: lic() }, duration_seconds: 3, usage: USE }), 'AUDIO_MIX_INPUT_INVALID');
  const b = await gen({ text: 'Other bytes' }); assert.equal(await code({ narration: { audio: b, licence: good.licence }, duration_seconds: 3, usage: USE }), 'AUDIO_LICENCE_ASSET_MISMATCH', 'licence of A attached to the bytes of B');
  for (const bad of [null, {}, { duration_seconds: 3, usage: USE }, { narration: good }, { narration: good, duration_seconds: 0 }, { narration: good, duration_seconds: 61 }, { narration: good, duration_seconds: NaN }, { narration: good, duration_seconds: 3, extra: 1 }, { narration: { ...good, path: '/etc/passwd' }, duration_seconds: 3, usage: USE }, { narration: good, music_gain_db: 5, duration_seconds: 3, usage: USE }, { narration: good, duck: 'yes', duration_seconds: 3, usage: USE },
    { sfx: Array.from({ length: 5 }, () => ({ ...good, start_seconds: 0 })), duration_seconds: 3, usage: USE }, { sfx: [{ ...good, start_seconds: 9 }], duration_seconds: 3, usage: USE }, { sfx: 'x', duration_seconds: 3, usage: USE }]) assert.equal(await code(bad), 'AUDIO_MIX_INVALID', JSON.stringify(bad && Object.keys(bad)));
  const sfx = bound('sfx', a); const music = bound('music', a); const plan = await validateMix({ narration: good, music, sfx: [{ ...sfx, start_seconds: 1.5 }], duration_seconds: 3, usage: USE }, LO); const args = buildMixArgs(plan, { inputs: ['/in/in-0.wav', '/in/in-1.wav', '/in/in-2.wav'], output: '/out/output.wav' }), j = args.join(' ');
  assert.equal(plan.stems[0].sha256, sha(a)); assert.equal(plan.stems[0].licence.asset_sha256, sha(a));
  assert.match(j, /sidechaincompress/); assert.match(j, /adelay=1500\|1500/); assert.match(j, /loudnorm=I=-16:TP=-1.5/); assert.match(j, /-protocol_whitelist file/); assert.match(j, /-format_whitelist wav,mp3/); assert.equal(args.filter((x) => x === '-i').length, 3); assert.ok(args.every((x) => typeof x === 'string'));
  await assert.rejects(new AudioMixer({ ...local(), ...MO() }).mix({ narration: { audio: a }, duration_seconds: 3, usage: USE }), (e) => e.code === 'AUDIO_LICENCE_REQUIRED');
  await assert.rejects(new AudioMixer({ ...local(), licenceOptions: { allowFixture: true, now: NOW } }).mix({ narration: good, duration_seconds: 3, usage: USE }), (e) => e.code === 'AUDIO_LICENCE_RESOLVER_REQUIRED' && e.status === 503);
  assert.throws(() => new AudioMixer({ ...local(), licenceResolver: 'x' }), /RESOLVER_INVALID/);
});
function fakeSpawn(handler) { return () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => setImmediate(() => c.emit('close', null)); setImmediate(() => handler(c)); return c; }; }
test('spawn fakes (test-only local runner): tool failure and garbage fail closed in both the inspector and the mixer', async () => {
  const a = await gen(); const mk = (h, o = {}) => ({ ...local(), spawn: fakeSpawn(h), ...o });
  await assert.rejects(new AudioInspector(mk((c) => c.emit('close', 127))).inspect(a), (e) => e.code === 'AUDIO_SANDBOX_UNAVAILABLE' && e.status === 503);
  await assert.rejects(new AudioInspector(mk((c) => c.emit('close', 1))).inspect(a), (e) => e.code === 'AUDIO_INPUT_INVALID'); await assert.rejects(new AudioInspector(mk((c) => { c.stdout.emit('data', 'not json'); c.emit('close', 0); })).inspect(a), (e) => e.code === 'AUDIO_INPUT_INVALID');
  await assert.rejects(new AudioInspector(mk((c) => { c.stdout.emit('data', JSON.stringify({ streams: [{ codec_type: 'audio' }, { codec_type: 'video' }], format: { duration: '1' } })); c.emit('close', 0); })).inspect(a), (e) => e.code === 'AUDIO_INPUT_INVALID');
  for (const bad of [Buffer.alloc(0), Buffer.from('x'.repeat(100)), null, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(9 * 1024 * 1024)])]) await assert.rejects(new AudioInspector(local()).inspect(bad), (e) => e.code === 'AUDIO_INPUT_INVALID');
  const m = (h, o) => new AudioMixer({ ...mk(h, o), ...MO() }); const body = { narration: bound('narration', a), duration_seconds: 3, usage: USE };
  await assert.rejects(m((c) => c.emit('close', 127)).mix(body), (e) => e.code === 'AUDIO_SANDBOX_UNAVAILABLE'); await assert.rejects(m((c) => c.emit('close', 1)).mix(body), (e) => e.code === 'AUDIO_MIX_FAILED'); await assert.rejects(m((c) => c.emit('close', 0)).mix(body), (e) => e.code === 'AUDIO_MIX_OUTPUT_INVALID');
  const slow = m(() => {}, { timeoutMs: 20 }); await assert.rejects(slow.mix(body), (e) => e.code === 'AUDIO_MIX_FAILED'); assert.equal(slow.active, 0);
  const busy = m((c) => setTimeout(() => c.emit('close', 1), 50), { maxConcurrent: 1 }); const first = busy.mix(body).catch(() => {}); await new Promise((r) => setTimeout(r, 10)); await assert.rejects(busy.mix(body), (e) => e.code === 'AUDIO_MIXER_BUSY'); await first;
});

// ---- bubblewrap path through the C1 helper, driven by tiny stub tools (no real sandbox, no network) ----
const os = require('node:os'), path = require('node:path');
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-d2-audio-')); test.after(() => fs.rmSync(stubDir, { recursive: true, force: true }));
const tool = (name, body) => { const f = path.join(stubDir, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; };
const PASS = 'while [ "$1" != "--" ]; do shift; done; shift; exec "$@"'; const prl = tool('prlimit', PASS);
test('bubblewrap path goes through the C1 helper: a setup failure line is unavailable (503); the same text printed later or over several lines by the tool is NOT; a runaway writer is killed by the output watcher', async () => {
  const a = await gen(); const body = () => ({ narration: bound('narration', a), duration_seconds: 3, usage: USE }); const bw = (script) => tool(`bwrap-${Math.random().toString(36).slice(2)}`, script);
  const mixer = (script, o = {}) => new AudioMixer({ bwrap: bw(script), prlimit: prl, ...MO(), ...o });
  await assert.rejects(mixer('echo "bwrap: No permissions to create new namespace" >&2; exit 1').mix(body()), (e) => e.code === 'AUDIO_SANDBOX_UNAVAILABLE' && e.status === 503);
  await assert.rejects(mixer('echo "ffmpeg failed" >&2; echo "bwrap: pretend" >&2; exit 1').mix(body()), (e) => e.code === 'AUDIO_MIX_FAILED', 'hostile tool text later in stderr cannot force a retryable unavailable');
  await assert.rejects(mixer('echo "bwrap: x" >&2; echo "more" >&2; exit 1').mix(body()), (e) => e.code === 'AUDIO_MIX_FAILED');
  await assert.rejects(mixer('exit 1').mix(body()), (e) => e.code === 'AUDIO_MIX_FAILED'); await assert.rejects(mixer('exit 0').mix(body()), (e) => e.code === 'AUDIO_MIX_OUTPUT_INVALID');
  await assert.rejects(new AudioMixer({ bwrap: '/nonexistent/bwrap', prlimit: prl, ...MO() }).mix(body()), (e) => e.code === 'AUDIO_SANDBOX_UNAVAILABLE');
  // watcher: the stub finds the writable output directory (--bind HOST /out) and floods it; it must be killed long before the timeout
  const flood = 'out=""; while [ $# -gt 0 ]; do if [ "$1" = "--bind" ] && [ "$3" = "/out" ]; then out="$2"; fi; shift; done; head -c 40000000 /dev/zero > "$out/output.wav"; exec sleep 20';
  const t0 = Date.now(); await assert.rejects(mixer(flood, { timeoutMs: 30000 }).mix(body()), (e) => e.code === 'AUDIO_MIX_FAILED'); assert.ok(Date.now() - t0 < 10000, 'killed by the watcher, not the timeout');
  // inspector probe uses the same helper
  await assert.rejects(new AudioInspector({ bwrap: bw('echo "bwrap: denied" >&2; exit 1'), prlimit: prl }).inspect(a), (e) => e.code === 'AUDIO_SANDBOX_UNAVAILABLE');
  await assert.rejects(new AudioInspector({ bwrap: bw('echo "ok" >&2; exit 1'), prlimit: prl }).inspect(a), (e) => e.code === 'AUDIO_INPUT_INVALID');
});
test('port: runHardened refuses a non-bubblewrap argv, unknown isolation modes, and the read-only builder is byte-identical to the previous hand-rolled hardening argv', async () => {
  const port = require('../src/media/stillSandboxPort');
  await assert.rejects(port.runHardened(['/bin/echo', 'x'], { timeoutMs: 1000 }), /SANDBOX_REQUIRED/); await assert.rejects(port.runHardened(['/usr/bin/bwrap'], { isolation: 'none', timeoutMs: 1000 }), /SANDBOX_REQUIRED/);
  assert.deepEqual(port.buildReadOnlySandboxArgs({ files: [['/tmp/x/f.png', '/in/f.png']], command: ['/usr/bin/ffprobe', '-version'] }), ['/usr/bin/bwrap', '--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--ro-bind', '/etc/alternatives', '/etc/alternatives', '--proc', '/proc', '--dev', '/dev', '--size', '1048576', '--tmpfs', '/tmp', '--dir', '/in', '--ro-bind', '/tmp/x/f.png', '/in/f.png', '--chdir', '/in', '--clearenv', '--setenv', 'LANG', 'C', '--setenv', 'LC_ALL', 'C', '--', '/usr/bin/ffprobe', '-version']);
  assert.equal(port.sandboxDenied({ status: 'unavailable' }), true); assert.equal(port.sandboxDenied({ status: 'invalid', code: 127, stderr: 'bwrap: x' }), false);
});
test('real ffprobe/ffmpeg (test-only local isolation): inspection reports duration, format and loudness; checks flag a wrong duration', { skip: !have }, async () => {
  const a = await gen({ duration_seconds: 4 }); const r = await new AudioInspector(local()).inspect(a, { expected_seconds: 4, sample_rate: 48000, channels: 1, codecs: ['pcm_s16le'] });
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.facts.format, 'wav'); assert.ok(Math.abs(r.facts.duration_seconds - 4) < 0.01); assert.ok(r.facts.integrated_lufs < -10 && r.facts.integrated_lufs > -60, String(r.facts.integrated_lufs)); assert.ok(r.facts.true_peak_dbfs < 0);
  const bad = await new AudioInspector(local()).inspect(a, { expected_seconds: 9, channels: 2, max_true_peak_dbfs: -60 }); assert.equal(bad.ok, false); assert.deepEqual(bad.failures.sort(), ['AUDIO_CHANNELS_UNEXPECTED', 'AUDIO_DURATION_MISMATCH', 'AUDIO_PEAK_TOO_HIGH']);
  const silent = Buffer.concat([a.subarray(0, 44), Buffer.alloc(a.length - 44)]); await assert.rejects(new AudioInspector(local()).inspect(silent), (e) => e.code === 'AUDIO_LOUDNESS_UNMEASURABLE');
});
test('real mix (test-only local isolation): narration + music + sfx become one 48 kHz stereo WAV at the requested duration, loudness-normalised, music ducked under speech', { skip: !have }, async () => {
  const narration = bound('narration', await gen({ duration_seconds: 3 })), music = bound('music', await gen({ kind: 'music', duration_seconds: 6 })), sfx = { ...bound('sfx', await gen({ kind: 'sfx', duration_seconds: 1 })), start_seconds: 3.5 };
  const mixer = new AudioMixer({ ...local(), ...MO() }); const r = await mixer.mix({ narration, music, sfx: [sfx], duration_seconds: 5, usage: USE });
  assert.equal(audioKind(r.audio), 'wav'); assert.equal(r.report.ok, true); assert.equal(r.report.facts.sample_rate, 48000); assert.equal(r.report.facts.channels, 2); assert.ok(Math.abs(r.report.facts.duration_seconds - 5) <= 0.15); assert.ok(Math.abs(r.report.facts.integrated_lufs + 16) <= 3, String(r.report.facts.integrated_lufs)); assert.ok(r.report.facts.true_peak_dbfs <= -0.5);
  const solo = await mixer.mix({ narration, duration_seconds: 3, usage: USE }); assert.ok(Math.abs(solo.report.facts.duration_seconds - 3) <= 0.15); assert.ok(Math.abs(solo.report.facts.integrated_lufs + 16) <= 3);
  const again = await mixer.mix({ narration, music, sfx: [sfx], duration_seconds: 5, usage: USE }); assert.equal(again.audio.length, r.audio.length);
  await assert.rejects(mixer.mix({ narration: { audio: await gen({ text: 'Unlicensed other bytes' }), licence: narration.licence }, duration_seconds: 3, usage: USE }), (e) => e.code === 'AUDIO_LICENCE_ASSET_MISMATCH');
});
test('bubblewrap mode (runs only where the sandbox is usable): the production path mixes and inspects inside the sandbox', { skip: !sandboxUsable }, async () => {
  const narration = bound('narration', await gen({ duration_seconds: 3, usage: USE })); const r = await new AudioMixer(MO()).mix({ narration, duration_seconds: 3, usage: USE }); assert.equal(r.report.ok, true);
  assert.equal((await new AudioInspector().inspect(r.audio, { channels: 2 })).ok, true);
});

test('CD-3 read-once (review MINOR-1): a getter on `audio` (or on any field) cannot pass the 5 MiB limit with one value and deliver another; the plan holds private copies', async () => {
  const a = await gen(); const good = bound('narration', a); const big = Buffer.concat([a, Buffer.alloc(6 * 1024 * 1024)]);
  let reads = 0; const evil = { get audio() { reads += 1; return reads === 1 ? a : big; }, licence: good.licence };
  await assert.rejects(validateMix({ narration: evil, duration_seconds: 3, usage: USE }, LO), (e) => e.code === 'AUDIO_MIX_INVALID'); assert.equal(reads, 0, 'the accessor is never invoked');
  await assert.rejects(validateMix({ narration: { audio: big, licence: { ...good.licence, asset_sha256: sha(big) } }, duration_seconds: 3, usage: USE }, LO), (e) => e.code === 'AUDIO_MIX_INPUT_INVALID', 'over 5 MiB is refused');
  let top = 0; await assert.rejects(validateMix({ get narration() { top += 1; return good; }, duration_seconds: 3, usage: USE }, LO), (e) => e.code === 'AUDIO_MIX_INVALID'); assert.equal(top, 0);
  const licGetter = { audio: a, get licence() { return good.licence; } }; await assert.rejects(validateMix({ narration: licGetter, duration_seconds: 3, usage: USE }, LO), (e) => e.code === 'AUDIO_MIX_INVALID');
  // a Proxy is read through ordinary data-property descriptors exactly once per key
  const gets = []; const px = new Proxy({ audio: a, licence: good.licence }, { get(t, k) { gets.push(k); return t[k]; } }); const plan = await validateMix({ narration: px, duration_seconds: 3, usage: USE }, LO); assert.deepEqual(gets, []);
  // mutation of the caller's buffer after validation does not reach the stem bytes (the SHA-256 and the mixed bytes are the same private copy)
  const mut = Buffer.from(a); const it = bound('music', mut); const p2 = await validateMix({ music: it, duration_seconds: 3, usage: USE }, LO); mut[100] ^= 0xff; assert.notEqual(p2.stems[0].bytes, mut); assert.equal(sha(p2.stems[0].bytes), p2.stems[0].sha256); assert.ok(plan.stems.length === 1);
  // resolveAssetLicence called directly reads each property of the asset once and refuses an accessor licence / resolver result
  let kr = 0; const direct = { get kind() { kr += 1; return kr === 1 ? 'music' : 'sfx'; }, audio: a, licence: bound('music', a).licence }; await resolveAssetLicence(direct, LO).catch(() => {}); assert.equal(kr, 1);
  await assert.rejects(resolveAssetLicence({ kind: 'music', audio: a, licence: { ...good.licence, get proof_ref() { return 'fixture:synthetic-001'; } } }, LO), (e) => e.code === 'AUDIO_LICENCE_INVALID');
});

test('CD-3 production licence-resolver hook: only a stored-metadata resolver is accepted under NODE_ENV=production; the echo double is test-only and refused there', async () => {
  const { createStoredMetadataResolver, isStoredMetadataResolver, assertProductionLicenceResolver, createEchoResolverForTests } = require('../src/media/audioLicence');
  const a = await gen(); const item = bound('music', a); const prev = process.env.NODE_ENV;
  const code = async (r, o = {}) => { try { await resolveAssetLicence(item_(r), { now: NOW, usage: UREQ, ...o }); return 'OK'; } catch (e) { return e.code || e.message; } };
  const item_ = (r) => ({ kind: 'music', audio: a, licence: item.licence, _r: r });
  try {
    delete process.env.NODE_ENV;
    // outside production the labelled echo double works (test-only) and anything else still needs a resolver
    const echo = createEchoResolverForTests({ record: item.licence }); assert.equal(echo.testOnly, true); assert.equal(await code(echo, { allowFixture: true, resolver: echo }), 'OK');
    // a stored-metadata resolver delegates to `load` with only { kind, asset_sha256, proof_ref } (never the request body)
    const seen = []; const stored = createStoredMetadataResolver({ load: async (q) => { seen.push(q); return item.licence; } }); assert.equal(isStoredMetadataResolver(stored), true); assert.equal(isStoredMetadataResolver(resolver), false); assert.equal(isStoredMetadataResolver(echo), false);
    assert.equal(await code(stored, { allowFixture: true, resolver: stored }), 'OK'); assert.deepEqual(Object.keys(seen[0]).sort(), ['asset_sha256', 'kind', 'proof_ref']); assert.equal(seen[0].asset_sha256, sha(a));
    assert.throws(() => createStoredMetadataResolver({}), /STORE_REQUIRED/); assert.throws(() => createStoredMetadataResolver({ load: 'x' }), /STORE_REQUIRED/);
    assert.equal(assertProductionLicenceResolver(resolver, { allowFixture: true }), true, 'no-op outside production');
    process.env.NODE_ENV = 'production';
    // production: the echo double cannot even be created, and neither it, the registry resolver nor any ad-hoc function is accepted by the mixer or by resolveAssetLicence
    assert.throws(() => createEchoResolverForTests({ record: item.licence }), /TEST_ONLY/);
    for (const bad of [resolver, createRegistryResolver([{ kind: 'music', record: item.licence }]), async () => item.licence, undefined]) {
      if (bad !== undefined) { assert.throws(() => new AudioMixer({ ...MO({ licenceOptions: {} }), licenceResolver: bad }), /RESOLVER_NOT_STORED_METADATA/); assert.equal(await code(bad, { resolver: bad }), 'AUDIO_LICENCE_RESOLVER_NOT_STORED_METADATA'); }
    }
    assert.throws(() => new AudioMixer({ licenceOptions: {} }), /RESOLVER_NOT_STORED_METADATA/, 'no resolver at all is refused at construction in production');
    assert.throws(() => new AudioMixer({ licenceResolver: stored, licenceOptions: { allowFixture: true } }), /FIXTURE_LICENCE_FORBIDDEN_IN_PRODUCTION/);
    const m = new AudioMixer({ licenceResolver: stored, licenceOptions: { now: NOW } }); assert.ok(m instanceof AudioMixer);
    // a stored-metadata resolver is accepted in production; a 'fixture' record is still refused because allowFixture is off
    assert.equal(await code(stored, { resolver: stored }), 'AUDIO_LICENCE_FIXTURE_NOT_ALLOWED');
    const real = bound('music', a, { licence_type: 'licensed_commercial', proof_ref: 'LIC:prod-0001', licensor: 'Example Music Ltd' }); const st2 = createStoredMetadataResolver({ load: async () => real.licence });
    assert.equal((await resolveAssetLicence({ kind: 'music', audio: a, licence: real.licence }, { now: NOW, resolver: st2, usage: UREQ })).licence.licence_type, 'licensed_commercial');
  } finally { if (prev === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prev; }
});
