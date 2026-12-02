'use strict';
// Test support (lane H): the REAL CustomerMediaIntakeService driven over a tiny in-memory stand-in for its transactional pool and a
// synthetic private object store. No SQL engine, no network. The pool understands only the exact statements the service issues
// (anything else throws), and its membership check consults the same workspace registry the HTTP layer uses, so cross-tenant denial is real.
const { createHash } = require('node:crypto');
const { CustomerMediaIntakeService } = require('../../../src/media-intake/service');

function syntheticPng(seed) { // minimal PNG-signature blob; the intake only checks the signature and a SHA-256, never decodes it.
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from(`synthetic-acc01-${seed}`.padEnd(48, '.'))]);
}

function createIntakeWorld({ workspaces, now, idFactory }) {
  const intakes = new Map(); const mediaAssets = new Map(); const audit = []; const objects = new Map(); const statements = [];
  const authorise = (actorId, tenant, project, brand, write) => {
    for (const w of workspaces.workspaces.get(actorId) || []) {
      if (w.tenant_id === tenant && w.project_id === project && w.brand_id === brand && (!write || w.membership_role === 'owner')) return [{ role: w.membership_role }];
    }
    return [];
  };
  const res = (rows) => ({ rows: rows.map((r) => structuredClone(r)), rowCount: rows.length });
  const client = {
    async query(sql, p = []) {
      statements.push(sql.slice(0, 60));
      if (sql.includes('from pg_class')) return res(p[0].map((relname) => ({ relname, relkind: 'r', relrowsecurity: true, exposed: false })));
      if (sql.includes('from pg_trigger')) return res(p[0].map((tgname) => ({ tgname, relname: tgname.includes('audit') ? 'customer_media_intake_audit' : 'customer_media_intakes' })));
      if (sql.includes('tenant_memberships')) return res(authorise(p[0], p[1], p[2], p[3], p[4]));
      if (sql.includes('pg_advisory_xact_lock')) return res([]);
      if (sql.includes('idempotency_key=$4')) return res([...intakes.values()].filter((r) => r.tenant_id === p[0] && r.project_id === p[1] && r.created_by === p[2] && r.idempotency_key === p[3]));
      if (sql.includes('count(*)::int n from customer_media_intakes')) return res([{ n: [...intakes.values()].filter((r) => r.tenant_id === p[0] && r.project_id === p[1] && ['initiated', 'quarantined'].includes(r.state)).length }]);
      if (sql.startsWith('insert into customer_media_intakes(')) {
        const cols = sql.slice(sql.indexOf('(') + 1, sql.indexOf(')')).split(','); const ph = sql.slice(sql.indexOf('values(') + 7, sql.indexOf(') returning')).split(',');
        const r = {}; cols.forEach((c, i) => { r[c] = p[Number(ph[i].slice(1)) - 1]; }); r.state = 'initiated'; intakes.set(r.asset_id, r); return res([r]);
      }
      if (sql.startsWith('insert into customer_media_intake_audit')) { audit.push({ asset_id: p[1], event_type: p[3] }); return res([]); }
      if (sql.includes('from customer_media_intakes where asset_id=$1 and tenant_id=$2')) { const r = intakes.get(p[0]); return res(r && r.tenant_id === p[1] && r.project_id === p[2] && r.brand_id === p[3] ? [r] : []); }
      if (sql.startsWith("update customer_media_intakes set state='quarantined'")) { const r = intakes.get(p[0]); Object.assign(r, { state: 'quarantined', generation: p[1], sha256: p[2], updated_at: p[3] }); return res([r]); }
      if (sql.startsWith('update customer_media_intakes set state=$2,inspection=$3')) { const r = intakes.get(p[0]); Object.assign(r, { state: p[1], inspection: p[2], updated_at: p[3] }); return res([r]); }
      if (sql.startsWith('update customer_media_intakes set state=$2,updated_at=$3')) { const r = intakes.get(p[0]); Object.assign(r, { state: p[1], updated_at: p[2] }); return res([r]); }
      if (sql.startsWith('select i.* from customer_media_intakes i join media_assets a')) { const rows = [...intakes.values()].filter((r) => r.tenant_id === p[0] && r.project_id === p[1] && r.brand_id === p[2] && r.state === 'ready' && mediaAssets.get(r.asset_id)?.status === 'active' && (!p[3] || r.asset_id > p[3])).sort((a, b) => (a.asset_id < b.asset_id ? -1 : 1)).slice(0, p[4]); return res(rows); }
      if (sql.startsWith('insert into media_assets')) { mediaAssets.set(p[0], { asset_id: p[0], media_kind: p[4], allowed_uses: p[12], status: 'active' }); return res([]); }
      if (sql.startsWith('select media_kind from media_assets')) { const a = mediaAssets.get(p[0]); return res(a && a.status === 'active' && a.allowed_uses.includes(p[1]) ? [{ media_kind: a.media_kind }] : []); }
      if (sql.startsWith('update media_assets set status=$2')) { const a = mediaAssets.get(p[0]); if (a) a.status = p[1]; return res([]); }
      if (sql.startsWith("select 1 from media_assets where asset_id=$1 and status='active'")) { const a = mediaAssets.get(p[0]); return res(a && a.status === 'active' ? [{ '?column?': 1 }] : []); }
      throw new Error(`acc01 intake pool: unexpected statement: ${sql.slice(0, 90)}`);
    },
  };
  const storage = {
    bucket: 'synthetic-private-media',
    async putImmutableObject({ key, data, mimeType }) { if (objects.has(key)) throw new Error('exists'); objects.set(key, { data: Buffer.from(data), mimeType }); },
    async statPreview({ key }) { const o = objects.get(key); if (!o) throw new Error('missing'); return { size: o.data.length, mimeType: o.mimeType, generation: '1' }; },
    async openPreview({ key }) { const o = objects.get(key); return new Response(o.data, { status: 200, headers: { 'content-length': String(o.data.length), 'content-type': o.mimeType } }); },
  };
  const inspector = { async inspect({ sha256, content_type }) { return { clean: true, sha256, content_type, engine: 'synthetic-inspector', policy_version: 'synthetic-inspection.v1', width: 1080, height: 1080 }; } };
  const service = new CustomerMediaIntakeService({
    billingRepository: { withTransaction: (fn) => fn(client) }, storage, inspector, enabled: true, now,
    rightsPolicy: { version: 'synthetic-rights.v1', statement: 'Synthetic attestation: I hold the rights to use this fixture.', allowed_uses: ['campaign.preview', 'image.generate.reference'] },
  });
  // Origin of asset ids: the service uses randomUUID internally; the harness records them in order and reports them (they are not part of the determinism hash).
  async function ingest(actor, scope, { filename, seed, idempotency_key, ...rights }) {
    const bytes = syntheticPng(seed);
    const initiated = await service.initiate(actor, { ...scope, filename, content_type: 'image/png', bytes: bytes.length, rights_confirmed: true, idempotency_key, ...rights });
    await service.upload(actor, initiated.asset_id, scope, bytes, 'image/png');
    const ready = await service.complete(actor, initiated.asset_id, scope);
    return { asset_id: initiated.asset_id, initiated, ready, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  return { service, ingest, intakes, mediaAssets, audit, objects, statements, syntheticPng, idFactory };
}
module.exports = { createIntakeWorld, syntheticPng };
