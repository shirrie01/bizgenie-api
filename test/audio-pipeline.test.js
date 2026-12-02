'use strict';
// BG-ACC-01 lane D: audio fixture provider, licence validator, inspection and mix. Synthetic audio only (generated in-process by the fixture provider); no provider, no network.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), { spawnSync } = require('node:child_process'), { EventEmitter } = require('node:events');
const { FixtureAudioGenerationProvider, UnconfiguredAudioGenerationProvider, AudioGenerationProvider, normalizePoll, normalizeSubmission, AudioRequestInvalidError } = require('../src/audio-generation');
const { validateLicenceRecord, assertAssetLicensed, AudioLicenceError } = require('../src/media/audioLicence');
const { AudioInspector, parseLoudness, evaluate, audioKind } = require('../src/media/audioInspection');
const { AudioMixer, buildMixArgs, validateMix } = require('../src/media/audioMix');
const have = fs.existsSync('/usr/bin/ffmpeg') && fs.existsSync('/usr/bin/ffprobe');
const sandboxUsable = have && fs.existsSync('/usr/bin/bwrap') && spawnSync('/usr/bin/bwrap', ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--', '/usr/bin/true'], { stdio: 'ignore' }).status === 0;
const NOW = new Date('2026-12-02T12:00:00Z');
const lic = (o = {}) => ({ licence_type: 'fixture', licensor: 'BizGenie Synthetic Fixture', term: { start: '2026-01-01', end: null }, territory: ['WORLDWIDE'], proof_ref: 'fixture:synthetic-001', ...o });
const LO = { allowFixture: true, now: NOW };
const req = (o = {}) => ({ execution_id: 'e1', generation_id: 'g1', user_id: 'u1', project_id: 'p1', kind: 'narration', text: 'Meet the brand', duration_seconds: 3, ...o });
async function gen(o) { const p = new FixtureAudioGenerationProvider(); const s = await p.submit(req(o)); let r; do { r = await p.poll(s); } while (r.status === 'processing'); return r.asset_source.bytes; }
const local = (o = {}) => ({ isolation: 'local', allowUnsandboxedForTests: true, ...o });

test('fixture provider: provider-neutral submit/poll mirroring video generation; deterministic, synthetic, offline', async () => {
  const p = new FixtureAudioGenerationProvider(); assert.ok(p instanceof AudioGenerationProvider);
  const s = await p.submit(req()); assert.deepEqual(Object.keys(s).sort(), ['provider', 'provider_job_id', 'provider_model']); assert.equal((await p.poll(s)).status, 'processing');
  const done = await p.poll(s); assert.equal(done.status, 'completed'); assert.equal(done.asset_source.mime_type, 'audio/wav'); assert.equal(audioKind(done.asset_source.bytes), 'wav'); assert.equal(done.asset_source.bytes.length, 44 + 3 * 48000 * 2);
  const again = await new FixtureAudioGenerationProvider().submit(req()); assert.equal(again.provider_job_id, s.provider_job_id); assert.deepEqual(await gen(), await gen());
  assert.notDeepEqual(await gen(), await gen({ text: 'Another line entirely' })); assert.notDeepEqual(await gen({ kind: 'music' }), await gen({ kind: 'sfx' }));
  for (const kind of ['narration', 'music', 'sfx']) { const b = await gen({ kind }); let peak = 0; for (let i = 44; i < b.length; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i))); assert.ok(peak > 1000 && peak < 32767, kind); }
});
test('fixture provider refuses malformed requests and unknown jobs, bounds its own capacity; the unconfigured provider refuses everything', async () => {
  const p = new FixtureAudioGenerationProvider({ maxJobs: 1 });
  for (const bad of [req({ kind: 'speech' }), req({ duration_seconds: 61 }), req({ duration_seconds: NaN }), req({ text: undefined }), req({ extra: 1 }), null, req({ text: 'x'.repeat(2001) })]) await assert.rejects(p.submit(bad), AudioRequestInvalidError);
  await p.submit(req()); await assert.rejects(p.submit(req({ generation_id: 'g2' })), (e) => e.code === 'AUDIO_FIXTURE_CAPACITY');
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
  assert.throws(() => assertAssetLicensed({ kind: 'podcast', licence: lic() }, LO), (e) => e.code === 'AUDIO_ASSET_KIND_INVALID'); assert.throws(() => assertAssetLicensed({ kind: 'music' }, LO), (e) => e.code === 'AUDIO_LICENCE_REQUIRED'); assert.equal(assertAssetLicensed({ kind: 'sfx', licence: lic() }, LO).licensor, 'BizGenie Synthetic Fixture');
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
test('mix validation is strict before any process: unlicensed or expired assets, bad kinds, bounds, unknown keys', async () => {
  const a = await gen(); const good = { audio: a, licence: lic() }; const code = (r, lo = LO) => { try { validateMix(r, lo); return 'OK'; } catch (e) { return e.code; } };
  assert.equal(code({ narration: good, duration_seconds: 3 }), 'OK'); assert.equal(code({ narration: { audio: a }, duration_seconds: 3 }), 'AUDIO_LICENCE_REQUIRED'); assert.equal(code({ narration: good, duration_seconds: 3 }, { now: NOW }), 'AUDIO_LICENCE_FIXTURE_NOT_ALLOWED');
  assert.equal(code({ music: { audio: a, licence: lic({ term: { start: '2025-01-01', end: '2025-12-31' } }) }, duration_seconds: 3 }), 'AUDIO_LICENCE_EXPIRED'); assert.equal(code({ narration: { audio: Buffer.from('not audio, but long enough to look like a file ........'), licence: lic() }, duration_seconds: 3 }), 'AUDIO_MIX_INPUT_INVALID');
  for (const bad of [null, {}, { duration_seconds: 3 }, { narration: good }, { narration: good, duration_seconds: 0 }, { narration: good, duration_seconds: 61 }, { narration: good, duration_seconds: NaN }, { narration: good, duration_seconds: 3, extra: 1 }, { narration: { ...good, path: '/etc/passwd' }, duration_seconds: 3 }, { narration: good, music_gain_db: 5, duration_seconds: 3 }, { narration: good, duck: 'yes', duration_seconds: 3 },
    { sfx: Array.from({ length: 5 }, () => ({ ...good, start_seconds: 0 })), duration_seconds: 3 }, { sfx: [{ ...good, start_seconds: 9 }], duration_seconds: 3 }, { sfx: 'x', duration_seconds: 3 }]) assert.equal(code(bad), 'AUDIO_MIX_INVALID', JSON.stringify(bad && Object.keys(bad)));
  const plan = validateMix({ narration: good, music: good, sfx: [{ ...good, start_seconds: 1.5 }], duration_seconds: 3 }, LO); const args = buildMixArgs(plan, { inputs: ['/in/in-0.wav', '/in/in-1.wav', '/in/in-2.wav'], output: '/out/output.wav' }), j = args.join(' ');
  assert.match(j, /sidechaincompress/); assert.match(j, /adelay=1500\|1500/); assert.match(j, /loudnorm=I=-16:TP=-1.5/); assert.match(j, /-protocol_whitelist file/); assert.match(j, /-format_whitelist wav,mp3/); assert.equal(args.filter((x) => x === '-i').length, 3); assert.ok(args.every((x) => typeof x === 'string'));
  await assert.rejects(new AudioMixer({ ...local(), licenceOptions: LO }).mix({ narration: { audio: a }, duration_seconds: 3 }), (e) => e.code === 'AUDIO_LICENCE_REQUIRED');
});
function fakeSpawn(handler) { return () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => setImmediate(() => c.emit('close', null)); setImmediate(() => handler(c)); return c; }; }
test('spawn fakes: sandbox denial, tool failure and garbage fail closed in both the inspector and the mixer', async () => {
  const a = await gen(); const mk = (h, o = {}) => ({ ...local(), spawn: fakeSpawn(h), ...o });
  await assert.rejects(new AudioInspector(mk((c) => c.emit('close', 127))).inspect(a), (e) => e.code === 'AUDIO_SANDBOX_UNAVAILABLE' && e.status === 503);
  await assert.rejects(new AudioInspector({ ...mk((c) => { c.stderr.emit('data', 'bwrap: no userns'); c.emit('close', 1); }), isolation: 'bubblewrap', allowUnsandboxedForTests: false }).inspect(a), (e) => e.code === 'AUDIO_SANDBOX_UNAVAILABLE');
  await assert.rejects(new AudioInspector(mk((c) => c.emit('close', 1))).inspect(a), (e) => e.code === 'AUDIO_INPUT_INVALID'); await assert.rejects(new AudioInspector(mk((c) => { c.stdout.emit('data', 'not json'); c.emit('close', 0); })).inspect(a), (e) => e.code === 'AUDIO_INPUT_INVALID');
  await assert.rejects(new AudioInspector(mk((c) => { c.stdout.emit('data', JSON.stringify({ streams: [{ codec_type: 'audio' }, { codec_type: 'video' }], format: { duration: '1' } })); c.emit('close', 0); })).inspect(a), (e) => e.code === 'AUDIO_INPUT_INVALID');
  for (const bad of [Buffer.alloc(0), Buffer.from('x'.repeat(100)), null, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(9 * 1024 * 1024)])]) await assert.rejects(new AudioInspector(local()).inspect(bad), (e) => e.code === 'AUDIO_INPUT_INVALID');
  const m = (h, o) => new AudioMixer({ ...mk(h, o), licenceOptions: LO }); const body = { narration: { audio: a, licence: lic() }, duration_seconds: 3 };
  await assert.rejects(m((c) => c.emit('close', 127)).mix(body), (e) => e.code === 'AUDIO_SANDBOX_UNAVAILABLE'); await assert.rejects(m((c) => c.emit('close', 1)).mix(body), (e) => e.code === 'AUDIO_MIX_FAILED'); await assert.rejects(m((c) => c.emit('close', 0)).mix(body), (e) => e.code === 'AUDIO_MIX_OUTPUT_INVALID');
  const slow = m(() => {}, { timeoutMs: 20 }); await assert.rejects(slow.mix(body), (e) => e.code === 'AUDIO_MIX_FAILED'); assert.equal(slow.active, 0);
  const busy = m((c) => setTimeout(() => c.emit('close', 1), 50), { maxConcurrent: 1 }); const first = busy.mix(body).catch(() => {}); await new Promise((r) => setTimeout(r, 10)); await assert.rejects(busy.mix(body), (e) => e.code === 'AUDIO_MIXER_BUSY'); await first;
});
test('real ffprobe/ffmpeg (test-only local isolation): inspection reports duration, format and loudness; checks flag a wrong duration', { skip: !have }, async () => {
  const a = await gen({ duration_seconds: 4 }); const r = await new AudioInspector(local()).inspect(a, { expected_seconds: 4, sample_rate: 48000, channels: 1, codecs: ['pcm_s16le'] });
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.facts.format, 'wav'); assert.ok(Math.abs(r.facts.duration_seconds - 4) < 0.01); assert.ok(r.facts.integrated_lufs < -10 && r.facts.integrated_lufs > -60, String(r.facts.integrated_lufs)); assert.ok(r.facts.true_peak_dbfs < 0);
  const bad = await new AudioInspector(local()).inspect(a, { expected_seconds: 9, channels: 2, max_true_peak_dbfs: -60 }); assert.equal(bad.ok, false); assert.deepEqual(bad.failures.sort(), ['AUDIO_CHANNELS_UNEXPECTED', 'AUDIO_DURATION_MISMATCH', 'AUDIO_PEAK_TOO_HIGH']);
  const silent = Buffer.concat([a.subarray(0, 44), Buffer.alloc(a.length - 44)]); await assert.rejects(new AudioInspector(local()).inspect(silent), (e) => e.code === 'AUDIO_LOUDNESS_UNMEASURABLE');
});
test('real mix (test-only local isolation): narration + music + sfx become one 48 kHz stereo WAV at the requested duration, loudness-normalised, music ducked under speech', { skip: !have }, async () => {
  const narration = { audio: await gen({ duration_seconds: 3 }), licence: lic() }, music = { audio: await gen({ kind: 'music', duration_seconds: 6 }), licence: lic() }, sfx = { audio: await gen({ kind: 'sfx', duration_seconds: 1 }), licence: lic(), start_seconds: 3.5 };
  const mixer = new AudioMixer({ ...local(), licenceOptions: LO }); const r = await mixer.mix({ narration, music, sfx: [sfx], duration_seconds: 5 });
  assert.equal(audioKind(r.audio), 'wav'); assert.equal(r.report.ok, true); assert.equal(r.report.facts.sample_rate, 48000); assert.equal(r.report.facts.channels, 2); assert.ok(Math.abs(r.report.facts.duration_seconds - 5) <= 0.15); assert.ok(Math.abs(r.report.facts.integrated_lufs + 16) <= 3, String(r.report.facts.integrated_lufs)); assert.ok(r.report.facts.true_peak_dbfs <= -0.5);
  const solo = await mixer.mix({ narration, duration_seconds: 3 }); assert.ok(Math.abs(solo.report.facts.duration_seconds - 3) <= 0.15); assert.ok(Math.abs(solo.report.facts.integrated_lufs + 16) <= 3);
  const again = await mixer.mix({ narration, music, sfx: [sfx], duration_seconds: 5 }); assert.equal(again.audio.length, r.audio.length);
});
test('bubblewrap mode (runs only where the sandbox is usable): the production path mixes and inspects inside the sandbox', { skip: !sandboxUsable }, async () => {
  const narration = { audio: await gen({ duration_seconds: 3 }), licence: lic() }; const r = await new AudioMixer({ licenceOptions: LO }).mix({ narration, duration_seconds: 3 }); assert.equal(r.report.ok, true);
  assert.equal((await new AudioInspector().inspect(r.audio, { channels: 2 })).ok, true);
});
