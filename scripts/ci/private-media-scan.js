'use strict';
// BG-CREATIVE-INTELLIGENCE-02: guard against committing private reference/benchmark media, brand asset packs, historical archives, ledgers or any binary payload to this PUBLIC repository.
// Defence in depth over `git ls-files`: (1) any dot-separated name segment that is a media/archive/office type (case-insensitive, trailing dots/spaces ignored), (2) file CONTENT signatures
// regardless of name, (3) size ceiling, (4) symlinks, (5) Git LFS pointers and LFS attributes, (6) large embedded base64 data URIs, (7) private-bundle name patterns.
// The ONLY exemptions are exact (path, SHA-256) pairs of synthetic test fixtures: a swapped or added file is flagged even inside the fixture directory. No directory or extension is exempt.
const fs = require('node:fs'); const path = require('node:path'); const { execFileSync } = require('node:child_process'); const { createHash } = require('node:crypto');
const EXT = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mp3', 'wav', 'aac', 'flac', 'm4a', 'ogg', 'oga', 'ogv', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff', 'psd', 'ai', 'indd', 'svg', 'pdf', 'zip', '7z', 'rar', 'tar', 'tgz', 'gz', 'bz2', 'xz', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'csv', 'key', 'numbers', 'pages']);
const NAME = /(source|intelligence)[ _-]?pack|operational[ _-]?ledger|private[ _-]?historical|historical[ _-]?handoff|fonzo[ _-]?bg[ _-]?file/i;
const MAX_BYTES = 2 * 1024 * 1024; const MAX_DATA_URI = 2000;
const FIXTURES = Object.freeze({ // exact path -> sha256 of synthetic fixtures generated for tests
  'test/fixtures/video-inspection/audio-h264.mp4': '0aeef68ab4ec76d0ded2936927f6d0b9c80511fa7fca3ef95bbdd676490522c6', 'test/fixtures/video-inspection/mpeg4.mp4': 'e3808dc1f79c806a577852f4fc3ef927093b0ff106ec9394a9aa2be2e29d9f37', 'test/fixtures/video-inspection/rotated-h264.mp4': 'e6c3a8a01c2402e43a00fd6454991b80591048570c452ff4348de8e2b092ed7e', 'test/fixtures/video-inspection/silent-h264.mp4': '754b4da354d6852cc1eda4565514a9f6b57894f6f7f29246f5b0b59512811bb2',
});
const sha = (b) => createHash('sha256').update(b).digest('hex');
function signature(h) { // first bytes -> kind, or null
  const s = (a, o = 0) => a.every((v, i) => h[o + i] === v); const t = (str, o = 0) => h.slice(o, o + str.length).toString('latin1') === str;
  if (t('ftyp', 4)) return 'iso-media (mp4/mov/heic/avif)'; if (s([0x50, 0x4b, 0x03, 0x04]) || s([0x50, 0x4b, 0x05, 0x06])) return 'zip/office'; if (s([0x89, 0x50, 0x4e, 0x47])) return 'png'; if (s([0xff, 0xd8, 0xff])) return 'jpeg';
  if (t('GIF8')) return 'gif'; if (t('RIFF')) return 'riff (wav/webp/avi)'; if (t('ID3') || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0)) return 'mp3'; if (t('%PDF')) return 'pdf'; if (s([0x37, 0x7a, 0xbc, 0xaf])) return '7z';
  if (t('Rar!')) return 'rar'; if (t('OggS')) return 'ogg'; if (s([0x1a, 0x45, 0xdf, 0xa3])) return 'matroska/webm'; if (t('fLaC')) return 'flac'; if (s([0x1f, 0x8b])) return 'gzip'; if (t('8BPS')) return 'psd'; if (t('BM') && h.length > 14 && h[6] === 0 && h[7] === 0) return 'bmp';
  if (s([0x49, 0x49, 0x2a, 0x00]) || s([0x4d, 0x4d, 0x00, 0x2a])) return 'tiff'; if (s([0xd0, 0xcf, 0x11, 0xe0])) return 'legacy office'; if (t('FLV')) return 'flv'; if (t('\u0000\u0000\u0001º') || t('\u0000\u0000\u0001³')) return 'mpeg';
  return null;
}
function nameFindings(f) {
  const base = f.split('/').pop().replace(/[ .]+$/, ''); const segs = base.toLowerCase().split('.').slice(1); const out = [];
  if (segs.some((x) => EXT.has(x.trim()))) out.push('blocked file-type in name');
  if (NAME.test(f)) out.push('private-bundle name pattern'); return out;
}
function scanFiles({ files, modeOf, read, size }) { // files: tracked paths; read(path, n) -> Buffer; size(path)
  const bad = [];
  for (const f of files) {
    const fixture = Object.hasOwn(FIXTURES, f); const reasons = [];
    if (modeOf(f) === '120000') { reasons.push('symlink'); bad.push({ file: f, reasons }); continue; }
    if (f === '.gitattributes' || f.endsWith('/.gitattributes')) { const t = read(f, MAX_BYTES).toString('utf8'); if (/filter\s*=\s*lfs/i.test(t)) reasons.push('git-lfs attribute'); }
    const head = read(f, 64); const pointer = head.toString('utf8').startsWith('version https://git-lfs.github.com/spec'); if (pointer) reasons.push('git-lfs pointer');
    if (fixture) { const whole = read(f, MAX_BYTES * 4); if (FIXTURES[f] === null ? false : sha(whole) !== FIXTURES[f]) reasons.push('fixture content differs from its pinned hash'); }
    else {
      reasons.push(...nameFindings(f)); const sig = signature(head); if (sig) reasons.push(`binary signature: ${sig}`);
      if (size(f) > MAX_BYTES && f !== 'package-lock.json') reasons.push('file larger than 2 MiB');
      if (!sig && size(f) <= MAX_BYTES) { const t = read(f, MAX_BYTES).toString('latin1'); const m = /data:(?:image|video|audio|application)\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)/g; let x; while ((x = m.exec(t))) if (x[1].length >= MAX_DATA_URI) { reasons.push('large embedded base64 data URI'); break; } }
    }
    if (reasons.length) bad.push({ file: f, reasons });
  }
  return bad;
}
function scanRepo(root) {
  const entries = execFileSync('git', ['ls-files', '-z', '--stage'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean).map((l) => { const m = /^(\d{6}) [0-9a-f]+ \d\t(.*)$/s.exec(l); return { mode: m[1], file: m[2] }; });
  const modes = new Map(entries.map((e) => [e.file, e.mode]));
  const read = (f, n) => { const fd = fs.openSync(path.join(root, f), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); try { const b = Buffer.alloc(Math.min(n, fs.fstatSync(fd).size)); fs.readSync(fd, b, 0, b.length, 0); return b; } finally { fs.closeSync(fd); } };
  return scanFiles({ files: entries.map((e) => e.file), modeOf: (f) => modes.get(f), read, size: (f) => fs.lstatSync(path.join(root, f)).size });
}
module.exports = { scanRepo, scanFiles, signature, nameFindings, FIXTURES, EXT, MAX_BYTES, sha };
if (require.main === module) { const bad = scanRepo(path.join(__dirname, '..', '..')); for (const b of bad) console.error(`${b.file}: ${b.reasons.join('; ')}`); process.exitCode = bad.length ? 1 : 0; }
