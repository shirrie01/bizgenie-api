'use strict';
// BG-CREATIVE-INTELLIGENCE-02: guard against committing private reference/benchmark media, brand asset packs, historical archives, ledgers or any binary payload to this PUBLIC repository.
// Defence in depth over `git ls-files`: (1) any dot-separated name segment that is a media/archive/office type (case-insensitive, trailing dots/spaces ignored), (2) file CONTENT signatures
// regardless of name, (3) size ceiling, (4) symlinks, (5) Git LFS pointers and LFS attributes, (6) large embedded base64 data URIs, (7) private-bundle name patterns.
// LIMITATIONS (by design): this guard detects media/archive/office payloads, disguised names, signatures, size, links, LFS and large data URIs. It does NOT detect confidential PLAINTEXT
// (pasted transcripts, prices, ledger rows, client names, private strategy text in .md/.txt/.json/.js). A small canary below flags files that label themselves private, but a determined or careless
// author can omit the label. Plaintext confidentiality still depends on review, CODEOWNERS/branch protection, secret scanning and the founder's privacy rules; passing this guard is NOT a confidentiality clearance.
// The ONLY exemptions are exact (path, SHA-256) pairs of synthetic test fixtures: a swapped or added file is flagged even inside the fixture directory. No directory or extension is exempt.
const fs = require('node:fs'); const path = require('node:path'); const { spawnSync } = require('node:child_process'); const { createHash } = require('node:crypto');
const EXT = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mp3', 'wav', 'aac', 'flac', 'm4a', 'ogg', 'oga', 'ogv', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff', 'psd', 'ai', 'indd', 'svg', 'pdf', 'zip', '7z', 'rar', 'tar', 'tgz', 'gz', 'bz2', 'xz', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'csv', 'key', 'numbers', 'pages', 'wmv', 'wma', 'asf', 'flv', 'iso', 'dmg', 'zst', 'lz4', 'sqlite', 'sqlite3', 'db', 'mdb', 'rtf', 'epub', 'opus', 'aiff', 'aif', 'mpg', 'mpeg', '3gp', 'ts', 'mts', 'm2ts', 'raw', 'cr2', 'nef', 'dng', 'exr', 'tga', 'ico', 'icns', 'jfif', 'jp2', 'jxl']);
const AMBIGUOUS = new Set(['ai', 'key', 'doc', 'ts', 'db', 'raw', 'ico', 'pages', 'numbers', 'iso', 'dmg']); // also ordinary source/config names; flagged only as the FINAL segment, never as an inner segment
const NAME = /(source|intelligence)[ _-]?pack|operational[ _-]?ledger|private[ _-]?historical|historical[ _-]?handoff|fonzo[ _-]?bg[ _-]?file/i;
const CANARY = /^\s*(?:#|\/\/|<!--)?\s*(?:PRIVATE\b[^\n]{0,80}(?:do not (?:commit|publish|post)|not (?:posted|published|for (?:the )?public)|NOT FOR PUBLIC)|CONFIDENTIAL\b[^\n]{0,80}(?:not for (?:the )?public|do not (?:commit|publish)))/im;
const MAX_BYTES = 2 * 1024 * 1024; const MAX_DATA_URI = 2000;
const FIXTURES = Object.freeze({ // exact path -> sha256 of synthetic fixtures generated for tests
  'test/fixtures/video-inspection/audio-h264.mp4': '0aeef68ab4ec76d0ded2936927f6d0b9c80511fa7fca3ef95bbdd676490522c6', 'test/fixtures/video-inspection/mpeg4.mp4': 'e3808dc1f79c806a577852f4fc3ef927093b0ff106ec9394a9aa2be2e29d9f37', 'test/fixtures/video-inspection/rotated-h264.mp4': 'e6c3a8a01c2402e43a00fd6454991b80591048570c452ff4348de8e2b092ed7e', 'test/fixtures/video-inspection/silent-h264.mp4': '754b4da354d6852cc1eda4565514a9f6b57894f6f7f29246f5b0b59512811bb2',
});
for (const [k, v] of Object.entries(FIXTURES)) if (!/^[0-9a-f]{64}$/.test(v || '')) throw new Error('fixture pin missing or malformed: ' + k);
const sha = (b) => createHash('sha256').update(b).digest('hex');
function signature(h) { // first bytes -> kind, or null
  const s = (a, o = 0) => a.every((v, i) => h[o + i] === v); const t = (str, o = 0) => h.slice(o, o + str.length).toString('latin1') === str;
  if (t('ftyp', 4)) return 'iso-media (mp4/mov/heic/avif)'; if (s([0x50, 0x4b, 0x03, 0x04]) || s([0x50, 0x4b, 0x05, 0x06])) return 'zip/office'; if (s([0x89, 0x50, 0x4e, 0x47])) return 'png'; if (s([0xff, 0xd8, 0xff])) return 'jpeg';
  if (t('GIF8')) return 'gif'; if (t('RIFF')) return 'riff (wav/webp/avi)'; if (t('ID3') || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0)) return 'mp3'; if (t('%PDF')) return 'pdf'; if (s([0x37, 0x7a, 0xbc, 0xaf])) return '7z';
  if (t('Rar!')) return 'rar'; if (t('OggS')) return 'ogg'; if (s([0x1a, 0x45, 0xdf, 0xa3])) return 'matroska/webm'; if (t('fLaC')) return 'flac'; if (s([0x1f, 0x8b])) return 'gzip'; if (t('8BPS')) return 'psd'; if (t('BM') && h.length > 14 && h[6] === 0 && h[7] === 0) return 'bmp';
  if (s([0x49, 0x49, 0x2a, 0x00]) || s([0x4d, 0x4d, 0x00, 0x2a])) return 'tiff'; if (s([0xd0, 0xcf, 0x11, 0xe0])) return 'legacy office'; if (t('FLV')) return 'flv'; if (t('\u0000\u0000\u0001º') || t('\u0000\u0000\u0001³')) return 'mpeg';
  if (t('BZh')) return 'bzip2'; if (s([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return 'xz'; if (s([0x28, 0xb5, 0x2f, 0xfd])) return 'zstd'; if (t('SQLite format 3\u0000')) return 'sqlite'; if (t('ustar', 257)) return 'tar'; if (s([0x04, 0x22, 0x4d, 0x18])) return 'lz4';
  if (['free', 'moov', 'mdat', 'wide', 'skip', 'pnot'].some((b) => t(b, 4))) return 'iso-media (box-first mov)'; if (t('RIFX') || t('ASF ') || s([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) return 'riff/asf container'; if (s([0, 0, 1, 0, 0, 1])) return 'ico'; if (t('wOFF') || t('wOF2')) return 'woff'; if (t('MThd')) return 'midi';
  { const i = h.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04])); if (i > 0) return 'zip/office (prefixed)'; }
  return null;
}
// Unprefixed/wrapped/parametrised base64: a long run of base64 alphabet characters, or many consecutive base64-only lines, is a payload regardless of any data: URI wrapper.
function base64Payload(t) {
  if (/[A-Za-z0-9+/]{4000}/.test(t)) return true;
  let run = 0, chars = 0; for (const line of t.split(/\r?\n/)) { if (/^[A-Za-z0-9+/]{60,200}={0,2}$/.test(line)) { run++; chars += line.length; if (run >= 30 && chars >= 2000) return true; } else run = chars = 0; }
  return false;
}
function nameFindings(f) {
  const base = f.split('/').pop().replace(/[ .]+$/, ''); const segs = base.toLowerCase().split('.').slice(1); const out = [];
  const last = segs.length - 1; if (segs.some((x, i) => { const t = x.trim(); return EXT.has(t) && (i === last || !AMBIGUOUS.has(t)); })) out.push('blocked file-type in name');
  if (NAME.test(f)) out.push('private-bundle name pattern'); return out;
}
function scanFiles({ files, modeOf, read, size }) { // files: tracked paths; read(path, n) -> Buffer; size(path)
  const bad = [];
  for (const f of files) {
    const fixture = Object.hasOwn(FIXTURES, f); const reasons = [];
    if (modeOf(f) === '120000') { reasons.push('symlink'); bad.push({ file: f, reasons }); continue; }
    if (modeOf(f) === '160000') { reasons.push('submodule/gitlink (content is outside this scan)'); bad.push({ file: f, reasons }); continue; }
    if (f === '.gitattributes' || f.endsWith('/.gitattributes')) { const t = read(f, MAX_BYTES).toString('utf8'); if (/filter\s*=\s*lfs/i.test(t)) reasons.push('git-lfs attribute'); }
    const head = read(f, 512); const pointer = head.toString('utf8').startsWith('version https://git-lfs.github.com/spec'); if (pointer) reasons.push('git-lfs pointer');
    if (fixture) { const whole = read(f, MAX_BYTES * 4); if (sha(whole) !== FIXTURES[f]) reasons.push('fixture content differs from its pinned hash'); }
    else {
      reasons.push(...nameFindings(f)); const sig = signature(head); if (sig) reasons.push(`binary signature: ${sig}`);
      if (size(f) > (f === 'package-lock.json' ? 1024 * 1024 : MAX_BYTES)) reasons.push(f === 'package-lock.json' ? 'package-lock.json larger than 1 MiB' : 'file larger than 2 MiB');
      if (!sig && size(f) <= MAX_BYTES) { const t = read(f, MAX_BYTES).toString('latin1'); if (CANARY.test(t.slice(0, 4096))) reasons.push('self-labelled private/confidential file'); const m = /data:(?:image|video|audio|application)\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)/g; let x; while ((x = m.exec(t))) if (x[1].length >= MAX_DATA_URI) { reasons.push('large embedded base64 data URI'); break; } if (f !== 'package-lock.json' && base64Payload(t)) reasons.push('long base64 payload (unprefixed or wrapped)'); }
    }
    if (reasons.length) bad.push({ file: f, reasons });
  }
  return bad;
}
// Reads the STAGED BLOBS (what a commit would contain), never the working tree: `git ls-files --stage` supplies mode and object id, `git cat-file --batch-check` supplies each size BEFORE any
// content is read, and `git cat-file --batch` supplies bytes only for blobs within the read cap, in bounded batches. A working-tree copy that differs from the index can neither hide a staged leak
// nor create a false alarm. PRE-READ LIMITS (#283): a blob larger than MAX_BYTES (2 MiB; fixtures: HARD_READ_CAP 8 MiB) is never loaded whole - only a 512-byte header is read through a bounded
// `git cat-file blob` whose maxBuffer kills the child - so a 50 MiB blob is flagged from its size alone and the scanner's memory is bounded by BATCH_BYTES, not by repository size.
const HEADER_BYTES = 512; const HARD_READ_CAP = MAX_BYTES * 4; const BATCH_BYTES = 32 * 1024 * 1024; const BATCH_ENTRIES = 2000;
const realGit = (root) => (args, { input, maxBuffer, tolerateOverflow } = {}) => {
  const r = spawnSync('git', args, { cwd: root, input, maxBuffer });
  if (r.error && !(tolerateOverflow && r.error.code === 'ENOBUFS')) throw r.error;
  if (!r.error && r.status !== 0) throw new Error('git ' + args[0] + ' failed');
  return r.stdout;
};
function indexEntries(root, git = realGit(root)) {
  const raw = git(['ls-files', '-z', '--stage'], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8');
  const entries = raw.split('\0').filter(Boolean).map((l) => { const m = /^(\d{6}) ([0-9a-f]{40,64}) \d\t(.*)$/s.exec(l); if (!m) throw new Error('unparsable index entry'); return { mode: m[1], oid: m[2], file: m[3], size: 0 }; });
  const real = entries.filter((e) => e.mode !== '160000'); // gitlinks name commits in another repository: not blobs here
  if (real.length) {
    const out = git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { input: real.map((e) => e.oid).join('\n') + '\n', maxBuffer: real.length * 200 + 1024 * 1024 }).toString('latin1').split('\n');
    real.forEach((e, i) => { const h = (out[i] || '').split(' '); if (h.length !== 3 || h[1] !== 'blob' || !/^\d+$/.test(h[2])) throw new Error('unexpected object in index'); e.size = Number(h[2]); });
  }
  return entries;
}
function loadBatch(batch, git) { // returns Map file -> {mode,size,data}; data is the whole blob when small enough, else a bounded header only
  const blobs = new Map(); const whole = [];
  for (const e of batch) {
    if (e.mode === '160000') { blobs.set(e.file, { mode: e.mode, data: Buffer.alloc(0), size: 0 }); continue; }
    const cap = Object.hasOwn(FIXTURES, e.file) ? HARD_READ_CAP : MAX_BYTES;
    if (e.size <= cap) whole.push(e); else blobs.set(e.file, { mode: e.mode, size: e.size, data: git(['cat-file', 'blob', e.oid], { maxBuffer: HEADER_BYTES, tolerateOverflow: true }).subarray(0, HEADER_BYTES) });
  }
  if (whole.length) {
    const out = git(['cat-file', '--batch'], { input: whole.map((e) => e.oid).join('\n') + '\n', maxBuffer: whole.reduce((n, e) => n + e.size + 200, 1024) }); let pos = 0;
    for (const e of whole) { const nl = out.indexOf(0x0a, pos); const h = out.subarray(pos, nl).toString('latin1').split(' '); if (h.length !== 3 || h[1] !== 'blob' || Number(h[2]) !== e.size) throw new Error('unexpected object in index'); blobs.set(e.file, { mode: e.mode, size: e.size, data: out.subarray(nl + 1, nl + 1 + e.size) }); pos = nl + 1 + e.size + 1; }
  }
  return blobs;
}
function* batches(entries) { let cur = [], bytes = 0; for (const e of entries) { const b = Math.min(e.size, HARD_READ_CAP) + 200; if (cur.length && (bytes + b > BATCH_BYTES || cur.length >= BATCH_ENTRIES)) { yield cur; cur = []; bytes = 0; } cur.push(e); bytes += b; } if (cur.length) yield cur; }
function indexBlobs(root, opts = {}) { // whole-repo map with bounded data (kept for callers/tests); scanRepo uses batches to bound memory
  const git = opts.git || realGit(root); const all = new Map(); for (const b of batches(indexEntries(root, git))) for (const [k, v] of loadBatch(b, git)) all.set(k, v); return all;
}
function scanRepo(root, opts = {}) {
  const git = opts.git || realGit(root); const bad = [];
  for (const b of batches(indexEntries(root, git))) { const blobs = loadBatch(b, git); bad.push(...scanFiles({ files: [...blobs.keys()], modeOf: (f) => blobs.get(f).mode, read: (f, n) => blobs.get(f).data.subarray(0, n), size: (f) => blobs.get(f).size })); }
  return bad;
}
module.exports = { scanRepo, indexBlobs, indexEntries, HARD_READ_CAP, BATCH_BYTES, CANARY, scanFiles, signature, base64Payload, nameFindings, FIXTURES, EXT, MAX_BYTES, sha };
if (require.main === module) { const bad = scanRepo(path.join(__dirname, '..', '..')); for (const b of bad) console.error(`${b.file}: ${b.reasons.join('; ')}`); process.exitCode = bad.length ? 1 : 0; }
