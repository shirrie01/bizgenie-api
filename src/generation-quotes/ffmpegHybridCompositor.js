'use strict';
// BG-CREATIVE-ACTIVATION-01: production hybrid-UGC compositor implementing docs/media/contracts/hybrid-compositor.v1.proposed.md.
// compose({ source, storyboard, profile }) -> Buffer (H.264 MP4). OFF by default: nothing constructs it, and it refuses to run without a bubblewrap sandbox unless a test explicitly opts out.
// What "hybrid" produces here (product decision recorded in docs/launch/BG_CREATIVE_ACTIVATION_01.md): the customer's own clip is trimmed into ordered shots, cropped to the quoted aspect,
// with burned-in captions, an optional brand accent bar, an optional product-reference card and an OPTIONAL pre-produced voiceover track. No network, no model call, no text-to-speech here.
// Security model: no shell; argv only; a fixed minimal environment; only a real ISO MP4 reaches ffmpeg (forced mov demuxer, file protocol only); caption text goes through text files, never into filter syntax;
// every number is validated and re-formatted before it reaches a filter; resource limits via prlimit; output re-probed (codec, size, duration) before it is returned.
const { mkdtemp, mkdir, writeFile, open, lstat, realpath, rm, chmod } = require('node:fs/promises');
const { constants: FS } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { QuoteError } = require('./service');
const sandbox = require('../media/hardenedSandbox'); // contract C1: the one hardening helper (argv, run, immutable copy, regular-file read)

const MiB = 1024 * 1024;
const LIMITS = Object.freeze({ sourceBytes: 64 * MiB, audioBytes: 5 * MiB, imageBytes: 5 * MiB, outputBytes: 16 * MiB, timeoutMs: 90000, shots: 6, clips: 6, clipsTotalBytes: 96 * MiB, captions: 12, captionLine: 45, captionLines: 2, minShot: 0.5, maxDuration: 60, cpuSeconds: 120, addressSpace: 3072 * MiB });
const SIZES = Object.freeze({ __proto__: null, '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [720, 720], '4:5': [576, 720] });
const CORNERS = Object.freeze({ __proto__: null, bottom_right: 'x=W-w-W*0.04:y=H-h-H*0.12', bottom_left: 'x=W*0.04:y=H-h-H*0.12', top_right: 'x=W-w-W*0.04:y=H*0.08', top_left: 'x=W*0.04:y=H*0.08' });
const MAX_IMAGE_PIXELS = 16 * 1000 * 1000; const MAX_SHOT_SECONDS = 3600; // review m3/m8: bounded image dimensions and shot offsets
const hasKey = (m, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(m, k);
const CAPTION_LINE = /^[\p{L}\p{N} .,!?:;'’£%&()\-–]+$/u;
const fail = (code, status = 422) => { throw new QuoteError(code, status); };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : fail('COMPOSITION_STORYBOARD_INVALID'));
const t3 = (v) => num(v).toFixed(3);
const isMp4 = (b) => Buffer.isBuffer(b) && b.length >= 16 && b.toString('ascii', 4, 8) === 'ftyp' && b.readUInt32BE(0) >= 16 && b.readUInt32BE(0) <= Math.min(b.length, 4096);
const imageKind = (b) => (Buffer.isBuffer(b) && b.length > 16 ? (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png' : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'jpg' : null) : null);
const audioKind = (b) => (Buffer.isBuffer(b) && b.length > 16 ? (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE' ? 'wav' : b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) ? 'mp3' : null) : null);

// Centred animated hero packshot (BG-CREATIVE-HERO-PACKSHOT-01): the customer's REAL product image (PNG with an alpha channel) is composited deterministically over the generated plate, so exact packaging, logo and typography
// are never left to a generative model. Motion is a fixed, bounded set (hold / push_in / rise); all numbers are range-checked and re-formatted before they reach a filter.
const HERO_MOTIONS = Object.freeze(['hold', 'push_in', 'rise']); const HERO_KEYS = ['image', 'start', 'end', 'width_fraction', 'center_x', 'center_y', 'motion', 'fade_seconds'];
// Image dimensions parsed from the header only (PNG IHDR, JPEG SOF). Returns [w, h] or null.
function imageDims(b) {
  const kind = imageKind(b); if (kind === 'png') return b.length >= 24 && b.toString('ascii', 12, 16) === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
  if (kind !== 'jpg') return null;
  let i = 2; while (i + 9 < b.length) { if (b[i] !== 0xff) return null; const m = b[i + 1]; if (m === 0xff) { i += 1; continue; } if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; } i += 2 + b.readUInt16BE(i + 2); }
  return null;
}
const imageDimsOk = (b) => { const d = imageDims(b); return !!d && d[0] >= 1 && d[1] >= 1 && d[0] <= 16384 && d[1] <= 16384 && d[0] * d[1] <= MAX_IMAGE_PIXELS; };
const pngHasAlpha = (b) => Buffer.isBuffer(b) && b.length > 33 && imageKind(b) === 'png' && b.toString('ascii', 12, 16) === 'IHDR' && [4, 6].includes(b[25]) && b[24] === 8;
function validateHero(h, duration) {
  if (!h || typeof h !== 'object' || Object.keys(h).some((k) => !HERO_KEYS.includes(k))) fail('COMPOSITION_HERO_INVALID');
  if (!pngHasAlpha(h.image) || h.image.length > LIMITS.imageBytes) fail('COMPOSITION_HERO_IMAGE_INVALID'); if (!imageDimsOk(h.image)) fail('COMPOSITION_IMAGE_DIMENSIONS_INVALID');
  const hn = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : fail('COMPOSITION_HERO_INVALID')); const start = hn(h.start), end = hn(h.end); if (start < 0 || end > duration + 0.001 || end - start < 0.5) fail('COMPOSITION_HERO_INVALID');
  const within = (v, d, lo, hi) => { const x = v === undefined ? d : hn(v); if (x < lo || x > hi) fail('COMPOSITION_HERO_INVALID'); return x; };
  const motion = h.motion === undefined ? 'push_in' : h.motion; if (!HERO_MOTIONS.includes(motion)) fail('COMPOSITION_HERO_INVALID');
  const fade = within(h.fade_seconds, 0.3, 0, 1); if (fade * 2 > end - start) fail('COMPOSITION_HERO_INVALID');
  return { image: h.image, start, end, width: within(h.width_fraction, 0.5, 0.25, 0.7), cx: within(h.center_x, 0.5, 0.2, 0.8), cy: within(h.center_y, 0.5, 0.3, 0.75), motion, fade };
}

function validateStoryboard(storyboard, profile, { allowVoiceover }) {
  if (!storyboard || typeof storyboard !== 'object') fail('COMPOSITION_STORYBOARD_INVALID');
  const allowedKeys = new Set(['shots', 'captions', 'accent_color', 'product_image', 'product_position', 'voiceover', 'hero_packshot', 'clips']);
  for (const k of Object.keys(storyboard)) if (!allowedKeys.has(k)) fail('COMPOSITION_STORYBOARD_INVALID');
  const duration = profile && profile.duration_seconds, ratio = profile && profile.aspect_ratio;
  if (typeof duration !== 'number' || !(duration > 0) || duration > LIMITS.maxDuration || !hasKey(SIZES, ratio)) fail('COMPOSITION_PROFILE_UNSUPPORTED');
  const shots = storyboard.shots;
  if (!Array.isArray(shots) || shots.length < 1 || shots.length > LIMITS.shots) fail('COMPOSITION_STORYBOARD_INVALID');
  // Scene replacement (BG-ACC-01 lane A): optional `clips` (1-6 MP4 buffers, each gated like `source`, bounded in total); a shot picks one with `clip` (integer index, default 0).
  // Without `clips` the single `source` is clip 0 and any other index is refused.
  const clipsIn = storyboard.clips;
  if (clipsIn !== undefined) {
    if (!Array.isArray(clipsIn) || clipsIn.length < 1 || clipsIn.length > LIMITS.clips) fail('COMPOSITION_STORYBOARD_INVALID');
    let bytes = 0; for (const c of clipsIn) { if (!isMp4(c) || c.length > LIMITS.sourceBytes) fail('COMPOSITION_CLIP_INVALID'); bytes += c.length; } if (bytes > LIMITS.clipsTotalBytes) fail('COMPOSITION_CLIP_INVALID');
  }
  const clipCount = clipsIn === undefined ? 1 : clipsIn.length;
  let total = 0; const lastEnd = new Map(); // per clip, shots must ascend and not overlap (review m8)
  for (const s of shots) { if (!s || typeof s !== 'object' || Object.keys(s).some((k) => !['start', 'end', 'clip'].includes(k))) fail('COMPOSITION_STORYBOARD_INVALID'); const a = num(s.start), b = num(s.end); if (a < 0 || b > MAX_SHOT_SECONDS || b - a < LIMITS.minShot) fail('COMPOSITION_STORYBOARD_INVALID'); const ci = s.clip === undefined ? 0 : s.clip; if (Number.isInteger(ci) && ci >= 0) { if (a < (lastEnd.get(ci) ?? 0) - 1e-9) fail('COMPOSITION_STORYBOARD_INVALID'); lastEnd.set(ci, b); } if (s.clip !== undefined && (!Number.isInteger(s.clip) || s.clip < 0 || s.clip >= clipCount)) fail('COMPOSITION_STORYBOARD_INVALID'); total += b - a; }
  if (Math.abs(total - duration) > 0.1) fail('COMPOSITION_STORYBOARD_DURATION_MISMATCH');
  const captions = storyboard.captions === undefined ? [] : storyboard.captions;
  if (!Array.isArray(captions) || captions.length > LIMITS.captions) fail('COMPOSITION_STORYBOARD_INVALID');
  for (const c of captions) {
    if (!c || typeof c !== 'object' || Object.keys(c).some((k) => !['text', 'start', 'end'].includes(k)) || typeof c.text !== 'string') fail('COMPOSITION_STORYBOARD_INVALID');
    const lines = c.text.split('\n'); if (lines.length > LIMITS.captionLines || lines.some((l) => !l.trim() || l.length > LIMITS.captionLine || !CAPTION_LINE.test(l))) fail('COMPOSITION_CAPTION_INVALID');
    const a = num(c.start), b = num(c.end); if (a < 0 || b <= a || b > duration + 0.001) fail('COMPOSITION_STORYBOARD_INVALID');
  }
  if (storyboard.accent_color !== undefined && (typeof storyboard.accent_color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(storyboard.accent_color))) fail('COMPOSITION_STORYBOARD_INVALID');
  if (storyboard.product_image !== undefined) { if (!imageKind(storyboard.product_image) || storyboard.product_image.length > LIMITS.imageBytes) fail('COMPOSITION_PRODUCT_IMAGE_INVALID'); if (!imageDimsOk(storyboard.product_image)) fail('COMPOSITION_IMAGE_DIMENSIONS_INVALID'); if (storyboard.product_position !== undefined && !hasKey(CORNERS, storyboard.product_position)) fail('COMPOSITION_STORYBOARD_INVALID'); } else if (storyboard.product_position !== undefined) fail('COMPOSITION_STORYBOARD_INVALID');
  const hero = storyboard.hero_packshot === undefined ? null : validateHero(storyboard.hero_packshot, duration);
  if (storyboard.voiceover !== undefined) { if (!allowVoiceover) fail('COMPOSITION_AUDIO_NOT_ENABLED'); if (!audioKind(storyboard.voiceover) || storyboard.voiceover.length > LIMITS.audioBytes) fail('COMPOSITION_VOICEOVER_INVALID'); }
  // Only referenced clips are sent to ffmpeg (ascending index, remapped); unreferenced clips are validated and dropped.
  let planShots = shots, planClips = null;
  if (clipsIn !== undefined) { const used = [...new Set(shots.map((s) => s.clip ?? 0))].sort((a, b) => a - b); planClips = used.map((i) => clipsIn[i]); planShots = shots.map((s) => ({ start: s.start, end: s.end, clip: used.indexOf(s.clip ?? 0) })); }
  return { duration, ratio, shots: planShots, clips: planClips, captions, accent: storyboard.accent_color ? storyboard.accent_color.slice(1) : null, image: storyboard.product_image, imageKind: storyboard.product_image ? imageKind(storyboard.product_image) : null, corner: storyboard.product_position || 'bottom_right', hero, voiceover: storyboard.voiceover, voiceKind: storyboard.voiceover ? audioKind(storyboard.voiceover) : null };
}

// Pure and exported for tests: the exact ffmpeg argv (paths are the in-sandbox paths).
function buildFfmpegArgs(plan, files, { fontFile }) {
  const [W, H] = SIZES[plan.ratio]; const args = ['-nostdin', '-v', 'error', '-xerror', '-threads', '1'];
  const clipFiles = plan.clips ? files.clips : [files.source]; for (const cf of clipFiles) args.push('-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', cf);
  let imageIndex = -1, heroIndex = -1, audioIndex = -1, next = clipFiles.length;
  if (plan.image) { args.push('-protocol_whitelist', 'file', '-format_whitelist', 'image2', '-f', 'image2', '-c:v', plan.imageKind === 'jpg' ? 'mjpeg' : 'png', '-loop', '1', '-t', t3(plan.duration), '-i', files.image); imageIndex = next++; }
  if (plan.hero) { args.push('-protocol_whitelist', 'file', '-format_whitelist', 'image2', '-f', 'image2', '-c:v', 'png', '-loop', '1', '-t', t3(plan.duration), '-i', files.hero); heroIndex = next++; }
  if (plan.voiceover) { args.push('-protocol_whitelist', 'file', '-format_whitelist', plan.voiceKind === 'mp3' ? 'mp3' : 'wav', '-f', plan.voiceKind === 'mp3' ? 'mp3' : 'wav', '-i', files.audio); audioIndex = next++; }
  const parts = []; const labels = [];
  plan.shots.forEach((s, i) => { parts.push(`[${s.clip || 0}:v]trim=start=${t3(s.start)}:end=${t3(s.end)},setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30[v${i}]`); labels.push(`[v${i}]`); });
  let cur = 'vc'; parts.push(labels.length === 1 ? `${labels[0]}null[vc]` : `${labels.join('')}concat=n=${labels.length}:v=1:a=0[vc]`);
  const chain = (filter) => { const out = `s${parts.length}`; parts.push(`[${cur}]${filter}[${out}]`); cur = out; };
  if (plan.accent) chain(`drawbox=x=0:y=0:w=iw:h=ih*0.04:color=0x${plan.accent}@0.9:t=fill`);
  if (heroIndex >= 0) { const h = plan.hero, span = t3(h.end - h.start), amount = h.motion === 'push_in' ? 0.12 : 0, rise = h.motion === 'rise' ? 0.05 : 0; const prog = `min(1,max(0,(t-${t3(h.start)})/${span}))`;
    parts.push(`[${heroIndex}:v]format=rgba,setpts=PTS+${t3(h.start)}/TB,scale=w='trunc(${W}*${t3(h.width)}*(1+${t3(amount)}*${prog})/2)*2':h=-2:eval=frame${h.fade > 0 ? `,fade=t=in:st=${t3(h.start)}:d=${t3(h.fade)}:alpha=1,fade=t=out:st=${t3(h.end - h.fade)}:d=${t3(h.fade)}:alpha=1` : ''}[hero]`);
    const out = `s${parts.length}`; parts.push(`[${cur}][hero]overlay=x='${W}*${t3(h.cx)}-w/2':y='${H}*${t3(h.cy)}-h/2+${H}*${t3(rise)}*(1-${prog})':eval=frame:eof_action=pass:enable='between(t,${t3(h.start)},${t3(h.end)})'[${out}]`); cur = out; }
  plan.captions.forEach((c, i) => chain(`drawtext=expansion=none:fontfile=${fontFile}:textfile=${files.captions[i]}:fontsize=${Math.round(H / 24)}:fontcolor=white:borderw=3:bordercolor=black:line_spacing=8:x=(w-text_w)/2:y=h*0.74:enable='between(t,${t3(c.start)},${t3(c.end)})'`));
  if (imageIndex >= 0) { parts.push(`[${imageIndex}:v]scale=${Math.round(W * 0.22)}:-1,format=rgba[card]`); const out = `s${parts.length}`; parts.push(`[${cur}][card]overlay=${CORNERS[plan.corner]}:shortest=1[${out}]`); cur = out; }
  // A JPEG card carries full-range (pc) tagging that can leak through the overlay into the output (seen as pix_fmt yuvj420p in hosted CI, refused by verification); normalise to limited range explicitly.
  if (plan.imageKind === 'jpg') chain('scale=out_range=tv'); parts.push(`[${cur}]format=yuv420p[vout]`);
  args.push('-filter_complex', parts.join(';'), '-map', '[vout]');
  if (audioIndex >= 0) args.push('-map', `${audioIndex}:a:0`, '-c:a', 'aac', '-b:a', '96k', '-ac', '2'); else args.push('-an');
  args.push('-t', t3(plan.duration), '-c:v', 'libx264', ...(plan.imageKind === 'jpg' ? ['-pix_fmt', 'yuv420p', '-color_range', 'tv'] : []), '-preset', 'veryfast', '-crf', '23', '-movflags', '+faststart', '-map_metadata', '-1', '-f', 'mp4', files.output);
  return args;
}

// Pure and exported for tests: the bubblewrap wrapper (no network, no user namespaces inside, read-only inputs, a single writable output directory).
function buildSandboxArgs({ inputs, outputDir, command, bwrap }) {
  return sandbox.buildArgs({ ...(bwrap === undefined ? {} : { bwrap }), dirs: ['/in', '/out'], binds: inputs.map(([host, inner]) => ({ host, inner })), writable: [{ host: outputDir, inner: '/out' }], tmpfsBytes: 4 * MiB, chdir: '/out', command });
}

// Production runs go through sandbox.run (C1). This runner exists ONLY for isolation 'local', which the constructor allows solely with allowUnsandboxedForTests (disposable tests).
function runLocal(argv, { timeoutMs, env }) {
  return new Promise((resolve) => {
    let child, stderr = '', stopped = false; const prl = ['/usr/bin/prlimit', `--as=${LIMITS.addressSpace}`, `--cpu=${LIMITS.cpuSeconds}`, '--nofile=128', `--fsize=${LIMITS.outputBytes + MiB}`, '--core=0', '--'];
    try { child = spawn(prl[0], [...prl.slice(1), ...argv], { shell: false, stdio: ['ignore', 'ignore', 'pipe'], env }); } catch { return resolve({ code: 127, stderr: 'spawn' }); }
    const timer = setTimeout(() => { stopped = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stderr.on('data', (d) => { if (stderr.length < 4096) stderr += d; });
    child.on('error', () => { clearTimeout(timer); resolve({ code: 127, stderr: 'spawn' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: stopped ? 124 : code, stderr }); });
  });
}
// Output verification (BG-CREATIVE-ACTIVATION-01 corrective, Codex acceptance): the produced file is probed by a SEPARATE hardened sandbox against an IMMUTABLE, BOUNDED, PRIVATE COPY.
// No writable host mount exists in this sandbox (the only bind is the copy, read-only; /tmp is a tiny tmpfs), the process runs under prlimit, must exit 0, its output is capped, and any
// namespace denial, tool failure, timeout, kill or unparsable output FAILS CLOSED. There is no unsandboxed probe in bubblewrap mode.
const PROBE_LIMITS = Object.freeze({ addressSpace: 1024 * MiB, cpuSeconds: 10, openFiles: 64, fileSize: 1 * MiB, stdoutBytes: 262144, timeoutMs: 15000, tmpfsBytes: 1 * MiB });
const PROBE_ARGS = ['-v', 'error', '-max_alloc', '16777216', '-threads', '1', '-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-print_format', 'json', '-show_format', '-show_streams'];
function buildProbeSandboxArgs({ bwrap = '/usr/bin/bwrap', file, ffprobe = '/usr/bin/ffprobe' }) {
  return sandbox.buildArgs({ bwrap, dirs: ['/in'], binds: [{ host: file, inner: '/in/verify.mp4' }], tmpfsBytes: PROBE_LIMITS.tmpfsBytes, chdir: '/in', command: [ffprobe, ...PROBE_ARGS, '/in/verify.mp4'] });
}
const prlimitProbeArgs = () => [`--as=${PROBE_LIMITS.addressSpace}`, `--cpu=${PROBE_LIMITS.cpuSeconds}`, `--nofile=${PROBE_LIMITS.openFiles}`, `--fsize=${PROBE_LIMITS.fileSize}`, '--core=0', '--'];
// Thin wrappers over the C1 helper that keep this module's error codes.
const asOutputInvalid = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { if (e instanceof sandbox.HardenedSandboxError) fail('COMPOSITION_OUTPUT_INVALID'); throw e; } };
const writeImmutableCopy = asOutputInvalid((parentDir, bytes, maxBytes) => sandbox.writeImmutableCopy(parentDir, bytes, maxBytes));
// Resolves { ok, info } | { unavailable } | { invalid }. Never throws, never falls back to a host ffprobe when isolation is bubblewrap.
function probeHardened({ file, ffprobe = '/usr/bin/ffprobe', bwrap = '/usr/bin/bwrap', prlimit = '/usr/bin/prlimit', isolation = 'bubblewrap', timeoutMs = PROBE_LIMITS.timeoutMs }) {
  if (isolation !== 'local') { // anything but the literal 'local' is sandboxed (review m5); unknown values fail closed below
    if (isolation !== 'bubblewrap') return Promise.resolve({ unavailable: true });
    return sandbox.run({ argv: buildProbeSandboxArgs({ bwrap, file, ffprobe }), bwrap, prlimit, timeoutMs, stdoutCap: PROBE_LIMITS.stdoutBytes, expectJson: true, limits: { addressSpace: PROBE_LIMITS.addressSpace, cpuSeconds: PROBE_LIMITS.cpuSeconds, openFiles: PROBE_LIMITS.openFiles, fileSize: PROBE_LIMITS.fileSize } })
      .then((r) => (r.status === 'ok' ? { ok: true, info: r.json } : r.status === 'unavailable' ? { unavailable: true } : { invalid: true }), () => ({ unavailable: true }));
  }
  return probeLocalForTests({ file, ffprobe, prlimit, timeoutMs });
}
// isolation 'local' (disposable tests only; the constructor refuses it without allowUnsandboxedForTests).
function probeLocalForTests({ file, ffprobe, prlimit, timeoutMs }) {
  return new Promise((resolve) => {
    let child, out = '', stopped = null, bytes = 0; const stop = (why) => { stopped ||= why; try { child.kill('SIGKILL'); } catch { /* already gone */ } };
    try { child = spawn(prlimit, [...prlimitProbeArgs(), ffprobe, ...PROBE_ARGS, file], { shell: false, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } }); } catch { resolve({ unavailable: true }); return; }
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    child.stdout.on('data', (d) => { bytes += d.length; if (bytes > PROBE_LIMITS.stdoutBytes) stop('output'); else out += d; });
    child.on('error', () => { stopped ||= 'spawn'; });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      if (stopped === 'spawn' || code === 127) return resolve({ unavailable: true });
      if (stopped || sig || code !== 0) return resolve({ invalid: true });
      try { const info = JSON.parse(out); resolve(info && typeof info === 'object' && !Array.isArray(info) ? { ok: true, info } : { invalid: true }); } catch { resolve({ invalid: true }); }
    });
  });
}

// Output hardening (BG-CREATIVE-ACTIVATION-01 corrective): the sandboxed process writes into a bound directory, so the host must never follow a link or accept a special file there.
// Reads only a regular, single-link file opened with O_NOFOLLOW, re-checked by descriptor, and never more than the limit.
const readRegularOutput = asOutputInvalid((file, maxBytes) => sandbox.readRegularFile(file, maxBytes));
// Pure: the probed output must be exactly what was requested and nothing else (no extra data/subtitle/attachment streams, MP4 container, H.264 yuv420p at the quoted size and duration).
function verifyOutputProbe(info, plan) {
  const streams = info && Array.isArray(info.streams) ? info.streams : []; if (!streams.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return false; const v = streams.filter((x) => x.codec_type === 'video'); const a = streams.filter((x) => x.codec_type === 'audio'); const [W, H] = SIZES[plan.ratio]; const dur = Number(info && info.format && info.format.duration);
  const container = String((info && info.format && info.format.format_name) || '').split(',');
  return container.includes('mp4') && v.length === 1 && a.length === (plan.voiceover ? 1 : 0) && streams.length === v.length + a.length && v[0].codec_name === 'h264' && v[0].pix_fmt === 'yuv420p' && v[0].width === W && v[0].height === H && Number.isFinite(dur) && Math.abs(dur - plan.duration) <= 0.25;
}
// Pure-JS ISO-BMFF structure check on the in-memory bytes BEFORE they are copied, probed or returned (review M2). Top-level boxes must tile the file EXACTLY (no trailing bytes), the first box is ftyp,
// the allowlist is ftyp, moov, mdat, free, skip (no uuid, no unknown boxes); exactly one ftyp, one moov and one mdat; moov's direct children must also tile moov exactly. A 64-bit size is accepted only if it
// stays inside the file, and a size-0 box (to end of file) only for the last mdat. Returns true or false, never throws.
const TOP_BOXES = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip']);
function mp4BoxesTile(buf, start, end, onBox) {
  let off = start, count = 0;
  while (off < end) {
    if (++count > 256 || end - off < 8) return false;
    let size = buf.readUInt32BE(off), hdr = 8; const type = buf.toString('latin1', off + 4, off + 8);
    if (size === 1) { if (end - off < 16) return false; const big = buf.readBigUInt64BE(off + 8); if (big > BigInt(end - off)) return false; size = Number(big); hdr = 16; } else if (size === 0) size = end - off;
    if (size < hdr || off + size > end) return false;
    if (onBox && onBox(type, off, size, hdr, off + size === end) === false) return false;
    off += size;
  }
  return off === end;
}
function verifyMp4Structure(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return false;
  try {
    const seen = { ftyp: 0, moov: 0, mdat: 0 }; let first = true, ok = true;
    const tiled = mp4BoxesTile(buf, 0, buf.length, (type, off, size, hdr, last) => {
      if (first && type !== 'ftyp') return false; first = false;
      if (!TOP_BOXES.has(type)) return false;
      if (type in seen && ++seen[type] > 1) return false;
      if (buf.readUInt32BE(off) === 0 && !(type === 'mdat' && last)) return false;
      if (type === 'moov' && !mp4BoxesTile(buf, off + hdr, off + size)) ok = false;
      return ok;
    });
    return tiled && ok && seen.ftyp === 1 && seen.moov === 1 && seen.mdat === 1;
  } catch { return false; }
}
// Removes the working directory without ever letting a cleanup failure replace a successful result: first a plain rm, then (non-root hosts) a chmod sweep and a second rm. Returns true when the tree is gone.
async function removeTree(dir, { rmImpl = rm, chmodImpl = chmod } = {}) {
  try { await rmImpl(dir, { recursive: true, force: true }); return true; } catch { /* fall through to the sweep */ }
  const sweep = async (d, depth) => { try { await chmodImpl(d, 0o700); } catch { return; } if (depth > 6) return; let names = []; try { names = await require('node:fs/promises').readdir(d, { withFileTypes: true }); } catch { return; } for (const e of names) if (e.isDirectory()) await sweep(path.join(d, e.name), depth + 1); };
  await sweep(dir, 0);
  try { await rmImpl(dir, { recursive: true, force: true }); return true; } catch { return false; }
}
const FONT_ROOTS = Object.freeze(['/usr/share/fonts/', '/usr/local/share/fonts/']);

class FfmpegHybridCompositor {
  // isolation 'bubblewrap' is the only production mode. 'local' exists solely for disposable tests and needs allowUnsandboxedForTests: true.
  constructor({ fontFile, fontRoots = FONT_ROOTS, bwrap = '/usr/bin/bwrap', prlimit = '/usr/bin/prlimit', isolation = 'bubblewrap', allowUnsandboxedForTests = false, allowVoiceover = false, textPolicy = null, ffmpeg = '/usr/bin/ffmpeg', ffprobe = '/usr/bin/ffprobe', timeoutMs = LIMITS.timeoutMs, maxConcurrent = 2 } = {}) {
    if (typeof fontFile !== 'string' || !/^\/[A-Za-z0-9/_.-]+\.(?:ttf|otf)$/.test(fontFile)) throw new TypeError('COMPOSITOR_FONT_REQUIRED');
    if (!['bubblewrap', 'local'].includes(isolation) || (isolation === 'local' && allowUnsandboxedForTests !== true)) throw new TypeError('COMPOSITOR_SANDBOX_REQUIRED');
    if (textPolicy !== null && typeof textPolicy !== 'function') throw new TypeError('COMPOSITOR_TEXT_POLICY_INVALID');
    if (!Array.isArray(fontRoots) || fontRoots.some((r) => typeof r !== 'string' || !/^\/[A-Za-z0-9/_.-]+\/$/.test(r))) throw new TypeError('COMPOSITOR_FONT_ROOTS_INVALID');
    if (![bwrap, prlimit].every((x) => typeof x === 'string' && /^\/[A-Za-z0-9/_.-]+$/.test(x))) throw new TypeError('COMPOSITOR_TOOL_PATH_INVALID');
    if (![ffmpeg, ffprobe].every((x) => typeof x === 'string' && /^\/[A-Za-z0-9/_.-]+$/.test(x))) throw new TypeError('COMPOSITOR_TOOL_PATH_INVALID');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000 || !Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 16) throw new TypeError('COMPOSITOR_LIMITS_INVALID');
    Object.assign(this, { id: 'ffmpeg.hybrid.h264.v1', fontFile, fontRoots: Object.freeze([...fontRoots]), bwrap, prlimit, isolation, allowVoiceover: allowVoiceover === true, textPolicy, ffmpeg, ffprobe, timeoutMs, maxConcurrent });
    Object.freeze(this); // configuration cannot be mutated after construction (review m5); the busy counter is private
  }
  #active = 0;
  async compose({ source, storyboard, profile }) {
    // With storyboard.clips the clips ARE the sources: a separate `source` would be ambiguous and is refused. Without clips, `source` is required as before.
    if (storyboard && typeof storyboard === 'object' && storyboard.clips !== undefined) { if (source !== undefined && source !== null) fail('COMPOSITION_SOURCE_INVALID'); } else if (!isMp4(source) || source.length > LIMITS.sourceBytes) fail('COMPOSITION_SOURCE_INVALID');
    const plan = validateStoryboard(storyboard, profile, { allowVoiceover: this.allowVoiceover });
    if (this.textPolicy) { const issues = await this.textPolicy(plan.captions.map((c) => c.text)); if (Array.isArray(issues) && issues.length) fail('COMPOSITION_TEXT_POLICY_REFUSED'); }
    if (this.#active >= this.maxConcurrent) fail('COMPOSITOR_BUSY', 503);
    this.#active += 1; let dir;
    try {
      dir = await mkdtemp(path.join(tmpdir(), 'bg-hybrid-')); await chmod(dir, 0o700); const outDir = path.join(dir, 'out'); await mkdir(outDir, { mode: 0o777 });
      const fontReal = await realpath(this.fontFile).catch(() => null); if (!fontReal || !this.fontRoots.some((r) => fontReal.startsWith(r)) || !/\.(?:ttf|otf)$/.test(fontReal)) fail('COMPOSITOR_FONT_INVALID', 503);
      const host = { source: path.join(dir, 'source.mp4'), clips: plan.clips ? plan.clips.map((_, i) => path.join(dir, `clip-${i}.mp4`)) : null, image: path.join(dir, `card.${plan.imageKind || 'png'}`), hero: path.join(dir, 'hero.png'), audio: path.join(dir, `voice.${plan.voiceKind || 'wav'}`), font: fontReal, captions: plan.captions.map((_, i) => path.join(dir, `caption-${i}.txt`)) };
      const W0 = { mode: 0o444, flag: 'wx' }; if (plan.clips) { for (let i = 0; i < plan.clips.length; i++) await writeFile(host.clips[i], plan.clips[i], W0); } else await writeFile(host.source, source, W0); if (plan.image) await writeFile(host.image, plan.image, W0); if (plan.hero) await writeFile(host.hero, plan.hero.image, W0); if (plan.voiceover) await writeFile(host.audio, plan.voiceover, W0);
      for (let i = 0; i < plan.captions.length; i++) await writeFile(host.captions[i], plan.captions[i].text, { mode: 0o444, flag: 'wx', encoding: 'utf8' });
      const sandboxed = this.isolation === 'bubblewrap';
      const inner = sandboxed ? { source: '/in/source.mp4', clips: plan.clips ? plan.clips.map((_, i) => `/in/clip-${i}.mp4`) : null, image: `/in/card.${plan.imageKind || 'png'}`, hero: '/in/hero.png', audio: `/in/voice.${plan.voiceKind || 'wav'}`, font: '/in/font.ttf', captions: plan.captions.map((_, i) => `/in/caption-${i}.txt`), output: '/out/output.mp4' } : { ...host, font: fontReal, output: path.join(outDir, 'output.mp4') };
      const ff = [this.ffmpeg, ...buildFfmpegArgs(plan, inner, { fontFile: sandboxed ? '/in/font.ttf' : fontReal })];
      let argv = ff;
      if (sandboxed) { const inputs = plan.clips ? plan.clips.map((_, i) => [host.clips[i], inner.clips[i]]) : [[host.source, inner.source]]; inputs.push([host.font, inner.font]); if (plan.image) inputs.push([host.image, inner.image]); if (plan.hero) inputs.push([host.hero, inner.hero]); if (plan.voiceover) inputs.push([host.audio, inner.audio]); plan.captions.forEach((_, i) => inputs.push([host.captions[i], inner.captions[i]])); argv = buildSandboxArgs({ inputs, outputDir: outDir, command: ff, bwrap: this.bwrap }); }
      const res = sandboxed ? await sandbox.run({ argv, bwrap: this.bwrap, prlimit: this.prlimit, timeoutMs: this.timeoutMs, watch: { dir: outDir, maxBytes: LIMITS.outputBytes + MiB, maxEntries: 8 }, limits: { addressSpace: LIMITS.addressSpace, cpuSeconds: LIMITS.cpuSeconds, openFiles: 128, fileSize: LIMITS.outputBytes + MiB } })
        : await runLocal(argv, { timeoutMs: this.timeoutMs, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
      if (res.status === 'unavailable' || res.code === 127) fail('COMPOSITOR_SANDBOX_UNAVAILABLE', 503);
      if (res.code !== 0) fail('COMPOSITION_FAILED');
      const output = await readRegularOutput(path.join(outDir, 'output.mp4'), LIMITS.outputBytes);
      if (output.length < 1024 || !isMp4(output) || !verifyMp4Structure(output)) fail('COMPOSITION_OUTPUT_INVALID');
      const copy = await writeImmutableCopy(dir, output, LIMITS.outputBytes);
      const pr = await probeHardened({ file: copy, ffprobe: this.ffprobe, bwrap: this.bwrap, prlimit: this.prlimit, isolation: this.isolation });
      if (pr.unavailable) fail('COMPOSITOR_SANDBOX_UNAVAILABLE', 503); if (!pr.ok || !verifyOutputProbe(pr.info, plan)) fail('COMPOSITION_OUTPUT_INVALID');
      return output;
    } finally { this.#active -= 1; if (dir) await removeTree(dir); }
  }
}
module.exports = { FfmpegHybridCompositor, readRegularOutput, verifyOutputProbe, buildProbeSandboxArgs, probeHardened, writeImmutableCopy, verifyMp4Structure, removeTree, imageDims, PROBE_LIMITS, FONT_ROOTS, validateStoryboard, validateHero, HERO_MOTIONS, buildFfmpegArgs, buildSandboxArgs, LIMITS, SIZES };
