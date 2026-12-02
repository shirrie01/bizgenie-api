'use strict';
// Sweep 5 correction: sandbox directory/file modes must not depend on the process umask. bwrap is unavailable locally, so these are stat checks on the creation helpers.
const assert = require('node:assert/strict'); const { test } = require('node:test'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { mkdirExact, mkdtempExact, writeFileExact } = require('../src/media/exactFs'); const { writeImmutableCopy } = require('../src/media/hardenedSandbox');
const mode = (p) => fs.lstatSync(p).mode & 0o7777; const UMASKS = [0o077, 0o022, 0o000, 0o277];
async function withUmask(u, fn) { const old = process.umask(u); try { return await fn(); } finally { process.umask(old); } }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bg-umask-'));

for (const u of UMASKS) {
  test(`creation helpers give exact modes under umask ${u.toString(8).padStart(4, '0')}`, async () => {
    const root = tmp(); try {
      await withUmask(u, async () => {
        const dir = await mkdtempExact(path.join(root, 'bg-x-'), 0o700); assert.equal(mode(dir), 0o700, 'private parent 0700');
        const out = path.join(dir, 'out'); await mkdirExact(out, 0o777); assert.equal(mode(out), 0o777, 'sandbox-writable output dir 0777 (world/sandbox-uid writable)');
        const priv = path.join(dir, 'p'); await mkdirExact(priv, 0o700); assert.equal(mode(priv), 0o700);
        const f = path.join(dir, 'in.bin'); await writeFileExact(f, Buffer.from('abc'), 0o444); assert.equal(mode(f), 0o444); assert.equal(fs.readFileSync(f, 'utf8'), 'abc');
        const t = path.join(dir, 'c.txt'); await writeFileExact(t, 'héllo', 0o444, 'utf8'); assert.equal(mode(t), 0o444); assert.equal(fs.readFileSync(t, 'utf8'), 'héllo');
        const w = path.join(dir, 'w.bin'); await writeFileExact(w, Buffer.from('x'), 0o600); assert.equal(mode(w), 0o600);
        await assert.rejects(writeFileExact(f, Buffer.from('z'), 0o444), { code: 'EEXIST' }, 'exclusive create');
        fs.symlinkSync(f, path.join(dir, 'ln')); await assert.rejects(writeFileExact(path.join(dir, 'ln'), Buffer.from('z'), 0o444), { code: 'EEXIST' }, 'never follows a planted link');
      });
    } finally { fs.chmodSync(root, 0o700); for (const d of fs.readdirSync(root)) { try { fs.chmodSync(path.join(root, d), 0o700); } catch {} } fs.rmSync(root, { recursive: true, force: true }); }
  });
  test(`writeImmutableCopy yields a 0700 dir and a 0444 single-link file under umask ${u.toString(8).padStart(4, '0')}`, async () => {
    const root = tmp(); try {
      await withUmask(u, async () => { const f = await writeImmutableCopy(root, Buffer.from('mp4data'), 100); assert.equal(mode(path.dirname(f)), 0o700); assert.equal(mode(f), 0o444); assert.equal(fs.lstatSync(f).nlink, 1); });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}
test('the process umask is restored by the helpers (never changed)', async () => { const root = tmp(); try { const before = process.umask(); await mkdtempExact(path.join(root, 'a-'), 0o700); assert.equal(process.umask(), before); } finally { fs.rmSync(root, { recursive: true, force: true }); } });
test('source guard: sandbox I/O modules use the exact helpers, not raw mkdir/mkdtemp/writeFile with a mode', () => {
  const files = ['src/media/hardenedSandbox.js', 'src/generation-quotes/ffmpegHybridCompositor.js', 'src/media/stillCompositor.js', 'src/media/audioMix.js', 'src/media/audioInspection.js', 'src/media/videoInspection.js', 'src/media/videoDecode.js', 'src/reference-studio/fingerprintT1.js'];
  for (const f of files) { const s = fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); assert.ok(!/\bmkdir\(/.test(s.replace(/mkdirExact\(/g, '')), `${f}: raw mkdir`); assert.ok(!/\bmkdtemp\(/.test(s), `${f}: raw mkdtemp`); assert.ok(!/\bwriteFile\(/.test(s.replace(/writeFileExact\(/g, '')), `${f}: raw writeFile`); }
});
