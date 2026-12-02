'use strict';
// #283: the scanner learns blob sizes (cat-file --batch-check) BEFORE reading any content and never loads an oversize blob whole.
const assert = require('node:assert/strict'); const { test } = require('node:test'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const { execFileSync, spawnSync } = require('node:child_process');
const { scanRepo, indexBlobs, HARD_READ_CAP, BATCH_BYTES, MAX_BYTES } = require('../scripts/ci/private-media-scan');
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' });
const repo = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-scanlim-')); git(d, 'init', '-q'); return d; };
const spyGit = (root) => { const calls = []; const fn = (args, o = {}) => { const r = spawnSync('git', args, { cwd: root, input: o.input, maxBuffer: o.maxBuffer }); calls.push({ args, input: o.input ? String(o.input) : '', maxBuffer: o.maxBuffer, outLen: r.stdout ? r.stdout.length : 0 }); if (r.error && !(o.tolerateOverflow && r.error.code === 'ENOBUFS')) throw r.error; return r.stdout; }; fn.calls = calls; return fn; };

test('a 50 MiB blob is flagged from its size alone and never read whole (spy on every git call)', () => {
  const d = repo(); try {
    fs.writeFileSync(path.join(d, 'big.js'), Buffer.alloc(50 * 1024 * 1024, 0x61)); fs.writeFileSync(path.join(d, 'ok.js'), 'module.exports = 1;\n'); git(d, 'add', '-A');
    const oid = git(d, 'rev-parse', ':big.js').toString().trim(); const g = spyGit(d); const bad = scanRepo(d, { git: g });
    assert.equal(bad.length, 1); assert.equal(bad[0].file, 'big.js'); assert.match(bad[0].reasons.join(';'), /larger than 2 MiB/);
    assert.ok(g.calls.some((c) => c.args[0] === 'cat-file' && /batch-check/.test(c.args[1])), 'sizes are learned first');
    for (const c of g.calls) { assert.ok(c.outLen < 4 * 1024 * 1024, `call ${c.args.join(' ')} returned ${c.outLen}`); assert.ok(c.maxBuffer <= Math.max(BATCH_BYTES + 1024 * 1024, 256 * 1024 * 1024)); if (c.args[1] === '--batch') assert.ok(!c.input.includes(oid), 'oversize blob is not fed to cat-file --batch'); }
    const bounded = g.calls.find((c) => c.args[1] === 'blob' && c.args[2] === oid); assert.ok(bounded && bounded.maxBuffer <= 512, 'header read is bounded to 512 bytes');
    assert.ok(g.calls.every((c) => c.maxBuffer < 1024 * 1024 * 1024), 'no 1 GiB buffer');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
test('a binary header inside an oversize blob is still reported via the bounded header read', () => {
  const d = repo(); try { fs.writeFileSync(path.join(d, 'x.dat'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(9 * 1024 * 1024)])); git(d, 'add', '-A'); const r = scanRepo(d); assert.match(r[0].reasons.join(';'), /binary signature: png/); assert.match(r[0].reasons.join(';'), /larger than 2 MiB/); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
test('many small blobs are scanned in bounded batches with identical results', () => {
  const d = repo(); try {
    for (let i = 0; i < 2600; i++) fs.writeFileSync(path.join(d, `f${i}.txt`), `file ${i}\n`); fs.writeFileSync(path.join(d, 'leak.txt'), '%PDF-1.7\n'); git(d, 'add', '-A');
    const g = spyGit(d); const bad = scanRepo(d, { git: g }); assert.deepEqual(bad.map((b) => b.file), ['leak.txt']);
    assert.ok(g.calls.filter((c) => c.args[1] === '--batch').length >= 2, 'entries are split across several cat-file batches');
    for (const c of g.calls.filter((c) => c.args[1] === '--batch')) assert.ok(c.input.split('\n').filter(Boolean).length <= 2000);
    assert.equal(indexBlobs(d).size, 2601);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
test('gitlinks are reported and never sent to cat-file', () => {
  const d = repo(); const sub = repo(); try {
    fs.writeFileSync(path.join(sub, 'a.txt'), 'a'); git(sub, 'add', '-A'); git(sub, 'commit', '-qm', 'c'); const head = git(sub, 'rev-parse', 'HEAD').toString().trim();
    git(d, 'update-index', '--add', '--cacheinfo', `160000,${head},vendor/sub`); fs.writeFileSync(path.join(d, 'ok.js'), '1;\n'); git(d, 'add', 'ok.js');
    const g = spyGit(d); const bad = scanRepo(d, { git: g }); assert.equal(bad.length, 1); assert.equal(bad[0].file, 'vendor/sub'); assert.match(bad[0].reasons[0], /gitlink/);
    for (const c of g.calls) assert.ok(!c.input.includes(head), 'gitlink oid never queried');
  } finally { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(sub, { recursive: true, force: true }); }
});
test('read caps are the documented constants', () => { assert.equal(HARD_READ_CAP, 8 * 1024 * 1024); assert.equal(MAX_BYTES, 2 * 1024 * 1024); });
