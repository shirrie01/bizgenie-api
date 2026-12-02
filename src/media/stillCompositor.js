'use strict';
// BG-ACC-01 lane D (contract C6): still compositor, image in -> image out, for thumbnails and carousel slides. Same security model as the hybrid video compositor:
// no shell, argv only, a fixed minimal environment, read-only sandbox inputs and ONE writable output directory, text through files with expansion off, every number validated and re-formatted
// before it reaches a filter, the output read through the regular-file reader and verified by a SEPARATE hardened probe of an immutable private copy. Production isolation is bubblewrap only;
// 'local' exists solely for disposable tests and additionally needs allowUnsandboxedForTests: true. It composes a background with the customer's REAL product PNG (alpha required, never
// regenerated), an optional logo PNG (alpha required) and text, at one of four platform presets. No network, no model call, no provider.
const { mkdtemp, writeFile, mkdir, realpath, rm, chmod } = require('node:fs/promises');
const { mkdirExact, mkdtempExact, writeFileExact } = require('./exactFs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const port = require('./stillSandboxPort');
const { snapshotInput } = require('./inputSnapshot');
const { fail, MiB } = port;

const LIMITS = Object.freeze({ backgroundBytes: 8 * MiB, overlayBytes: 5 * MiB, outputBytes: 16 * MiB, maxEdge: 4096, minEdge: 16, maxPixels: 12 * 1000 * 1000, texts: 4, lines: 3, line: 40, timeoutMs: 60000, cpuSeconds: 60, addressSpace: 3072 * MiB });
const PRESETS = Object.freeze({ '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '16:9': [1920, 1080] });
const CORNERS = Object.freeze({ bottom_right: 'x=W-w-W*0.04:y=H-h-H*0.12', bottom_left: 'x=W*0.04:y=H-h-H*0.12', top_right: 'x=W-w-W*0.04:y=H*0.08', top_left: 'x=W*0.04:y=H*0.08' });
const TEXT_POSITIONS = Object.freeze({ top: 'y=h*0.06', middle: 'y=(h-text_h)/2', bottom: 'y=h-text_h-h*0.06' });
const TEXT_SIZES = Object.freeze({ small: 24, medium: 17, large: 12 }); // divisor of min(W,H)
const TEXT_LINE = /^[\p{L}\p{N} .,!?:;'’£%&()\-–]+$/u;
const KEYS = ['product_image', 'product', 'logo_image', 'logo', 'texts', 'accent_color', 'text_color'];
const PRODUCT_KEYS = ['width_fraction', 'center_x', 'center_y']; const LOGO_KEYS = ['position', 'width_fraction']; const TEXT_KEYS = ['text', 'position', 'size'];
const FORMATS = Object.freeze({ png: { codec: 'png', demux: 'png_pipe' }, jpeg: { codec: 'mjpeg', demux: 'jpeg_pipe' } });
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const t3 = (v) => v.toFixed(3);

// Header-level image facts only (no decode): kind and dimensions, so oversize images are refused BEFORE any decoder sees them.
function imageFacts(b) {
  if (!Buffer.isBuffer(b) || b.length < 33) return null;
  if (b.subarray(0, 8).equals(PNG_SIG)) { if (b.toString('ascii', 12, 16) !== 'IHDR' || b.readUInt32BE(8) !== 13) return null; return { kind: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20), alpha: b[24] === 8 && [4, 6].includes(b[25]) }; }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) { // JPEG: walk segments to the first SOF
    let i = 2; while (i + 9 < b.length) { if (b[i] !== 0xff) return null; const m = b[i + 1]; if (m === 0xff) { i += 1; continue; } if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { kind: 'jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7), alpha: false }; if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; } i += 2 + b.readUInt16BE(i + 2); }
  }
  return null;
}
const sane = (f) => f && Number.isInteger(f.width) && Number.isInteger(f.height) && f.width >= LIMITS.minEdge && f.height >= LIMITS.minEdge && f.width <= LIMITS.maxEdge && f.height <= LIMITS.maxEdge && f.width * f.height <= LIMITS.maxPixels;
const within = (v, d, lo, hi, code) => { const x = v === undefined ? d : v; if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) fail(code); return x; };
const hex = (v, code) => { if (!/^#[0-9a-fA-F]{6}$/.test(v)) fail(code); return v.slice(1); };
const onlyKeys = (o, keys, code) => { if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).some((k) => !keys.includes(k))) fail(code); };

function validateStillStoryboard(rawStoryboard, rawProfile, rawBackground) {
  // CD-3 (review MINOR-1): all three inputs are read ONCE here (own data properties only, Buffers copied); every check and the plan use only the snapshot, so a getter cannot pass a limit and then deliver other bytes.
  const profile = snapshotInput(rawProfile, () => fail('STILL_PROFILE_UNSUPPORTED')), storyboard = snapshotInput(rawStoryboard, () => fail('STILL_STORYBOARD_INVALID')), background = snapshotInput(rawBackground, () => fail('STILL_BACKGROUND_INVALID'));
  const ratio = profile && profile.aspect_ratio; const format = profile && profile.format !== undefined ? profile.format : 'png';
  if (!profile || typeof profile !== 'object' || typeof ratio !== 'string' || typeof format !== 'string' || !Object.hasOwn(PRESETS, ratio) || !Object.hasOwn(FORMATS, format) || Object.keys(profile).some((k) => !['aspect_ratio', 'format'].includes(k))) fail('STILL_PROFILE_UNSUPPORTED');
  onlyKeys(storyboard, KEYS, 'STILL_STORYBOARD_INVALID');
  const bg = imageFacts(background); if (!bg || !sane(bg) || background.length > LIMITS.backgroundBytes) fail('STILL_BACKGROUND_INVALID');
  const [W, H] = PRESETS[ratio];
  let product = null, logo = null;
  if (storyboard.product_image !== undefined) {
    const f = imageFacts(storyboard.product_image); if (!f || f.kind !== 'png' || !f.alpha || !sane(f) || storyboard.product_image.length > LIMITS.overlayBytes) fail('STILL_PRODUCT_IMAGE_INVALID');
    if (storyboard.product !== undefined) onlyKeys(storyboard.product, PRODUCT_KEYS, 'STILL_STORYBOARD_INVALID');
    const p = storyboard.product || {}; const width = within(p.width_fraction, 0.6, 0.2, 0.9, 'STILL_STORYBOARD_INVALID'); const cx = within(p.center_x, 0.5, 0.1, 0.9, 'STILL_STORYBOARD_INVALID'); const cy = within(p.center_y, 0.5, 0.15, 0.85, 'STILL_STORYBOARD_INVALID');
    if (W * width * f.height / f.width > H * 0.9) fail('STILL_PRODUCT_TOO_TALL');
    product = { image: Buffer.from(storyboard.product_image), width, cx, cy };
  } else if (storyboard.product !== undefined) fail('STILL_STORYBOARD_INVALID');
  if (storyboard.logo_image !== undefined) {
    const f = imageFacts(storyboard.logo_image); if (!f || f.kind !== 'png' || !f.alpha || !sane(f) || storyboard.logo_image.length > LIMITS.overlayBytes) fail('STILL_LOGO_IMAGE_INVALID');
    if (storyboard.logo !== undefined) onlyKeys(storyboard.logo, LOGO_KEYS, 'STILL_STORYBOARD_INVALID');
    const l = storyboard.logo || {}; const position = l.position === undefined ? 'top_left' : l.position; if (!Object.hasOwn(CORNERS, position)) fail('STILL_STORYBOARD_INVALID');
    const width = within(l.width_fraction, 0.18, 0.08, 0.3, 'STILL_STORYBOARD_INVALID'); if (W * width * f.height / f.width > H * 0.2) fail('STILL_LOGO_TOO_TALL');
    logo = { image: Buffer.from(storyboard.logo_image), position, width };
  } else if (storyboard.logo !== undefined) fail('STILL_STORYBOARD_INVALID');
  const texts = storyboard.texts === undefined ? [] : storyboard.texts; if (!Array.isArray(texts) || texts.length > LIMITS.texts) fail('STILL_STORYBOARD_INVALID');
  const base = Math.min(W, H);
  const planTexts = texts.map((t) => {
    onlyKeys(t, TEXT_KEYS, 'STILL_STORYBOARD_INVALID'); if (typeof t.text !== 'string') fail('STILL_TEXT_INVALID');
    const position = t.position === undefined ? 'bottom' : t.position; const size = t.size === undefined ? 'medium' : t.size; if (!Object.hasOwn(TEXT_POSITIONS, position) || !Object.hasOwn(TEXT_SIZES, size)) fail('STILL_STORYBOARD_INVALID');
    const lines = t.text.split('\n'); if (lines.length > LIMITS.lines || lines.some((l) => !l.trim() || l.length > LIMITS.line || !TEXT_LINE.test(l))) fail('STILL_TEXT_INVALID');
    const fontSize = Math.round(base / TEXT_SIZES[size]); if (Math.max(...lines.map((l) => l.length)) * fontSize * 0.68 > W * 0.9) fail('STILL_TEXT_TOO_WIDE');
    return { text: t.text, position, size, fontSize };
  });
  const accent = storyboard.accent_color === undefined ? null : hex(storyboard.accent_color, 'STILL_STORYBOARD_INVALID');
  const textColor = storyboard.text_color === undefined ? 'FFFFFF' : hex(storyboard.text_color, 'STILL_STORYBOARD_INVALID');
  return { ratio, format, W, H, bgKind: bg.kind, background: Buffer.from(background), product, logo, texts: planTexts, accent, textColor };
}

// Pure and exported for tests: the exact ffmpeg argv (paths are in-sandbox paths).
function buildStillArgs(plan, files, { fontFile }) {
  const { W, H } = plan; const demux = (k) => (k === 'png' ? 'png_pipe' : 'jpeg_pipe'); const fm = FORMATS[plan.format];
  const args = ['-nostdin', '-v', 'error', '-xerror', '-threads', '1', '-filter_threads', '1', '-protocol_whitelist', 'file', '-format_whitelist', 'png_pipe,jpeg_pipe', '-f', demux(plan.bgKind), '-i', files.background];
  let next = 1, productIndex = -1, logoIndex = -1;
  if (plan.product) { args.push('-protocol_whitelist', 'file', '-f', 'png_pipe', '-i', files.product); productIndex = next++; }
  if (plan.logo) { args.push('-protocol_whitelist', 'file', '-f', 'png_pipe', '-i', files.logo); logoIndex = next++; }
  const parts = [`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=rgba[c0]`]; let cur = 'c0';
  const step = (filter) => { const out = `c${parts.length}`; parts.push(`[${cur}]${filter}[${out}]`); cur = out; };
  if (plan.accent) step(`drawbox=x=0:y=0:w=iw:h=ih*0.03:color=0x${plan.accent}@1:t=fill`);
  const overlay = (idx, label, width, position) => { parts.push(`[${idx}:v]format=rgba,scale=w=${Math.max(2, 2 * Math.floor(W * width / 2))}:h=-2[${label}]`); const out = `c${parts.length}`; parts.push(`[${cur}][${label}]overlay=${position}:format=auto[${out}]`); cur = out; };
  if (productIndex >= 0) overlay(productIndex, 'prod', plan.product.width, `x=W*${t3(plan.product.cx)}-w/2:y=H*${t3(plan.product.cy)}-h/2`);
  if (logoIndex >= 0) overlay(logoIndex, 'logo', plan.logo.width, CORNERS[plan.logo.position]);
  plan.texts.forEach((t, i) => step(`drawtext=expansion=none:fontfile=${fontFile}:textfile=${files.texts[i]}:fontsize=${t.fontSize}:fontcolor=0x${plan.textColor}:borderw=${Math.max(2, Math.round(t.fontSize / 14))}:bordercolor=black:line_spacing=${Math.round(t.fontSize / 6)}:x=(w-text_w)/2:${TEXT_POSITIONS[t.position]}`));
  parts.push(`[${cur}]format=${plan.format === 'png' ? 'rgb24' : 'yuvj420p'}[out]`);
  args.push('-filter_complex', parts.join(';'), '-map', '[out]', '-an', '-frames:v', '1', '-map_metadata', '-1', '-c:v', fm.codec);
  if (plan.format === 'jpeg') args.push('-q:v', '2');
  args.push('-f', 'image2', '-update', '1', files.output);
  return args;
}

// Output must be exactly one still of the requested codec and size: no audio, no extra streams.
function verifyStillProbe(info, plan) {
  const streams = info && Array.isArray(info.streams) ? info.streams : []; const v = streams[0];
  return streams.length === 1 && v.codec_type === 'video' && v.codec_name === FORMATS[plan.format].codec && v.width === plan.W && v.height === plan.H && (plan.format !== 'png' || v.pix_fmt === 'rgb24');
}
const looksLike = (b, format) => (format === 'png' ? b.length > 33 && b.subarray(0, 8).equals(PNG_SIG) : b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff);

class StillCompositor {
  constructor({ fontFile, fontRoots = port.FONT_ROOTS, bwrap = '/usr/bin/bwrap', prlimit = '/usr/bin/prlimit', isolation = 'bubblewrap', allowUnsandboxedForTests = false, textPolicy = null, ffmpeg = '/usr/bin/ffmpeg', ffprobe = '/usr/bin/ffprobe', timeoutMs = LIMITS.timeoutMs, maxConcurrent = 2, spawn } = {}) {
    if (typeof fontFile !== 'string' || !/^\/[A-Za-z0-9/_.-]+\.(?:ttf|otf)$/.test(fontFile)) throw new TypeError('STILL_FONT_REQUIRED');
    if (!['bubblewrap', 'local'].includes(isolation) || (isolation === 'local' && allowUnsandboxedForTests !== true)) throw new TypeError('STILL_SANDBOX_REQUIRED');
    if (textPolicy !== null && typeof textPolicy !== 'function') throw new TypeError('STILL_TEXT_POLICY_INVALID');
    if (!Array.isArray(fontRoots) || fontRoots.some((r) => typeof r !== 'string' || !/^\/[A-Za-z0-9/_.-]+\/$/.test(r))) throw new TypeError('STILL_FONT_ROOTS_INVALID');
    if (![bwrap, prlimit, ffmpeg, ffprobe].every((x) => typeof x === 'string' && /^\/[A-Za-z0-9/_.-]+$/.test(x))) throw new TypeError('STILL_TOOL_PATH_INVALID');
    if (spawn !== undefined && typeof spawn !== 'function') throw new TypeError('STILL_SPAWN_INVALID');
    Object.assign(this, { id: 'ffmpeg.still.v1', fontFile, fontRoots, bwrap, prlimit, isolation, textPolicy, ffmpeg, ffprobe, timeoutMs, maxConcurrent, spawn, active: 0 });
  }
  validate({ background, storyboard, profile }) { return validateStillStoryboard(storyboard, profile, background); }
  async compose({ background, storyboard, profile }) {
    const plan = validateStillStoryboard(storyboard, profile, background);
    if (this.textPolicy) { const issues = await this.textPolicy(plan.texts.map((t) => t.text)); if (Array.isArray(issues) && issues.length) fail('STILL_TEXT_POLICY_REFUSED'); }
    if (this.active >= this.maxConcurrent) fail('STILL_COMPOSITOR_BUSY', 503);
    this.active += 1; let dir;
    try {
      dir = await mkdtempExact(path.join(tmpdir(), 'bg-still-'), 0o700); const outDir = path.join(dir, 'out'); await mkdirExact(outDir, 0o777);
      const fontReal = await realpath(this.fontFile).catch(() => null); if (!fontReal || !this.fontRoots.some((r) => fontReal.startsWith(r)) || !/\.(?:ttf|otf)$/.test(fontReal)) fail('STILL_FONT_INVALID', 503);
      const host = { background: path.join(dir, 'background.bin'), product: path.join(dir, 'product.png'), logo: path.join(dir, 'logo.png'), font: fontReal, texts: plan.texts.map((_, i) => path.join(dir, `text-${i}.txt`)) };
      const W = (f, d, enc) => writeFileExact(f, d, 0o444, enc); await W(host.background, plan.background); if (plan.product) await W(host.product, plan.product.image); if (plan.logo) await W(host.logo, plan.logo.image);
      for (let i = 0; i < plan.texts.length; i++) await W(host.texts[i], plan.texts[i].text, 'utf8');
      const sandboxed = this.isolation === 'bubblewrap'; const ext = plan.format === 'png' ? 'png' : 'jpg';
      const inner = sandboxed ? { background: '/in/background.bin', product: '/in/product.png', logo: '/in/logo.png', texts: plan.texts.map((_, i) => `/in/text-${i}.txt`), output: `/out/output.${ext}` } : { ...host, output: path.join(outDir, `output.${ext}`) };
      const fontArg = sandboxed ? '/in/font.ttf' : fontReal; const cmd = [this.ffmpeg, ...buildStillArgs(plan, inner, { fontFile: fontArg })]; let argv = cmd;
      if (sandboxed) { const inputs = [[host.background, inner.background], [host.font, '/in/font.ttf']]; if (plan.product) inputs.push([host.product, inner.product]); if (plan.logo) inputs.push([host.logo, inner.logo]); plan.texts.forEach((_, i) => inputs.push([host.texts[i], inner.texts[i]])); argv = port.buildSandboxArgs({ inputs, outputDir: outDir, command: cmd, bwrap: this.bwrap }); }
      const res = await port.runHardened(argv, { isolation: this.isolation, bwrap: this.bwrap, timeoutMs: this.timeoutMs, prlimit: this.prlimit, spawn: this.spawn, limits: { cpuSeconds: LIMITS.cpuSeconds, addressSpace: LIMITS.addressSpace, fileSize: LIMITS.outputBytes + MiB }, watch: { dir: outDir, maxBytes: LIMITS.outputBytes + MiB, maxEntries: 8 } });
      if (port.sandboxDenied(res)) fail('STILL_SANDBOX_UNAVAILABLE', 503);
      if (res.status !== 'ok') fail('STILL_COMPOSITION_FAILED');
      const output = await port.readRegularOutput(path.join(outDir, `output.${ext}`), LIMITS.outputBytes).catch(() => fail('STILL_OUTPUT_INVALID'));
      if (!looksLike(output, plan.format)) fail('STILL_OUTPUT_INVALID');
      const copy = await port.writeImmutableCopy(dir, output, LIMITS.outputBytes).catch(() => fail('STILL_OUTPUT_INVALID'));
      const pr = await port.probeFileHardened({ file: copy, innerName: 'verify.img', formats: 'png_pipe,jpeg_pipe,image2', ffprobe: this.ffprobe, bwrap: this.bwrap, prlimit: this.prlimit, isolation: this.isolation, spawn: this.spawn });
      if (pr.unavailable) fail('STILL_SANDBOX_UNAVAILABLE', 503); if (!pr.ok || !verifyStillProbe(pr.info, plan)) fail('STILL_OUTPUT_INVALID');
      return output;
    } finally { this.active -= 1; if (dir) await rm(dir, { recursive: true, force: true }); }
  }
}
module.exports = { StillCompositor, validateStillStoryboard, buildStillArgs, verifyStillProbe, imageFacts, PRESETS, LIMITS, CORNERS };
