'use strict';
// Lane C Tier-1 fingerprint: pure parsers on canned outputs, orchestration and failure behaviour with FAKE port/spawn (no tool runs), plus a real-sandbox test that SKIPS where bubblewrap is unusable.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process'); const { EventEmitter } = require('node:events');
const T1 = require('../src/reference-studio/fingerprintT1');
const realPort = require('../src/reference-studio/sandboxPort');
const { CreativeFingerprintV1 } = require('../src/reference-studio/schemas');

// Canned from a synthetic lavfi clip (3 x 2 s solid colours + 440 Hz tone), captured with the exact ffprobe/ffmpeg arguments used by the extractor.
const PROBE = { streams: [{ index: 0, codec_name: 'h264', codec_type: 'video', width: 320, height: 180, pix_fmt: 'yuv420p', avg_frame_rate: '25/1', duration: '6.000000' }, { index: 1, codec_name: 'aac', codec_type: 'audio', sample_rate: '44100', channels: 1, duration: '6.000000' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '6.000000', size: '61848', nb_streams: 2 } };
const SCENES = 'frame:0    pts:25600   pts_time:2\nlavfi.scene_score=0.400000\nframe:1    pts:51200   pts_time:4\nlavfi.scene_score=1.000000\n';
const LOUD = 'frame:0    pts:0       pts_time:0\nlavfi.r128.I=-70.000\nframe:1    pts:4410    pts_time:0.1\nlavfi.r128.I=-70.000\nframe:59   pts:260190  pts_time:5.9\nlavfi.r128.I=-21.766\n';
const strip = (colours) => Buffer.concat(colours.map(([r, g, b]) => Buffer.from(Array.from({ length: 256 }, () => [r, g, b]).flat())));
const STRIP = strip([[255, 0, 0], [255, 0, 0], [0, 0, 255], [0, 0, 255], [255, 255, 255], [255, 255, 255]]);

test('parseProbe reads duration, size, fps and audio presence; rejects non-MP4, no/multiple video, bad numbers', () => {
  assert.deepEqual(T1.parseProbe(PROBE), { duration: 6, width: 320, height: 180, fps: 25, hasAudio: true, videoStreams: 1, audioStreams: 1 });
  assert.equal(T1.parseProbe({ ...PROBE, streams: [PROBE.streams[0]] }).hasAudio, false);
  const v = PROBE.streams[0];
  for (const bad of [null, {}, { ...PROBE, streams: [] }, { ...PROBE, streams: [v, v] }, { ...PROBE, format: { ...PROBE.format, format_name: 'matroska,webm' } }, { ...PROBE, format: { ...PROBE.format, duration: 'N/A' } }, { ...PROBE, format: { ...PROBE.format, duration: '0' } }, { ...PROBE, streams: [{ ...v, width: 0 }] }]) assert.throws(() => T1.parseProbe(bad), { code: 'FINGERPRINT_INPUT_INVALID' });
  assert.equal(T1.parseProbe({ ...PROBE, streams: [{ ...v, avg_frame_rate: '0/0' }] }).fps, null);
});
test('parseSceneMetadata extracts cut times and scores, ignores noise, sorts, drops negatives; empty input means no cuts', () => {
  assert.deepEqual(T1.parseSceneMetadata(SCENES), [{ t: 2, score: 0.4 }, { t: 4, score: 1 }]);
  assert.deepEqual(T1.parseSceneMetadata(''), []); assert.deepEqual(T1.parseSceneMetadata(null), []);
  assert.deepEqual(T1.parseSceneMetadata('garbage\nlavfi.scene_score=0.5\nframe:0 pts:1 pts_time:-3\nlavfi.scene_score=0.9\nframe:1 pts:2 pts_time:5\nlavfi.scene_score=0.5'), [{ t: 5, score: 0.5 }]);
});
test('parseLoudness takes the last integrated value, clamps, and returns null when absent', () => {
  assert.equal(T1.parseLoudness(LOUD), -21.766); assert.equal(T1.parseLoudness(''), null); assert.equal(T1.parseLoudness('lavfi.r128.I=-500'), -100);
});
test('parsePaletteStrip: dominant colours, shares, luma and contrast are exact and order-stable; bad buffers are refused', () => {
  const p = T1.parsePaletteStrip(STRIP);
  assert.equal(p.frames, 6); assert.deepEqual(p.dominant.map((d) => d.hex), ['#2020e0', '#e02020', '#e0e0e0']); assert.deepEqual(p.dominant.map((d) => d.share), [0.3333, 0.3333, 0.3333]);
  assert.equal(p.mean_luma, r(((1 + 0.0722 + 0.2126) / 3))); assert.equal(p.hook_mean_luma, r((0.2126 + 0.2126 + 0.0722) / 3));
  assert.ok(p.luma_contrast > 0 && p.luma_contrast <= 1);
  assert.deepEqual(T1.parsePaletteStrip(STRIP), p);
  for (const bad of [Buffer.alloc(0), Buffer.alloc(100), Buffer.alloc(768 * 2 + 1), 'x', Buffer.alloc(768 * 121)]) assert.throws(() => T1.parsePaletteStrip(bad), { code: 'FINGERPRINT_INPUT_INVALID' });
  function r(n) { return Math.round(n * 1e4) / 1e4; }
});
test('buildFeatures derives scene durations, average shot length, cuts per minute and hook-window facts', () => {
  const f = T1.buildFeatures({ probe: T1.parseProbe(PROBE), cuts: T1.parseSceneMetadata(SCENES), palette: T1.parsePaletteStrip(STRIP), loudness: -21.766 });
  assert.deepEqual(f.scene_durations_seconds.value, [2, 2, 2]); assert.equal(f.scene_count.value, 3); assert.equal(f.average_shot_length_seconds.value, 2); assert.equal(f.cuts_per_minute.value, 20);
  assert.deepEqual(f.hook_window.value, { window_seconds: 3, cuts_in_window: 1, first_cut_seconds: 2, mean_luma: f.hook_window.value.mean_luma });
  assert.deepEqual(f.audio.value, { has_audio: true, integrated_loudness_lufs: -21.766 }); assert.equal(f.fps.value, 25);
  for (const x of Object.values(f)) assert.deepEqual([x.method, x.confidence, x.extractor_version], ['deterministic', 1, T1.EXTRACTOR_VERSION]);
  const still = T1.buildFeatures({ probe: { ...T1.parseProbe(PROBE), hasAudio: false }, cuts: [], palette: T1.parsePaletteStrip(STRIP), loudness: null });
  assert.deepEqual(still.scene_durations_seconds.value, [6]); assert.equal(still.cuts_per_minute.value, 0); assert.equal(still.hook_window.value.first_cut_seconds, null); assert.equal(still.audio.value.integrated_loudness_lufs, null);
  assert.throws(() => T1.buildFeatures({ probe: { ...T1.parseProbe(PROBE), duration: 4000 }, cuts: Array.from({ length: 2001 }, (_, i) => ({ t: i + 1, score: 1 })), palette: T1.parsePaletteStrip(STRIP), loudness: null }), { code: 'FINGERPRINT_INPUT_INVALID' });
});

// ---- orchestration with fakes ----
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64, 7)]);
const input = { bytes: MP4, asset_ref: { asset_id: '22222222-2222-4222-8222-222222222222', sha256: 'a'.repeat(64) }, scope: { tenant_id: 't', project_id: 'p', brand_id: 'b' } };
const CFG = { maxBytes: 1024 * 1024, maxDurationSeconds: 120 };
const NOW = () => new Date('2026-12-02T12:00:00Z');
function fakes({ probe = { ok: true, info: PROBE }, behave = {} } = {}) {
  const calls = { spawn: [], probe: [], copy: [] };
  const port = {
    writeImmutableCopy: async (dir, bytes, max) => { calls.copy.push(max); return realPort.writeImmutableCopy(dir, bytes, max); },
    readRegularOutput: realPort.readRegularOutput,
    probeHardened: async (o) => { calls.probe.push(o); return typeof probe === 'function' ? probe(o) : probe; },
    buildSandboxArgs: ({ inputs, outputDir, command }) => ['SANDBOX', outputDir, ...inputs.flat(), '--', ...command],
  };
  const spawn = (cmd, argv, opts) => {
    calls.spawn.push({ cmd, argv, opts });
    if (behave.throwOnSpawn) throw new Error('EAGAIN');
    const child = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null, 'SIGKILL')); };
    const outDir = argv[argv.indexOf('SANDBOX') + 1], name = argv.join(' ').includes('scene,') ? 'scenes' : argv.join(' ').includes('ebur128') ? 'loudness' : 'palette';
    setImmediate(() => {
      if (behave.hang) return;
      if (behave.error) return child.emit('error', new Error('x'));
      if (behave.stderr) child.stderr.emit('data', behave.stderr);
      const w = behave.write && name in behave.write ? behave.write[name] : { scenes: SCENES, palette: STRIP, loudness: LOUD }[name];
      if (w !== null && behave.code === undefined) fs.writeFileSync(path.join(outDir, T1.PASSES[name].out), w);
      child.emit('close', behave.code ?? 0, behave.signal ?? null);
    });
    return child;
  };
  return { port, spawn, calls };
}
const run = (f, over = {}, cfg = CFG) => T1.extractFingerprintT1(input, cfg, { port: f.port, spawn: f.spawn, now: NOW, ...over });

test('orchestration: a valid clip yields a schema-valid, deterministic fingerprint; every tool pass is wrapped by the sandbox helper and prlimit', async () => {
  const f = fakes(); const a = await run(f), b = await run(fakes());
  assert.deepEqual(a, b); assert.equal(CreativeFingerprintV1.safeParse(a).success, true);
  assert.equal(a.features.scene_count.value, 3); assert.equal(a.features.audio.value.integrated_loudness_lufs, -21.766); assert.equal(a.extractor.tier, 'T1');
  assert.equal(f.calls.spawn.length, 3);
  for (const s of f.calls.spawn) { assert.equal(s.cmd, '/usr/bin/prlimit'); assert.equal(s.opts.shell, false); assert.ok(s.argv.includes('SANDBOX')); assert.ok(s.argv.indexOf('/usr/bin/ffmpeg') > s.argv.indexOf('SANDBOX')); assert.deepEqual(Object.keys(s.opts.env).sort(), ['LANG', 'LC_ALL', 'PATH']); }
  assert.equal(f.calls.probe[0].isolation, undefined); assert.equal('ffprobe' in f.calls.probe[0], false);
});
test('a clip without audio skips the loudness pass', async () => {
  const f = fakes({ probe: { ok: true, info: { ...PROBE, streams: [PROBE.streams[0]] } } }); const fp = await run(f);
  assert.equal(f.calls.spawn.length, 2); assert.equal(fp.features.audio.value.has_audio, false);
});
test('no cuts: an empty scene file is a valid single-scene result', async () => { const fp = await run(fakes({ behave: { write: { scenes: '' } } })); assert.deepEqual(fp.features.scene_durations_seconds.value, [6]); });
test('every tool failure fails closed with a stable code and never returns a partial fingerprint', async () => {
  const cases = [
    ['probe unavailable', fakes({ probe: { unavailable: true } }), 'FINGERPRINT_SANDBOX_UNAVAILABLE'],
    ['probe invalid', fakes({ probe: { invalid: true } }), 'FINGERPRINT_INPUT_INVALID'],
    ['probe garbage', fakes({ probe: { ok: true, info: { streams: 'x' } } }), 'FINGERPRINT_INPUT_INVALID'],
    ['spawn throws', fakes({ behave: { throwOnSpawn: true } }), 'FINGERPRINT_SANDBOX_UNAVAILABLE'],
    ['spawn error event', fakes({ behave: { error: true } }), 'FINGERPRINT_SANDBOX_UNAVAILABLE'],
    ['bwrap namespace denial', fakes({ behave: { stderr: 'bwrap: No permissions to create new namespace', code: 1 } }), 'FINGERPRINT_SANDBOX_UNAVAILABLE'],
    ['m-C-regex: a hostile tool printing the words mid-stream is invalid input, not a retryable 503', fakes({ behave: { stderr: 'x\nbwrap: pretend\nmore', code: 1 } }), 'FINGERPRINT_INPUT_INVALID'],
    ['tool missing (127)', fakes({ behave: { code: 127 } }), 'FINGERPRINT_SANDBOX_UNAVAILABLE'],
    ['ffmpeg non-zero exit', fakes({ behave: { code: 1 } }), 'FINGERPRINT_INPUT_INVALID'],
    ['killed by signal', fakes({ behave: { signal: 'SIGKILL', code: null } }), 'FINGERPRINT_INPUT_INVALID'],
    ['output missing', fakes({ behave: { write: { scenes: null } } }), 'FINGERPRINT_INPUT_INVALID'],
    ['palette output wrong size', fakes({ behave: { write: { palette: Buffer.alloc(100) } } }), 'FINGERPRINT_INPUT_INVALID'],
  ];
  for (const [name, f, code] of cases) { await assert.rejects(run(f), (e) => e.code === code, name); }
});
test('timeout kills the child and fails closed', async () => { const f = fakes({ behave: { hang: true } }); await assert.rejects(run(f, { timeoutMs: 20 }), { code: 'FINGERPRINT_INPUT_INVALID' }); });
test('a symlink planted in the output directory is refused', async () => {
  const f = fakes(); const orig = f.spawn;
  f.spawn = (cmd, argv, o) => { const outDir = argv[argv.indexOf('SANDBOX') + 1]; fs.writeFileSync(path.join(outDir, 'secret'), 'x'.repeat(10)); fs.symlinkSync(path.join(outDir, 'secret'), path.join(outDir, 'scenes.txt')); const c = new EventEmitter(); c.stderr = new EventEmitter(); setImmediate(() => c.emit('close', 0, null)); return c; };
  await assert.rejects(run(f), { code: 'FINGERPRINT_INPUT_INVALID' }); assert.ok(orig);
});
test('limits and configuration are enforced before any tool runs; there is no default cap', async () => {
  const f = fakes();
  await assert.rejects(run(f, {}, { maxBytes: 10, maxDurationSeconds: 120 }), { code: 'FINGERPRINT_INPUT_INVALID' });
  await assert.rejects(run(fakes({ probe: { ok: true, info: { ...PROBE, format: { ...PROBE.format, duration: '121' } } } }), {}, CFG), { code: 'FINGERPRINT_INPUT_TOO_LONG' });
  for (const cfg of [undefined, {}, { maxBytes: 100 }, { maxDurationSeconds: 10 }, { maxBytes: 100, maxDurationSeconds: 100000 }, { maxBytes: -1, maxDurationSeconds: 5 }]) await assert.rejects(T1.extractFingerprintT1(input, cfg, { port: f.port, spawn: f.spawn }), TypeError);
  for (const bytes of [Buffer.alloc(0), Buffer.from('not an mp4 at all'), 'x', null]) await assert.rejects(T1.extractFingerprintT1({ ...input, bytes }, CFG, { port: f.port, spawn: f.spawn }), { code: 'FINGERPRINT_INPUT_INVALID' });
  assert.equal(f.calls.spawn.length, 0);
});
test('the scratch directory is removed on success and on failure', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-root-')); await run(fakes(), { tmpRoot: root }); await assert.rejects(run(fakes({ behave: { code: 1 } }), { tmpRoot: root })); assert.deepEqual(fs.readdirSync(root), []);
});
test('structure: the port is the only door and the extractor has no local/unsandboxed mode and no network, shell or eval', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/reference-studio/fingerprintT1.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(!/ffmpegHybridCompositor/.test(src)); assert.ok(!/isolation|unsandboxed|allowLocal|execFile|(?<![.\w])exec\(|execSync|spawnSync|fetch\(|https?:\/\/|eval\(|new Function/i.test(src.replace(/NO local or unsandboxed mode/g, '')));
  assert.deepEqual(Object.keys(realPort).sort(), ['buildSandboxArgs', 'probeHardened', 'readRegularOutput', 'writeImmutableCopy']);
  const portSrc = fs.readFileSync(path.join(__dirname, '../src/reference-studio/sandboxPort.js'), 'utf8'); assert.match(portSrc, /ffmpegHybridCompositor/);
  assert.equal(Object.isFrozen(realPort), true);
});
test('the pass argument lists are fixed: file-protocol only, forced mov demuxer, no network protocol, outputs only under /out', () => {
  for (const [name, p] of Object.entries(T1.PASSES)) { const a = [...p.args]; assert.ok(a.join(' ').includes('/out/' + p.out), name); assert.ok(!a.some((x) => /^(https?|ftp|tcp|udp|rtmp):/.test(x)), name); }
});

// ---- real sandbox (skips where bubblewrap/ffmpeg are unusable, e.g. this sprint's sandbox) ----
const have = ['/usr/bin/ffmpeg', '/usr/bin/ffprobe', '/usr/bin/prlimit'].every((p) => fs.existsSync(p));
const sandboxUsable = have && fs.existsSync('/usr/bin/bwrap') && spawnSync('/usr/bin/bwrap', ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--', '/usr/bin/true'], { stdio: 'ignore' }).status === 0;
test('real sandbox (runs only where bubblewrap is usable): a synthetic 3-colour clip with a tone yields 3 scenes, 20 cuts/min and a plausible loudness', { skip: !sandboxUsable }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-real-')), f = path.join(d, 'src.mp4');
  execFileSync('/usr/bin/ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=25:d=2', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=25:d=2', '-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=25:d=2', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f]);
  const fp = await T1.extractFingerprintT1({ ...input, bytes: fs.readFileSync(f) }, CFG);
  assert.equal(fp.features.scene_count.value, 3); assert.deepEqual(fp.features.scene_durations_seconds.value, [2, 2, 2]); assert.equal(fp.features.cuts_per_minute.value, 20);
  assert.equal(fp.features.audio.value.has_audio, true); assert.ok(fp.features.audio.value.integrated_loudness_lufs < 0 && fp.features.audio.value.integrated_loudness_lufs > -60);
});
