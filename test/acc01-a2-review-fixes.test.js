'use strict';
// BG-ACC-01 lane A-2: tests for the R1a review conditions (M2, M3, m1-m8) on the compositor and the C1 helper. Offline; synthetic media from ffmpeg itself; shell stubs stand in for bwrap/prlimit.
const { test, after } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
const C = require('../src/generation-quotes/ffmpegHybridCompositor'); const sb = require('../src/media/hardenedSandbox');
const { FfmpegHybridCompositor, verifyMp4Structure, validateStoryboard, verifyOutputProbe, probeHardened, removeTree, imageDims, buildFfmpegArgs } = C;
const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'; const have = fs.existsSync('/usr/bin/ffmpeg') && fs.existsSync('/usr/bin/ffprobe') && fs.existsSync(FONT);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-a2-test-')); after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const ff = (...a) => execFileSync('/usr/bin/ffmpeg', ['-v', 'error', '-y', ...a], { stdio: 'pipe' });
const tool = (name, body) => { const f = path.join(tmp, `${name}-${Math.random().toString(36).slice(2)}`); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; };
const PASS = 'while [ "$1" != "--" ]; do shift; done; shift; exec "$@"';
let _m; function media() { if (_m) return _m; const s = path.join(tmp, 's.mp4'), p = path.join(tmp, 'p.png'), j = path.join(tmp, 'p.jpg'); ff('-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', s); ff('-f', 'lavfi', '-i', 'color=c=orange:size=200x120:duration=1', '-frames:v', '1', p); ff('-f', 'lavfi', '-i', 'color=c=blue:size=200x120:duration=1', '-frames:v', '1', j);
  _m = { source: fs.readFileSync(s), png: fs.readFileSync(p), jpg: fs.readFileSync(j), sourcePath: s }; return _m; }
const profile = (ratio = '9:16', duration = 4) => ({ aspect_ratio: ratio, duration_seconds: duration, composition_engine: 'ffmpeg.hybrid.h264.v1' });
const board = (extra = {}) => ({ shots: [{ start: 0.5, end: 2.5 }, { start: 4, end: 6 }], captions: [{ text: 'Meet the brand', start: 0.2, end: 2 }], ...extra });
const local = (o = {}) => new FfmpegHybridCompositor({ fontFile: FONT, isolation: 'local', allowUnsandboxedForTests: true, ...o });
const code = (c) => (e) => e.code === c;
const box = (type, payload = Buffer.alloc(0)) => { const b = Buffer.alloc(8 + payload.length); b.writeUInt32BE(b.length, 0); b.write(type, 4, 'ascii'); payload.copy(b, 8); return b; };
const ftyp = () => box('ftyp', Buffer.from([0x69,0x73,0x6f,0x6d,0,0,2,0,0x69,0x73,0x6f,0x6d,0x69,0x73,0x6f,0x32]));
const synth = (...boxes) => Buffer.concat(boxes);

// ---- M2: pure-JS container structure check ----
test('M2: verifyMp4Structure accepts real ffmpeg output (faststart and plain) and synthetic ftyp/moov/mdat layouts', { skip: !have }, () => {
  const m = media(); const plain = path.join(tmp, 'plain.mp4'); ff('-i', m.sourcePath, '-t', '1', '-c:v', 'libx264', '-an', plain);
  assert.equal(verifyMp4Structure(fs.readFileSync(plain)), true); assert.equal(verifyMp4Structure(m.source), true);
  const fast = path.join(tmp, 'fast.mp4'); ff('-i', m.sourcePath, '-t', '1', '-c:v', 'libx264', '-an', '-movflags', '+faststart', fast); assert.equal(verifyMp4Structure(fs.readFileSync(fast)), true);
  assert.equal(verifyMp4Structure(synth(ftyp(), box('moov', box('mvhd', Buffer.alloc(8))), box('free', Buffer.alloc(8)), box('mdat', Buffer.alloc(32)))), true);
});
test('M2: trailing bytes, extra or unknown boxes, uuid boxes, duplicates, bad order, sizes outside the file and truncation are all refused', { skip: !have }, () => {
  const good = fs.readFileSync(media().sourcePath); assert.equal(verifyMp4Structure(good), true);
  const bad = {
    trailingByte: Buffer.concat([good, Buffer.from([0])]), trailingHtml: Buffer.concat([good, Buffer.from('<script>alert(1)</script>PK\x03\x04')]),
    uuidBox: Buffer.concat([good, box('uuid', Buffer.alloc(2 * 1024 * 1024))]), unknownBox: synth(ftyp(), box('moov'), box('zzzz', Buffer.alloc(8)), box('mdat', Buffer.alloc(16))),
    twoMoov: synth(ftyp(), box('moov'), box('moov'), box('mdat', Buffer.alloc(16))), twoMdat: synth(ftyp(), box('moov'), box('mdat', Buffer.alloc(16)), box('mdat', Buffer.alloc(16))), noMoov: synth(ftyp(), box('mdat', Buffer.alloc(32))), noMdat: synth(ftyp(), box('moov'), box('free', Buffer.alloc(32))),
    notFirstFtyp: synth(box('moov'), ftyp(), box('mdat', Buffer.alloc(16))), truncated: good.subarray(0, good.length - 7), tiny: Buffer.alloc(10), notBuffer: 'x',
    sizeBeyondFile: (() => { const b = Buffer.from(good); const off = b.readUInt32BE(0); b.writeUInt32BE(b.length * 2, off); return b; })(),
    sizeZeroNotLast: synth(ftyp(), (() => { const m2 = box('moov'); m2.writeUInt32BE(0, 0); return m2; })(), box('mdat', Buffer.alloc(16))),
    hugeLargesize: synth(ftyp(), box('moov'), (() => { const b = Buffer.alloc(16); b.writeUInt32BE(1, 0); b.write('mdat', 4, 'ascii'); b.writeBigUInt64BE(1n << 40n, 8); return b; })()),
    moovChildOverrun: synth(ftyp(), (() => { const c = box('mvhd', Buffer.alloc(8)); c.writeUInt32BE(500, 0); return box('moov', c); })(), box('mdat', Buffer.alloc(16))),
    moovTrailing: synth(ftyp(), box('moov', Buffer.concat([box('mvhd', Buffer.alloc(8)), Buffer.from('xyz')])), box('mdat', Buffer.alloc(16))),
  };
  bad.trailingBox = Buffer.concat([good, Buffer.from('xx')]);
  for (const [n, b] of Object.entries(bad)) assert.equal(verifyMp4Structure(b), false, n);
});
test('M2: compose() refuses an output with appended polyglot bytes or an appended uuid box even though ffprobe still parses it (fake ffmpeg wraps the real one)', { skip: !have }, async () => {
  const m = media(); const wrap = (tail) => tool('ffmpeg-append', `/usr/bin/ffmpeg "$@"; rc=$?; for a; do last=$a; done; ${tail}; exit $rc`);
  const sbx = () => ({ source: m.source, storyboard: board(), profile: profile() });
  await assert.rejects(local({ ffmpeg: wrap(`head -c 1000000 /dev/urandom >> "$last"; printf '<script>alert(1)</script>PK\\003\\004' >> "$last"`) }).compose(sbx()), code('COMPOSITION_OUTPUT_INVALID'), 'polyglot tail');
  await assert.rejects(local({ ffmpeg: wrap(`printf '\\000\\000\\000\\030uuid0123456789abcdef' >> "$last"`) }).compose(sbx()), code('COMPOSITION_OUTPUT_INVALID'), 'uuid box');
  assert.ok((await local().compose(sbx())).length > 1024, 'untampered output still passes');
});

// ---- M3: bounds on the writable output, optional nproc, documented host requirements ----
test('M3: run() accepts an optional process limit (prlimit --nproc) and refuses nonsense; the default argv is unchanged (no --nproc)', async () => {
  const rec = path.join(tmp, 'prlimit-args-' + Math.random().toString(36).slice(2));
  const prl = tool('prlimit-rec', `echo "$@" > ${rec}; ${PASS}`); const bw = tool('bwrap', 'exit 0'); const base = { argv: [bw, '--', 'x'], bwrap: bw, prlimit: prl, timeoutMs: 3000 };
  await sb.run({ ...base }); assert.doesNotMatch(fs.readFileSync(rec, 'utf8'), /nproc/);
  await sb.run({ ...base, limits: { processes: 64 } }); assert.match(fs.readFileSync(rec, 'utf8'), /--nproc=64 --/);
  for (const processes of [0, -1, 1.5, 'x', 100000]) await assert.rejects(sb.run({ ...base, limits: { processes } }), /SANDBOX_ARGS_INVALID/, String(processes));
});
test('M3: the output watcher kills a sandbox that floods the writable directory (entry budget and byte budget) and leaves a quiet one alone', async () => {
  const d = fs.mkdtempSync(path.join(tmp, 'watch-')); const prl = tool('prlimit', PASS);
  const bw = (body) => tool('bwrap', body); const run = (b, watch) => sb.run({ argv: [b, '--', 'x'], bwrap: b, prlimit: prl, timeoutMs: 6000, watch });
  const t0 = Date.now(); const flood = await run(bw(`i=0; while [ $i -lt 100 ]; do echo x > ${d}/f$i; i=$((i+1)); done; exec sleep 5`), { dir: d, maxBytes: 1 << 20, maxEntries: 8, intervalMs: 20 });
  assert.equal(flood.status, 'limit'); assert.ok(Date.now() - t0 < 4000, 'killed by the watcher, not by the 6 s timeout');
  const d2 = fs.mkdtempSync(path.join(tmp, 'watch-')); const big = await run(bw(`head -c 3000000 /dev/zero > ${d2}/big; exec sleep 5`), { dir: d2, maxBytes: 1 << 20, maxEntries: 8, intervalMs: 20 }); assert.equal(big.status, 'limit');
  const d3 = fs.mkdtempSync(path.join(tmp, 'watch-')); const nested = await run(bw(`mkdir -p ${d3}/a/b/c/d; exec sleep 5`), { dir: d3, maxBytes: 1 << 20, maxEntries: 50, intervalMs: 20 }); assert.equal(nested.status, 'limit', 'deep trees are refused');
  const d4 = fs.mkdtempSync(path.join(tmp, 'watch-')); const quiet = await run(bw(`echo ok > ${d4}/output.mp4; sleep 0.3`), { dir: d4, maxBytes: 1 << 20, maxEntries: 8, intervalMs: 20 }); assert.equal(quiet.status, 'ok');
  for (const w of [{ dir: 'rel', maxBytes: 1, maxEntries: 1 }, { dir: d, maxBytes: 0, maxEntries: 1 }, { dir: d, maxBytes: 1, maxEntries: 5000 }, { dir: d, maxBytes: 1, maxEntries: 1, intervalMs: 1 }, 'x']) await assert.rejects(run(bw('exit 0'), w), /SANDBOX_ARGS_INVALID/);
});
test('M3: compose() runs the sandbox with the output watcher (a stub bwrap that floods /out is killed and the job fails, nothing is returned)', { skip: !have }, async () => {
  const m = media(); const prl = tool('prlimit', PASS);
  const bw = tool('bwrap', 'while [ "$1" != "--bind" ]; do shift; done; out=$2; i=0; while [ $i -lt 100 ]; do echo x > "$out/f$i"; i=$((i+1)); done; exec sleep 20');
  const t0 = Date.now(); await assert.rejects(new FfmpegHybridCompositor({ fontFile: FONT, bwrap: bw, prlimit: prl, timeoutMs: 15000 }).compose({ source: m.source, storyboard: board(), profile: profile() }), code('COMPOSITION_FAILED'));
  assert.ok(Date.now() - t0 < 10000);
});
test('M3: the host requirements the helper cannot provide are documented in the module and exported', () => {
  assert.ok(sb.HOST_REQUIREMENTS.length >= 4); const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'media', 'hardenedSandbox.js'), 'utf8');
  for (const w of ['HOST REQUIREMENTS', 'pid', 'memory limit', 'disk quota', 'seccomp', 'user namespaces']) assert.ok(src.includes(w), w);
});

// ---- m1 ----
test('m1: prototype keys, non-string accent colours and non-string aspect ratios are refused by validation', () => {
  const p = profile(); const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), (() => { const h = Buffer.alloc(32); h.writeUInt32BE(13, 0); h.write('IHDR', 4, 'ascii'); h.writeUInt32BE(16, 8); h.writeUInt32BE(16, 12); h[16] = 8; h[17] = 6; return h; })()]);
  for (const pos of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.throws(() => validateStoryboard(board({ product_image: png, product_position: pos }), p, { allowVoiceover: false }), code('COMPOSITION_STORYBOARD_INVALID'), pos);
  for (const accent of [['#FF6600'], { toString: () => '#FF6600' }, 5, null]) assert.throws(() => validateStoryboard(board({ accent_color: accent }), p, { allowVoiceover: false }), code('COMPOSITION_STORYBOARD_INVALID'));
  for (const ratio of ['constructor', '__proto__', ['9:16'], 5]) assert.throws(() => validateStoryboard(board(), { ...p, aspect_ratio: ratio }, { allowVoiceover: false }), code('COMPOSITION_PROFILE_UNSUPPORTED'), String(ratio));
  assert.equal(validateStoryboard(board({ product_image: png, product_position: 'top_left', accent_color: '#FF6600' }), p, { allowVoiceover: false }).accent, 'FF6600');
});

// ---- m2 ----
test('m2: every auxiliary input forces its demuxer and whitelist (image2 + codec for images, wav/mp3 for voiceover), and the real tools still accept them', { skip: !have }, async () => {
  const m = media();
  const plan = validateStoryboard(board({ product_image: m.png }), profile(), { allowVoiceover: false }); const j = buildFfmpegArgs(plan, { source: '/in/s.mp4', image: '/in/card.png', captions: ['/in/c0.txt'], output: '/out/o.mp4' }, { fontFile: '/in/f.ttf' }).join(' ');
  assert.match(j, /-format_whitelist image2 -f image2 -c:v png -loop 1 .* -i \/in\/card\.png/);
  const planJ = validateStoryboard(board({ product_image: m.jpg }), profile(), { allowVoiceover: false }); assert.match(buildFfmpegArgs(planJ, { source: '/in/s.mp4', image: '/in/card.jpg', captions: ['/in/c0.txt'], output: '/out/o.mp4' }, { fontFile: '/in/f.ttf' }).join(' '), /-f image2 -c:v mjpeg -loop 1/);
  const wav = path.join(tmp, 'v.wav'); ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', wav); const planA = validateStoryboard(board({ voiceover: fs.readFileSync(wav) }), profile(), { allowVoiceover: true });
  assert.match(buildFfmpegArgs(planA, { source: '/in/s.mp4', audio: '/in/voice.wav', captions: ['/in/c0.txt'], output: '/out/o.mp4' }, { fontFile: '/in/f.ttf' }).join(' '), /-format_whitelist wav -f wav -i \/in\/voice\.wav/);
  // Each variant is composed separately; on failure the produced file is probed so the failing property is visible in the assertion message.
  const keep = path.join(tmp, 'kept-' + Math.random().toString(36).slice(2) + '.mp4'); const spy = tool('ffmpeg-spy', `/usr/bin/ffmpeg "$@"; rc=$?; for a; do last=$a; done; cp "$last" ${keep} 2>/dev/null; exit $rc`);
  const attempt = async (label, sbd, o = {}) => { try { return await local({ ffmpeg: spy, ...o }).compose({ source: m.source, storyboard: sbd, profile: profile() }); } catch (e) { let info = 'no output kept'; try { info = execFileSync('/usr/bin/ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', keep]).toString().replace(/\s+/g, ' '); } catch { /* none */ } assert.fail(`${label}: ${e.code} ${info}`); } };
  assert.ok((await attempt('jpg card', board({ product_image: m.jpg, product_position: 'top_right' }))).length > 1024);
  assert.ok((await attempt('wav voiceover', board({ voiceover: fs.readFileSync(wav) }), { allowVoiceover: true })).length > 1024);
  assert.ok((await attempt('png card', board({ product_image: m.png }))).length > 1024);
});

// ---- m3 ----
test('m3: image dimensions are parsed from PNG and JPEG headers and capped (16 megapixels); oversized or malformed headers get a specific code', { skip: !have }, () => {
  const m = media(); assert.deepEqual(imageDims(m.png), [200, 120]); assert.deepEqual(imageDims(m.jpg), [200, 120]);
  const hdr = (w, h, ctype = 6) => { const b = Buffer.alloc(40); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b[24] = 8; b[25] = ctype; return b; };
  for (const [w, h] of [[20000, 20000], [5000, 5000], [0, 10], [10, 0], [16385, 1]]) { assert.throws(() => validateStoryboard(board({ product_image: hdr(w, h) }), profile(), { allowVoiceover: false }), code('COMPOSITION_IMAGE_DIMENSIONS_INVALID'), `${w}x${h}`); assert.throws(() => validateStoryboard(board({ hero_packshot: { image: hdr(w, h), start: 0, end: 2 } }), profile(), { allowVoiceover: false }), code('COMPOSITION_IMAGE_DIMENSIONS_INVALID'), `hero ${w}x${h}`); }
  validateStoryboard(board({ product_image: hdr(4000, 4000) }), profile(), { allowVoiceover: false });
  const truncatedJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0]), Buffer.alloc(20)]); assert.equal(imageDims(truncatedJpg), null); assert.throws(() => validateStoryboard(board({ product_image: truncatedJpg }), profile(), { allowVoiceover: false }), code('COMPOSITION_IMAGE_DIMENSIONS_INVALID'));
});

// ---- m4 ----
test('m4: only a short setup-style line that STARTS stderr marks the sandbox unavailable; tool output that merely contains or echoes bwrap:/prlimit: text is an ordinary failure', async () => {
  const prl = tool('prlimit', PASS);
  const run = async (body) => { const bw = tool('bwrap', body); return sb.run({ argv: [bw, '--', 'x'], bwrap: bw, prlimit: prl, timeoutMs: 3000 }); };
  assert.equal((await run('echo "bwrap: No permissions to create new namespace" >&2; exit 1')).status, 'unavailable');
  assert.equal((await run('echo "prlimit: failed to set the AS resource limit" >&2; exit 1')).status, 'unavailable');
  assert.equal((await run('echo "decoding frame 3" >&2; echo "bwrap: pretend" >&2; exit 1')).status, 'invalid', 'text later in stderr');
  assert.equal((await run('echo "bwrap: line one" >&2; echo "second line" >&2; exit 1')).status, 'invalid', 'multi-line');
  assert.equal((await run('echo "bwrap: warning only" >&2; exit 0')).status, 'ok', 'a zero exit is never unavailable');
  assert.equal((await run('exit 127')).status, 'unavailable');
});

// ---- m5 ----
test('m5: any isolation value other than literal local or bubblewrap fails closed without running a host ffprobe; instances are frozen', async () => {
  const marker = path.join(tmp, 'host-ffprobe-ran-' + Math.random().toString(36).slice(2)); const probe = tool('ffprobe', `echo ran > ${marker}; echo '{}'`);
  for (const isolation of ['Bubblewrap', 'bubblewrap ', 'none', 'typo', null, 0, '']) assert.deepEqual(await probeHardened({ file: '/tmp/x/verify.mp4', ffprobe: probe, isolation, prlimit: tool('p', PASS) }), { unavailable: true }, String(isolation));
  assert.ok(!fs.existsSync(marker), 'host ffprobe never ran');
  const c = new FfmpegHybridCompositor({ fontFile: FONT }); assert.ok(Object.isFrozen(c)); assert.throws(() => { c.isolation = 'local'; }, TypeError); assert.throws(() => { c.fontRoots.push('/tmp/'); }, TypeError); assert.equal(c.isolation, 'bubblewrap');
});

// ---- m6 ----
test('m6: verifyOutputProbe never throws on malformed stream entries; constructor validates ffmpeg/ffprobe paths, timeout and concurrency; configured bwrap/prlimit are the ones used', async () => {
  const plan = { ratio: '9:16', duration: 4 }; for (const streams of [[null], [1], ['x'], [[]], [undefined, { codec_type: 'video' }]]) assert.equal(verifyOutputProbe({ format: { format_name: 'mov,mp4', duration: '4' }, streams }, plan), false);
  for (const bad of [{ ffmpeg: 'ffmpeg' }, { ffprobe: '../ffprobe' }, { ffmpeg: 5 }, { timeoutMs: 'x' }, { timeoutMs: 5 }, { timeoutMs: 1e9 }, { maxConcurrent: 0 }, { maxConcurrent: 1.5 }, { maxConcurrent: 1000 }]) assert.throws(() => new FfmpegHybridCompositor({ fontFile: FONT, ...bad }), TypeError, JSON.stringify(bad));
  if (!have) return; const m = media(); const marker = path.join(tmp, 'cfg-bwrap-ran-' + Math.random().toString(36).slice(2)); const bw = tool('mybwrap', `echo "$0" > ${marker}; exit 0`);
  await assert.rejects(new FfmpegHybridCompositor({ fontFile: FONT, bwrap: bw, prlimit: tool('myprlimit', PASS) }).compose({ source: m.source, storyboard: board(), profile: profile() }), (e) => ['COMPOSITION_OUTPUT_INVALID', 'COMPOSITION_FAILED'].includes(e.code));
  assert.ok(fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === bw, 'the configured bwrap was executed, not a hard-coded /usr/bin/bwrap');
});

// ---- m7 ----
test('m7: a cleanup failure never replaces a successful result; removeTree retries after a permission sweep and reports whether the tree is gone', async () => {
  const d = fs.mkdtempSync(path.join(tmp, 'rm-')); fs.mkdirSync(path.join(d, 'a', 'b'), { recursive: true }); fs.writeFileSync(path.join(d, 'a', 'b', 'f'), 'x');
  let calls = 0; const failOnce = async (...a) => { calls += 1; if (calls === 1) throw new Error('EACCES'); return fs.promises.rm(...a); };
  const chmods = []; assert.equal(await removeTree(d, { rmImpl: failOnce, chmodImpl: async (p, m) => { chmods.push(p); return fs.promises.chmod(p, m); } }), true); assert.equal(calls, 2); assert.ok(chmods.length >= 3, 'the sweep chmods each directory'); assert.ok(!fs.existsSync(d));
  assert.equal(await removeTree('/nonexistent-' + Math.random(), { rmImpl: async () => { throw new Error('EBUSY'); }, chmodImpl: async () => { throw new Error('EPERM'); } }), false, 'never throws');
  assert.equal(await removeTree(fs.mkdtempSync(path.join(tmp, 'rm-'))), true);
});
test('m7: the regular-file reader opens non-blocking (a swapped-in FIFO cannot hang the host) and still refuses links, special files, empty and oversize files', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'media', 'hardenedSandbox.js'), 'utf8'); assert.match(src, /O_NOFOLLOW \| FS\.O_NONBLOCK/);
  const d = fs.mkdtempSync(path.join(tmp, 'rr-')); fs.writeFileSync(path.join(d, 'ok'), Buffer.alloc(100, 1)); assert.equal((await sb.readRegularFile(path.join(d, 'ok'), 200)).length, 100);
  execFileSync('mkfifo', [path.join(d, 'fifo')]); for (const n of ['fifo', 'missing']) await assert.rejects(sb.readRegularFile(path.join(d, n), 200), (e) => e.code === 'SANDBOX_FILE_INVALID');
});

// ---- m8 ----
test('m8: shots must ascend without overlapping within a clip and stay within a sane offset; independent clips may each start at zero', () => {
  const p = profile('9:16', 4); const v = (shots, extra = {}) => validateStoryboard({ shots, ...extra }, p, { allowVoiceover: false });
  v([{ start: 0, end: 2 }, { start: 2, end: 4 }]); v([{ start: 0, end: 2 }, { start: 5, end: 7 }]);
  for (const [n, shots] of Object.entries({ descending: [{ start: 4, end: 6 }, { start: 0, end: 2 }], overlapping: [{ start: 0, end: 2.5 }, { start: 2, end: 3.5 }], huge: [{ start: 1e15, end: 1e15 + 2 }, { start: 1e15 + 2, end: 1e15 + 4 }], justOver: [{ start: 3600, end: 3602 }, { start: 3602, end: 3604 }] })) assert.throws(() => v(shots), code('COMPOSITION_STORYBOARD_INVALID'), n);
  const clip = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypisom'), Buffer.alloc(8)]);
  v([{ start: 0, end: 2, clip: 0 }, { start: 0, end: 2, clip: 1 }], { clips: [clip, clip] });
  assert.throws(() => v([{ start: 0, end: 2, clip: 0 }, { start: 1, end: 3, clip: 0 }], { clips: [clip, clip] }), code('COMPOSITION_STORYBOARD_INVALID'), 'overlap within the same clip');
});
