'use strict';
// FD-03 authorised metadata inspection of expired assets; FD-04 upload cap enforced BEFORE any read/hash/probe. Synthetic fakes only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { inspectReferenceMetadata, InspectError, mayInspect } = require('../src/reference-lifecycle/inspect');
const { CustomerMediaIntakeService } = require('../src/media-intake/service');
const { createMediaIntakeRouter } = require('../src/media-intake/router');
const { LifecycleConfigError, MIB } = require('../src/reference-lifecycle/config');
const { harness, readyRow, actor, scope, png } = require('./helpers/acc01-intake-fake');

const NOW = new Date('2026-12-03T12:00:00.000Z'), DAY = 86400000;
const owner = { kind: 'customer', auth_user_id: actor.auth_user_id, tenant_id: 'tenant_a', role: 'owner' };
const asset = (p = {}) => ({ asset_id: 'a1', tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', created_by: actor.auth_user_id, media_kind: 'image', mime_type: 'image/png', byte_size: 100, sha256: 'a'.repeat(64), state: 'ready', status: 'active', rights_basis: 'owned', people_present: false, source_kind: 'reference', created_at: new Date(NOW - 40 * DAY).toISOString(), expires_at: new Date(NOW - DAY).toISOString(), storage_key: 'assets/secret/key.png', storage_bucket: 'private', generation: '7', ...p });

test('owner gets metadata for an EXPIRED asset: expired:true, reasons, no bytes, no URL, no storage identity', () => {
  const m = inspectReferenceMetadata({ actor: owner, asset: asset({ preview_url: 'https://x', signed_url: 'https://y', bytes: Buffer.from('zz'), data: 'z' }), now: NOW, config: {} });
  assert.equal(m.expired, true); assert.deepEqual(m.reasons, ['ASSET_EXPIRED']); assert.equal(m.released_to_provider, false); assert.equal(m.media_available, false); assert.equal(m.expiry_basis, 'explicit_expires_at');
  assert.equal(m.sha256, 'a'.repeat(64)); assert.equal(m.mime_type, 'image/png');
  const json = JSON.stringify(m); for (const banned of ['storage_key', 'storage_bucket', 'secret', 'private', 'preview_url', 'signed', 'http', 'bytes', 'generation', 'data']) assert.ok(!json.includes(banned), banned);
  assert.ok(Object.isFrozen(m));
});
test('reasons cover non-release causes; a live asset is not expired; default 30-day retention drives expiry when configured', () => {
  const live = inspectReferenceMetadata({ actor: owner, asset: asset({ expires_at: new Date(NOW.getTime() + DAY).toISOString() }), now: NOW, config: {} }); assert.equal(live.expired, false); assert.equal(live.released_to_provider, true); assert.deepEqual(live.reasons, []);
  assert.deepEqual(inspectReferenceMetadata({ actor: owner, asset: asset({ expires_at: undefined, use_scope: 'reference_only' }), now: NOW, config: { retentionDays: 30 } }).reasons, ['ASSET_EXPIRED', 'REFERENCE_ONLY'].sort());
  assert.deepEqual(inspectReferenceMetadata({ actor: owner, asset: asset({ status: 'revoked', expires_at: null }), now: NOW, config: {} }).reasons, ['ASSET_REVOKED']);
});
test('tenant isolation: cross-tenant, non-owner, anonymous and malformed actors are denied with the generic error', () => {
  const bad = [{ ...owner, tenant_id: 'tenant_b' }, { ...owner, role: 'member', auth_user_id: '99999999-9999-4999-8999-999999999999' }, { kind: 'service', tenant_id: 'tenant_a', role: 'owner' }, { ...owner, tenant_id: '' }, null, undefined, {}, { ...owner, role: 'admin', tenant_id: undefined }];
  for (const a of bad) assert.throws(() => inspectReferenceMetadata({ actor: a, asset: asset(), now: NOW, config: {} }), (e) => e instanceof InspectError && e.code === 'RESOURCE_NOT_AVAILABLE' && e.status === 404);
  assert.throws(() => inspectReferenceMetadata({ actor: owner, asset: null, now: NOW, config: {} }), InspectError);
  assert.equal(mayInspect({ ...owner, role: 'member' }, asset()), true, 'the uploader may inspect their own asset'); assert.equal(mayInspect({ ...owner, role: 'admin', auth_user_id: 'x' }, asset()), true);
});
test('service.inspectMetadata: requires tenant ownership via the existing authority query; returns metadata for an expired row; a foreign tenant gets 404', async () => {
  const h = harness({ row: readyRow({ expires_at: new Date(NOW - DAY).toISOString(), rights_basis: 'owned', people_present: false }) });
  const query = async (sql, params) => {
    if (sql.includes('from media_assets where asset_id=$1 and tenant_id=$2')) return { rows: [{ status: 'active', media_kind: 'image', byte_size: png.length, source_kind: 'reference' }], rowCount: 1 };
    if (sql.includes('from customer_media_intakes where asset_id=$1') && params[1] !== 'tenant_a') return { rows: [], rowCount: 0 };
    return h.client.query(sql, params);
  };
  const svc = new CustomerMediaIntakeService({ billingRepository: { withTransaction: (fn) => fn({ query }) }, storage: h.storage, enabled: true, now: () => NOW, inspector: { inspect: async () => ({}) }, rightsPolicy: { version: 'v1', statement: 's' } });
  const m = await svc.inspectMetadata(actor, readyRow().asset_id, scope); assert.equal(m.expired, true); assert.ok(!JSON.stringify(m).includes('"k"'));
  await assert.rejects(svc.inspectMetadata(actor, readyRow().asset_id, { ...scope, tenant_id: 'tenant_b' }), { code: 'RESOURCE_NOT_AVAILABLE', status: 404 });
  await assert.rejects(svc.inspectMetadata({ kind: 'customer', auth_user_id: 'nope' }, readyRow().asset_id, scope), { code: 'RESOURCE_NOT_AVAILABLE' });
});

// ---------- FD-04 upload cap before any read ----------
const spyStorage = () => { const calls = []; const mk = (n) => async (...a) => { calls.push(n); throw new Error('storage must not be touched'); }; return { calls, bucket: 'b', putImmutableObject: mk('put'), statPreview: mk('stat'), openPreview: mk('open'), download: mk('download') }; };
const svcWith = (h, o = {}) => new CustomerMediaIntakeService({ billingRepository: h.billing, storage: o.storage || h.storage, enabled: true, now: () => NOW, inspector: { inspect: async () => { o.onInspect?.(); return {}; } }, rightsPolicy: { version: 'v1', statement: 's' }, ...o.opts });
const base = { ...scope, filename: 'a.png', content_type: 'image/png', bytes: png.length, rights_confirmed: true, idempotency_key: 'idem.1' };

test('the service cap is bounded and validated; the mounted default stays the historical 32 MiB buffered ceiling even though the proposed cap is 250 MB', () => {
  const h = harness(); assert.equal(svcWith(h).uploadCapBytes, 32 * MIB);
  assert.equal(svcWith(h, { opts: { uploadCapBytes: 250 * MIB } }).uploadCapBytes, 32 * MIB, 'buffered path never exceeds its ceiling'); assert.equal(svcWith(h, { opts: { uploadCapBytes: 250 * MIB } }).configuredUploadCapBytes, 250 * MIB);
  assert.equal(svcWith(h, { opts: { uploadCapBytes: 4 * MIB } }).uploadCapBytes, 4 * MIB);
  for (const bad of [0, -5, 1.5, 5000 * MIB, '10']) assert.throws(() => svcWith(h, { opts: { uploadCapBytes: bad } }), LifecycleConfigError);
});
test('declared size over the cap is rejected before any transaction, storage read, hash or inspection (spy)', async () => {
  const h = harness(); const storage = spyStorage(); let txs = 0, inspected = 0;
  const svc = svcWith(h, { storage, onInspect: () => { inspected += 1; }, opts: { uploadCapBytes: 4 * MIB, billingRepository: { withTransaction: (fn) => { txs += 1; return fn(h.client); } } } });
  for (const bytes of [4 * MIB + 1, 250 * MIB, 251 * MIB, Number.MAX_SAFE_INTEGER]) await assert.rejects(svc.initiate(actor, { ...base, bytes }), { code: 'VALIDATION_ERROR', status: 400 });
  assert.equal(txs, 0); assert.equal(h.log.inserts.length, 0); assert.deepEqual(storage.calls, []); assert.equal(inspected, 0);
  assert.ok((await svc.initiate(actor, { ...base, bytes: 4 * MIB })).asset_id, 'exactly the cap is accepted (inclusive)');
});
test('a stored row whose declared size exceeds the (possibly lowered) cap is refused before statPreview/openPreview/hash/inspect, in read(), complete() and referenceForGeneration()', async () => {
  const big = readyRow({ state: 'quarantined', declared_bytes: 5 * MIB, generation: '1' });
  for (const [name, fn] of [['read', (s) => s.read(big)], ['complete', (s) => s.complete(actor, big.asset_id, scope)], ['referenceForGeneration', (s) => s.referenceForGeneration(actor, big.asset_id, scope, { requiredRight: 'image.generate.reference' })]]) {
    const h = harness({ row: name === 'referenceForGeneration' ? { ...big, state: 'ready' } : big }); const storage = spyStorage(); let inspected = 0;
    const real = h.client.query; h.client.query = async (sql, p) => (sql.includes('select media_kind from media_assets') ? { rows: [{ media_kind: 'image' }], rowCount: 1 } : real(sql, p));
    const svc = svcWith(h, { storage, onInspect: () => { inspected += 1; }, opts: { uploadCapBytes: 4 * MIB } });
    await assert.rejects(fn(svc), { code: 'UPLOAD_TOO_LARGE', status: 413 }, name); assert.deepEqual(storage.calls, [], name + ' touched storage'); assert.equal(inspected, 0, name);
  }
});
test('byte upload over the cap is refused before the transaction; actual size is enforced, not just the declaration', async () => {
  const h = harness(); let txs = 0; const svc = svcWith(h, { opts: { uploadCapBytes: 2 * MIB, billingRepository: { withTransaction: (fn) => { txs += 1; return fn(h.client); } } } });
  await assert.rejects(svc.upload(actor, readyRow().asset_id, scope, Buffer.alloc(2 * MIB + 1, 1), 'image/png'), { code: 'UPLOAD_TOO_LARGE', status: 413 }); assert.equal(txs, 0);
  await assert.rejects(svc.upload(actor, readyRow().asset_id, scope, 'not a buffer', 'image/png'), { code: 'UPLOAD_TOO_LARGE' });
  // streaming: the stored object claims a small size but streams more than declared/cap => integrity failure, never an unbounded read
  const hh = harness({ row: readyRow({ state: 'quarantined', declared_bytes: 10, generation: '1' }) }); let pulled = 0;
  const storage = { bucket: 'b', statPreview: async () => ({ size: 10, mimeType: 'image/png', generation: '1' }), openPreview: async () => new Response(new ReadableStream({ pull(c) { pulled += 1; c.enqueue(new Uint8Array(1024)); if (pulled > 50) c.close(); } }), { status: 200, headers: { 'content-length': '10', 'content-type': 'image/png' } }) };
  await assert.rejects(svcWith(hh, { storage }).read(hh.log && readyRow({ state: 'quarantined', declared_bytes: 10, generation: '1' })), { code: 'UPLOAD_INTEGRITY_MISMATCH' }); assert.ok(pulled <= 2, 'stopped at the first oversize chunk');
});
test('router: Content-Length over the cap is rejected (413) before the body parser runs and before any storage access; the body limit equals the service cap', async () => {
  const express = require('express'); const h = harness({ row: readyRow({ state: 'initiated' }) }); const storage = spyStorage();
  const svc = svcWith(h, { storage, opts: { uploadCapBytes: 2 * MIB } }); const app = express(); app.use('/m', createMediaIntakeRouter({ service: svc, tokenVerifier: { verifyAccessToken: async () => actor } }));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const q = new URLSearchParams(scope).toString(), url = `${base}/m/uploads/${readyRow().asset_id}/bytes?${q}`;
    const r = await fetch(url, { method: 'PUT', headers: { authorization: 'Bearer t', 'content-type': 'image/png' }, body: Buffer.alloc(2 * MIB + 1, 1) });
    assert.equal(r.status, 413); assert.equal((await r.json()).error.code, 'UPLOAD_TOO_LARGE'); assert.deepEqual(storage.calls, []);
  } finally { srv.close(); }
});
