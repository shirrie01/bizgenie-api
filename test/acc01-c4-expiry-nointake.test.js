'use strict';
// BG-ACCELERATION-01 lane C-4 (R3 open items): (a) expired reference assets must not look usable in preview()/list(); (b) assets with NO
// customer_media_intakes row release as *.generate.reference only when platform generated or flagged by an approved internal path.
// Synthetic fakes only. The real-SQL twin runs in the gated postgres test (acc01-c-intake-rights.postgres.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { CustomerMediaIntakeService } = require('../src/media-intake/service');
const { InMemoryMediaAssetRepository, RightsAwareMediaReferenceLoader, objectKey } = require('../src/media');
const { PostgresMediaAssetRepository } = require('../src/media/repository');
const { CustomerReferenceImageService } = require('../src/media/customerReferenceImageService');
const { PostgresGenerationQuoteService } = require('../src/generation-quotes/service');
const { decideRelease, decideNoIntakeRelease, isExpired, releaseSql, noIntakeReleaseSql, displayableSql, expiredSql, providerReleaseSql, NO_INTAKE_ROW } = require('../src/reference-studio/referenceGuard');
const { autoStamp } = require('./helpers/acc02-stamp');
const { harness, readyRow, actor, scope, png } = require('./helpers/acc01-intake-fake');

const NOW = new Date('2026-12-02T12:00:00.000Z'), at = (ms) => new Date(NOW.getTime() + ms);
const ID = readyRow().asset_id, GEN = 'image.generate.reference', VID = 'video.generate.reference';
const USES = ['campaign.preview', GEN, VID];
const assetOf = (id, patch = {}) => ({ asset_id: id, tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id, source_kind: 'reference', media_kind: 'image', storage_bucket: 'media-bucket',
  storage_key: objectKey({ tenantId: scope.tenant_id, projectId: scope.project_id, mediaKind: 'image', assetId: id, extension: 'png' }), mime_type: 'image/png', allowed_uses: USES, status: 'active', created_at: NOW.toISOString(), ...patch });
const generated = (id) => { const { brand_id, ...a } = assetOf(id, { source_kind: 'generated', generation_job_id: 'job_1', generation_id: 'gen_1' }); return a; };
const req = (id = ID, right = GEN) => ({ asset_id: id, tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id, required_right: right });
const intakeRow = (patch = {}) => ({ ...scope, state: 'ready', rights_basis: 'owned', people_present: false, ...patch });
const mkLoader = (repository) => { const reads = []; return { reads, loader: new RightsAwareMediaReferenceLoader({ repository, storage: { bucket: 'media-bucket', download: async (x) => { reads.push(x); return png; } }, delivery: 'bytes', now: () => NOW }) }; };

test('isExpired is the single strict predicate: the exact instant is expired; bad values fail closed', () => {
  assert.equal(isExpired(null, NOW), false); assert.equal(isExpired(undefined, NOW), false);
  assert.equal(isExpired(at(1), NOW), false); assert.equal(isExpired(at(0), NOW), true); assert.equal(isExpired(at(-1), NOW), true);
  assert.equal(isExpired(at(0).toISOString(), NOW), true); assert.equal(isExpired('not a date', NOW), true); assert.equal(isExpired(at(1), new Date(NaN)), true); assert.equal(isExpired(at(1), '2026'), true);
  for (const ms of [1, 0, -1]) assert.equal(decideRelease({ asset: { tenant_id: 't', state: 'ready', people_present: false, rights_basis: 'owned', expires_at: at(ms) }, destination: { kind: 'tenant_member', tenant_id: 't' }, now: NOW }).allowed, !isExpired(at(ms), NOW));
});

test('decideNoIntakeRelease: generated or approved-internal only for a generate right; other rights unchanged; everything else fails closed', () => {
  const a = (p) => ({ tenant_id: 't', source_kind: 'reference', ...p });
  for (const right of [GEN, VID]) {
    assert.equal(decideNoIntakeRelease({ asset: a({ source_kind: 'generated' }), requiredRight: right }).allowed, true);
    assert.equal(decideNoIntakeRelease({ asset: a({ internal_release_path: 'platform_reference_ingest' }), requiredRight: right }).allowed, true);
    for (const bad of [a({}), a({ internal_release_path: 'anything_else' }), a({ internal_release_path: null }), a({ internal_release_path: '' }), a({ source_kind: 'mystery' }), a({ source_kind: 'generated_by_user' })]) assert.deepEqual(decideNoIntakeRelease({ asset: bad, requiredRight: right }), { allowed: false, reason: NO_INTAKE_ROW }, JSON.stringify(bad));
  }
  assert.equal(decideNoIntakeRelease({ asset: a({}), requiredRight: 'campaign.preview' }).allowed, true, 'not provider egress: unchanged');
  assert.equal(decideNoIntakeRelease({ asset: null, requiredRight: GEN }).allowed, false); assert.equal(decideNoIntakeRelease({ asset: {}, requiredRight: GEN }).allowed, false);
  assert.equal(decideNoIntakeRelease({ asset: a({}), requiredRight: undefined }).allowed, true); // no generate right requested -> not constrained here (the loader always passes one)
});

test('(b) loader end to end: a reference asset claiming generate.reference with no intake row is denied with the generic code and no byte read; flagged and generated assets still load', async () => {
  const cases = [
    ['unflagged reference, no intake', assetOf(ID), false], ['unknown internal path', assetOf(ID, { allowed_uses: USES }), false],
    ['approved internal path', assetOf(ID, { internal_release_path: 'platform_reference_ingest' }), true], ['platform generated', generated(ID), true],
  ];
  for (const right of [GEN, VID]) for (const [label, asset, ok] of cases) {
    const repository = autoStamp(new InMemoryMediaAssetRepository()); await repository.create(asset); const { loader, reads } = mkLoader(repository);
    if (ok) { assert.deepEqual((await loader.load({ ...req(), required_right: right, ...(asset.source_kind === 'generated' ? { brand_id: undefined } : {}) })).data, png, label); }
    else { await assert.rejects(loader.load(req(ID, right)), { code: 'MEDIA_ASSET_NOT_AVAILABLE' }, label); assert.equal(reads.length, 0); }
  }
  // no existence oracle: the denial is the same error as a nonexistent asset
  const repository = new InMemoryMediaAssetRepository(); await repository.create(assetOf(ID)); const { loader } = mkLoader(repository);
  const denied = await loader.load(req()).catch((e) => e), missing = await loader.load(req('33333333-3333-4333-8333-333333333333')).catch((e) => e);
  assert.equal(denied.code, missing.code); assert.equal(denied.message, missing.message); assert.equal(denied.status, missing.status);
  // a generate-claiming asset requested only for campaign.preview (not provider egress) is unchanged
  assert.equal((await repository.findAuthorizedReference({ assetId: ID, tenantId: scope.tenant_id, projectId: scope.project_id, brandId: scope.brand_id, requiredRight: 'campaign.preview', now: NOW })).asset_id, ID);
  // an intake row still wins over the flag: a reference_only intake on a flagged asset is denied
  const both = autoStamp(new InMemoryMediaAssetRepository()); await both.create(assetOf(ID, { internal_release_path: 'platform_reference_ingest' })); both.setIntake(ID, intakeRow({ use_scope: 'reference_only' }));
  await assert.rejects(mkLoader(both).loader.load(req()), { code: 'MEDIA_ASSET_NOT_AVAILABLE' });
});

test('(b) customerReferenceImageService output (no intake row, advertises generate rights) is denied by the loader (not mounted anywhere; fail closed if it ever is)', async () => {
  const repository = new InMemoryMediaAssetRepository(); const stored = [];
  const svc = new CustomerReferenceImageService({ repository, storage: { bucket: 'media-bucket', putObject: async (x) => { stored.push(x); return { byteSize: png.length }; }, delete: async () => undefined }, scanImage: async () => true, decodeImage: async () => true, now: () => NOW });
  const out = await svc.ingest({ authority: { verified: true, ...scope }, data: png, mimeType: 'image/png' });
  assert.equal(stored.length, 1); assert.ok([...repository.assets.values()][0].allowed_uses.includes(GEN));
  for (const right of [GEN, VID]) await assert.rejects(mkLoader(repository).loader.load(req(out.asset_id, right)), { code: 'MEDIA_ASSET_NOT_AVAILABLE' });
  assert.ok(!(await repository.listReferences({ tenantId: scope.tenant_id, projectId: scope.project_id, brandId: scope.brand_id, usage: 'provider', now: NOW })).length, 'and it is hidden from provider-usage listings');
});

test('(b) quote-time rights() and the intake service already fail closed for a no-intake asset (inner join / owned() 404), with the generic code', async () => {
  const seen = []; const client = { query: async (sql, params) => { seen.push({ sql, params }); return { rows: [], rowCount: 0 }; } };
  const q = new PostgresGenerationQuoteService({ billingRepository: {}, now: () => NOW });
  await assert.rejects(q.rights(client, { tenant_id: 't', project_id: 'p', execution_class: 'image.normal', supplied_assets: [{ asset_id: ID }] }, 'b'), { code: 'RESOURCE_NOT_AVAILABLE', status: 404 });
  assert.match(seen[0].sql, /join public\.customer_media_intakes i on i\.asset_id=a\.asset_id/); assert.ok(seen[0].sql.includes(providerReleaseSql('i', '$7')));
  assert.ok(providerReleaseSql('i', '$7').startsWith('(i.asset_id is not null and '), 'the fragment itself no longer releases a missing intake row');
  const h = harness({ row: null });
  const svc = new CustomerMediaIntakeService({ billingRepository: h.billing, storage: h.storage, enabled: true, now: () => NOW, inspector: { inspect: async () => ({}) }, rightsPolicy: { version: 'v1', statement: 's' } });
  for (const right of [GEN, VID]) await assert.rejects(svc.referenceForGeneration(actor, ID, scope, { requiredRight: right }), { code: 'RESOURCE_NOT_AVAILABLE', status: 404 });
});

test('Postgres repository SQL: the no-intake rule is in the statement, bound to the right and the clock; internal_release_path is written only when supplied', async () => {
  const seen = []; const pool = { query: async (sql, params) => { seen.push({ sql, params }); return { rows: [], rowCount: 0 }; } };
  const repo = new PostgresMediaAssetRepository({ pool });
  await repo.findAuthorizedReference({ assetId: ID, tenantId: 't', projectId: 'p', brandId: 'b', requiredRight: GEN, now: NOW });
  assert.ok(seen[0].sql.includes(releaseSql('a', 'i', '$7', '$5'))); assert.equal(seen[0].params[4], GEN); assert.equal(seen[0].params[6], NOW);
  assert.ok(seen[0].sql.includes(noIntakeReleaseSql('a', '$5'))); assert.ok(noIntakeReleaseSql('a', '$5').includes("to_jsonb(a)->>'internal_release_path'")); assert.ok(!/\ba\.internal_release_path\b/.test(releaseSql('a', 'i', '$7', '$5')), 'valid before the migration');
  await repo.findForPreview({ assetId: ID, tenantId: 't', projectId: 'p', now: NOW }); assert.ok(seen[1].sql.includes(displayableSql('i'))); assert.ok(seen[1].sql.includes('NOT ' + expiredSql("to_jsonb(i)->>'expires_at'", '$4'))); assert.equal(seen[1].params[3], NOW);
  await repo.listReferences({ tenantId: 't', projectId: 'p', brandId: 'b', usage: 'display', now: NOW }); assert.ok(seen[2].sql.includes(displayableSql('i')));
  await repo.listReferences({ tenantId: 't', projectId: 'p', brandId: 'b', usage: 'provider', now: NOW }); assert.ok(seen[3].sql.includes(releaseSql('a', 'i', '$4', '$5'))); assert.equal(seen[3].params[4], GEN);
  assert.deepEqual(await repo.listReferences({ tenantId: 't', projectId: 'p', brandId: 'b', usage: 'provider', requiredRight: 'campaign.preview', now: NOW }), []);
  await assert.rejects(repo.listReferences({ tenantId: 't', projectId: 'p', brandId: 'b', usage: 'x' }), TypeError);
  const full = { ...assetOf(ID) }; const pool2 = { query: async (sql, params) => { seen.push({ sql, params }); return { rows: [{ ...full, created_at: new Date(full.created_at) }], rowCount: 1 }; } };
  const repo2 = new PostgresMediaAssetRepository({ pool: pool2 }); seen.length = 0;
  await repo2.create(assetOf(ID)); assert.ok(!seen[0].sql.includes('internal_release_path')); assert.equal(seen[0].params.length, 18);
  await autoStamp(repo2).create(assetOf(ID, { internal_release_path: 'platform_reference_ingest' })); assert.ok(seen[1].sql.includes('internal_release_path')); assert.equal(seen[1].params[18], 'platform_reference_ingest');
  await assert.rejects(repo2.create(assetOf(ID, { internal_release_path: 'customer_says_so' })), /./);
  await assert.rejects(new PostgresMediaAssetRepository({ pool: pool2 }).create(assetOf(ID, { internal_release_path: 'platform_reference_ingest' })), { code: 'RELEASE_PATH_DENIED' }); // FD-05: unstamped input is refused
});

test('(a) in-memory repository: preview and listings at the exact expiry instant, revoked and reference_only', async () => {
  const mk = async (rows) => { const r = new InMemoryMediaAssetRepository(); for (const [id, intake] of rows) { await r.create(assetOf(id)); if (intake) r.setIntake(id, intake); } return r; };
  const A = '10000000-0000-4000-8000-000000000001', B = '10000000-0000-4000-8000-000000000002', C = '10000000-0000-4000-8000-000000000003', D = '10000000-0000-4000-8000-000000000004', E = '10000000-0000-4000-8000-000000000005', F = '10000000-0000-4000-8000-000000000006';
  const repo = await mk([[A, intakeRow({ expires_at: at(1) })], [B, intakeRow({ expires_at: at(0) })], [C, intakeRow({ expires_at: at(-1) })], [D, intakeRow({ state: 'revoked', expires_at: at(1) })], [E, intakeRow({ use_scope: 'reference_only', rights_basis: 'reference_only' })], [F, null]]);
  const p = (assetId) => repo.findForPreview({ assetId, tenantId: scope.tenant_id, projectId: scope.project_id, now: NOW });
  assert.equal((await p(A)).asset_id, A); assert.equal(await p(B), null, 'exact instant: preview denied'); assert.equal(await p(C), null); assert.equal(await p(D), null, 'revoked');
  assert.equal((await p(E)).asset_id, E, 'reference_only is the customer\'s own material: preview allowed (not provider/cross-tenant release)'); assert.equal((await p(F)).asset_id, F, 'legacy no-intake preview unchanged');
  assert.equal(await repo.findForPreview({ assetId: A, tenantId: 'other', projectId: scope.project_id, now: NOW }), null);
  const base = { tenantId: scope.tenant_id, projectId: scope.project_id, brandId: scope.brand_id, now: NOW };
  const display = await repo.listReferences({ ...base, usage: 'display' }); assert.deepEqual(display.map((x) => [x.asset_id, x.expired]), [[A, false], [B, true], [C, true], [E, false], [F, false]]);
  const provider = await repo.listReferences({ ...base, usage: 'provider' }); assert.deepEqual(provider.map((x) => x.asset_id), [A], 'provider listing: only releasable assets (not expired, not revoked, not reference_only, not unflagged no-intake)');
  assert.deepEqual((await repo.listReferences({ ...base, usage: 'provider', now: at(1) })).map((x) => x.asset_id), [], 'one ms later A is expired too');
  assert.deepEqual((await repo.listReferences({ ...base, brandId: 'brand_other' })), []);
});

// ---- intake service: preview()/list()/get() ----
const POLICY = { version: 'v1', statement: 'Synthetic.' };
function svcWith(rowsById, now = NOW) {
  const h = harness({ row: null }); const base = h.client.query.bind(h.client); const seen = [];
  const client = { async query(sql, params = []) {
    if (sql.includes('from customer_media_intakes where asset_id=$1')) { const r = rowsById[params[0]]; return r ? { rows: [r], rowCount: 1 } : { rows: [], rowCount: 0 }; }
    if (sql.startsWith('select 1 from media_assets')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
    if (sql.startsWith('select i.* from customer_media_intakes i')) { seen.push({ sql, params }); const ready = Object.values(rowsById).filter((r) => r.state === 'ready'); return { rows: ready, rowCount: ready.length }; }
    return base(sql, params); } };
  return { seen, svc: new CustomerMediaIntakeService({ billingRepository: { withTransaction: (fn) => fn(client) }, storage: h.storage, enabled: true, now: () => now, inspector: { inspect: async () => ({}) }, rightsPolicy: POLICY }) };
}
const ready = (id, patch = {}) => readyRow({ asset_id: id, ...patch });

test('(a) intake service preview(): an expired asset is denied with the generic 404 at the exact instant; one ms earlier, legacy and reference_only still preview; revoked/unknown are denied', async () => {
  const rows = { [ID]: ready(ID) }; const { svc } = svcWith(rows);
  const prev = async (patch) => { rows[ID] = ready(ID, patch); return svc.preview(actor, ID, scope).then((x) => x, (e) => e); };
  assert.equal((await prev({})).key, 'k'); assert.equal((await prev({ rights_basis: 'owned', people_present: false, expires_at: at(1) })).key, 'k');
  for (const ms of [0, -1]) { const e = await prev({ rights_basis: 'owned', people_present: false, expires_at: at(ms) }); assert.equal(e.code, 'RESOURCE_NOT_AVAILABLE'); assert.equal(e.status, 404); }
  const e2 = await prev({ expires_at: at(0).toISOString() }); assert.equal(e2.code, 'RESOURCE_NOT_AVAILABLE');
  assert.equal((await prev({ use_scope: 'reference_only', rights_basis: 'reference_only' })).key, 'k');
  for (const patch of [{ state: 'revoked' }, { use_scope: 'mystery' }, { state: 'deleted', expires_at: at(1) }]) assert.equal((await prev(patch)).code, 'RESOURCE_NOT_AVAILABLE', JSON.stringify(patch));
  // the exact generic error of an unknown asset
  const unknown = await svc.preview(actor, '44444444-4444-4444-8444-444444444444', scope).catch((e) => e); const expired = await prev({ expires_at: at(0) }); assert.equal(unknown.code, expired.code); assert.equal(unknown.status, expired.status);
});

test('(a) intake service list()/get(): display shows expired rows flagged expired:true (response shape unchanged otherwise); provider usage hides every non-releasable row', async () => {
  const ids = [1, 2, 3, 4, 5, 6].map((n) => `20000000-0000-4000-8000-00000000000${n}`);
  const rows = Object.fromEntries([[ids[0], { rights_basis: 'owned', people_present: false, expires_at: at(1) }], [ids[1], { rights_basis: 'owned', people_present: false, expires_at: at(0) }], [ids[2], { rights_basis: 'owned', people_present: false, expires_at: at(-1) }], [ids[3], {}], [ids[4], { use_scope: 'reference_only', rights_basis: 'reference_only' }]].map(([id, p]) => [id, ready(id, p)]));
  const { svc, seen } = svcWith(rows);
  const out = await svc.list(actor, scope); const by = Object.fromEntries(out.assets.map((a) => [a.asset_id, a]));
  assert.equal(by[ids[0]].expired, undefined); assert.equal(by[ids[1]].expired, true); assert.equal(by[ids[2]].expired, true); assert.equal(by[ids[3]].expired, undefined); assert.equal(by[ids[4]].expired, undefined); assert.equal(by[ids[4]].use_scope, 'reference_only');
  assert.ok(!seen[0].sql.includes('providerRelease') && seen[0].params.length === 5, 'display statement and parameters are unchanged');
  assert.equal((await svc.get(actor, ids[1], scope)).expired, true); assert.equal((await svc.get(actor, ids[0], scope)).expired, undefined);
  // provider usage: the SQL adds the same predicate as the loader/quote path, bound to the clock; the unknown usage is refused
  await svc.list(actor, scope, { usage: 'provider' }); const s = seen.at(-1); assert.ok(s.sql.includes(providerReleaseSql('i', '$6'))); assert.ok(s.sql.includes("a.allowed_uses && array['image.generate.reference','video.generate.reference']")); assert.equal(s.params[5].getTime(), NOW.getTime());
  await assert.rejects(svc.list(actor, scope, { usage: 'x' }), TypeError);
  // the statement the display path uses is byte-identical to before for a request with default options
  assert.ok(/order by i\.asset_id limit \$5$/.test(seen[0].sql));
});

test('C-4 migration source: DRAFT, additive nullable column, check constraint, immutability in the authority trigger, rollback note; sorts last', () => {
  const fs = require('node:fs'), path = require('node:path'); const dir = path.join(__dirname, '../supabase/migrations');
  const all = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort(), f = all.find((x) => /_add_media_asset_internal_release_path\.sql$/.test(x));
  assert.ok(f && all.indexOf(f) > all.findIndex((x) => /extend_customer_media_intakes/.test(x)));
  const sql = fs.readFileSync(path.join(dir, f), 'utf8'), code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').toLowerCase();
  assert.match(sql, /ROLLBACK NOTE/); assert.match(sql, /never applied/i); assert.match(code, /add column if not exists internal_release_path text;/);
  for (const bad of [/\bnot null\b(?![^;]*is not null)/, /\bdefault\b/, /\bdelete\b/, /\btruncate\b/, /\bdrop\b/, /\bgrant\b/, /\brevoke\b/, /create policy/]) assert.doesNotMatch(code.replace(/is not null|if not exists/g, ''), bad);
  assert.match(code, /new\.internal_release_path is distinct from old\.internal_release_path/);
});
