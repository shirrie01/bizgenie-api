'use strict';
// Test helper (BG-ACC-01 lane A): captures the exact argv every sandboxed media path would hand to /usr/bin/prlimit, WITHOUT executing anything (child_process.spawn is stubbed
// before the modules under test are loaded). Temporary directories are normalised to <DIR>. Used for the golden fixture proving the C1 refactor is byte-identical.
const cp = require('node:child_process'), { EventEmitter } = require('node:events'), path = require('node:path');
const REPO = path.join(__dirname, '..', '..');
function fakeSpawn(calls) {
  return (cmd, args) => { calls.push([cmd, ...args]); const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; setImmediate(() => { c.stdout.emit('data', Buffer.from('{}')); c.emit('close', 0, null); }); return c; };
}
const norm = (argv) => argv.map((a) => String(a).replace(/\/(?:tmp|var\/tmp)\/bg-[a-z-]+-[A-Za-z0-9]{6}/g, '<DIR>'));
function freshRequire(rel) { const p = require.resolve(path.join(REPO, rel)); for (const k of Object.keys(require.cache)) if (k.startsWith(REPO + path.sep) && !k.includes('node_modules')) delete require.cache[k]; return require(p); }
async function captureAll(mp4) {
  const real = cp.spawn, calls = []; cp.spawn = fakeSpawn(calls);
  try {
    const out = {}; const take = () => { const r = calls.map(norm); calls.length = 0; return r; };
    const comp = freshRequire('src/generation-quotes/ffmpegHybridCompositor.js');
    out.compositor_main_sandbox_args = comp.buildSandboxArgs({ inputs: [['/h/source.mp4', '/in/source.mp4'], ['/h/font.ttf', '/in/font.ttf'], ['/h/card.png', '/in/card.png'], ['/h/hero.png', '/in/hero.png'], ['/h/voice.wav', '/in/voice.wav'], ['/h/caption-0.txt', '/in/caption-0.txt']], outputDir: '/h/out', command: ['/usr/bin/ffmpeg', '-version'] });
    out.compositor_probe_sandbox_args = comp.buildProbeSandboxArgs({ file: '/h/verify/verify.mp4' });
    out.compositor_probe_sandbox_args_custom_tools = comp.buildProbeSandboxArgs({ bwrap: '/opt/bwrap', file: '/h/v.mp4', ffprobe: '/opt/ffprobe' });
    await comp.probeHardened({ file: '/h/verify/verify.mp4', isolation: 'bubblewrap' }); out.compositor_probe_spawn = take();
    const insp = freshRequire('src/media/videoInspection.js'); await insp.createHardenedVideoInspector()(mp4); out.inspection_spawn = take();
    const dec = freshRequire('src/media/videoDecode.js'); await dec.createVideoDecodeCheck({ isolation: 'bubblewrap' })(mp4); out.decode_spawn = take();
    return out;
  } finally { cp.spawn = real; }
}
module.exports = { captureAll, freshRequire, norm };
