'use strict';
// Quality record storage. Records are append-only and immutable; replaying the same (revision, record_sha256) returns the existing row.
const SCOPE_KEYS = ['tenant_id', 'project_id', 'brand_id', 'campaign_id', 'content_item_id', 'variant_id'];
// M-B2: bounded rows per revision (each distinct evidence variation is a new immutable row). Replays of an existing record still succeed at the cap.
const MAX_RECORDS_PER_REVISION = 100;
const scopeOf = (r) => SCOPE_KEYS.map((k) => r[k]);
class InMemoryQualityRepository {
  constructor({ maxPerRevision = MAX_RECORDS_PER_REVISION } = {}) { this.rows = []; this.max = maxPerRevision; }
  async insert(record) {
    const dup = this.rows.find((r) => r.revision_id === record.revision_id && r.record_sha256 === record.record_sha256 && scopeOf(r).join('|') === scopeOf(record).join('|'));
    if (dup) return structuredClone(dup);
    if (this.rows.filter((r) => r.revision_id === record.revision_id && scopeOf(r).join('|') === scopeOf(record).join('|')).length >= this.max) throw new Error('QUALITY_RECORD_LIMIT');
    this.rows.push(structuredClone(record)); return structuredClone(record);
  }
  async listByRevision(scope, revisionId) { return this.rows.filter((r) => r.revision_id === revisionId && SCOPE_KEYS.every((k) => r[k] === scope[k])).map((r) => structuredClone(r)); }
}
const fromRow = (row) => ({ ...row, created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at });
// pg Pool (or client) connected as the runtime role; the table grants only select and insert. Every read is scoped by the full tenant tuple.
class PostgresQualityRepository {
  constructor({ pool, maxPerRevision = MAX_RECORDS_PER_REVISION } = {}) { this.max = maxPerRevision; if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') throw new TypeError('QUALITY_POOL_REQUIRED'); /* connect() is mandatory: every statement runs in a scoped transaction (fail closed, no single-statement fallback) */ this.pool = pool; }
  // Defence in depth for tenant isolation (migration 20261209): the runtime role's row-level-security policies only match rows whose tenant/project/brand equal these transaction-local settings.
  // Unset or empty settings match nothing. The server, not the customer, supplies the scope; a role that can set its own settings is still a trusted server component (see the migration header).
  async _scoped(scope, fn) {
    const t = scope && scope.tenant_id, p = scope && scope.project_id, b = scope && scope.brand_id;
    for (const v of [t, p, b]) if (typeof v !== 'string' || v.length === 0) throw new Error('QUALITY_SCOPE_REQUIRED');
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('bizgenie.quality_tenant_id',$1,true), set_config('bizgenie.quality_project_id',$2,true), set_config('bizgenie.quality_brand_id',$3,true)", [t, p, b]);
      const out = await fn(client); await client.query('commit'); return out;
    } catch (e) { try { await client.query('rollback'); } catch { /* connection already unusable */ } throw e; } finally { client.release(); }
  }
  async insert(r) {
    // INFO-5: the cap is count-then-insert, so concurrent inserts would overshoot at READ COMMITTED. The insert runs in a scoped transaction that first takes a per-(tenant,revision) advisory lock;
    // the second writer then waits, and its insert statement (new snapshot) sees the first writer's committed row.
    return this._scoped(r, async (client) => {
      await client.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`quality-cap|${r.tenant_id}|${r.revision_id}`]);
      return this._insert(client, r);
    });
  }
  async _insert(db, r) {
    // FD-09/FD-08: evidence_expires_at and roster_sha256 exist only after the 20261208 draft migration; they are written when the record carries them.
    const extra = ['evidence_expires_at', 'roster_sha256'].filter((k) => r[k] !== undefined && r[k] !== null);
    const cols = [...SCOPE_KEYS, 'revision_id', 'record_id', 'subject_fingerprint', 'policy_version', 'policy_sha256', 'criteria', 'record_sha256', 'created_at', ...extra];
    const cast = { evidence_expires_at: '::timestamptz', campaign_id: '::uuid', content_item_id: '::uuid', variant_id: '::uuid', revision_id: '::uuid', record_id: '::uuid', criteria: '::jsonb', created_at: '::timestamptz' };
    const vals = [...scopeOf(r), r.revision_id, r.record_id, r.subject_fingerprint, r.policy_version, r.policy_sha256, JSON.stringify(r.criteria), r.record_sha256, r.created_at, ...extra.map((k) => r[k])];
    const n = vals.length; const scopeSql = SCOPE_KEYS.map((k, i) => `${k}=$${i + 1}${cast[k] || ''}`).join(' and ');
    const ins = await db.query(`insert into public.creative_quality_records(${cols.join(',')}) select ${cols.map((c, i) => `$${i + 1}${cast[c] || ''}`).join(',')} where (select count(*) from public.creative_quality_records where revision_id=$${SCOPE_KEYS.length + 1}::uuid and ${scopeSql}) < $${n + 1} on conflict(revision_id,record_sha256) do nothing returning *`, [...vals, this.max]);
    if (ins.rows[0]) return fromRow(ins.rows[0]);
    const ex = await db.query(`select * from public.creative_quality_records where revision_id=$1 and record_sha256=$2 and ${SCOPE_KEYS.map((k, i) => `${k}=$${i + 3}`).join(' and ')}`, [r.revision_id, r.record_sha256, ...scopeOf(r)]);
    if (ex.rows[0]) return fromRow(ex.rows[0]);
    throw new Error('QUALITY_RECORD_LIMIT');
  }
  async listByRevision(scope, revisionId) {
    const res = await this._scoped(scope, (db) => db.query(`select * from public.creative_quality_records where revision_id=$1 and ${SCOPE_KEYS.map((k, i) => `${k}=$${i + 2}`).join(' and ')} order by created_at,record_id`, [revisionId, ...scopeOf(scope)]));
    return res.rows.map(fromRow);
  }
}
module.exports = { MAX_RECORDS_PER_REVISION, SCOPE_KEYS, InMemoryQualityRepository, PostgresQualityRepository };
