// BG-ACC-04 C3: the premium quoted worker's text adapter runs behind the shared durable dispatch marker when a ledger is configured. Synthetic; no provider.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');
const { ExistingTextGenerationAdapter } = require('../src/generation-quotes/textAdapter');
const { digest } = require('../src/generation-quotes/service');
const { InMemoryDispatchLedger } = require('../src/generation-billing');
const { SpendError } = require('../src/provider-spend');
const record = { brand_id: 'brand_a', project_id: 'project_a', name: 'B', identity: { positioning: 'A planning partner.' }, metadata: { version: 1, status: 'approved', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' } };
const job = { job_id: 'job-text-1', tenant_id: 'tenant_a', project_id: 'project_a', brand_id: 'brand_a', execution_class: 'text.standard' };
const request = { execution_mode: 'ai', supplied_assets: [], execution_brief: 'A short brief' };
const profile = { provider_model: 'm', brand_snapshot: { record, hash: digest(record) }, creative_target: { platform: 'instagram', placement: 'feed', format: 'text' } };
const jobs = (j = job) => ({ getById: async () => j, getExecutionContent: async () => ({ request, profile }) });
const adapter = (generator, guard) => new ExistingTextGenerationAdapter({ jobs: jobs(), generator, branding: {}, dispatchGuard: guard });
const submit = (a) => a.submit({ idempotency_key: job.job_id, profile, request });

test('with a ledger: success closes the marker accepted', async () => {
  const ledger = new InMemoryDispatchLedger(); const out = await submit(adapter(async () => ({ text: 'Synthetic draft', metadata: { model: 'm' } }), { ledger }));
  assert.equal(out.status, 'succeeded'); assert.equal((await ledger.get({ tenantId: 'tenant_a', jobId: job.job_id })).state, 'accepted');
});
test('with a ledger: an ambiguous provider failure holds, and a retry (fresh adapter) can never call the provider again', async () => {
  const ledger = new InMemoryDispatchLedger(); let calls = 0; const gen = async () => { calls++; throw new Error('deadline exceeded'); };
  await assert.rejects(submit(adapter(gen, { ledger })), (e) => e.code === 'GENERATION_RECONCILIATION_REQUIRED'); assert.equal((await ledger.get({ tenantId: 'tenant_a', jobId: job.job_id })).state, 'ambiguous');
  for (let i = 0; i < 3; i++) await assert.rejects(submit(adapter(gen, { ledger })), (e) => e.code === 'GENERATION_RECONCILIATION_REQUIRED'); assert.equal(calls, 1);
});
test('with a ledger: a refusal before the first submission is definitive (rejected); marker is tenant-bound', async () => {
  const ledger = new InMemoryDispatchLedger(); await assert.rejects(submit(adapter(async () => { throw new SpendError('PROVIDER_ADMISSION_UNAVAILABLE'); }, { ledger })), (e) => e.code === 'PROVIDER_ADMISSION_UNAVAILABLE');
  assert.equal((await ledger.get({ tenantId: 'tenant_a', jobId: job.job_id })).state, 'rejected'); assert.equal(await ledger.get({ tenantId: 'tenant_b', jobId: job.job_id }), null);
});
test('without a ledger: legacy behaviour unchanged (no marker, errors propagate)', async () => {
  let calls = 0; const gen = async () => { calls++; throw new Error('boom'); };
  await assert.rejects(submit(adapter(gen, null)), /boom/); await assert.rejects(submit(adapter(gen, null)), /boom/); assert.equal(calls, 2);
});
test('production composition passes the shared guard to the premium text adapter', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'activation', 'premiumComposition.js'), 'utf8');
  assert.match(src, /new ExistingTextGenerationAdapter\(\{[^}]*dispatchGuard \}\)/);
});
