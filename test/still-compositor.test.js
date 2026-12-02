'use strict';
// BG-ACC-01 lane D: still compositor. Synthetic images are generated in-process; real-ffmpeg tests run in explicit test-only 'local' isolation; the real-sandbox test skips when bubblewrap is unusable.
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), { spawnSync } = require('node:child_process'), { EventEmitter } = require('node:events');
const { StillCompositor, validateStillStoryboard, buildStillArgs, verifyStillProbe, imageFacts, PRESETS } = require('../src/media/stillCompositor');
const port = require('../src/media/stillSandboxPort');
const hybrid = require('../src/generation-quotes/ffmpegHybridCompositor');
const { encodePng, decodePng } = require('./support/pngPixels');
const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'; const have = fs.existsSync('/usr/bin/ffmpeg') && fs.existsSync('/usr/bin/ffprobe') && fs.existsSync(FONT);
const sandboxUsable = have && fs.existsSync('/usr/bin/bwrap') && spawnSync('/usr/bin/bwrap', ['--unshare-all', '--unshare-net', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--uid', '65534', '--gid', '65534', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--', '/usr/bin/true'], { stdio: 'ignore' }).status === 0;
const BLUE = [0, 0, 255, 255], RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255];
const bg = (w = 320, h = 240) => encodePng(w, h, () => BLUE, { alpha: false });
const product = (w = 100, h = 100) => encodePng(w, h, () => RED); const logo = (w = 60, h = 30) => encodePng(w, h, () => GREEN);
const local = (o = {}) => new StillCompositor({ fontFile: FONT, isolation: 'local', allowUnsandboxedForTests: true, ...o });
const near = (p, q, tol = 12) => p.slice(0, 3).every((v, i) => Math.abs(v - q[i]) <= tol);

test('port re-exports the reviewed primitives unchanged from the hardened compositor', () => {
  for (const k of ['buildSandboxArgs', 'probeHardened', 'writeImmutableCopy', 'readRegularOutput', 'PROBE_LIMITS', 'FONT_ROOTS']) assert.equal(port[k], hybrid[k], k);
  const a = port.buildReadOnlySandboxArgs({ files: [['/tmp/x/f.png', '/in/f.png']], command: ['/usr/bin/ffprobe', '-version'] }), j = a.join(' ');
  for (const f of ['--unshare-all', '--unshare-net', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--clearenv', '--cap-drop']) assert.ok(a.includes(f), f);
  assert.ok(!a.includes('--bind'), 'no writable bind'); assert.match(j, /--ro-bind \/tmp\/x\/f\.png \/in\/f\.png/);
  assert.throws(() => port.buildReadOnlySandboxArgs({ files: [['/tmp/x y', '/in/f']], command: ['x'] }), /SANDBOX_ARGS_INVALID/); assert.throws(() => port.buildReadOnlySandboxArgs({ files: [['/tmp/x', '/etc/f']], command: ['x'] }), /SANDBOX_ARGS_INVALID/);
});
test('construction fails closed: font required and inside reviewed roots, local isolation only with the test opt-in', () => {
  assert.throws(() => new StillCompositor({}), /STILL_FONT_REQUIRED/); assert.throws(() => new StillCompositor({ fontFile: '../x.ttf' }), /FONT/); assert.throws(() => new StillCompositor({ fontFile: FONT, isolation: 'local' }), /STILL_SANDBOX_REQUIRED/);
  assert.throws(() => new StillCompositor({ fontFile: FONT, isolation: 'none' }), /SANDBOX/); assert.throws(() => local({ textPolicy: 'x' }), /TEXT_POLICY/); assert.throws(() => local({ spawn: 1 }), /SPAWN/); assert.equal(new StillCompositor({ fontFile: FONT }).isolation, 'bubblewrap');
});
test('storyboard allow-list and number validation: unknown keys, bad numbers, hostile text, wrong or oversized images are refused with stable codes', () => {
  const p = { aspect_ratio: '1:1' }; const ok = validateStillStoryboard({ product_image: product(), logo_image: logo(), texts: [{ text: "50% off: it's here" }], accent_color: '#FF6600' }, p, bg()); assert.equal(ok.W, 1080); assert.equal(ok.texts[0].position, 'bottom');
  const code = (sb, prof = p, b = bg()) => { try { validateStillStoryboard(sb, prof, b); return 'OK'; } catch (e) { return e.code; } };
  const hugePng = (() => { const b = Buffer.from(bg()); b.writeUInt32BE(9000, 16); return b; })();
  const jpegAsProduct = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.alloc(40)]);
  const cases = [
    [{ extra: 1 }, 'STILL_STORYBOARD_INVALID'], [{ product: {} }, 'STILL_STORYBOARD_INVALID'], [{ logo: {} }, 'STILL_STORYBOARD_INVALID'], [{ product_image: product(), product: { width_fraction: 'x' } }, 'STILL_STORYBOARD_INVALID'],
    [{ product_image: product(), product: { width_fraction: NaN } }, 'STILL_STORYBOARD_INVALID'], [{ product_image: product(), product: { center_x: 2 } }, 'STILL_STORYBOARD_INVALID'], [{ product_image: product(), product: { path: '/etc/passwd' } }, 'STILL_STORYBOARD_INVALID'],
    [{ product_image: product(100, 100).subarray(0, 20) }, 'STILL_PRODUCT_IMAGE_INVALID'], [{ product_image: encodePng(10, 10, () => RED, { alpha: false }) }, 'STILL_PRODUCT_IMAGE_INVALID'], [{ product_image: jpegAsProduct }, 'STILL_PRODUCT_IMAGE_INVALID'],
    [{ product_image: 'x' }, 'STILL_PRODUCT_IMAGE_INVALID'], [{ product_image: hugePng }, 'STILL_PRODUCT_IMAGE_INVALID'], [{ product_image: product(20, 1000), product: { width_fraction: 0.9 } }, 'STILL_PRODUCT_TOO_TALL'],
    [{ logo_image: encodePng(10, 10, () => RED, { alpha: false }) }, 'STILL_LOGO_IMAGE_INVALID'], [{ logo_image: logo(), logo: { position: 'middle' } }, 'STILL_STORYBOARD_INVALID'], [{ logo_image: logo(30, 300), logo: { width_fraction: 0.3 } }, 'STILL_LOGO_TOO_TALL'],
    [{ texts: [{ text: '${x}' }] }, 'STILL_TEXT_INVALID'], [{ texts: [{ text: 'a\\b' }] }, 'STILL_TEXT_INVALID'], [{ texts: [{ text: "a'b:x=1,drawtext=textfile=/etc/passwd" }] }, 'STILL_TEXT_INVALID'], [{ texts: [{ text: '%{pts}' }] }, 'STILL_TEXT_INVALID'], [{ texts: [{ text: '' }] }, 'STILL_TEXT_INVALID'],
    [{ texts: [{ text: 'a\nb\nc\nd' }] }, 'STILL_TEXT_INVALID'], [{ texts: [{ text: 'x'.repeat(41) }] }, 'STILL_TEXT_INVALID'], [{ texts: [{ text: 'x'.repeat(40), size: 'large' }] }, 'STILL_TEXT_TOO_WIDE'], [{ texts: [{ text: 'hi', position: 'left' }] }, 'STILL_STORYBOARD_INVALID'],
    [{ texts: [{ text: 'hi', colour: 'red' }] }, 'STILL_STORYBOARD_INVALID'], [{ texts: Array.from({ length: 5 }, () => ({ text: 'hi' })) }, 'STILL_STORYBOARD_INVALID'], [{ texts: 'hi' }, 'STILL_STORYBOARD_INVALID'], [{ accent_color: 'red' }, 'STILL_STORYBOARD_INVALID'], [{ accent_color: '#FF6600:x=1' }, 'STILL_STORYBOARD_INVALID'], [{ text_color: 'white' }, 'STILL_STORYBOARD_INVALID'],
  ];
  for (const [sb, want] of cases) assert.equal(code(sb), want, JSON.stringify(sb).slice(0, 80));
  assert.equal(code(null), 'STILL_STORYBOARD_INVALID'); assert.equal(code([]), 'STILL_STORYBOARD_INVALID');
  for (const prof of [{ aspect_ratio: '3:2' }, { aspect_ratio: '1:1', format: 'gif' }, { aspect_ratio: '1:1', extra: 1 }, null, { aspect_ratio: '__proto__' }]) assert.equal(code({}, prof), 'STILL_PROFILE_UNSUPPORTED');
  for (const b of [null, Buffer.from('not an image at all, padding padding padding'), hugePng, bg(8, 8)]) assert.equal(code({}, p, b), 'STILL_BACKGROUND_INVALID');
  assert.deepEqual(Object.keys(PRESETS), ['9:16', '1:1', '4:5', '16:9']); assert.equal(imageFacts(bg(33, 21)).width, 33);
});
test('filter graph: text through files with expansion off, fixed font path, no shell metacharacters, fixed input demuxers', () => {
  const plan = validateStillStoryboard({ product_image: product(), logo_image: logo(), texts: [{ text: 'Hello', position: 'top', size: 'large' }], accent_color: '#00FF00' }, { aspect_ratio: '9:16' }, bg());
  const args = buildStillArgs(plan, { background: '/in/background.bin', product: '/in/product.png', logo: '/in/logo.png', texts: ['/in/text-0.txt'], output: '/out/output.png' }, { fontFile: '/in/font.ttf' }), j = args.join(' ');
  assert.match(j, /-protocol_whitelist file/); assert.match(j, /-f png_pipe -i \/in\/background\.bin/); assert.match(j, /expansion=none/); assert.match(j, /textfile=\/in\/text-0\.txt/); assert.match(j, /fontfile=\/in\/font\.ttf/); assert.match(j, /-frames:v 1/); assert.ok(args.includes('-an'));
  assert.ok(args.every((a) => typeof a === 'string')); assert.ok(!/Hello/.test(j), 'text never appears in the argv'); assert.equal(args.filter((a) => a === '-i').length, 3);
});
test('probe verification is exact: one still stream of the requested codec and size, nothing extra', () => {
  const plan = { format: 'png', W: 10, H: 20 }; const v = { codec_type: 'video', codec_name: 'png', width: 10, height: 20, pix_fmt: 'rgb24' };
  assert.equal(verifyStillProbe({ streams: [v] }, plan), true); assert.equal(verifyStillProbe({ streams: [v, { codec_type: 'audio' }] }, plan), false); assert.equal(verifyStillProbe({ streams: [{ ...v, width: 11 }] }, plan), false);
  assert.equal(verifyStillProbe({ streams: [{ ...v, codec_name: 'mjpeg' }] }, plan), false); assert.equal(verifyStillProbe(null, plan), false); assert.equal(verifyStillProbe({ streams: [{ ...v, codec_name: 'mjpeg', pix_fmt: 'yuvj420p' }] }, { ...plan, format: 'jpeg' }), true);
});

// ---- spawn fakes: failure behaviour without any real process ----
function fakeSpawn(handler) {
  return (cmd, args) => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => { c.killed = true; setImmediate(() => c.emit('close', null, 'SIGKILL')); }; setImmediate(() => handler({ cmd, args, c })); return c; };
}
const comp = (spawn, o = {}) => local({ spawn, ...o });
const compose = (c, extra = {}) => c.compose({ background: bg(), storyboard: { texts: [{ text: 'Hi' }], ...extra }, profile: { aspect_ratio: '1:1' } });
test('spawn failure, missing tool, sandbox denial, non-zero exit, timeout and missing output all fail closed with stable codes and clean up', async () => {
  const cases = [
    ['spawn throws', () => { throw new Error('x'); }, 'STILL_SANDBOX_UNAVAILABLE'], ['error event', ({ c }) => c.emit('error', new Error('ENOENT')), 'STILL_SANDBOX_UNAVAILABLE'],
    ['exit 127', ({ c }) => c.emit('close', 127), 'STILL_SANDBOX_UNAVAILABLE'], ['exit 1', ({ c }) => { c.stderr.emit('data', 'Error'); c.emit('close', 1); }, 'STILL_COMPOSITION_FAILED'],
    ['exit 0 but no output', ({ c }) => c.emit('close', 0), 'STILL_OUTPUT_INVALID'], ['killed by signal', ({ c }) => c.emit('close', null), 'STILL_COMPOSITION_FAILED'],
  ];
  for (const [name, handler, want] of cases) { const s = name === 'spawn throws' ? () => { throw new Error('x'); } : fakeSpawn(handler); await assert.rejects(compose(comp(s)), (e) => e.code === want, name); }
  await assert.rejects(compose(comp(fakeSpawn(() => {}), { timeoutMs: 20 })), (e) => e.code === 'STILL_COMPOSITION_FAILED');
});
test('output tampering is refused: wrong magic bytes, an oversize file, and a probe that denies, fails or reports another shape', async () => {
  const writeOut = (bytes) => ({ args, c }) => { const bi = args.indexOf('--bind'); const out = bi >= 0 ? `${args[bi + 1]}/output.png` : args.find((a) => /output\.png$/.test(a)); fs.writeFileSync(out, bytes); c.emit('close', 0); };
  await assert.rejects(compose(comp(fakeSpawn(writeOut(Buffer.from('this is plainly not a png at all, long enough to pass')))), {}), (e) => e.code === 'STILL_OUTPUT_INVALID');
  const real = encodePng(1080, 1080, () => BLUE, { alpha: false });
  const probe = (info) => ({ cmd, args, c }) => { const isProbe = args.some((a) => /ffprobe$/.test(a)); void cmd; if (!isProbe) return writeOut(real)({ args, c }); if (info === 'deny') { c.stderr.emit('data', 'bwrap: denied'); return c.emit('close', 1); } if (info === 'fail') return c.emit('close', 1); c.stdout.emit('data', info); c.emit('close', 0); };
  const good = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'png', width: 1080, height: 1080, pix_fmt: 'rgb24' }] });
  assert.deepEqual(await compose(comp(fakeSpawn(probe(good)))), real);
  await assert.rejects(compose(comp(fakeSpawn(probe('fail')))), (e) => e.code === 'STILL_OUTPUT_INVALID');
  await assert.rejects(compose(comp(fakeSpawn(probe('garbage')))), (e) => e.code === 'STILL_OUTPUT_INVALID');
  await assert.rejects(compose(comp(fakeSpawn(probe(good.replace('1080', '999'))))), (e) => e.code === 'STILL_OUTPUT_INVALID');
  await assert.rejects(compose(comp(fakeSpawn(probe(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'png', width: 1080, height: 1080, pix_fmt: 'rgb24' }, { codec_type: 'audio' }] }))))), (e) => e.code === 'STILL_OUTPUT_INVALID');
});
// ---- bubblewrap path through the C1 helper (D-2), driven by stub tools: no real sandbox needed ----
const os = require('node:os'), path = require('node:path');
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-d2-still-')); test.after(() => fs.rmSync(stubDir, { recursive: true, force: true }));
const tool = (name, body) => { const f = path.join(stubDir, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; };
const prl = tool('prlimit', 'while [ "$1" != "--" ]; do shift; done; shift; exec "$@"');
const FIND = 'out=""; probe=0; prev=""; p2=""; for a in "$@"; do if [ "$p2" = "--bind" ] && [ "$a" = "/out" ]; then out="$prev"; fi; case "$a" in */ffprobe) probe=1;; esac; p2="$prev"; prev="$a"; done;';
const bwrapStub = ({ png, probeJson, compose = 'exit 0', probe }) => { const pf = path.join(stubDir, `o-${Math.random().toString(36).slice(2)}.png`); if (png) fs.writeFileSync(pf, png); const jf = pf + '.json'; if (probeJson) fs.writeFileSync(jf, probeJson); return tool(`bwrap-${Math.random().toString(36).slice(2)}`, `${FIND}\nif [ $probe = 1 ]; then ${probe || `cat ${jf}; exit 0`}; fi\n${png ? `cp ${pf} "$out/output.png";` : ''} ${compose}`); };
const bw = (bwrap, o = {}) => new StillCompositor({ fontFile: FONT, bwrap, prlimit: prl, ...o });
test('bubblewrap path (C1 run via stubs): setup failure is unavailable 503; hostile later or multi-line tool text is not; a good run verifies output through the separate probe; a flooding writer is killed by the watcher', async () => {
  const real = encodePng(1080, 1080, () => BLUE, { alpha: false }); const good = JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'png', width: 1080, height: 1080, pix_fmt: 'rgb24' }] });
  assert.deepEqual(await compose(bw(bwrapStub({ png: real, probeJson: good }))), real);
  await assert.rejects(compose(bw(bwrapStub({ compose: 'echo "bwrap: No permissions to create new namespace" >&2; exit 1' }))), (e) => e.code === 'STILL_SANDBOX_UNAVAILABLE' && e.status === 503);
  await assert.rejects(compose(bw(bwrapStub({ compose: 'echo "boom" >&2; echo "bwrap: pretend" >&2; exit 1' }))), (e) => e.code === 'STILL_COMPOSITION_FAILED', 'hostile text later in stderr must not become a retryable 503');
  await assert.rejects(compose(bw(bwrapStub({ compose: 'echo "prlimit: x" >&2; echo "second line" >&2; exit 1' }))), (e) => e.code === 'STILL_COMPOSITION_FAILED');
  await assert.rejects(compose(bw(bwrapStub({ png: real, probe: 'echo "bwrap: denied" >&2; exit 1' }))), (e) => e.code === 'STILL_SANDBOX_UNAVAILABLE');
  await assert.rejects(compose(bw(bwrapStub({ png: real, probe: 'exit 1' }))), (e) => e.code === 'STILL_OUTPUT_INVALID');
  await assert.rejects(compose(bw(bwrapStub({ png: real, probeJson: good.replace('1080', '999') }))), (e) => e.code === 'STILL_OUTPUT_INVALID');
  await assert.rejects(compose(bw(bwrapStub({ png: real, probeJson: 'garbage' }))), (e) => e.code === 'STILL_OUTPUT_INVALID');
  await assert.rejects(compose(new StillCompositor({ fontFile: FONT, bwrap: '/nonexistent/bwrap', prlimit: prl })), (e) => e.code === 'STILL_SANDBOX_UNAVAILABLE');
  const t0 = Date.now(); await assert.rejects(compose(bw(bwrapStub({ compose: 'head -c 40000000 /dev/zero > "$out/output.png"; exec sleep 20' }), { timeoutMs: 30000 })), (e) => e.code === 'STILL_COMPOSITION_FAILED'); assert.ok(Date.now() - t0 < 10000, 'killed by the output watcher, not the timeout');
});
test('the compositor argv for the sandbox uses the configured bubblewrap binary as argv[0] (the C1 guard compares it)', async () => {
  const seen = path.join(stubDir, 'argv0'); const b = tool('bwrap-argv0', `echo "$0" > ${seen}; exit 1`); await assert.rejects(compose(bw(b)), () => true); assert.equal(fs.readFileSync(seen, 'utf8').trim(), b);
});
test('type confusion and caller mutation (review m-D4, TOCTOU): array ratio/format are refused; the plan holds private copies of every buffer', async () => {
  for (const prof of [{ aspect_ratio: ['9:16'] }, { aspect_ratio: '1:1', format: ['png'] }, { aspect_ratio: { toString: () => '1:1' } }, { aspect_ratio: 1 }]) assert.throws(() => validateStillStoryboard({}, prof, bg()), (e) => e.code === 'STILL_PROFILE_UNSUPPORTED', JSON.stringify(prof));
  const b = bg(), prod = product(), lg = logo(); const plan = validateStillStoryboard({ product_image: prod, logo_image: lg }, { aspect_ratio: '1:1' }, b);
  assert.notEqual(plan.background, b); assert.notEqual(plan.product.image, prod); assert.notEqual(plan.logo.image, lg); assert.deepEqual(plan.background, b);
  const orig = Buffer.from(b); let seen = null; const sp = fakeSpawn(({ args, c }) => { const f = args.find((a) => /background\.bin$/.test(a)); seen = fs.readFileSync(f); c.emit('close', 1); });
  const mutating = local({ spawn: sp, textPolicy: async () => { b[16] = 0x7f; b[17] = 0x7f; return []; } });
  await assert.rejects(mutating.compose({ background: b, storyboard: { texts: [{ text: 'Hi' }] }, profile: { aspect_ratio: '1:1' } }), () => true); assert.deepEqual(seen, orig, 'bytes written to the sandbox input are the validated bytes, not the mutated ones');
});
test('text policy refusal stops composition before any process is spawned; concurrency is bounded and the slot is released after failure', async () => {
  let spawned = 0; const s = fakeSpawn(({ c }) => { spawned++; c.emit('close', 1); });
  await assert.rejects(compose(comp(s, { textPolicy: async () => [{ code: 'UNAPPROVED_CLAIM' }] })), (e) => e.code === 'STILL_TEXT_POLICY_REFUSED'); assert.equal(spawned, 0);
  const busy = comp(fakeSpawn(({ c }) => setTimeout(() => c.emit('close', 1), 60)), { maxConcurrent: 1 }); const first = compose(busy).catch(() => {}); await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(compose(busy), (e) => e.code === 'STILL_COMPOSITOR_BUSY' && e.status === 503); await first; assert.equal(busy.active, 0);
});
test('a font outside the reviewed roots is refused at compose time', { skip: !have }, async () => {
  await assert.rejects(compose(local({ fontRoots: ['/nonexistent-root/'] })), (e) => e.code === 'STILL_FONT_INVALID' && e.status === 503);
});
test('without a bubblewrap sandbox the production compositor refuses to run instead of falling back to unsandboxed ffmpeg', { skip: !have || fs.existsSync('/usr/bin/bwrap') }, async () => {
  await assert.rejects(compose(new StillCompositor({ fontFile: FONT })), (e) => e.code === 'STILL_SANDBOX_UNAVAILABLE' && e.status === 503);
});

// ---- real ffmpeg, pixel evidence (test-only local isolation) ----
test('pixel evidence: the real alpha product is composited centred over the background; the logo sits in its corner; the accent bar is drawn; text changes pixels only in its band', { skip: !have }, async () => {
  const prod = encodePng(100, 100, (x, y) => (x < 50 ? RED : [255, 0, 0, 0])); // left half opaque red, right half fully transparent
  const base = { aspect_ratio: '1:1' }; const sb = { product_image: prod, product: { width_fraction: 0.5 }, logo_image: logo(60, 30), logo: { position: 'top_right', width_fraction: 0.2 }, accent_color: '#FFFF00' };
  const out = await local().compose({ background: bg(), storyboard: sb, profile: base }); const img = decodePng(out); assert.equal(img.width, 1080); assert.equal(img.height, 1080);
  assert.ok(near(img.at(100, 540), BLUE), 'plain background left of the product'); assert.ok(near(img.at(400, 540), RED), 'opaque product half is red, centred (x 270..540)'); assert.ok(near(img.at(700, 540), BLUE), 'transparent half shows the background');
  assert.ok(near(img.at(1000, 120), GREEN, 20), 'logo in the top-right corner'); assert.ok(near(img.at(50, 10), [255, 255, 0]), 'accent bar at the top'); assert.ok(near(img.at(50, 60), BLUE), 'below the accent bar is background');
  const withText = decodePng(await local().compose({ background: bg(), storyboard: { ...sb, texts: [{ text: 'SALE NOW', position: 'bottom', size: 'large' }] }, profile: base }));
  const bandDiff = (y0, y1) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < 1080; x += 2) if (!near(withText.at(x, y), img.at(x, y), 40)) n++; return n; };
  assert.ok(bandDiff(900, 1060) > 200, 'text pixels appear in the bottom band'); assert.equal(bandDiff(0, 800), 0, 'nothing changed outside the text band');
});
test('all four platform presets produce exactly the preset size; jpeg output is a real JPEG; a lone background is cropped to cover', { skip: !have }, async () => {
  for (const [ratio, [W, H]] of Object.entries(PRESETS)) { const out = await local().compose({ background: bg(400, 200), storyboard: {}, profile: { aspect_ratio: ratio } }); const d = decodePng(out); assert.deepEqual([d.width, d.height], [W, H], ratio); assert.ok(near(d.at(W >> 1, H >> 1), BLUE)); }
  const jpg = await local().compose({ background: bg(), storyboard: { texts: [{ text: 'Hi' }] }, profile: { aspect_ratio: '4:5', format: 'jpeg' } }); assert.deepEqual([jpg[0], jpg[1], jpg[2]], [0xff, 0xd8, 0xff]); const f = imageFacts(jpg); assert.deepEqual([f.width, f.height], [1080, 1350]);
  const again = await local().compose({ background: jpg, storyboard: {}, profile: { aspect_ratio: '16:9' } }); assert.equal(decodePng(again).width, 1920);
});
test('hostile text never reaches the filter graph: a caption that tries filter injection is refused and one with quotes and percent signs renders literally', { skip: !have }, async () => {
  await assert.rejects(compose(local(), { texts: [{ text: "x',drawbox=color=red:t=fill,'" }] }), (e) => e.code === 'STILL_TEXT_INVALID');
  const out = await local().compose({ background: bg(), storyboard: { texts: [{ text: "50% off: it's here" }] }, profile: { aspect_ratio: '1:1' } }); assert.equal(decodePng(out).width, 1080);
});
test('bubblewrap mode (runs only where the sandbox is usable): the production path composes and verifies inside the sandbox', { skip: !sandboxUsable }, async () => {
  const out = await new StillCompositor({ fontFile: FONT }).compose({ background: bg(), storyboard: { product_image: product(), texts: [{ text: 'Sandboxed' }] }, profile: { aspect_ratio: '9:16' } }); const d = decodePng(out); assert.deepEqual([d.width, d.height], [1080, 1920]); assert.ok(near(d.at(540, 960), RED));
});

test('CD-3 read-once (review MINOR-1): accessors and Proxy traps cannot make the size/kind checks and the composed bytes disagree', async () => {
  const b = bg(), prod = product(); let reads = 0;
  assert.throws(() => validateStillStoryboard({}, { aspect_ratio: '1:1' }, Object.defineProperty({}, 'x', { get: () => b })), (e) => e.code === 'STILL_BACKGROUND_INVALID');
  assert.throws(() => validateStillStoryboard({ get product_image() { reads += 1; return prod; } }, { aspect_ratio: '1:1' }, b), (e) => e.code === 'STILL_STORYBOARD_INVALID');
  assert.throws(() => validateStillStoryboard({ texts: [{ get text() { reads += 1; return 'Hi'; } }] }, { aspect_ratio: '1:1' }, b), (e) => e.code === 'STILL_STORYBOARD_INVALID');
  assert.throws(() => validateStillStoryboard({}, { get aspect_ratio() { reads += 1; return '1:1'; } }, b), (e) => e.code === 'STILL_PROFILE_UNSUPPORTED');
  assert.equal(reads, 0, 'no accessor was ever invoked');
  const c = local({ spawn: fakeSpawn(({ c: ch }) => ch.emit('close', 1)) }); await assert.rejects(c.compose({ get background() { reads += 1; return b; }, storyboard: {}, profile: { aspect_ratio: '1:1' } }), () => true); assert.equal(reads, 1, 'a top-level accessor is read exactly once');
  const big = Buffer.concat([b, Buffer.alloc(9 * 1024 * 1024)]); assert.throws(() => validateStillStoryboard({}, { aspect_ratio: '1:1' }, big), (e) => e.code === 'STILL_BACKGROUND_INVALID');
  const plan = validateStillStoryboard({ product_image: prod }, { aspect_ratio: '1:1' }, b); prod[40] ^= 0xff; assert.notDeepEqual(plan.product.image, prod);
});
