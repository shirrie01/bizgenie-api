'use strict';
// BG-ACC-01 lane D (contract C6): mixes narration + music + sfx into one 48 kHz stereo WAV with loudness normalisation, entirely inside the hardened sandbox (no network, read-only inputs, one
// writable output directory, prlimit, bounded inputs). Every input must carry a valid licence record (src/media/audioLicence.js) or the mix is refused before any process starts. Music is ducked
// under narration (sidechain), the sum is normalised to the target LUFS and limited, and the OUTPUT is re-inspected by the hardened inspector (format, duration, loudness window) before it is returned.
// No provider, no model, no network. Production isolation is bubblewrap only; 'local' needs allowUnsandboxedForTests (disposable tests).
const { mkdtemp, writeFile, mkdir, rm, chmod } = require('node:fs/promises');
const { mkdirExact, mkdtempExact, writeFileExact } = require('./exactFs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const port = require('./stillSandboxPort');
const { AudioInspector, audioKind } = require('./audioInspection');
const { resolveAssetLicence, assertProductionLicenceResolver, AudioLicenceError } = require('./audioLicence');
const { snapshotInput } = require('./inputSnapshot');
const { fail, MiB } = port;

const LIMITS = Object.freeze({ inputBytes: 5 * MiB, outputBytes: 16 * MiB, maxSeconds: 60, minSeconds: 0.5, maxSfx: 4, timeoutMs: 60000, cpuSeconds: 60, addressSpace: 2048 * MiB });
const TARGET = Object.freeze({ lufs: -16, truePeak: -1.5, lra: 11 });
const t3 = (v) => v.toFixed(3);
const num = (v, lo, hi, code, d) => { const x = v === undefined ? d : v; if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) fail(code); return x; };
const KEYS = ['narration', 'music', 'sfx', 'duration_seconds', 'music_gain_db', 'sfx_gain_db', 'duck', 'usage'];

// async since D-2: every stem's licence is resolved by the injected server-side resolver and bound to the SHA-256 of the exact bytes that will be mixed (review M-D1).
async function validateMix(rawReq, licenceOptions) {
  // CD-3 (review MINOR-1): the request is read ONCE, synchronously, before any await. The size check, the kind check, the SHA-256 and the mixed bytes all come from this snapshot, so a getter on `audio` cannot pass the 5 MiB limit with one value and deliver another.
  const req = rawReq && typeof rawReq === 'object' ? snapshotInput(rawReq, () => fail('AUDIO_MIX_INVALID')) : rawReq;
  if (!req || typeof req !== 'object' || Array.isArray(req) || Object.keys(req).some((k) => !KEYS.includes(k))) fail('AUDIO_MIX_INVALID');
  const duration = num(req.duration_seconds, LIMITS.minSeconds, LIMITS.maxSeconds, 'AUDIO_MIX_INVALID'); if (req.duration_seconds === undefined) fail('AUDIO_MIX_INVALID');
  // FD-07: the caller must state the intended usage explicitly (commercial, territory, media type, attribution). Mixing and loudness-normalising are derivative operations, so the mixer adds derivative and mix itself;
  // every stem's RESOLVED licence must permit all of it or the whole mix is refused before any process starts.
  const u = req.usage; if (u === undefined) fail('AUDIO_USAGE_REQUEST_REQUIRED', 422); if (!u || typeof u !== 'object' || Array.isArray(u) || Object.keys(u).some((k) => !['commercial', 'territory', 'media_type', 'attribution'].includes(k))) fail('AUDIO_USAGE_REQUEST_INVALID', 422);
  const usage = { ...u, derivative: true, mix: true };
  const stems = []; const attributions = [];
  const take = async (kind, item, extra = {}) => {
    if (!item || typeof item !== 'object' || Object.keys(item).some((k) => !['audio', 'licence', 'start_seconds'].includes(k))) fail('AUDIO_MIX_INVALID');
    const k = audioKind(item.audio); if (!k || item.audio.length > LIMITS.inputBytes) fail('AUDIO_MIX_INPUT_INVALID');
    let bound; try { bound = await resolveAssetLicence({ kind, audio: item.audio, licence: item.licence }, { ...licenceOptions, usage }); } catch (e) { if (e instanceof AudioLicenceError) fail(e.code, e.status); throw e; }
    stems.push({ kind, bytes: bound.bytes, ext: audioKind(bound.bytes), sha256: bound.asset_sha256, licence: bound.licence, ...extra }); if (bound.licence.usage.attribution.required) attributions.push({ kind, sha256: bound.asset_sha256, text: bound.licence.usage.attribution.text });
  };
  if (req.narration !== undefined) await take('narration', req.narration); if (req.music !== undefined) await take('music', req.music);
  if (req.sfx !== undefined) { if (!Array.isArray(req.sfx) || req.sfx.length > LIMITS.maxSfx) fail('AUDIO_MIX_INVALID'); for (const s of req.sfx) await take('sfx', s, { start: num(s && s.start_seconds, 0, duration, 'AUDIO_MIX_INVALID', 0) }); }
  if (!stems.length) fail('AUDIO_MIX_INVALID');
  return { duration, stems, attributions, musicGain: num(req.music_gain_db, -30, 0, 'AUDIO_MIX_INVALID', -14), sfxGain: num(req.sfx_gain_db, -30, 6, 'AUDIO_MIX_INVALID', -6), duck: req.duck === undefined ? true : req.duck === true ? true : req.duck === false ? false : fail('AUDIO_MIX_INVALID') };
}

// Pure and exported for tests: the exact ffmpeg argv (paths are the in-sandbox paths).
function buildMixArgs(plan, files) {
  const args = ['-nostdin', '-v', 'error', '-xerror', '-threads', '1', '-filter_threads', '1']; plan.stems.forEach((s, i) => args.push('-protocol_whitelist', 'file', '-format_whitelist', 'wav,mp3', '-i', files.inputs[i]));
  const norm = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo'; const parts = []; const mixIn = [];
  const narr = plan.stems.findIndex((s) => s.kind === 'narration'); const music = plan.stems.findIndex((s) => s.kind === 'music');
  plan.stems.forEach((s, i) => {
    if (s.kind === 'narration') { if (plan.duck && music >= 0) { parts.push(`[${i}:a]${norm},asplit=2[n${i}a][n${i}b]`); mixIn.push(`[n${i}a]`); } else { parts.push(`[${i}:a]${norm}[n${i}]`); mixIn.push(`[n${i}]`); } }
    else if (s.kind === 'music') { parts.push(`[${i}:a]${norm},volume=${t3(plan.musicGain)}dB[m${i}]`); if (plan.duck && narr >= 0) { parts.push(`[m${i}][n${narr}b]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=300[d${i}]`); mixIn.push(`[d${i}]`); } else mixIn.push(`[m${i}]`); }
    else { const ms = Math.round(s.start * 1000); parts.push(`[${i}:a]${norm},volume=${t3(plan.sfxGain)}dB,adelay=${ms}|${ms}[x${i}]`); mixIn.push(`[x${i}]`); }
  });
  parts.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:duration=longest:normalize=0,apad=whole_dur=${t3(plan.duration)},atrim=end=${t3(plan.duration)},loudnorm=I=${TARGET.lufs}:TP=${TARGET.truePeak}:LRA=${TARGET.lra},aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,atrim=end=${t3(plan.duration)}[out]`);
  args.push('-filter_complex', parts.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', '-map_metadata', '-1', '-t', t3(plan.duration), '-f', 'wav', files.output);
  return args;
}

class AudioMixer {
  constructor({ bwrap = '/usr/bin/bwrap', prlimit = '/usr/bin/prlimit', ffmpeg = '/usr/bin/ffmpeg', ffprobe = '/usr/bin/ffprobe', isolation = 'bubblewrap', allowUnsandboxedForTests = false, licenceOptions = {}, licenceResolver, timeoutMs = LIMITS.timeoutMs, maxConcurrent = 2, spawn, lufsTolerance = 3 } = {}) {
    if (!['bubblewrap', 'local'].includes(isolation) || (isolation === 'local' && allowUnsandboxedForTests !== true)) throw new TypeError('AUDIO_SANDBOX_REQUIRED');
    if (![bwrap, prlimit, ffmpeg, ffprobe].every((x) => typeof x === 'string' && /^\/[A-Za-z0-9/_.-]+$/.test(x))) throw new TypeError('AUDIO_TOOL_PATH_INVALID');
    if (licenceResolver !== undefined && typeof licenceResolver !== 'function') throw new TypeError('AUDIO_LICENCE_RESOLVER_INVALID');
    assertProductionLicenceResolver(licenceResolver, licenceOptions); // production: stored-metadata resolver only, no fixture licences (CD-3)
    this.inspector = new AudioInspector({ bwrap, prlimit, ffmpeg, ffprobe, isolation, allowUnsandboxedForTests, spawn });
    Object.assign(this, { id: 'ffmpeg.audiomix.v1', bwrap, prlimit, ffmpeg, isolation, licenceOptions: { ...licenceOptions, resolver: licenceResolver }, timeoutMs, maxConcurrent, spawn, lufsTolerance, active: 0 });
  }
  // mix({ narration?, music?, sfx?: [{ audio, licence, start_seconds }], duration_seconds }) -> { audio: Buffer (WAV), report }
  async mix(req) {
    const plan = await validateMix(req, this.licenceOptions);
    if (this.active >= this.maxConcurrent) fail('AUDIO_MIXER_BUSY', 503);
    this.active += 1; let dir;
    try {
      dir = await mkdtempExact(path.join(tmpdir(), 'bg-mix-'), 0o700); const outDir = path.join(dir, 'out'); await mkdirExact(outDir, 0o777);
      const host = plan.stems.map((s, i) => path.join(dir, `in-${i}.${s.ext}`)); for (let i = 0; i < host.length; i++) await writeFileExact(host[i], plan.stems[i].bytes, 0o444);
      const sandboxed = this.isolation === 'bubblewrap'; const innerIn = plan.stems.map((s, i) => (sandboxed ? `/in/in-${i}.${s.ext}` : host[i])); const output = sandboxed ? '/out/output.wav' : path.join(outDir, 'output.wav');
      const cmd = [this.ffmpeg, ...buildMixArgs(plan, { inputs: innerIn, output })]; const argv = sandboxed ? port.buildSandboxArgs({ inputs: host.map((h, i) => [h, innerIn[i]]), outputDir: outDir, command: cmd, bwrap: this.bwrap }) : cmd;
      const res = await port.runHardened(argv, { isolation: this.isolation, bwrap: this.bwrap, timeoutMs: this.timeoutMs, prlimit: this.prlimit, spawn: this.spawn, limits: { cpuSeconds: LIMITS.cpuSeconds, addressSpace: LIMITS.addressSpace, fileSize: LIMITS.outputBytes + MiB }, watch: { dir: outDir, maxBytes: LIMITS.outputBytes + MiB, maxEntries: 8 } });
      if (port.sandboxDenied(res)) fail('AUDIO_SANDBOX_UNAVAILABLE', 503); if (res.status !== 'ok') fail('AUDIO_MIX_FAILED');
      const audio = await port.readRegularOutput(path.join(outDir, 'output.wav'), LIMITS.outputBytes).catch(() => fail('AUDIO_MIX_OUTPUT_INVALID'));
      const report = await this.inspector.inspect(audio, { codecs: ['pcm_s16le'], sample_rate: 48000, channels: 2, expected_seconds: plan.duration, duration_tolerance: 0.15, target_lufs: TARGET.lufs, lufs_tolerance: this.lufsTolerance, max_true_peak_dbfs: -0.5 });
      if (!report.ok) fail('AUDIO_MIX_OUTPUT_INVALID');
      return { audio, report, attributions: plan.attributions };
    } finally { this.active -= 1; if (dir) await rm(dir, { recursive: true, force: true }); }
  }
}
module.exports = { AudioMixer, buildMixArgs, validateMix, TARGET, MIX_LIMITS: LIMITS };
