'use strict';
// BG-CREATIVE-ACTIVATION-01: production hybrid-UGC compositor implementing docs/media/contracts/hybrid-compositor.v1.proposed.md.
// compose({ source, storyboard, profile }) -> Buffer (H.264 MP4). OFF by default: nothing constructs it, and it refuses to run without a bubblewrap sandbox unless a test explicitly opts out.
// What "hybrid" produces here (product decision recorded in docs/launch/BG_CREATIVE_ACTIVATION_01.md): the customer's own clip is trimmed into ordered shots, cropped to the quoted aspect,
// with burned-in captions, an optional brand accent bar, an optional product-reference card and an OPTIONAL pre-produced voiceover track. No network, no model call, no text-to-speech here.
// Security model: no shell; argv only; a fixed minimal environment; only a real ISO MP4 reaches ffmpeg (forced mov demuxer, file protocol only); caption text goes through text files, never into filter syntax;
// every number is validated and re-formatted before it reaches a filter; resource limits via prlimit; output re-probed (codec, size, duration) before it is returned.
const { mkdtemp, writeFile, open, lstat, realpath, rm, chmod } = require('node:fs/promises');
const { constants: FS } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { QuoteError } = require('./service');

const MiB = 1024 * 1024;
const LIMITS = Object.freeze({ sourceBytes: 64 * MiB, audioBytes: 5 * MiB, imageBytes: 5 * MiB, outputBytes: 16 * MiB, timeoutMs: 90000, shots: 6, captions: 12, captionLine: 45, captionLines: 2, minShot: 0.5, maxDuration: 60, cpuSeconds: 120, addressSpace: 3072 * MiB });
const SIZES = Object.freeze({ '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [720, 720], '4:5': [576, 720] });
const CORNERS = Object.freeze({ bottom_right: 'x=W-w-W*0.04:y=H-h-H*0.12', bottom_left: 'x=W*0.04:y=H-h-H*0.12', top_right: 'x=W-w-W*0.04:y=H*0.08', top_left: 'x=W*0.04:y=H*0.08' });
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
const pngHasAlpha = (b) => Buffer.isBuffer(b) && b.length > 33 && imageKind(b) === 'png' && b.toString('ascii', 12, 16) === 'IHDR' && [4, 6].includes(b[25]) && b[24] === 8;
function validateHero(h, duration) {
  if (!h || typeof h !== 'object' || Object.keys(h).some((k) => !HERO_KEYS.includes(k))) fail('COMPOSITION_HERO_INVALID');
  if (!pngHasAlpha(h.image) || h.image.length > LIMITS.imageBytes) fail('COMPOSITION_HERO_IMAGE_INVALID');
  const hn = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : fail('COMPOSITION_HERO_INVALID')); const start = hn(h.start), end = hn(h.end); if (start < 0 || end > duration + 0.001 || end - start < 0.5) fail('COMPOSITION_HERO_INVALID');
  const within = (v, d, lo, hi) => { const x = v === undefined ? d : hn(v); if (x < lo || x > hi) fail('COMPOSITION_HERO_INVALID'); return x; };
  const motion = h.motion === undefined ? 'push_in' : h.motion; if (!HERO_MOTIONS.includes(motion)) fail('COMPOSITION_HERO_INVALID');
  const fade = within(h.fade_seconds, 0.3, 0, 1); if (fade * 2 > end - start) fail('COMPOSITION_HERO_INVALID');
  return { image: h.image, start, end, width: within(h.width_fraction, 0.5, 0.25, 0.7), cx: within(h.center_x, 0.5, 0.2, 0.8), cy: within(h.center_y, 0.5, 0.3, 0.75), motion, fade };
}

function validateStoryboard(storyboard, profile, { allowVoiceover }) {
  if (!storyboard || typeof storyboard !== 'object') fail('COMPOSITION_STORYBOARD_INVALID');
  const allowedKeys = new Set(['shots', 'captions', 'accent_color', 'product_image', 'product_position', 'voiceover', 'hero_packshot']);
  for (const k of Object.keys(storyboard)) if (!allowedKeys.has(k)) fail('COMPOSITION_STORYBOARD_INVALID');
  const duration = profile && profile.duration_seconds, ratio = profile && profile.aspect_ratio;
  if (typeof duration !== 'number' || !(duration > 0) || duration > LIMITS.maxDuration || !SIZES[ratio]) fail('COMPOSITION_PROFILE_UNSUPPORTED');
  const shots = storyboard.shots;
  if (!Array.isArray(shots) || shots.length < 1 || shots.length > LIMITS.shots) fail('COMPOSITION_STORYBOARD_INVALID');
  let total = 0;
  for (const s of shots) { if (!s || typeof s !== 'object' || Object.keys(s).some((k) => !['start', 'end'].includes(k))) fail('COMPOSITION_STORYBOARD_INVALID'); const a = num(s.start), b = num(s.end); if (a < 0 || b - a < LIMITS.minShot) fail('COMPOSITION_STORYBOARD_INVALID'); total += b - a; }
  if (Math.abs(total - duration) > 0.1) fail('COMPOSITION_STORYBOARD_DURATION_MISMATCH');
  const captions = storyboard.captions === undefined ? [] : storyboard.captions;
  if (!Array.isArray(captions) || captions.length > LIMITS.captions) fail('COMPOSITION_STORYBOARD_INVALID');
  for (const c of captions) {
    if (!c || typeof c !== 'object' || Object.keys(c).some((k) => !['text', 'start', 'end'].includes(k)) || typeof c.text !== 'string') fail('COMPOSITION_STORYBOARD_INVALID');
    const lines = c.text.split('\n'); if (lines.length > LIMITS.captionLines || lines.some((l) => !l.trim() || l.length > LIMITS.captionLine || !CAPTION_LINE.test(l))) fail('COMPOSITION_CAPTION_INVALID');
    const a = num(c.start), b = num(c.end); if (a < 0 || b <= a || b > duration + 0.001) fail('COMPOSITION_STORYBOARD_INVALID');
  }
  if (storyboard.accent_color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(storyboard.accent_color)) fail('COMPOSITION_STORYBOARD_INVALID');
  if (storyboard.product_image !== undefined) { if (!imageKind(storyboard.product_image) || storyboard.product_image.length > LIMITS.imageBytes) fail('COMPOSITION_PRODUCT_IMAGE_INVALID'); if (storyboard.product_position !== undefined && !CORNERS[storyboard.product_position]) fail('COMPOSITION_STORYBOARD_INVALID'); } else if (storyboard.product_position !== undefined) fail('COMPOSITION_STORYBOARD_INVALID');
  const hero = storyboard.hero_packshot === undefined ? null : validateHero(storyboard.hero_packshot, duration);
  if (storyboard.voiceover !== undefined) { if (!allowVoiceover) fail('COMPOSITION_AUDIO_NOT_ENABLED'); if (!audioKind(storyboard.voiceover) || storyboard.voiceover.length > LIMITS.audioBytes) fail('COMPOSITION_VOICEOVER_INVALID'); }
  return { duration, ratio, shots, captions, accent: storyboard.accent_color ? storyboard.accent_color.slice(1) : null, image: storyboard.product_image, imageKind: storyboard.product_image ? imageKind(storyboard.product_image) : null, corner: storyboard.product_position || 'bottom_right', hero, voiceover: storyboard.voiceover, voiceKind: storyboard.voiceover ? audioKind(storyboard.voiceover) : null };
}

// Pure and exported for tests: the exact ffmpeg argv (paths are the in-sandbox paths).
function buildFfmpegArgs(plan, files, { fontFile }) {
  const [W, H] = SIZES[plan.ratio]; const args = ['-nostdin', '-v', 'error', '-xerror', '-threads', '1', '-protocol_whitelist', 'file', '-format_whitelist', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', files.source];
  let imageIndex = -1, heroIndex = -1, audioIndex = -1, next = 1;
  if (plan.image) { args.push('-protocol_whitelist', 'file', '-loop', '1', '-t', t3(plan.duration), '-i', files.image); imageIndex = next++; }
  if (plan.hero) { args.push('-protocol_whitelist', 'file', '-loop', '1', '-t', t3(plan.duration), '-i', files.hero); heroIndex = next++; }
  if (plan.voiceover) { args.push('-protocol_whitelist', 'file', '-i', files.audio); audioIndex = next++; }
  const parts = []; const labels = [];
  plan.shots.forEach((s, i) => { parts.push(`[0:v]trim=start=${t3(s.start)}:end=${t3(s.end)},setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30[v${i}]`); labels.push(`[v${i}]`); });
  let cur = 'vc'; parts.push(labels.length === 1 ? `${labels[0]}null[vc]` : `${labels.join('')}concat=n=${labels.length}:v=1:a=0[vc]`);
  const chain = (filter) => { const out = `s${parts.length}`; parts.push(`[${cur}]${filter}[${out}]`); cur = out; };
  if (plan.accent) chain(`drawbox=x=0:y=0:w=iw:h=ih*0.04:color=0x${plan.accent}@0.9:t=fill`);
  if (heroIndex >= 0) { const h = plan.hero, span = t3(h.end - h.start), amount = h.motion === 'push_in' ? 0.12 : 0, rise = h.motion === 'rise' ? 0.05 : 0; const prog = `min(1,max(0,(t-${t3(h.start)})/${span}))`;
    parts.push(`[${heroIndex}:v]format=rgba,setpts=PTS+${t3(h.start)}/TB,scale=w='trunc(${W}*${t3(h.width)}*(1+${t3(amount)}*${prog})/2)*2':h=-2:eval=frame${h.fade > 0 ? `,fade=t=in:st=${t3(h.start)}:d=${t3(h.fade)}:alpha=1,fade=t=out:st=${t3(h.end - h.fade)}:d=${t3(h.fade)}:alpha=1` : ''}[hero]`);
    const out = `s${parts.length}`; parts.push(`[${cur}][hero]overlay=x='${W}*${t3(h.cx)}-w/2':y='${H}*${t3(h.cy)}-h/2+${H}*${t3(rise)}*(1-${prog})':eval=frame:eof_action=pass:enable='between(t,${t3(h.start)},${t3(h.end)})'[${out}]`); cur = out; }
  plan.captions.forEach((c, i) => chain(`drawtext=expansion=none:fontfile=${fontFile}:textfile=${files.captions[i]}:fontsize=${Math.round(H / 24)}:fontcolor=white:borderw=3:bordercolor=black:line_spacing=8:x=(w-text_w)/2:y=h*0.74:enable='between(t,${t3(c.start)},${t3(c.end)})'`));
  if (imageIndex >= 0) { parts.push(`[${imageIndex}:v]scale=${Math.round(W * 0.22)}:-1,format=rgba[card]`); const out = `s${parts.length}`; parts.push(`[${cur}][card]overlay=${CORNERS[plan.corner]}:shortest=1[${out}]`); cur = out; }
  parts.push(`[${cur}]format=yuv420p[vout]`);
  args.push('-filter_complex', parts.join(';'), '-map', '[vout]');
  if (audioIndex >= 0) args.push('-map', `${audioIndex}:a:0`, '-c:a', 'aac', '-b:a', '96k', '-ac', '2'); else args.push('-an');
  args.push('-t', t3(plan.duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-movflags', '+faststart', '-map_metadata', '-1', '-f', 'mp4', files.output);
  return args;
}

// Pure and exported for tests: the bubblewrap wrapper (no network, no user namespaces inside, read-only inputs, a single writable output directory).
function buildSandboxArgs({ inputs, outputDir, command }) {
  const a = ['/usr/bin/bwrap', '--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--ro-bind', '/etc/alternatives', '/etc/alternatives', '--proc', '/proc', '--dev', '/dev', '--size', String(4 * MiB), '--tmpfs', '/tmp', '--dir', '/in', '--dir', '/out'];
  for (const [host, inner] of inputs) a.push('--ro-bind', host, inner);
  a.push('--bind', outputDir, '/out', '--chdir', '/out', '--clearenv', '--setenv', 'LANG', 'C', '--setenv', 'LC_ALL', 'C', '--', ...command);
  return a;
}

function run(argv, { timeoutMs, env }) {
  return new Promise((resolve) => {
    let child, stderr = '', stopped = false; const prl = ['/usr/bin/prlimit', `--as=${LIMITS.addressSpace}`, `--cpu=${LIMITS.cpuSeconds}`, '--nofile=128', `--fsize=${LIMITS.outputBytes + MiB}`, '--core=0', '--'];
    try { child = spawn(prl[0], [...prl.slice(1), ...argv], { shell: false, stdio: ['ignore', 'ignore', 'pipe'], env }); } catch { return resolve({ code: 127, stderr: 'spawn' }); }
    const timer = setTimeout(() => { stopped = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stderr.on('data', (d) => { if (stderr.length < 4096) stderr += d; });
    child.on('error', () => { clearTimeout(timer); resolve({ code: 127, stderr: 'spawn' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: stopped ? 124 : code, stderr }); });
  });
}
function probe(executable, file, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const c = spawn(executable, ['-v', 'error', '-protocol_whitelist', 'file', '-print_format', 'json', '-show_format', '-show_streams', file], { shell: false, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin', LANG: 'C' } });
    let out = ''; const timer = setTimeout(() => c.kill('SIGKILL'), timeoutMs); c.stdout.on('data', (d) => { if (out.length < 262144) out += d; });
    c.on('error', () => { clearTimeout(timer); resolve(null); }); c.on('close', () => { clearTimeout(timer); try { resolve(JSON.parse(out)); } catch { resolve(null); } });
  });
}

// Output hardening (BG-CREATIVE-ACTIVATION-01 corrective): the sandboxed process writes into a bound directory, so the host must never follow a link or accept a special file there.
// Reads only a regular, single-link file opened with O_NOFOLLOW, re-checked by descriptor, and never more than the limit.
async function readRegularOutput(file, maxBytes) {
  const before = await lstat(file).catch(() => null); if (!before || !before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > maxBytes) fail('COMPOSITION_OUTPUT_INVALID');
  let fh; try { fh = await open(file, FS.O_RDONLY | FS.O_NOFOLLOW); } catch { fail('COMPOSITION_OUTPUT_INVALID'); }
  try { const st = await fh.stat(); if (!st.isFile() || st.nlink !== 1 || st.size !== before.size || st.ino !== before.ino || st.dev !== before.dev) fail('COMPOSITION_OUTPUT_INVALID'); const buf = Buffer.alloc(st.size); const { bytesRead } = await fh.read(buf, 0, st.size, 0); if (bytesRead !== st.size) fail('COMPOSITION_OUTPUT_INVALID'); return buf; } finally { await fh.close(); }
}
// Pure: the probed output must be exactly what was requested and nothing else (no extra data/subtitle/attachment streams, MP4 container, H.264 yuv420p at the quoted size and duration).
function verifyOutputProbe(info, plan) {
  const streams = info && Array.isArray(info.streams) ? info.streams : []; const v = streams.filter((x) => x.codec_type === 'video'); const a = streams.filter((x) => x.codec_type === 'audio'); const [W, H] = SIZES[plan.ratio]; const dur = Number(info && info.format && info.format.duration);
  const container = String((info && info.format && info.format.format_name) || '').split(',');
  return container.includes('mp4') && v.length === 1 && a.length === (plan.voiceover ? 1 : 0) && streams.length === v.length + a.length && v[0].codec_name === 'h264' && v[0].pix_fmt === 'yuv420p' && v[0].width === W && v[0].height === H && Number.isFinite(dur) && Math.abs(dur - plan.duration) <= 0.25;
}
const FONT_ROOTS = Object.freeze(['/usr/share/fonts/', '/usr/local/share/fonts/']);

class FfmpegHybridCompositor {
  // isolation 'bubblewrap' is the only production mode. 'local' exists solely for disposable tests and needs allowUnsandboxedForTests: true.
  constructor({ fontFile, fontRoots = FONT_ROOTS, isolation = 'bubblewrap', allowUnsandboxedForTests = false, allowVoiceover = false, textPolicy = null, ffmpeg = '/usr/bin/ffmpeg', ffprobe = '/usr/bin/ffprobe', timeoutMs = LIMITS.timeoutMs, maxConcurrent = 2 } = {}) {
    if (typeof fontFile !== 'string' || !/^\/[A-Za-z0-9/_.-]+\.(?:ttf|otf)$/.test(fontFile)) throw new TypeError('COMPOSITOR_FONT_REQUIRED');
    if (!['bubblewrap', 'local'].includes(isolation) || (isolation === 'local' && allowUnsandboxedForTests !== true)) throw new TypeError('COMPOSITOR_SANDBOX_REQUIRED');
    if (textPolicy !== null && typeof textPolicy !== 'function') throw new TypeError('COMPOSITOR_TEXT_POLICY_INVALID');
    if (!Array.isArray(fontRoots) || fontRoots.some((r) => typeof r !== 'string' || !/^\/[A-Za-z0-9/_.-]+\/$/.test(r))) throw new TypeError('COMPOSITOR_FONT_ROOTS_INVALID');
    Object.assign(this, { id: 'ffmpeg.hybrid.h264.v1', fontFile, fontRoots, isolation, allowVoiceover: allowVoiceover === true, textPolicy, ffmpeg, ffprobe, timeoutMs, maxConcurrent, active: 0 });
  }
  async compose({ source, storyboard, profile }) {
    if (!isMp4(source) || source.length > LIMITS.sourceBytes) fail('COMPOSITION_SOURCE_INVALID');
    const plan = validateStoryboard(storyboard, profile, { allowVoiceover: this.allowVoiceover });
    if (this.textPolicy) { const issues = await this.textPolicy(plan.captions.map((c) => c.text)); if (Array.isArray(issues) && issues.length) fail('COMPOSITION_TEXT_POLICY_REFUSED'); }
    if (this.active >= this.maxConcurrent) fail('COMPOSITOR_BUSY', 503);
    this.active += 1; let dir;
    try {
      dir = await mkdtemp(path.join(tmpdir(), 'bg-hybrid-')); await chmod(dir, 0o700); const outDir = path.join(dir, 'out'); await require('node:fs/promises').mkdir(outDir, { mode: 0o777 });
      const fontReal = await realpath(this.fontFile).catch(() => null); if (!fontReal || !this.fontRoots.some((r) => fontReal.startsWith(r)) || !/\.(?:ttf|otf)$/.test(fontReal)) fail('COMPOSITOR_FONT_INVALID', 503);
      const host = { source: path.join(dir, 'source.mp4'), image: path.join(dir, `card.${plan.imageKind || 'png'}`), hero: path.join(dir, 'hero.png'), audio: path.join(dir, `voice.${plan.voiceKind || 'wav'}`), font: fontReal, captions: plan.captions.map((_, i) => path.join(dir, `caption-${i}.txt`)) };
      const W0 = { mode: 0o444, flag: 'wx' }; await writeFile(host.source, source, W0); if (plan.image) await writeFile(host.image, plan.image, W0); if (plan.hero) await writeFile(host.hero, plan.hero.image, W0); if (plan.voiceover) await writeFile(host.audio, plan.voiceover, W0);
      for (let i = 0; i < plan.captions.length; i++) await writeFile(host.captions[i], plan.captions[i].text, { mode: 0o444, flag: 'wx', encoding: 'utf8' });
      const sandboxed = this.isolation === 'bubblewrap';
      const inner = sandboxed ? { source: '/in/source.mp4', image: `/in/card.${plan.imageKind || 'png'}`, hero: '/in/hero.png', audio: `/in/voice.${plan.voiceKind || 'wav'}`, font: '/in/font.ttf', captions: plan.captions.map((_, i) => `/in/caption-${i}.txt`), output: '/out/output.mp4' } : { ...host, font: fontReal, output: path.join(outDir, 'output.mp4') };
      const ff = [this.ffmpeg, ...buildFfmpegArgs(plan, inner, { fontFile: sandboxed ? '/in/font.ttf' : fontReal })];
      let argv = ff;
      if (sandboxed) { const inputs = [[host.source, inner.source], [host.font, inner.font]]; if (plan.image) inputs.push([host.image, inner.image]); if (plan.hero) inputs.push([host.hero, inner.hero]); if (plan.voiceover) inputs.push([host.audio, inner.audio]); plan.captions.forEach((_, i) => inputs.push([host.captions[i], inner.captions[i]])); argv = buildSandboxArgs({ inputs, outputDir: outDir, command: ff }); }
      const res = await run(argv, { timeoutMs: this.timeoutMs, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
      if (res.code === 127 || /bwrap:|prlimit:/.test(res.stderr)) fail('COMPOSITOR_SANDBOX_UNAVAILABLE', 503);
      if (res.code !== 0) fail('COMPOSITION_FAILED');
      const output = await readRegularOutput(path.join(outDir, 'output.mp4'), LIMITS.outputBytes);
      if (output.length < 1024 || !isMp4(output)) fail('COMPOSITION_OUTPUT_INVALID');
      const outPath = path.join(dir, 'verify.mp4'); await writeFile(outPath, output, { mode: 0o444, flag: 'wx' }); const info = await probe(this.ffprobe, outPath);
      if (!verifyOutputProbe(info, plan)) fail('COMPOSITION_OUTPUT_INVALID');
      return output;
    } finally { this.active -= 1; if (dir) await rm(dir, { recursive: true, force: true }); }
  }
}
module.exports = { FfmpegHybridCompositor, readRegularOutput, verifyOutputProbe, FONT_ROOTS, validateStoryboard, validateHero, HERO_MOTIONS, buildFfmpegArgs, buildSandboxArgs, LIMITS, SIZES };
