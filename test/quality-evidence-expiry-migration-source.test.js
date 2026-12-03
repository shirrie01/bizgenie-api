const assert = require('node:assert/strict'); const { test } = require('node:test'); const fs = require('node:fs');
const names = fs.readdirSync('supabase/migrations'); const file = names.find((f) => /^20261208\d*_add_quality_evidence_expiry_and_roster_digest\.sql$/.test(f));
test('FD-08/FD-09 draft migration: in lane B-2 range 20261208*, additive, not applied, grants nothing, no default lifetime', () => {
  assert.ok(file); const s = fs.readFileSync(`supabase/migrations/${file}`, 'utf8'); const code = s.replace(/^--.*$/gm, '');
  assert.match(s, /NOT APPLIED/); assert.match(s, /Rollback note/); assert.match(s, /^begin;$/m); assert.match(s, /^commit;$/m);
  assert.match(code, /alter table public\.creative_quality_records\s+add column evidence_expires_at timestamptz,\s+add column roster_sha256 text/);
  assert.doesNotMatch(code, /add column[^,;]*not null/i, 'both columns are nullable so existing rows stay valid'); assert.doesNotMatch(code, /add column[^,;]*\bdefault\b/i, 'no default lifetime: durations are not approved');
  assert.match(code, /roster_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/); assert.match(code, /evidence_expires_at > created_at/);
  assert.doesNotMatch(code, /\b(grant|revoke|create role|create policy|drop table|truncate|delete from|update public|insert into)\b/i);
  assert.match(code, /creative_quality_records is missing: apply 20261204090000 first/);
});
test('the quality draft migrations keep strictly increasing, distinct timestamps and only lane ranges are used by this lane', () => {
  const mine = names.filter((f) => /^20261208/.test(f)); assert.deepEqual(mine, [file]); assert.ok(names.indexOf(file) > names.findIndex((f) => /^20261204090000_/.test(f)));
});
