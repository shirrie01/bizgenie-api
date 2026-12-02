'use strict';
// Source-level checks on the DRAFT C5 migration (never applied here). The disposable-PostgreSQL behaviour tests live in acc01-c-intake-rights.postgres.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const dir = path.join(__dirname, '../supabase/migrations');
const files = fs.readdirSync(dir).filter((f) => /^20261205\d*_extend_customer_media_intakes\.sql$/.test(f));
test('exactly one C5 migration exists in the lane C range and sorts after every earlier migration', () => { assert.equal(files.length, 1); const all = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort(); assert.ok(all.indexOf(files[0]) >= all.filter((f) => f < '20261205').length); });
test('it is additive only: nullable columns, no defaults, no data rewrite, no RLS/grant change, rollback note present', () => {
  const sql = fs.readFileSync(path.join(dir, files[0]), 'utf8'); const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').toLowerCase();
  for (const c of ['source_kind', 'rights_basis', 'use_scope', 'people_present', 'consent_ref', 'licence_ref', 'retention_class', 'expires_at']) assert.match(code, new RegExp(`add column ${c} `), c);
  assert.equal((code.match(/add column/g) || []).length, 8);
  for (const bad of [/\bnot null\b(?![^;]*is not null)/, /\bdefault\b/, /\bupdate\b/, /\bdelete\b/, /\btruncate\b/, /\bdrop\b/, /disable row level security/, /\bgrant\b/, /\brevoke\b/, /create policy/]) assert.doesNotMatch(code.replace(/is not null|is not true/g, ''), bad, String(bad));
  assert.match(sql, /ROLLBACK NOTE/); assert.match(sql, /never applied/i);
});
