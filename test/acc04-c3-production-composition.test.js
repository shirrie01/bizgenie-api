// BG-ACC-04 C3: production composition of the dispatch ledger and closed reconciler; startup refusals; stop conditions. Synthetic; no provider, no network.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');
const { createApp } = require('../index');
const { BillingService, InMemoryBillingRepository } = require('../src/billing');
const { GenerationBillingOrchestrator, InMemoryDispatchLedger, PostgresDispatchLedger } = require('../src/generation-billing');
const { composeDispatchLedger, createProductionReconciliation } = require('../src/generation-billing/composition');
const { describeHeldReservation } = require('../src/generation-billing/evidence');
const ON = (o = {}) => ({ BIZGENIE_DISPATCH_LEDGER_ENABLED: 'true', ...o });
const poolWith = (r, fail = false) => ({ query: async () => { if (fail) throw new Error('down'); return { rows: [{ r }] }; } });
const orch = (ledger) => new GenerationBillingOrchestrator({ billingService: new BillingService({ repository: new InMemoryBillingRepository({}) }), ...(ledger ? { dispatchLedger: ledger } : {}), logger: { error() {} } });

test('ledger composition is closed by default; invalid flags, missing pool and missing/unverifiable schema fail startup', async () => {
  for (const env of [{}, { BIZGENIE_DISPATCH_LEDGER_ENABLED: '' }, { BIZGENIE_DISPATCH_LEDGER_ENABLED: 'false' }]) assert.equal(await composeDispatchLedger({ env, pool: poolWith('x') }), null);
  for (const v of ['1', 'TRUE', 'yes']) await assert.rejects(composeDispatchLedger({ env: { BIZGENIE_DISPATCH_LEDGER_ENABLED: v }, pool: poolWith('x') }), /_INVALID$/);
  await assert.rejects(composeDispatchLedger({ env: ON(), pool: null }), /POOL_REQUIRED/);
  await assert.rejects(composeDispatchLedger({ env: ON(), pool: poolWith(null) }), /SCHEMA_MISSING/); // the draft migration is not applied: enabling must not half-work
  await assert.rejects(composeDispatchLedger({ env: ON(), pool: poolWith('x', true) }), /SCHEMA_UNVERIFIED/);
  const l = await composeDispatchLedger({ env: ON(), pool: poolWith('generation_dispatch_markers') }); assert.ok(l instanceof PostgresDispatchLedger); assert.ok(l.bindingId);
  await assert.rejects(composeDispatchLedger({ env: { BIZGENIE_RECONCILIATION_ENABLED: 'true' }, pool: poolWith('x') }), /REQUIRES_DISPATCH_LEDGER/);
});
test('startup refuses a mismatched ledger: orchestrator and image/text/video guards must share one durable ledger (both directions, different ledgers)', () => {
  const L = new InMemoryDispatchLedger({ bindingId: 'one' });
  assert.throws(() => createApp({ generationBillingOrchestrator: orch(null), dispatchGuard: { ledger: L } }), /DISPATCH_LEDGER_MISMATCH/);
  assert.throws(() => createApp({ generationBillingOrchestrator: orch(L), dispatchGuard: null }), /DISPATCH_LEDGER_MISMATCH/);
  assert.throws(() => createApp({ generationBillingOrchestrator: orch(L), dispatchGuard: { ledger: new InMemoryDispatchLedger({ bindingId: 'two' }) } }), /DISPATCH_LEDGER_MISMATCH/);
  assert.doesNotThrow(() => createApp({ generationBillingOrchestrator: orch(L), dispatchGuard: { ledger: L } }));
  assert.doesNotThrow(() => createApp({ generationBillingOrchestrator: orch(null), dispatchGuard: null }), 'legacy: neither configured');
});
test('reconciliation is closed by default and refuses incomplete composition', () => {
  const L = new InMemoryDispatchLedger(); const base = { ledger: L, orchestrator: orch(L), jobRepository: { getById: async () => null }, videoProvider: { poll: async () => ({}) }, videoRepository: { getByGenerationId: async () => null } };
  assert.equal(createProductionReconciliation({ env: {}, ...base }), null);
  const E = { BIZGENIE_RECONCILIATION_ENABLED: 'true', BIZGENIE_RECONCILIATION_MIN_AGE_MS: '300000' };
  assert.throws(() => createProductionReconciliation({ env: { BIZGENIE_RECONCILIATION_ENABLED: 'maybe' }, ...base }), /_INVALID$/);
  assert.throws(() => createProductionReconciliation({ env: E, ...base, ledger: null }), /REQUIRES_DISPATCH_LEDGER/);
  for (const k of ['jobRepository', 'videoProvider', 'videoRepository']) assert.throws(() => createProductionReconciliation({ env: E, ...base, [k]: null }), /INCOMPLETE/, k);
  assert.throws(() => createProductionReconciliation({ env: { ...E, BIZGENIE_RECONCILIATION_MIN_AGE_MS: '1000' }, ...base }), /MIN_AGE/);
  const ok = createProductionReconciliation({ env: E, ...base }); assert.ok(ok.reconciler); assert.equal(typeof ok.jobLoader, 'function');
});
test('provider key is derived from the stored job server-side: text and image jobs have no verifier (partial text outcomes fail closed); cross-tenant jobs are unresolved', async () => {
  const L = new InMemoryDispatchLedger(); const jobs = { 'j-text': { job_id: 'j-text', tenant_id: 't1', execution_class: 'text.standard' }, 'j-img': { job_id: 'j-img', tenant_id: 't1', execution_class: 'image.normal' }, 'j-vid': { job_id: 'j-vid', tenant_id: 't1', execution_class: 'video.normal' }, 'j-weird': { job_id: 'j-weird', tenant_id: 't1', execution_class: 'audio.x' } };
  const r = createProductionReconciliation({ env: { BIZGENIE_RECONCILIATION_ENABLED: 'true', BIZGENIE_RECONCILIATION_MIN_AGE_MS: '300000' }, ledger: L, orchestrator: orch(L), jobRepository: { getById: async (id) => jobs[id] || null }, videoProvider: { poll: async () => { throw new Error('should not be called'); } }, videoRepository: { getByGenerationId: async () => null } });
  const verifier = r.reconciler.evidenceVerifier;
  for (const id of ['j-text', 'j-img', 'j-weird']) { await L.begin({ tenantId: 't1', jobId: id, generationId: id }); await L.transition({ tenantId: 't1', jobId: id, from: ['dispatching'], to: 'ambiguous' }); const m = await L.get({ tenantId: 't1', jobId: id });
    await assert.rejects(verifier({ tenantId: 't1', jobId: id, generationId: id, marker: m }), (e) => /^EVIDENCE_(NO_VERIFIER|PROVIDER_UNRESOLVED)$/.test(e.code), id); }
  await L.begin({ tenantId: 't2', jobId: 'j-vid', generationId: 'j-vid' }); const m2 = await L.get({ tenantId: 't2', jobId: 'j-vid' });
  await assert.rejects(verifier({ tenantId: 't2', jobId: 'j-vid', generationId: 'j-vid', marker: m2 }), (e) => e.code === 'EVIDENCE_PROVIDER_UNRESOLVED');
  assert.equal(await r.jobLoader({ tenantId: 't2', jobId: 'j-vid' }), null); assert.ok(await r.jobLoader({ tenantId: 't1', jobId: 'j-vid' }));
});
test('stop conditions: every held state has an explicit operator stop and never suggests release by elapsed time', () => {
  const m = (state, o = {}) => ({ state, result_ref: 'op', ...o });
  const cases = [[{ marker: null }, 'NO_MARKER'], [{ marker: m('accepted', { result_ref: null }) }, 'ACCEPTED_MISSING_REFERENCE'], [{ marker: m('accepted'), record: { status: 'queued' } }, 'ACCEPTED_RECORD_UNREPAIRED'], [{ marker: m('accepted'), record: { status: 'completed', provider_job_id: 'op' } }, 'ACCEPTED_COMPLETED_UNSETTLED'], [{ marker: m('accepted'), record: { status: 'processing', provider_job_id: 'op' } }, 'ACCEPTED_AWAITING_OUTPUT'], [{ marker: m('ambiguous', { result_ref: null }) }, 'AMBIGUOUS_NEEDS_EVIDENCE'], [{ marker: m('resolving_generated') }, 'CLAIM_IN_PROGRESS'], [{ marker: m('rejected') }, 'NONE'], [{ marker: m('weird') }, 'UNKNOWN_STATE']];
  for (const [input, stop] of cases) { const d = describeHeldReservation(input); assert.equal(d.stop, stop); assert.doesNotMatch(d.action, /release (it|credits) (after|when) /i); }
});
test('production wiring: one ledger instance feeds billing, premium worker and createApp; reconciliation is composed but never mounted on a route', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(idx, /const dispatchLedger = await require\('\.\/src\/generation-billing\/composition'\)\.composeDispatchLedger\(/);
  assert.match(idx, /createPostgresBillingProductionComposition\(\{[^}]*dispatchLedger,/s); assert.match(idx, /createPremiumComposition\(\{[^}]*dispatchGuard,/s); assert.match(idx, /app: createApp\(\{\s*dispatchGuard,/);
  assert.equal((idx.match(/composeDispatchLedger\(/g) || []).length, 1, 'exactly one ledger is built');
  assert.doesNotMatch(idx, /app\.(use|get|post)\([^)]*reconcil/i);
});
