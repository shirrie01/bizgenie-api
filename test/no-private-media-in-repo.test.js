'use strict';
// BG-CREATIVE-INTELLIGENCE-02: private reference and benchmark media, brand asset packs, historical archives and ledgers must never be committed to this PUBLIC repository.
// This guard fails the build if a tracked file has a media/archive/office extension outside the small allow-list of synthetic test fixtures, or if a tracked file is unusually large.
const assert = require('node:assert/strict'); const { test } = require('node:test'); const { execFileSync } = require('node:child_process'); const path = require('node:path');
const BLOCKED = /\.(mp4|mov|m4v|webm|mkv|avi|mp3|wav|aac|flac|m4a|jpe?g|png|gif|webp|heic|tiff?|psd|ai|indd|svg|pdf|zip|7z|rar|tar|tgz|gz|docx?|xlsx?|pptx?|csv)$/i;
const ALLOWED = [/^test\/fixtures\/video-inspection\//, /^docs\/evidence\//, /^site\//, /^public\//, /^docs\/.*\.(svg|png)$/i, /\.csv$/i];
const MAX_BYTES = 2 * 1024 * 1024;
test('no private media, archives or office files are tracked outside the synthetic-fixture allow-list', () => {
  const root = path.join(__dirname, '..'); const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const offenders = files.filter((f) => BLOCKED.test(f) && !ALLOWED.some((a) => a.test(f)));
  assert.deepEqual(offenders, [], `private-looking media/archive files are tracked: ${offenders.slice(0, 10).join(', ')}`);
  const fs = require('node:fs'); const big = files.filter((f) => { try { return fs.statSync(path.join(root, f)).size > MAX_BYTES && !/^package-lock\.json$/.test(f); } catch { return false; } });
  assert.deepEqual(big, [], `unusually large tracked files (>2 MiB): ${big.slice(0, 10).join(', ')}`);
});
test('the guard recognises the extensions it exists to block', () => { for (const f of ['x.mp4', 'a/b.MOV', 'logo.psd', 'pack.zip', 'ledger.xlsx', 'brief.docx', 'poster.pdf', 'clip.webm', 'ref.jpg']) assert.ok(BLOCKED.test(f), f); assert.ok(!BLOCKED.test('src/a.js')); });
