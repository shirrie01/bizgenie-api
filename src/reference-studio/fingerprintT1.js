'use strict';
// BG-ACCELERATION-01 lane C: Tier-1 (no model, deterministic, free) creative fingerprint extraction (design 2.2).
// Pure parsers turn ffprobe JSON, ffmpeg scene-cut metadata, a tiny raw RGB frame strip and ebur128 metadata into `creative-fingerprint.v1` features.
// Every tool runs inside the hardened sandbox reached through ./sandboxPort: read-only input copy, one writable scratch directory, no network, prlimit.
// There is NO local or unsandboxed mode: if the sandbox is unavailable extraction fails closed with FINGERPRINT_SANDBOX_UNAVAILABLE.
// Only abstract numbers leave this module: no frames, thumbnails, audio, text or biometric data (the raw RGB strip is 16x16 per sampled second, reduced to a palette and discarded).
const { mkdtemp, mkdir, lstat, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const defaultPort = require('./sandboxPort');
const { CreativeFingerprintV1, FINGERPRINT_VERSION } = require('./schemas');

const EXTRACTOR_VERSION = 'fp-t1.1';
const SCENE_THRESHOLD = 0.3, HOOK_WINDOW_SECONDS = 3, TILE = 16, MAX_SAMPLED_FRAMES = 120, HARD_MAX_DURATION_SECONDS = 600, MiB = 1024 * 1024;
const PARAMS = Object.freeze({ scene_threshold: SCENE_THRESHOLD, hook_window_seconds: HOOK_WINDOW_SECONDS, palette_levels: 4, sample_fps: 1 });
const FFMPEG = '/usr/bin/ffmpeg', PRLIMIT = '/usr/bin/prlimit';
const PASS_LIMITS = Object.freeze({ addressSpace: 1024 * MiB, cpuSeconds: 60, openFiles: 128, fileSize: 4 * MiB, timeoutMs: 60000 });

class FingerprintError extends Error {
  constructor(code, status = 422) { super(code); this.name = 'FingerprintError'; this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new FingerprintError(code, status); };
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const r3 = (n) => Math.round(n * 1e3) / 1e3;

// ---- pure parsers ----------------------------------------------------------------------------------------------------------------------------------

// ffprobe JSON -> { duration, width, height, fps, hasAudio, videoStreams, audioStreams }. Throws FINGERPRINT_INPUT_INVALID on anything unusable.
function parseProbe(info) {
  if (!info || typeof info !== 'object' || !Array.isArray(info.streams) || !info.format || typeof info.format !== 'object') fail('FINGERPRINT_INPUT_INVALID');
  if (!/(^|,)mov(,|$)/.test(String(info.format.format_name || ''))) fail('FINGERPRINT_INPUT_INVALID');
  const video = info.streams.filter((s) => s && s.codec_type === 'video'), audio = info.streams.filter((s) => s && s.codec_type === 'audio');
  if (video.length !== 1) fail('FINGERPRINT_INPUT_INVALID');
  const v = video[0], width = Number(v.width), height = Number(v.height);
  const duration = Number(info.format.duration);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384) fail('FINGERPRINT_INPUT_INVALID');
  if (!Number.isFinite(duration) || duration <= 0) fail('FINGERPRINT_INPUT_INVALID');
  let fps = null; const m = /^(\d+)\/(\d+)$/.exec(String(v.avg_frame_rate || '')); if (m && Number(m[2]) > 0) { const f = Number(m[1]) / Number(m[2]); if (Number.isFinite(f) && f > 0 && f <= 240) fps = r3(f); }
  return { duration: r3(duration), width, height, fps, hasAudio: audio.length > 0, videoStreams: 1, audioStreams: audio.length };
}

// `metadata=mode=print` output of the select(scene) pass -> sorted [{ t, score }]. Unparsable pairs are ignored; non-finite or negative times are dropped.
function parseSceneMetadata(text) {
  const cuts = []; let t = null;
  for (const line of String(text || '').split('\n')) {
    const a = /pts_time:(-?[0-9.]+(?:e[+-]?\d+)?)/i.exec(line); if (a) { t = Number(a[1]); continue; }
    const b = /^lavfi\.scene_score=([0-9.]+)/.exec(line.trim());
    if (b && t !== null) { const score = Number(b[1]); if (Number.isFinite(t) && t > 0 && Number.isFinite(score)) cuts.push({ t: r3(t), score: r3(score) }); t = null; }
  }
  return cuts.sort((x, y) => x.t - y.t);
}

// Last running integrated loudness (ebur128) from `ametadata` output; null when none was printed.
function parseLoudness(text) {
  let last = null;
  for (const line of String(text || '').split('\n')) { const m = /^lavfi\.r128\.I=(-?[0-9.]+)/.exec(line.trim()); if (m) { const v = Number(m[1]); if (Number.isFinite(v)) last = v; } }
  return last === null ? null : r3(Math.max(-100, Math.min(10, last)));
}

// Raw rgb24 strip (frames of TILE x TILE, one per sampled second) -> palette and luma facts. Luma is Rec.709 weights on the stored (non-linear) values.
function parsePaletteStrip(buf, { tile = TILE, hookSeconds = HOOK_WINDOW_SECONDS } = {}) {
  const frameBytes = tile * tile * 3;
  if (!Buffer.isBuffer(buf) || buf.length < frameBytes || buf.length % frameBytes !== 0 || buf.length / frameBytes > MAX_SAMPLED_FRAMES) fail('FINGERPRINT_INPUT_INVALID');
  const frames = buf.length / frameBytes, bins = new Map(); let sum = 0, sumSq = 0, n = 0, hookSum = 0, hookN = 0;
  for (let f = 0; f < frames; f++) for (let i = 0; i < tile * tile; i++) {
    const o = f * frameBytes + i * 3, R = buf[o], G = buf[o + 1], B = buf[o + 2], y = (0.2126 * R + 0.7152 * G + 0.0722 * B) / 255;
    sum += y; sumSq += y * y; n++; if (f < hookSeconds) { hookSum += y; hookN++; }
    const key = ((R >> 6) << 4) | ((G >> 6) << 2) | (B >> 6); bins.set(key, (bins.get(key) || 0) + 1);
  }
  const hexOf = (k) => '#' + [(k >> 4) & 3, (k >> 2) & 3, k & 3].map((q) => (q * 64 + 32).toString(16).padStart(2, '0')).join('');
  const dominant = [...bins.entries()].map(([k, c]) => ({ hex: hexOf(k), share: r4(c / n), c })).sort((a, b) => b.c - a.c || (a.hex < b.hex ? -1 : 1)).slice(0, 5).map(({ hex, share }) => ({ hex, share }));
  const mean = sum / n, variance = Math.max(0, sumSq / n - mean * mean);
  return { frames, dominant, mean_luma: r4(mean), luma_contrast: r4(Math.min(1, 2 * Math.sqrt(variance))), hook_mean_luma: hookN ? r4(hookSum / hookN) : null };
}

// Pure: assemble the feature map from the parsed facts. Every feature is method deterministic, confidence 1.
function buildFeatures({ probe, cuts, palette, loudness }) {
  const det = (value) => ({ value, method: 'deterministic', extractor_version: EXTRACTOR_VERSION, confidence: 1 });
  const times = cuts.map((c) => c.t).filter((t) => t < probe.duration);
  const bounds = [0, ...times, probe.duration], durations = [];
  for (let i = 1; i < bounds.length; i++) durations.push(r3(bounds[i] - bounds[i - 1]));
  const sceneCount = durations.length; if (sceneCount > 2000) fail('FINGERPRINT_INPUT_INVALID'); const minutes = probe.duration / 60;
  const hookCuts = times.filter((t) => t < HOOK_WINDOW_SECONDS);
  return {
    duration_seconds: det(probe.duration),
    resolution: det({ width: probe.width, height: probe.height }),
    ...(probe.fps !== null ? { fps: det(probe.fps) } : {}),
    scene_count: det(sceneCount),
    ...(durations.length <= 500 ? { scene_durations_seconds: det(durations) } : {}),
    average_shot_length_seconds: det(r3(probe.duration / sceneCount)),
    cuts_per_minute: det(r3(times.length / minutes)),
    hook_window: det({ window_seconds: HOOK_WINDOW_SECONDS, cuts_in_window: hookCuts.length, first_cut_seconds: times.length ? times[0] : null, mean_luma: palette.hook_mean_luma }),
    palette: det({ dominant: palette.dominant, mean_luma: palette.mean_luma, luma_contrast: palette.luma_contrast }),
    audio: det({ has_audio: probe.hasAudio, integrated_loudness_lufs: probe.hasAudio ? loudness : null }),
  };
}

// ---- sandboxed execution -----------------------------------------------------------------------------------------------------------------------------

const GUARD = ['-nostdin', '-v', 'error', '-xerror', '-threads', '1', '-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', '/in/src.mp4'];
const PASSES = Object.freeze({
  scenes: { out: 'scenes.txt', args: ['-map', '0:v:0', '-an', '-vf', `select='gt(scene,${SCENE_THRESHOLD})',metadata=mode=print:file=/out/scenes.txt`, '-f', 'null', '-'] },
  palette: { out: 'palette.rgb', args: ['-map', '0:v:0', '-an', '-vf', `fps=1,scale=${TILE}:${TILE}:flags=area,format=rgb24`, '-frames:v', String(MAX_SAMPLED_FRAMES), '-f', 'rawvideo', '/out/palette.rgb'] },
  loudness: { out: 'loudness.txt', args: ['-map', '0:a:0', '-vn', '-af', 'ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=/out/loudness.txt', '-f', 'null', '-'] },
});

// Runs one argv under prlimit. Resolves { status: 'ok' | 'unavailable' | 'invalid' }; never throws. `spawn` is injectable so failure behaviour is testable with fakes.
function runPass(argv, { spawn, timeoutMs }) {
  return new Promise((resolve) => {
    let child, stderr = '', stopped = false;
    const prl = [`--as=${PASS_LIMITS.addressSpace}`, `--cpu=${PASS_LIMITS.cpuSeconds}`, `--nofile=${PASS_LIMITS.openFiles}`, `--fsize=${PASS_LIMITS.fileSize}`, '--core=0', '--'];
    try { child = spawn(PRLIMIT, [...prl, ...argv], { shell: false, stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } }); } catch { return resolve({ status: 'unavailable' }); }
    const timer = setTimeout(() => { stopped = true; try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.stderr?.on('data', (d) => { if (stderr.length < 4096) stderr += String(d).slice(0, 4096 - stderr.length); });
    child.on('error', () => { clearTimeout(timer); resolve({ status: 'unavailable' }); });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      // Anchored like hardenedSandbox SETUP_FAILURE: only a nonzero exit whose whole stderr is a single bwrap/prlimit setup line is 'unavailable'; a hostile input cannot force it by printing the words.
      if (code === 127 || (code !== 0 && /^(?:bwrap|prlimit): [^\n]{0,300}\n?$/.test(stderr))) return resolve({ status: 'unavailable' });
      if (stopped || sig || code !== 0) return resolve({ status: 'invalid' });
      resolve({ status: 'ok' });
    });
  });
}

// Reads one pass output; an empty regular file is a valid "nothing printed" result (e.g. no scene cuts), a missing/special/oversized file is invalid.
async function readPassOutput(port, file, maxBytes) {
  const st = await lstat(file).catch(() => null);
  if (!st) fail('FINGERPRINT_INPUT_INVALID');
  if (st.isFile() && st.size === 0) return Buffer.alloc(0);
  try { return await port.readRegularOutput(file, maxBytes); } catch { fail('FINGERPRINT_INPUT_INVALID'); }
}

// config: { maxBytes, maxDurationSeconds } are REQUIRED and come from configuration (the reference-video size cap is an UNRESOLVED founder decision: no default here).
// input: { bytes, asset_ref: { asset_id, sha256 }, scope }. deps: { port, spawn, now, tmpRoot } (all optional; defaults are the real port and child_process.spawn).
async function extractFingerprintT1({ bytes, asset_ref, scope }, config, deps = {}) {
  const port = deps.port || defaultPort, spawn = deps.spawn || childProcess.spawn, now = deps.now || (() => new Date());
  if (!config || !Number.isSafeInteger(config.maxBytes) || config.maxBytes < 1 || !Number.isFinite(config.maxDurationSeconds) || config.maxDurationSeconds <= 0 || config.maxDurationSeconds > HARD_MAX_DURATION_SECONDS) throw new TypeError('FINGERPRINT_CONFIG_REQUIRED');
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > config.maxBytes) fail('FINGERPRINT_INPUT_INVALID');
  // Only a real ISO MP4 reaches the tools.
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') fail('FINGERPRINT_INPUT_INVALID');
  let dir;
  try {
    dir = await mkdtemp(path.join(deps.tmpRoot || tmpdir(), 'bg-fp-'));
    const copy = await port.writeImmutableCopy(dir, bytes, config.maxBytes).catch(() => fail('FINGERPRINT_INPUT_INVALID'));
    const probed = await port.probeHardened({ file: copy });
    if (probed.unavailable) fail('FINGERPRINT_SANDBOX_UNAVAILABLE', 503);
    if (!probed.ok) fail('FINGERPRINT_INPUT_INVALID');
    const probe = parseProbe(probed.info);
    if (probe.duration > config.maxDurationSeconds) fail('FINGERPRINT_INPUT_TOO_LONG');
    const outDir = path.join(dir, 'out'); await mkdir(outDir, { mode: 0o700 });
    const run = async (name) => {
      const pass = PASSES[name];
      const argv = port.buildSandboxArgs({ inputs: [[copy, '/in/src.mp4']], outputDir: outDir, command: [FFMPEG, ...GUARD, ...pass.args] });
      const res = await runPass(argv, { spawn, timeoutMs: deps.timeoutMs || PASS_LIMITS.timeoutMs });
      if (res.status === 'unavailable') fail('FINGERPRINT_SANDBOX_UNAVAILABLE', 503);
      if (res.status !== 'ok') fail('FINGERPRINT_INPUT_INVALID');
      return readPassOutput(port, path.join(outDir, pass.out), 1 * MiB);
    };
    const cuts = parseSceneMetadata((await run('scenes')).toString('utf8'));
    const palette = parsePaletteStrip(await run('palette'));
    const loudness = probe.hasAudio ? parseLoudness((await run('loudness')).toString('utf8')) : null;
    const fingerprint = {
      schema: FINGERPRINT_VERSION, asset_ref, scope,
      extractor: { tier: 'T1', extractor_version: EXTRACTOR_VERSION, parameters: { ...PARAMS } },
      created_at: now().toISOString(),
      features: buildFeatures({ probe, cuts, palette, loudness }),
    };
    const checked = CreativeFingerprintV1.safeParse(fingerprint);
    if (!checked.success) fail('FINGERPRINT_INVALID', 500);
    return checked.data;
  } finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

module.exports = { EXTRACTOR_VERSION, PARAMS, FingerprintError, parseProbe, parseSceneMetadata, parseLoudness, parsePaletteStrip, buildFeatures, runPass, extractFingerprintT1, PASSES };
