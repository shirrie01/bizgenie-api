const assert = require('node:assert/strict'); const { describe, it } = require('node:test'); const fs = require('node:fs');
const dir = 'supabase/migrations'; const f = fs.readdirSync(dir).find((n) => /^20261209\d*_scope_creative_quality_records_rls\.sql$/.test(n));
const sql = fs.readFileSync(`${dir}/${f}`, 'utf8'); const code = sql.replace(/--.*$/gm, '');
describe('BG-ACC-02 quality-records tenant-scoped RLS draft (source checks)', () => {
  it('exists after the evidence-expiry draft, is policy-only and not a using(true)/with check(true) policy', () => {
    assert.ok(f > fs.readdirSync(dir).find((n) => /^20261208/.test(n)));
    assert.ok(!/using\s*\(\s*true\s*\)/i.test(code)); assert.ok(!/with\s+check\s*\(\s*true\s*\)/i.test(code));
    assert.ok(!/\b(create\s+table|alter\s+table[^;]*\b(add|drop)\s+column|\bgrant\b|truncate|delete\s+from)\b/i.test(code), 'policy-only: no tables, columns, grants or data changes');
  });
  it('scopes select and insert by tenant, project and brand settings with empty-string treated as unset (fail closed)', () => {
    for (const k of ['quality_tenant_id', 'quality_project_id', 'quality_brand_id']) assert.ok(code.includes(`current_setting('bizgenie.${k}', true)`));
    assert.equal((code.match(/nullif\(current_setting/g) || []).length, 6);
    assert.match(code, /for select to bizgenie_creative_quality_runtime/); assert.match(code, /for insert to bizgenie_creative_quality_runtime/);
  });
  it('documents the residual risk and a rollback that warns about reintroducing using(true)', () => {
    assert.match(sql, /RESIDUAL RISK/); assert.match(sql, /ROLLBACK NOTE/); assert.match(sql, /REINTRODUCES cross-tenant read exposure/);
  });
  it('the superseded draft and its siblings carry corrected, ordered rollback instructions', () => {
    const g = (p) => fs.readFileSync(`${dir}/${fs.readdirSync(dir).find((n) => n.startsWith(p))}`, 'utf8');
    assert.match(g('20261204'), /revoke usage on schema public from bizgenie_creative_quality_runtime/); assert.match(g('20261204'), /IRREVERSIBLY DELETES EVERY QUALITY RECORD/); assert.match(g('20261204'), /SUPERSEDED by 20261209/);
    assert.match(g('20261206'), /RESTORE protect_media_asset_authority\(\)[\s\S]*BEFORE dropping the column/); assert.match(g('20261207'), /IRREVERSIBLY DESTROY THE PROVENANCE AND DELETION-TOMBSTONE AUDIT TRAIL/);
    assert.match(g('20261208'), /DISCARDS recorded evidence expiry/);
  });
});
