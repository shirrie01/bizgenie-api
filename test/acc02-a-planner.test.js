'use strict';
// FD-03 lifecycle planner (pure, dry-run), executor guard, tenant isolation. Synthetic data only; nothing here touches storage.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planReferenceDeletion, planIsIntact, runDeletionPlan, effectiveExpiry, isAssetExpired, PlannerError } = require('../src/reference-lifecycle/planner');
const { loadReferenceLifecycleConfig } = require('../src/reference-lifecycle/config');

const NOW = new Date('2026-12-03T12:00:00.000Z'), DAY = 86400000, cfg = loadReferenceLifecycleConfig({});
const SHA = (c) => c.repeat(64);
const asset = (id, p = {}) => ({ asset_id: id, tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', sha256: SHA('a'), storage_bucket: 'b', storage_key: `assets/k/${id}.png`, source_kind: 'reference', created_at: new Date(NOW - 40 * DAY).toISOString(), status: 'active', ...p });
const obj = (a, t = 'tenant_a') => ({ bucket: 'b', key: a.storage_key, tenant_id: t });
const A1 = asset('00000000-0000-4000-8000-000000000001'), A2 = asset('00000000-0000-4000-8000-000000000002', { created_at: new Date(NOW - 5 * DAY).toISOString() });
const derived = (a, t = 'tenant_a') => [
  { derived_id: 'q1', kind: 'quote', tenant_id: t, asset_ids: [a.asset_id] }, { derived_id: 'fp1', kind: 'fingerprint', tenant_id: t, asset_ids: [a.asset_id], sha256: SHA('f') },
  { derived_id: 'th1', kind: 'thumbnail', tenant_id: t, asset_ids: [a.asset_id], storage_key: 'assets/k/th1.jpg', sha256: SHA('c') }, { derived_id: 'cp1', kind: 'composite', tenant_id: t, asset_ids: [a.asset_id, 'other'], storage_key: 'assets/k/cp1.mp4' },
];
const objs = (a) => [obj(a), { bucket: 'b', key: 'assets/k/th1.jpg', tenant_id: 'tenant_a' }, { bucket: 'b', key: 'assets/k/cp1.mp4', tenant_id: 'tenant_a' }];
const plan = (o = {}) => planReferenceDeletion({ tenantId: 'tenant_a', now: NOW, config: cfg, assets: [A1, A2], derived: derived(A1), storageObjects: objs(A1), ...o });

test('default 30-day reference retention applies to untyped/short reference assets without an explicit expiry; explicit expiry wins', () => {
  assert.deepEqual(effectiveExpiry(A1, cfg), { expires_at: new Date(NOW - 10 * DAY).toISOString(), basis: 'default_reference_retention' });
  assert.equal(isAssetExpired(A1, cfg, NOW).expired, true); assert.equal(isAssetExpired(A2, cfg, NOW).expired, false);
  assert.equal(effectiveExpiry(asset('x', { retention_class: 'brand' }), cfg).basis, 'no_expiry'); assert.equal(effectiveExpiry(asset('x', { retention_class: 'campaign' }), cfg).basis, 'no_expiry');
  assert.equal(effectiveExpiry(asset('x', { source_kind: 'generated' }), cfg).basis, 'no_expiry');
  assert.equal(effectiveExpiry(asset('x', { expires_at: new Date(NOW.getTime() + DAY).toISOString() }), cfg).basis, 'explicit_expires_at');
  assert.equal(isAssetExpired(asset('x', { expires_at: NOW.toISOString() }), cfg, NOW).expired, true, 'the exact instant is expired');
  assert.equal(isAssetExpired(asset('x', { expires_at: 'garbage' }), cfg, NOW).expired, true, 'unparseable fails closed');
  assert.equal(effectiveExpiry(A1, { retentionDays: 90 }).expires_at, new Date(NOW - 40 * DAY + 90 * DAY).toISOString());
  assert.equal(effectiveExpiry(A1, {}).basis, 'no_expiry', 'no config = no default expiry (nothing implied)');
});
test('plan: only expired assets, derived before primary, quotes detached not deleted, tombstone last, dry-run flag, deep frozen', () => {
  const p = plan(); assert.equal(p.dry_run, true); assert.equal(p.assets.length, 1); assert.equal(p.assets[0].asset_id, A1.asset_id);
  assert.deepEqual(p.skipped, [{ asset_id: A2.asset_id, reason: 'NOT_EXPIRED' }]);
  const kinds = p.assets[0].steps.map((s) => `${s.step}:${s.kind || ''}:${s.target_id || s.asset_id}`);
  assert.deepEqual(kinds, [`block_use::${A1.asset_id}`, 'delete_object:thumbnail:th1', 'delete_object:composite:cp1', 'delete_record:fingerprint:fp1', 'detach_quote_reference:quote:q1', `delete_object:primary:${A1.asset_id}`, `write_tombstone::${A1.asset_id}`]);
  const idx = (k) => kinds.findIndex((x) => x.includes(k)); assert.ok(idx('th1') < idx('primary') && idx('cp1') < idx('primary') && idx('fp1') < idx('primary') && idx('q1') < idx('primary'));
  assert.ok(!p.assets[0].steps.some((s) => s.step === 'delete_record' && s.kind === 'quote'), 'a quote record is never deleted');
  assert.ok(Object.isFrozen(p) && Object.isFrozen(p.assets[0].steps[0])); assert.ok(planIsIntact(p));
});
test('tombstone keeps non-sensitive audit metadata only: ids, sha256, reason, times; no media, key, bucket or URL', () => {
  const t = plan().assets[0].tombstone; assert.equal(t.sha256, SHA('a')); assert.equal(t.deletion_reason, 'retention_expiry'); assert.equal(t.expiry_basis, 'default_reference_retention'); assert.equal(t.planned_at, NOW.toISOString());
  assert.deepEqual(t.derived.map((d) => d.derived_id), ['th1', 'cp1', 'fp1', 'q1']);
  const json = JSON.stringify(t); for (const banned of ['storage_key', 'storage_bucket', 'assets/k', 'http', 'bytes', 'data:', 'signed']) assert.ok(!json.includes(banned), banned);
  assert.deepEqual(Object.keys(t).sort(), ['asset_id', 'brand_id', 'deleted_at'].filter((k) => k !== 'deleted_at').concat(['deletion_reason', 'derived', 'expired_at', 'expiry_basis', 'planned_at', 'project_id', 'schema', 'sha256', 'tenant_id']).sort());
});
test('deterministic: input order and repeat runs give the identical plan and plan_id; plan_id changes with the content', () => {
  const a = plan(), b = plan({ assets: [A2, A1], derived: [...derived(A1)].reverse(), storageObjects: [...objs(A1)].reverse() });
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b))); assert.equal(a.plan_id, b.plan_id);
  assert.notEqual(plan({ now: new Date(NOW.getTime() + 1) }).plan_id, a.plan_id);
});
test('idempotent: an existing tombstone skips the asset; an object already gone is a no-op step; a deleted status is skipped', () => {
  assert.deepEqual(plan({ tombstones: [{ asset_id: A1.asset_id }] }).assets, []); assert.equal(plan({ tombstones: [{ asset_id: A1.asset_id }] }).skipped[0].reason, 'ALREADY_DELETED');
  const gone = plan({ storageObjects: [] }); assert.ok(gone.assets[0].steps.filter((s) => s.step === 'delete_object').every((s) => s.status === 'already_absent'));
  assert.equal(plan({ assets: [{ ...A1, status: 'deleted' }] }).skipped[0].reason, 'ALREADY_DELETED');
});
test('tenant isolation: another tenant\'s assets, derived records and storage objects are never planned', () => {
  const other = asset('00000000-0000-4000-8000-0000000000bb', { tenant_id: 'tenant_b' });
  const p = plan({ assets: [A1, other], storageObjects: [...objs(A1), obj(other, 'tenant_b')] }); assert.deepEqual(p.denied, [{ asset_id: other.asset_id, reason: 'CROSS_TENANT' }]); assert.ok(p.assets.every((a) => a.asset_id !== other.asset_id));
  const x = plan({ derived: [...derived(A1), { derived_id: 'evil', kind: 'thumbnail', tenant_id: 'tenant_b', asset_ids: [A1.asset_id], storage_key: 'assets/k/evil.jpg' }] });
  assert.ok(x.denied.some((d) => d.reason === 'CROSS_TENANT_DERIVED' && d.derived_id === 'evil')); assert.ok(!JSON.stringify(x.assets).includes('evil'));
  const y = plan({ storageObjects: [obj(A1, 'tenant_b'), ...objs(A1).slice(1)] }); assert.deepEqual(y.assets, []); assert.ok(y.denied.some((d) => d.reason === 'CROSS_TENANT_OBJECT'));
  const z = plan({ storageObjects: [...objs(A1).slice(0, 1), { bucket: 'b', key: 'assets/k/th1.jpg', tenant_id: 'tenant_b' }, objs(A1)[2]] }); assert.deepEqual(z.assets, []); assert.ok(z.skipped.some((s) => s.reason === 'DERIVED_OBJECT_TENANT_MISMATCH'));
  assert.deepEqual(planReferenceDeletion({ tenantId: 'tenant_b', now: NOW, config: cfg, assets: [A1], derived: [], storageObjects: [] }).assets, []);
});
test('customer deletion and takedown plan regardless of expiry; invalid input throws a generic error', () => {
  for (const reason of ['customer_deletion', 'takedown']) { const p = plan({ reason, assets: [A2], onlyAssetIds: [A2.asset_id] }); assert.equal(p.assets[0].tombstone.deletion_reason, reason); assert.equal(p.assets[0].tombstone.expired_at, null); }
  assert.deepEqual(plan({ reason: 'customer_deletion', onlyAssetIds: [A2.asset_id] }).assets.map((a) => a.asset_id), [A2.asset_id]);
  for (const bad of [{ tenantId: '' }, { now: new Date(NaN) }, { reason: 'because' }, { assets: null }, { derived: 5 }]) assert.throws(() => plan(bad), (e) => e instanceof PlannerError && e.code === 'PLAN_INPUT_INVALID');
});
test('executor guard: refuses without an injected executor, refuses while deletion is disabled (default), refuses tampered or foreign-tenant plans', async () => {
  const p = plan(); const calls = []; const executor = { execute: async (s, ctx) => { calls.push([s.step, ctx.asset_id]); return true; } };
  await assert.rejects(runDeletionPlan({ plan: p, config: { deletionEnabled: true }, tenantId: 'tenant_a' }), { code: 'RETENTION_EXECUTOR_REQUIRED' });
  await assert.rejects(runDeletionPlan({ plan: p, executor: {}, config: { deletionEnabled: true }, tenantId: 'tenant_a' }), { code: 'RETENTION_EXECUTOR_REQUIRED' });
  await assert.rejects(runDeletionPlan({ plan: p, executor, config: cfg, tenantId: 'tenant_a' }), { code: 'RETENTION_DELETION_DISABLED' });
  await assert.rejects(runDeletionPlan({ plan: p, executor, tenantId: 'tenant_a' }), { code: 'RETENTION_DELETION_DISABLED' });
  await assert.rejects(runDeletionPlan({ plan: p, executor, config: { deletionEnabled: 'true' }, tenantId: 'tenant_a' }), { code: 'RETENTION_DELETION_DISABLED' });
  await assert.rejects(runDeletionPlan({ plan: { ...p, tenant_id: 'tenant_b' }, executor, config: { deletionEnabled: true }, tenantId: 'tenant_b' }), { code: 'PLAN_INTEGRITY_FAILED' });
  await assert.rejects(runDeletionPlan({ plan: p, executor, config: { deletionEnabled: true }, tenantId: 'tenant_b' }), { code: 'PLAN_TENANT_MISMATCH' });
  await assert.rejects(runDeletionPlan({ plan: { schema: p.schema, dry_run: true, plan_id: 'f'.repeat(64), tenant_id: 'tenant_a', assets: [] }, executor, config: { deletionEnabled: true }, tenantId: 'tenant_a' }), { code: 'PLAN_INTEGRITY_FAILED' });
  assert.equal(calls.length, 0, 'nothing ran in any refused case');
});
test('with both keys the injected executor runs the steps in plan order; failure stops; already-absent steps are no-ops; env flag drives deletionEnabled', async () => {
  const p = plan(); const order = []; const config = loadReferenceLifecycleConfig({ RETENTION_DELETION_ENABLED: 'true' });
  const ok = await runDeletionPlan({ plan: p, executor: { execute: async (s, ctx) => { order.push(s.step); if (s.step === 'write_tombstone') assert.equal(ctx.tombstone.asset_id, A1.asset_id); return true; } }, config, tenantId: 'tenant_a' });
  assert.equal(ok.completed, true); assert.deepEqual(order, p.assets[0].steps.map((s) => s.step));
  const fail = await runDeletionPlan({ plan: p, executor: { execute: async (s) => s.step !== 'delete_record' }, config, tenantId: 'tenant_a' }); assert.equal(fail.completed, false); assert.equal(fail.results.at(-1).outcome, 'failed'); assert.ok(!fail.results.some((r) => r.step === 'write_tombstone'));
  const thrown = await runDeletionPlan({ plan: p, executor: { execute: async () => { throw new Error('boom'); } }, config, tenantId: 'tenant_a' }); assert.equal(thrown.completed, false);
  const gone = plan({ storageObjects: [] }); const seen = []; await runDeletionPlan({ plan: gone, executor: { execute: async (s) => { seen.push(s.step); return true; } }, config, tenantId: 'tenant_a' }); assert.ok(!seen.includes('delete_object'));
});
test('the planner module has no I/O, scheduler or storage coupling', () => {
  const src = require('node:fs').readFileSync(require.resolve('../src/reference-lifecycle/planner.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  for (const banned of [/require\((['"])(?!node:crypto)/, /setInterval|setTimeout|cron|schedule\(/, /fetch\(|process\.env|Date\.now|new Date\(\)|Math\.random|randomUUID/]) assert.doesNotMatch(src, banned);
});
