'use strict';
// BG-ACC-01 lane D (contract C6): audio inspection in the hardened sandbox. Bytes are written to an immutable private copy and read by ffprobe / ffmpeg (ebur128) inside a read-only,
// no-network sandbox with prlimit, bounded output and fail-closed handling. Only RIFF/WAVE and MP3 are accepted. 'local' isolation exists solely for disposable tests (needs allowUnsandboxedForTests).
// inspect(bytes, checks?) -> { ok, facts, failures[] } where failures are stable codes; unusable input, a sandbox that cannot run and unmeasurable loudness throw.
const { mkdtemp, rm, chmod } = require('node:fs/promises');
const { mkdirExact, mkdtempExact, writeFileExact } = require('./exactFs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const port = require('./stillSandboxPort');
const { fail, MiB } = port;

const LIMITS = Object.freeze({ bytes: 8 * MiB, maxSeconds: 120, analysisTimeoutMs: 30000, cpuSeconds: 30 });
const audioKind = (b) => (Buffer.isBuffer(b) && b.length > 44 ? (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE' ? 'wav' : b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) ? 'mp3' : null) : null);
const num = (s) => (/^-?\d+(?:\.\d+)?$/.test(s) ? Number(s) : null);
// Pure: parses the ebur128 summary printed on stderr. Returns null when any figure is missing or not finite (silence reads -inf).
function parseLoudness(text) {
  const grab = (re) => { const all = [...String(text).matchAll(re)]; return all.length ? num(all[all.length - 1][1]) : null; };
  const integrated = grab(/\bI:\s+(-?[\d.]+|-inf)\s+LUFS/g), range = grab(/\bLRA:\s+(-?[\d.]+)\s+LU/g), peak = grab(/\bPeak:\s+(-?[\d.]+|-inf)\s+dBFS/g);
  return integrated === null || peak === null ? null : { integrated_lufs: integrated, loudness_range_lu: range, true_peak_dbfs: peak };
}
function evaluate(facts, c = {}) {
  const failures = []; const has = (k) => c[k] !== undefined;
  if (has('min_seconds') && facts.duration_seconds < c.min_seconds) failures.push('AUDIO_TOO_SHORT');
  if (has('max_seconds') && facts.duration_seconds > c.max_seconds) failures.push('AUDIO_TOO_LONG');
  if (has('expected_seconds') && Math.abs(facts.duration_seconds - c.expected_seconds) > (c.duration_tolerance ?? 0.25)) failures.push('AUDIO_DURATION_MISMATCH');
  if (has('codecs') && !c.codecs.includes(facts.codec)) failures.push('AUDIO_CODEC_UNEXPECTED');
  if (has('sample_rate') && facts.sample_rate !== c.sample_rate) failures.push('AUDIO_SAMPLE_RATE_UNEXPECTED');
  if (has('channels') && facts.channels !== c.channels) failures.push('AUDIO_CHANNELS_UNEXPECTED');
  if (has('target_lufs') && !(Math.abs(facts.integrated_lufs - c.target_lufs) <= (c.lufs_tolerance ?? 2))) failures.push('AUDIO_LOUDNESS_OUT_OF_RANGE');
  if (has('max_true_peak_dbfs') && !(facts.true_peak_dbfs <= c.max_true_peak_dbfs)) failures.push('AUDIO_PEAK_TOO_HIGH');
  return failures;
}

class AudioInspector {
  constructor({ bwrap = '/usr/bin/bwrap', prlimit = '/usr/bin/prlimit', ffmpeg = '/usr/bin/ffmpeg', ffprobe = '/usr/bin/ffprobe', isolation = 'bubblewrap', allowUnsandboxedForTests = false, spawn } = {}) {
    if (!['bubblewrap', 'local'].includes(isolation) || (isolation === 'local' && allowUnsandboxedForTests !== true)) throw new TypeError('AUDIO_SANDBOX_REQUIRED');
    if (![bwrap, prlimit, ffmpeg, ffprobe].every((x) => typeof x === 'string' && /^\/[A-Za-z0-9/_.-]+$/.test(x))) throw new TypeError('AUDIO_TOOL_PATH_INVALID');
    if (spawn !== undefined && typeof spawn !== 'function') throw new TypeError('AUDIO_SPAWN_INVALID');
    Object.assign(this, { bwrap, prlimit, ffmpeg, ffprobe, isolation, spawn });
  }
  async inspect(bytes, checks = {}) {
    const kind = audioKind(bytes); if (!kind || bytes.length > LIMITS.bytes) fail('AUDIO_INPUT_INVALID');
    let dir; try {
      dir = await mkdtempExact(path.join(tmpdir(), 'bg-audio-'), 0o700);
      const copy = await port.writeImmutableCopy(dir, bytes, LIMITS.bytes).catch(() => fail('AUDIO_INPUT_INVALID')); const common = { file: copy, isolation: this.isolation, bwrap: this.bwrap, prlimit: this.prlimit, spawn: this.spawn };
      const pr = await port.probeFileHardened({ ...common, innerName: `audio.${kind}`, formats: 'wav,mp3', ffprobe: this.ffprobe });
      if (pr.unavailable) fail('AUDIO_SANDBOX_UNAVAILABLE', 503); if (!pr.ok) fail('AUDIO_INPUT_INVALID');
      const streams = Array.isArray(pr.info.streams) ? pr.info.streams : []; const a = streams[0]; const dur = Number(pr.info.format && pr.info.format.duration);
      if (streams.length !== 1 || !a || a.codec_type !== 'audio' || !Number.isFinite(dur) || dur <= 0 || dur > LIMITS.maxSeconds) fail('AUDIO_INPUT_INVALID');
      const command = (p) => [this.ffmpeg, '-nostdin', '-hide_banner', '-v', 'info', '-nostats', '-threads', '1', '-protocol_whitelist', 'file', '-format_whitelist', 'wav,mp3', '-i', p, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'];
      const an = await port.inspectFileHardened({ ...common, innerName: `audio.${kind}`, command, timeoutMs: LIMITS.analysisTimeoutMs, cpuSeconds: LIMITS.cpuSeconds });
      if (an.unavailable) fail('AUDIO_SANDBOX_UNAVAILABLE', 503); if (!an.ok) fail('AUDIO_INPUT_INVALID');
      const loud = parseLoudness(an.tail); if (!loud) fail('AUDIO_LOUDNESS_UNMEASURABLE');
      const facts = { format: kind, codec: a.codec_name, sample_rate: Number(a.sample_rate), channels: a.channels, duration_seconds: Math.round(dur * 1000) / 1000, ...loud };
      const failures = evaluate(facts, checks); return { ok: failures.length === 0, facts, failures };
    } finally { if (dir) await rm(dir, { recursive: true, force: true }); }
  }
}
module.exports = { AudioInspector, parseLoudness, evaluate, audioKind, AUDIO_LIMITS: LIMITS };
