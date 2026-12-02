'use strict';
// Synthetic in-memory stand-in for the transactional pool used by CustomerMediaIntakeService (no database, no network).
const { createHash } = require('node:crypto');
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(24, 1)]);
const actor = { kind: 'customer', auth_user_id: '11111111-1111-4111-8111-111111111111' };
const scope = { tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a' };

function harness({ row = null } = {}) {
  const log = { inserts: [], assets: [] }; let stored = row;
  const client = {
    async query(sql, params = []) {
      if (sql.includes('from pg_class')) return { rows: params[0].map((relname) => ({ relname, relkind: 'r', relrowsecurity: true, exposed: false })), rowCount: params[0].length };
      if (sql.includes('from pg_trigger')) return { rows: [{ tgname: 'customer_media_intake_guard', relname: 'customer_media_intakes' }, { tgname: 'customer_media_intake_audit_immutable', relname: 'customer_media_intake_audit' }], rowCount: 2 };
      if (sql.includes('tenant_memberships')) return { rows: [{ role: 'owner' }], rowCount: 1 };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [], rowCount: 0 };
      if (sql.includes('idempotency_key=$4')) return { rows: [], rowCount: 0 };
      if (sql.includes('count(*)')) return { rows: [{ n: 0 }], rowCount: 1 };
      if (sql.startsWith('insert into customer_media_intakes')) {
        log.inserts.push({ sql, params });
        const cols = sql.slice(sql.indexOf('(') + 1, sql.indexOf(')')).split(',');
        const ph = sql.slice(sql.indexOf('values(') + 7, sql.indexOf(') returning')).split(',');
        const r = {}; cols.forEach((c, i) => { r[c] = params[Number(ph[i].slice(1)) - 1]; });
        r.state = 'initiated'; stored = r; return { rows: [r], rowCount: 1 };
      }
      if (sql.startsWith('insert into media_assets')) { log.assets.push(params); return { rows: [], rowCount: 1 }; }
      if (sql.startsWith('update customer_media_intakes set state=$2,inspection')) { stored = { ...stored, state: params[1], inspection: params[2] }; return { rows: [stored], rowCount: 1 }; }
      if (sql.startsWith('insert into customer_media_intake_audit')) return { rows: [], rowCount: 1 };
      if (sql.includes('from customer_media_intakes where asset_id=$1')) return stored ? { rows: [stored], rowCount: 1 } : { rows: [], rowCount: 0 };
      if (sql.includes('select media_kind from media_assets')) return { rows: [{ media_kind: 'image' }], rowCount: 1 };
      throw new Error('unexpected query: ' + sql.slice(0, 80));
    },
  };
  const storage = {
    bucket: 'private-media',
    putImmutableObject: async () => undefined,
    statPreview: async () => ({ size: png.length, mimeType: 'image/png', generation: '1' }),
    openPreview: async () => new Response(png, { status: 200, headers: { 'content-length': String(png.length), 'content-type': 'image/png' } }),
  };
  return { log, client, storage, billing: { withTransaction: (fn) => fn(client) } };
}
const readyRow = (patch = {}) => ({ asset_id: '22222222-2222-4222-8222-222222222222', ...scope, created_by: actor.auth_user_id, filename: 'a.png', content_type: 'image/png', declared_bytes: png.length, storage_key: 'k', rights_policy_version: 'v1', state: 'ready', generation: '1', sha256: createHash('sha256').update(png).digest('hex'), created_at: '2026-12-01T00:00:00Z', ...patch });
module.exports = { harness, readyRow, actor, scope, png };
