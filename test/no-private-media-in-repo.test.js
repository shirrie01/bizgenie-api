'use strict';
// BG-CREATIVE-INTELLIGENCE-02: private reference/benchmark media, brand asset packs, historical archives and ledgers must never be committed to this PUBLIC repository.
// The scanner (scripts/ci/private-media-scan.js) has no directory or extension allowances: only four synthetic fixtures, pinned by exact path AND SHA-256. These tests run the real repository and
// then adversarial attempts in disposable git repositories (disguised names, renamed binaries, symlinks, LFS, embedded data URIs, swapped fixtures, previously allowed directories).
const assert = require('node:assert/strict'); const { test } = require('node:test'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const { execFileSync } = require('node:child_process');
const { scanRepo, FIXTURES, signature, nameFindings, CANARY } = require('../scripts/ci/private-media-scan');
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' });
function tmpRepo(files, { links = {} } = {}) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-leak-')); git(d, 'init', '-q'); for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); } for (const [f, t] of Object.entries(links)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.symlinkSync(t, path.join(d, f)); } git(d, 'add', '-A'); return d; }
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(40)]); const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(60)]); const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]); const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.alloc(60)]);
const flagged = (files, opts) => { const d = tmpRepo(files, opts); try { return Object.fromEntries(scanRepo(d).map((b) => [b.file, b.reasons.join('; ')])); } finally { fs.rmSync(d, { recursive: true, force: true }); } };

test('the real repository is clean: only the four pinned synthetic fixtures contain media, with exact hashes; no directory or extension is exempt', () => {
  assert.deepEqual(scanRepo(path.join(__dirname, '..')), []); assert.equal(Object.keys(FIXTURES).length, 4); for (const [f, h] of Object.entries(FIXTURES)) assert.match(h, /^[0-9a-f]{64}$/, f);
});
test('previously allowed locations are NOT exempt: site/, public/, docs/evidence/, docs images and CSV files are flagged', () => {
  const r = flagged({ 'site/hero.jpg': JPG, 'public/a.mov': MP4, 'docs/evidence/shot.png': PNG, 'docs/diagram.svg': '<svg/>', 'docs/diagram2.png': PNG, 'data/export.csv': 'a,b\n1,2\n', 'src/ok.js': 'module.exports = 1;\n' });
  for (const f of ['site/hero.jpg', 'public/a.mov', 'docs/evidence/shot.png', 'docs/diagram.svg', 'docs/diagram2.png', 'data/export.csv']) assert.ok(r[f], `${f} must be flagged`); assert.equal(r['src/ok.js'], undefined);
});
test('disguised names are flagged: case variants, trailing dot/space, double extensions and private-bundle names', () => {
  const r = flagged({ 'clip.MP4': MP4, 'clip2.mp4.': MP4, 'clip3.mp4.txt': 'x', 'archive.tar.gz.bak': 'x', 'a/b/Benchmark.Mov': MP4, 'Source_Pack_v1.2.md': 'x', 'notes/Intelligence-Pack.txt': 'x', 'BizGenie_PRIVATE_Historical_Handoff.txt': 'x', 'FONZO BG file.txt': 'x', 'pack.zip': ZIP, 'ledger.xlsx': ZIP });
  for (const f of Object.keys(r)) assert.ok(r[f]); for (const f of ['clip.MP4', 'clip3.mp4.txt', 'archive.tar.gz.bak', 'Source_Pack_v1.2.md', 'notes/Intelligence-Pack.txt', 'BizGenie_PRIVATE_Historical_Handoff.txt', 'FONZO BG file.txt']) assert.ok(r[f], f);
});
test('renamed binaries are caught by CONTENT signature whatever the name', () => {
  const r = flagged({ 'src/helper.js': MP4, 'notes.txt': ZIP, 'data.bin': JPG, 'readme.md': PNG, 'x/y/z.json': Buffer.from('%PDF-1.7\n'), 'audio.dat': Buffer.from('ID3\x03\x00\x00', 'latin1'), 'v.dat': Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]), 'w.dat': Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')]), 'ok.js': 'const a = 1;\n' });
  for (const f of ['src/helper.js', 'notes.txt', 'data.bin', 'readme.md', 'x/y/z.json', 'audio.dat', 'v.dat', 'w.dat']) assert.match(r[f] || '', /binary signature/, f); assert.equal(r['ok.js'], undefined);
});
test('size, symlink, LFS and embedded-payload evasions are flagged', () => {
  const big = Buffer.alloc(2 * 1024 * 1024 + 10, 0x61); const uri = `![x](data:image/png;base64,${'QUJD'.repeat(1000)})`;
  const r = flagged({ 'src/big.js': big, 'media/blob.dat': 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 123\n', '.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n', 'docs/inline.md': uri, 'docs/small-inline.md': '![x](data:image/png;base64,QUJD)' }, { links: { 'docs/link.txt': '/etc/passwd' } });
  assert.match(r['src/big.js'], /larger than 2 MiB/); assert.match(r['media/blob.dat'], /git-lfs pointer/); assert.match(r['.gitattributes'], /git-lfs attribute/); assert.match(r['docs/inline.md'], /base64 data URI/); assert.match(r['docs/link.txt'], /symlink/); assert.equal(r['docs/small-inline.md'], undefined, 'tiny inline images are not the target');
});
test('the fixture directory is not a loophole: a new file there, or a swapped fixture, is flagged; the pinned fixture content passes', () => {
  const real = path.join(__dirname, 'fixtures', 'video-inspection'); const name = Object.keys(FIXTURES)[0].split('/').pop();
  const ok = flagged({ [`test/fixtures/video-inspection/${name}`]: fs.readFileSync(path.join(real, name)) }); assert.deepEqual(ok, {});
  const swapped = flagged({ [`test/fixtures/video-inspection/${name}`]: MP4 }); assert.match(swapped[`test/fixtures/video-inspection/${name}`], /differs from its pinned hash/);
  const added = flagged({ 'test/fixtures/video-inspection/private-reference.mp4': MP4, 'test/fixtures/video-inspection/extra.jpg': JPG }); assert.ok(added['test/fixtures/video-inspection/private-reference.mp4'] && added['test/fixtures/video-inspection/extra.jpg']);
});
test('signature and name helpers: ordinary source, JSON, markdown and shell are not flagged', () => {
  for (const t of ['module.exports = {};\n', '{"a":1}\n', '# Title\n', '#!/bin/sh\necho hi\n', 'name: ci\non: [push]\n']) assert.equal(signature(Buffer.from(t)), null, t); assert.deepEqual(nameFindings('src/media/videoInspection.js'), []); assert.deepEqual(nameFindings('docs/launch/BG_CREATIVE_INTELLIGENCE_02_ARCHITECTURE.md'), []);
  assert.deepEqual(nameFindings('docs/launch/BG_SOURCE_PACK_NOTES.md').length, 1);
});

// ---- staged-blob integrity: the scan reads the INDEX, never the working tree ----
const scanDir = (d) => Object.fromEntries(scanRepo(d).map((b) => [b.file, b.reasons.join('; ')]));
const withRepo = (files, fn) => { const d = tmpRepo(files); try { return fn(d); } finally { fs.rmSync(d, { recursive: true, force: true }); } };
test('index vs working tree: a staged leak is flagged even when the working-tree copy is cleaned afterwards; an unstaged working-tree change is not what a commit contains', () => {
  withRepo({ 'src/helper.js': MP4, 'ok.js': 'const a = 1;\n' }, (d) => { fs.writeFileSync(path.join(d, 'src/helper.js'), 'module.exports = 1;\n'); const r = scanDir(d); assert.match(r['src/helper.js'], /binary signature/, 'staged bytes decide'); assert.equal(r['ok.js'], undefined); });
  withRepo({ 'src/clean.js': 'module.exports = 1;\n' }, (d) => { fs.writeFileSync(path.join(d, 'src/clean.js'), MP4); assert.deepEqual(scanDir(d), {}, 'unstaged modification is outside the staged content (documented)'); git(d, 'add', '-A'); assert.match(scanDir(d)['src/clean.js'], /binary signature/, 'once staged it is flagged'); });
  withRepo({ 'big.js': Buffer.alloc(2 * 1024 * 1024 + 5, 0x61) }, (d) => { fs.writeFileSync(path.join(d, 'big.js'), 'small'); assert.match(scanDir(d)['big.js'], /larger than 2 MiB/, 'size comes from the blob'); });
  withRepo({ 'src/ok.js': 'x' }, (d) => { fs.writeFileSync(path.join(d, 'data.bin'), JPG); git(d, 'add', 'data.bin'); fs.rmSync(path.join(d, 'data.bin')); assert.match(scanDir(d)['data.bin'], /binary signature/, 'staged file deleted from the working tree is still flagged'); git(d, 'rm', '-q', '--cached', 'data.bin'); assert.equal(scanDir(d)['data.bin'], undefined, 'removed from the index: gone'); });
});
test('index vs working tree for the pinned fixtures: swapped staged bytes are flagged even if the original is restored on disk; a swapped working copy of a staged original is not part of the commit', () => {
  const real = path.join(__dirname, 'fixtures', 'video-inspection'); const name = Object.keys(FIXTURES)[0].split('/').pop(); const rel = `test/fixtures/video-inspection/${name}`; const original = fs.readFileSync(path.join(real, name));
  withRepo({ [rel]: MP4 }, (d) => { fs.writeFileSync(path.join(d, rel), original); assert.match(scanDir(d)[rel], /differs from its pinned hash/); });
  withRepo({ [rel]: original }, (d) => { fs.writeFileSync(path.join(d, rel), MP4); assert.deepEqual(scanDir(d), {}); });
});
test('symlinks, submodule entries and repositories with no files are handled from the index', () => {
  const r = flagged({ 'a.js': 'x' }, { links: { 'l.txt': '../outside' } }); assert.match(r['l.txt'], /symlink/);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-leak-')); try { git(d, 'init', '-q'); assert.deepEqual(scanRepo(d), []); git(d, 'update-index', '--add', '--cacheinfo', '160000,1111111111111111111111111111111111111111,vendor/sub'); assert.match(scanDir(d)['vendor/sub'], /submodule\/gitlink/); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
test('LIMITATION (documented): confidential PLAINTEXT is not detected; only files that label themselves private are flagged by the canary', () => {
  const r = flagged({ 'notes/transcript.md': 'Interview transcript with client X. Pricing we agreed: 1234 per month. Competitor weaknesses: ...\n', 'notes/labelled.md': '# PRIVATE - do not commit\nsome text\n', 'notes/labelled2.txt': 'CONFIDENTIAL - not for public repository\n', 'notes/prose.md': 'We discuss private benchmark strategy in general terms.\n' });
  assert.equal(r['notes/transcript.md'], undefined, 'unlabelled confidential plaintext passes: the guard is not a confidentiality clearance'); assert.match(r['notes/labelled.md'], /self-labelled/); assert.match(r['notes/labelled2.txt'], /self-labelled/); assert.equal(r['notes/prose.md'], undefined);
  assert.ok(CANARY.test('PRIVATE - not posted anywhere')); assert.ok(!CANARY.test('private schema assertion'));
});
test('hardening round 2: gitlinks, unprefixed/wrapped base64, prefixed zip, extra signatures, package-lock cap, ambiguous names', () => {
  const b64 = Buffer.alloc(3000, 7).toString('base64'); const wrapped = b64.match(/.{1,76}/g).join('\n');
  const r = flagged({ 'notes/a.md': b64, 'notes/b.md': wrapped, 'notes/c.md': `data:image/png;charset=utf-8;base64,${b64}`, 'ok.js': 'module.exports = 1;\n',
    'x/self.exe.txt': Buffer.concat([Buffer.from('MZ stub text\n'), Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(40)]),
    'a1.dat': Buffer.concat([Buffer.from('BZh9'), Buffer.alloc(40)]), 'a2.dat': Buffer.concat([Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0]), Buffer.alloc(40)]), 'a3.dat': Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(40)]),
    'a4.dat': Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('moov'), Buffer.alloc(40)]), 'package-lock.json': Buffer.alloc(1.2 * 1024 * 1024, 0x20), 'src/ts.ts.js': 'x', 'clip.final.ai': 'x', 'a.b.ts.c': 'x' });
  for (const f of ['notes/a.md', 'notes/b.md', 'notes/c.md', 'x/self.exe.txt', 'a1.dat', 'a2.dat', 'a3.dat', 'a4.dat', 'package-lock.json', 'clip.final.ai']) assert.ok(r[f], `${f} must be flagged`);
  assert.equal(r['ok.js'], undefined); assert.equal(r['src/ts.ts.js'], undefined); assert.equal(r['a.b.ts.c'], undefined);
  const d = tmpRepo({ 'a.js': 'x' }); try { git(d, 'update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},vendor/sub`); const g = scanRepo(d); assert.ok(g.some((x) => x.file === 'vendor/sub' && /gitlink/.test(x.reasons.join())), 'gitlink flagged without throwing'); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
