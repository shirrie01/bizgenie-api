'use strict';
// Quality record storage. Records are append-only and immutable; replaying the same (revision, record_sha256) returns the existing row.
const SCOPE_KEYS = ['tenant_id', 'project_id', 'brand_id', 'campaign_id', 'content_item_id', 'variant_id'];
const scopeOf = (r) => SCOPE_KEYS.map((k) => r[k]);
class InMemoryQualityRepository {
  constructor() { this.rows = []; }
  async insert(record) {
    const dup = this.rows.find((r) => r.revision_id === record.revision_id && r.record_sha256 === record.record_sha256 && scopeOf(r).join('|') === scopeOf(record).join('|'));
    if (dup) return structuredClone(dup);
    this.rows.push(structuredClone(record)); return structuredClone(record);
  }
  async listByRevision(scope, revisionId) { return this.rows.filter((r) => r.revision_id === revisionId && SCOPE_KEYS.every((k) => r[k] === scope[k])).map((r) => structuredClone(r)); }
}
const fromRow = (row) => ({ ...row, created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at });
// pg Pool (or client) connected as the runtime role; the table grants only select and insert. Every read is scoped by the full tenant tuple.
class PostgresQualityRepository {
  constructor({ pool } = {}) { if (!pool || typeof pool.query !== 'function') throw new TypeError('QUALITY_POOL_REQUIRED'); this.pool = pool; }
  async insert(r) {
    const cols = [...SCOPE_KEYS, 'revision_id', 'record_id', 'subject_fingerprint', 'policy_version', 'policy_sha256', 'criteria', 'record_sha256', 'created_at'];
    const vals = [...scopeOf(r), r.revision_id, r.record_id, r.subject_fingerprint, r.policy_version, r.policy_sha256, JSON.stringify(r.criteria), r.record_sha256, r.created_at];
    const ins = await this.pool.query(`insert into public.creative_quality_records(${cols.join(',')}) values(${cols.map((c, i) => (c === 'criteria' ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(',')}) on conflict(revision_id,record_sha256) do nothing returning *`, vals);
    if (ins.rows[0]) return fromRow(ins.rows[0]);
    const ex = await this.pool.query(`select * from public.creative_quality_records where revision_id=$1 and record_sha256=$2 and ${SCOPE_KEYS.map((k, i) => `${k}=$${i + 3}`).join(' and ')}`, [r.revision_id, r.record_sha256, ...scopeOf(r)]);
    if (!ex.rows[0]) throw new Error('QUALITY_RECORD_CONFLICT');
    return fromRow(ex.rows[0]);
  }
  async listByRevision(scope, revisionId) {
    const res = await this.pool.query(`select * from public.creative_quality_records where revision_id=$1 and ${SCOPE_KEYS.map((k, i) => `${k}=$${i + 2}`).join(' and ')} order by created_at,record_id`, [revisionId, ...scopeOf(scope)]);
    return res.rows.map(fromRow);
  }
}
module.exports = { SCOPE_KEYS, InMemoryQualityRepository, PostgresQualityRepository };
