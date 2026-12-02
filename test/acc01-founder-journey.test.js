'use strict';
// BG-ACCELERATION-01 lane H: offline API-level synthetic founder journey plus negative controls.
// Evidence class SIMULATED. In-memory repositories and fakes only; no PostgreSQL, no network (guarded and counted), no Stripe, no provider, no publication.
const guard = require('./support/acc01-journey/noNetworkGuard').install(); // must be first: patches sockets/fetch/dns/child_process before anything else loads
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { runFounderJourney, onboard, intakeAssets, createCampaign, planAndItems, scheduleDraft, treatmentAndQuality, mockedPayment, FOUNDER_ACTOR, RIGHTS_OWNED, calendarQuery } = require('./support/acc01-journey/journey');
const { createWorld, FOREIGN_ID } = require('./support/acc01-journey/world');
const { decideRelease } = require('../src/reference-studio/referenceGuard');
const { createQualityService } = require('../src/quality/service');
const { InMemoryQualityRepository } = require('../src/quality/repository');
const { StillCompositor } = require('../src/media/stillCompositor');
const { slidesFor } = require('./support/acc01-journey/creativeWorld');

const FOREIGN_ACTOR = Object.freeze({ kind: 'customer', auth_user_id: FOREIGN_ID });
const codeOf = (promise) => promise.then(() => null, (e) => e);
async function prepared(upTo = 'intake') { // world with the founder onboarded (and optionally further along), reused by negative controls
  const world = createWorld(); const o = await onboard(world); const out = { world, scope: o.scope };
  if (upTo === 'intake' || upTo === 'items') out.intake = await intakeAssets(world, o.scope);
  if (upTo === 'items') { out.campaign = await createCampaign(world, o.scope); out.items = await planAndItems(world, o.scope, out.campaign.campaignId, out.campaign.version); }
  return out;
}

describe('offline founder journey (SIMULATED)', () => {
  let result;
  before(async () => { result = await runFounderJourney({ guard }); });

  it('walks all eight steps to PASS with the required evidence fields', () => {
    const { report } = result;
    assert.equal(report.status, 'PASS', report.failure);
    assert.deepEqual(report.steps.map((s) => s.id), ['onboarding', 'brand_product_intake', 'campaign', 'content_plan_items', 'treatment_dna_quality', 'mocked_payment_entitlement', 'still_carousel_composition', 'calendar_draft_schedule']);
    assert.ok(report.steps.every((s) => s.status === 'PASS' && s.checks > 0));
    assert.equal(report.evidenceClass, 'SIMULATED'); assert.equal(report.networkAttempts, 0); assert.equal(report.publishedItems, 0);
    assert.equal(report.stripeNetworkCalls, 0); assert.equal(report.providerCalls, 0);
    assert.match(report.hashes.journey_digest_sha256, /^[0-9a-f]{64}$/);
  });

  it('is deterministic: a second run in a fresh world yields the identical journey digest and ids', async () => {
    const again = await runFounderJourney({ guard });
    assert.equal(again.report.hashes.journey_digest_sha256, result.report.hashes.journey_digest_sha256);
    assert.deepEqual(again.report.ids, result.report.ids);
  });

  it('made no non-loopback network attempt, and the guard demonstrably blocks egress', async () => {
    assert.equal(guard.attempts, 0);
    const probes = await guard.probe();
    for (const [name, outcome] of Object.entries(probes)) assert.equal(outcome, 'ACC01_JOURNEY_NETWORK_FORBIDDEN', `${name} must be refused`);
    assert.equal(guard.attempts, 0, 'probes are recorded separately from journey attempts');
  });

  it('records advisory quality, DNA provenance and credit ledger facts consistent with the report', () => {
    const { world, context } = result;
    assert.equal(context.quality.dna.provenance, 'treatment_plan'); assert.equal(context.quality.dna.verified_against_output, false);
    assert.equal(context.quality.failing.blocks, false);
    const ledger = world.billing.repository.listLedger(context.scope.tenant_id);
    assert.deepEqual(ledger.map((e) => e.entry_type), ['monthly_grant', 'reservation', 'debit']);
  });
});

describe('negative: reference-only, expired and consent-less assets', () => {
  it('a reference_only asset is refused for generation and composition, but stays analysable inside its own tenant', async () => {
    const { world, scope, intake } = await prepared('intake');
    for (const method of ['referenceForGeneration', 'referenceForComposition']) {
      const args = method === 'referenceForGeneration' ? [FOUNDER_ACTOR, intake.ref.asset_id, scope, { requiredRight: 'image.generate.reference' }] : [FOUNDER_ACTOR, intake.ref.asset_id, scope];
      const e = await codeOf(world.intake.service[method](...args)); assert.equal(e && e.code, 'RESOURCE_NOT_AVAILABLE', method); assert.equal(e.status, 404);
    }
    const row = world.intake.intakes.get(intake.ref.asset_id); const now = world.now();
    assert.equal(decideRelease({ asset: row, destination: { kind: 'generation_provider', tenant_id: scope.tenant_id }, now }).allowed, false);
    assert.equal(decideRelease({ asset: row, destination: { kind: 'analysis', tenant_id: scope.tenant_id }, now }).allowed, true);
    assert.equal(decideRelease({ asset: world.intake.intakes.get(intake.owned.asset_id), destination: { kind: 'other_tenant', tenant_id: 'tenant_other' }, now }).reason, 'CROSS_TENANT');
  });

  it('use_scope cannot be flipped to brand_asset for a reference_only basis, and licensed/people rights need their references', async () => {
    const { world, scope } = await prepared('onboarded');
    const attempt = (rights, key) => codeOf(world.intake.ingest(FOUNDER_ACTOR, scope, { filename: 'x.png', seed: key, idempotency_key: key, ...rights }));
    for (const [rights, key] of [[{ rights_basis: 'reference_only', use_scope: 'brand_asset' }, 'n.flip'], [{ people_present: true }, 'n.people'], [{ rights_basis: 'licensed' }, 'n.licence'], [{ expires_at: '2026-12-01T00:00:00Z' }, 'n.past']]) {
      const e = await attempt(rights, key); assert.equal(e && e.code, 'VALIDATION_ERROR', key); assert.equal(e.status, 400);
    }
    assert.equal((await world.intake.service.list(FOUNDER_ACTOR, scope)).assets.length, 0, 'no refused intake produced a ready asset');
  });

  it('an asset that expires after intake, and a consent-less people asset, are refused at release time', async () => {
    const { world, scope } = await prepared('onboarded');
    const soon = await world.intake.ingest(FOUNDER_ACTOR, scope, { filename: 'soon.png', seed: 'soon', idempotency_key: 'n.soon', ...RIGHTS_OWNED, expires_at: '2026-12-04T00:00:00Z' });
    const right = { requiredRight: 'image.generate.reference' };
    assert.ok(await world.intake.service.referenceForGeneration(FOUNDER_ACTOR, soon.asset_id, scope, right), 'releasable while unexpired');
    const real = world.intake.service.now; world.intake.service.now = () => new Date('2026-12-05T00:00:00Z');
    try { assert.equal((await codeOf(world.intake.service.referenceForGeneration(FOUNDER_ACTOR, soon.asset_id, scope, right))).code, 'RESOURCE_NOT_AVAILABLE', 'expired'); } finally { world.intake.service.now = real; }
    const person = await world.intake.ingest(FOUNDER_ACTOR, scope, { filename: 'person.png', seed: 'person', idempotency_key: 'n.person', ...RIGHTS_OWNED, people_present: true, consent_ref: 'CONSENT-SYN-1' });
    assert.ok(await world.intake.service.referenceForGeneration(FOUNDER_ACTOR, person.asset_id, scope, right), 'releasable with a consent reference');
    world.intake.intakes.get(person.asset_id).consent_ref = null; // consent withdrawn/missing in the stored row
    assert.equal((await codeOf(world.intake.service.referenceForGeneration(FOUNDER_ACTOR, person.asset_id, scope, right))).code, 'RESOURCE_NOT_AVAILABLE', 'consent-less');
    await world.intake.service.transition(FOUNDER_ACTOR, soon.asset_id, scope, 'revoked');
    assert.equal((await codeOf(world.intake.service.referenceForGeneration(FOUNDER_ACTOR, soon.asset_id, scope, right))).code, 'RESOURCE_NOT_AVAILABLE', 'revoked');
  });
});

describe('negative: people_present undeclared on a stored row', () => {
  it('a stored row that declares rights facts but not people_present is refused for generation (PEOPLE_UNDECLARED), while the declared twin is released', async () => {
    const { world, scope, intake } = await prepared('intake'); const right = { requiredRight: 'image.generate.reference' }; const now = world.now();
    assert.ok(await world.intake.service.referenceForGeneration(FOUNDER_ACTOR, intake.owned.asset_id, scope, right), 'control: declared people_present=false is releasable');
    const row = world.intake.intakes.get(intake.owned.asset_id); row.people_present = null;
    assert.equal(decideRelease({ asset: row, destination: { kind: 'generation_provider', tenant_id: scope.tenant_id }, now }).reason, 'PEOPLE_UNDECLARED');
    assert.equal((await codeOf(world.intake.service.referenceForGeneration(FOUNDER_ACTOR, intake.owned.asset_id, scope, right))).code, 'RESOURCE_NOT_AVAILABLE');
  });
});

describe('negative: entitlement, credits and idempotency', () => {
  const run = (world, scope, over) => world.billing.paidRun({ tenantId: scope.tenant_id, projectId: scope.project_id, executionClass: 'image.normal', generationId: 'gen_n_1', idempotencyKey: 'n.run', ...over });

  it('no entitlement: generation is blocked and nothing is produced or recorded', async () => {
    const { world, scope } = await prepared('onboarded'); let produced = 0;
    const e = await codeOf(run(world, scope, { produce: async () => { produced += 1; } }));
    assert.equal(e && e.code, 'ENTITLEMENT_INACTIVE'); assert.equal(produced, 0);
    assert.deepEqual(world.billing.repository.listLedger(scope.tenant_id), []);
  });

  it('entitled but unfunded: insufficient credits block generation without producing or reserving', async () => {
    const { world, scope } = await prepared('onboarded'); await world.billing.provisionUnfunded(scope.tenant_id); let produced = 0;
    const e = await codeOf(run(world, scope, { produce: async () => { produced += 1; } }));
    assert.equal(e && e.code, 'INSUFFICIENT_AVAILABLE_CREDITS'); assert.equal(produced, 0);
    assert.equal((await world.billing.billingService.readBalance({ tenantId: scope.tenant_id })).reserved_balance, 0);
  });

  it('credits run out: a request costing more than the remaining balance is blocked (premium video after spending down)', async () => {
    const { world, scope } = await prepared('onboarded'); const s = world.billing.checkout.createSession({ tenantId: scope.tenant_id }); await world.billing.checkout.deliverCompleted({ eventId: 'evt_n_1', sessionId: s.session_id });
    for (let i = 0; i < 6; i += 1) await run(world, scope, { generationId: `gen_spend_${i}`, idempotencyKey: `n.spend.${i}`, executionClass: 'video.premium', produce: async () => 'ok' }); // 6 x 9 = 54 of 60
    const e = await codeOf(run(world, scope, { generationId: 'gen_spend_over', idempotencyKey: 'n.spend.over', executionClass: 'video.premium', produce: async () => 'must not run' }));
    assert.equal(e && e.code, 'INSUFFICIENT_AVAILABLE_CREDITS'); assert.equal((await world.billing.billingService.readBalance({ tenantId: scope.tenant_id })).available_balance, 6);
  });

  it('a replayed idempotency key and a replayed payment event do not double-charge or double-grant', async () => {
    const { world, scope } = await prepared('onboarded'); const b = world.billing;
    const s = b.checkout.createSession({ tenantId: scope.tenant_id }); await b.checkout.deliverCompleted({ eventId: 'evt_n_2', sessionId: s.session_id });
    assert.equal((await b.checkout.deliverCompleted({ eventId: 'evt_n_2', sessionId: s.session_id })).replayed, true);
    const first = await run(world, scope, { produce: async () => 'x' }); const second = await run(world, scope, { produce: async () => 'x' });
    assert.equal(second.reservation.ledger_entry_id, first.reservation.ledger_entry_id); assert.equal(second.debit.ledger_entry_id, first.debit.ledger_entry_id);
    const bal = await b.billingService.readBalance({ tenantId: scope.tenant_id }); assert.equal(bal.ledger_balance, 58); assert.equal(bal.debited_credits, 2);
    assert.deepEqual(b.repository.listLedger(scope.tenant_id).map((e) => e.entry_type), ['monthly_grant', 'reservation', 'debit']);
    const other = await codeOf(run(world, scope, { idempotencyKey: 'n.run.different' })); assert.equal(other && other.code, 'DUPLICATE_FINANCIAL_EFFECT', 'a fresh key for the same generation id is a duplicate effect, not a second charge');
    assert.equal((await b.billingService.readBalance({ tenantId: scope.tenant_id })).debited_credits, 2);
  });

  it('a refused composition (unapproved claim) releases its reservation: the customer is not charged', async () => {
    const { world, scope } = await prepared('onboarded'); const b = world.billing;
    const s = b.checkout.createSession({ tenantId: scope.tenant_id }); await b.checkout.deliverCompleted({ eventId: 'evt_n_3', sessionId: s.session_id });
    const brain = world.brandBrainRepository.getByProjectAndBrand(scope.project_id, scope.brand_id);
    const e = await codeOf(run(world, scope, { generationId: 'gen_claims', idempotencyKey: 'n.claims', produce: () => world.creative.assemblerFor(brain).assemble({ slides: slidesFor(['Clinically proven', 'Second slide']), profile: { aspect_ratio: '1:1' } }) }));
    assert.equal(e && e.code, 'CAROUSEL_TEXT_POLICY_REFUSED'); assert.equal(world.creative.compositor.composeCalls, 0, 'refused before any composition');
    const bal = await b.billingService.readBalance({ tenantId: scope.tenant_id }); assert.equal(bal.ledger_balance, 60); assert.equal(bal.reserved_balance, 0); assert.equal(bal.debited_credits, 0);
    assert.deepEqual(b.repository.listLedger(scope.tenant_id).map((x) => x.entry_type), ['monthly_grant', 'reservation', 'reservation_release']);
  });
});

describe('negative: cross-tenant isolation', () => {
  it('a second founder cannot read, list, schedule or create inside the first founder\'s workspace', async () => {
    const { world, scope, campaign, items } = await prepared('items'); const { as, client } = world;
    const other = await world.bootstrapWorkspace('foreign', 'Synthetic Unrelated Shop'); assert.equal(other.status, 201); assert.notEqual(other.body.workspace.tenant_id, scope.tenant_id);
    const q = { tenant_id: scope.tenant_id, project_id: scope.project_id };
    assert.equal((await as(client.get(`/customer/campaigns/${campaign.campaignId}`).query(q), 'foreign')).status, 404);
    assert.equal((await as(client.get('/customer/campaigns').query(q), 'foreign')).status, 404);
    assert.equal((await as(client.get('/customer/calendar').query(calendarQuery(scope)), 'foreign')).status, 404);
    assert.equal((await as(client.get(`/customer/campaigns/${campaign.campaignId}/content-plan`).query({ ...q, start_date: '2026-12-07' }), 'foreign')).status, 404);
    const create = await as(client.post('/customer/campaigns'), 'foreign').send({ ...scope, name: 'Foreign attempt', goal: 'x', display_timezone: 'UTC', idempotency_key: 'n.foreign' }); assert.equal(create.status, 404);
    const sched = await as(client.post(`/customer/campaigns/${campaign.campaignId}/variants/${items.textVariant.variant_id}/schedule`), 'foreign').send({ ...q, idempotency_key: 'n.fs', expected_campaign_version: items.version, revision_id: items.textVariant.current_revision_id, scheduled_for: '2026-12-07T09:00:00.000Z', timezone: 'UTC', local_datetime: '2026-12-07T09:00:00.000', utc_offset_minutes: 0 });
    assert.equal(sched.status, 404);
    const own = await as(client.get('/customer/calendar').query(calendarQuery({ tenant_id: other.body.workspace.tenant_id, project_id: other.body.workspace.project_id })), 'foreign'); assert.equal(own.status, 200); assert.deepEqual([...own.body.entries, ...own.body.unscheduled], [], 'the second founder sees only their own empty calendar');
  });

  it('the second founder cannot ingest into, release, or spend the first founder\'s assets and credits', async () => {
    const { world, scope, intake } = await prepared('intake'); await world.bootstrapWorkspace('foreign', 'Synthetic Unrelated Shop');
    const ingest = await codeOf(world.intake.ingest(FOREIGN_ACTOR, scope, { filename: 'x.png', seed: 'x', idempotency_key: 'n.x-ingest', ...RIGHTS_OWNED })); assert.equal(ingest && ingest.code, 'RESOURCE_NOT_AVAILABLE');
    const release = await codeOf(world.intake.service.referenceForGeneration(FOREIGN_ACTOR, intake.owned.asset_id, scope, { requiredRight: 'image.generate.reference' })); assert.equal(release && release.code, 'RESOURCE_NOT_AVAILABLE');
    const s = world.billing.checkout.createSession({ tenantId: scope.tenant_id }); await world.billing.checkout.deliverCompleted({ eventId: 'evt_n_4', sessionId: s.session_id });
    const foreignTenant = (await world.workspaces.listWorkspacesForAuthUserId(FOREIGN_ID))[0].tenant_id;
    const e = await codeOf(world.billing.paidRun({ tenantId: foreignTenant, projectId: world.workspaces.workspaces.get(FOREIGN_ID)[0].project_id, executionClass: 'image.normal', generationId: 'gen_foreign', idempotencyKey: 'n.foreign.run', produce: async () => 'must not run' }));
    assert.equal(e && e.code, 'ENTITLEMENT_INACTIVE', 'the first founder\'s payment grants nothing to another tenant');
    assert.deepEqual(world.billing.repository.listLedger(foreignTenant), []);
  });
});

describe('negative: calendar never publishes', () => {
  it('scheduling leaves zero publications; no calendar or publish route exists; an unapproved draft cannot even be scheduled', async () => {
    const { world, scope, campaign, items } = await prepared('items'); const { as, client } = world;
    const body = { tenant_id: scope.tenant_id, project_id: scope.project_id };
    const tooEarly = await as(client.post(`/customer/campaigns/${campaign.campaignId}/variants/${items.textVariant.variant_id}/schedule`)).send({ ...body, idempotency_key: 'n.early', expected_campaign_version: items.version, revision_id: items.textVariant.current_revision_id, scheduled_for: '2026-12-07T09:00:00.000Z', timezone: 'Europe/London', local_datetime: '2026-12-07T09:00:00.000', utc_offset_minutes: 0 });
    assert.ok([400, 409].includes(tooEarly.status));
    const scheduled = await scheduleDraft(world, { scope, campaignId: campaign.campaignId, variant: items.textVariant, version: items.version }); assert.equal(scheduled.publishedItems, 0);
    for (const method of ['post', 'put', 'patch', 'delete']) assert.equal((await as(client[method]('/customer/calendar'))).status, 404, `${method} /customer/calendar`);
    for (const path of [`/customer/calendar/publish`, `/customer/campaigns/${campaign.campaignId}/variants/${items.textVariant.variant_id}/publish`, '/customer/social/publish']) { const r = await as(client.post(path)).send(body); assert.ok(r.status >= 400, `${path} -> ${r.status}`); assert.equal(r.status === 200 || r.status === 201, false); }
    const detail = await as(client.get(`/customer/campaigns/${campaign.campaignId}`).query(body)); const v = detail.body.campaign.items.flatMap((i) => i.variants).find((x) => x.variant_id === items.textVariant.variant_id);
    assert.equal(v.workflow, 'scheduled'); assert.ok(!v.publication);
    const state = world.campaignRepository.state.campaigns.get(campaign.campaignId); assert.equal(state.publications.size, 0); assert.equal(state.attempts.size, 0);
    const cal = await as(client.get('/customer/calendar').query(calendarQuery(scope))); assert.ok(cal.body.entries.every((e) => e.occurrence_kind === 'scheduled' && e.publication_id === null));
    assert.equal(guard.attempts, 0);
  });
});

describe('negative: the quality gate is advisory and cannot block', () => {
  it('a failing assessment (even with a blocking authorisation reference configured) never stops approval or scheduling', async () => {
    const world = createWorld({ quality: { blockingAuthorisation: 'synthetic-amendment-b-ref' } }); const o = await onboard(world); await intakeAssets(world, o.scope);
    const c = await createCampaign(world, o.scope); const items = await planAndItems(world, o.scope, c.campaignId, c.version);
    const brain = world.brandBrainRepository.getByProjectAndBrand(o.scope.project_id, o.scope.brand_id);
    const subject = { content_kind: 'copy', asset_version_id: 'text:blocked-check', asset_sha256: 'a'.repeat(64), campaign_brief_id: c.campaignId, brand_brain_version: String(brain.metadata.version), provider: 'fake.still.v1', model: 'none' };
    const everyCriterionFails = Object.fromEntries(['brand_fidelity', 'product_accuracy', 'audience_relevance', 'commercial_creative_quality', 'technical_integrity', 'originality', 'commercial_effectiveness', 'approved_claims', 'compliance_rights', 'platform_suitability'].map((k) => [k, { verdict: 'fail', score: 0 }]));
    const scope = { ...o.scope, campaign_id: c.campaignId, content_item_id: items.textItemId, variant_id: items.textVariant.variant_id };
    const verdict = await world.quality.service.assess({ scope, revision_id: items.textVariant.current_revision_id, subject, evidence: world.quality.buildEvidence(subject, everyCriterionFails, scope, items.textVariant.current_revision_id) });
    assert.equal(verdict.eligible, false); assert.equal(verdict.blocks, false); assert.equal(verdict.advisory, true); assert.equal(verdict.requires_customer_review, true); assert.equal(verdict.recorded, true);
    assert.equal(world.quality.service.describe().mode, 'advisory'); assert.equal(Object.hasOwn(world.quality.service, 'block'), false); assert.equal(Object.hasOwn(world.quality.service, 'enforce'), false);
    const scheduled = await scheduleDraft(world, { scope: o.scope, campaignId: c.campaignId, variant: items.textVariant, version: items.version });
    assert.ok(scheduled.ids.schedule_id, 'approval and scheduling proceed despite every criterion failing');
    assert.equal((await world.quality.service.list({ scope, revision_id: items.textVariant.current_revision_id })).length, 1);
  });

  it('the per-revision evidence record cap holds: records beyond the cap are refused and not stored (QUALITY_RECORD_LIMIT)', async () => {
    const world = createWorld({ quality: { maxPerRevision: 2 } }); const o = await onboard(world); await intakeAssets(world, o.scope);
    const c = await createCampaign(world, o.scope); const items = await planAndItems(world, o.scope, c.campaignId, c.version);
    const subjectN = (n) => ({ content_kind: 'copy', asset_version_id: `text:cap-check-${n}`, asset_sha256: String(n).repeat(64), campaign_brief_id: c.campaignId, brand_brain_version: '1', provider: 'fake.still.v1', model: 'none' }); // distinct subjects: identical records are de-duplicated, not counted
    const scope = { ...o.scope, campaign_id: c.campaignId, content_item_id: items.textItemId, variant_id: items.textVariant.variant_id };
    const call = (n) => { const subject = subjectN(n); return world.quality.service.assess({ scope, revision_id: items.textVariant.current_revision_id, subject, evidence: world.quality.buildEvidence(subject, {}, scope, items.textVariant.current_revision_id) }); };
    assert.equal((await call(1)).recorded, true); assert.equal((await call(2)).recorded, true);
    const third = await call(3); assert.equal(third.recorded, false); assert.equal(third.eligible, false); assert.match(JSON.stringify(third), /QUALITY_RECORD_LIMIT/);
    assert.equal((await world.quality.service.list({ scope, revision_id: items.textVariant.current_revision_id })).length, 2, 'the over-cap record was not stored');
  });

  it('is default-off: no flag means no service, and an enabled gate without a pinned policy refuses to construct', () => {
    assert.equal(createQualityService({ env: {}, repository: null }), null);
    assert.throws(() => createQualityService({ env: { CREATIVE_QUALITY_GATE_ENABLED: 'true' }, repository: new InMemoryQualityRepository() }), (e) => e.code === 'QUALITY_POLICY_PIN_MISSING');
  });
});

describe('negative: composition has no unsandboxed path and no real pixels are claimed', () => {
  it('the real still compositor refuses a local mode without the explicit test flag and fails closed when the sandbox is unavailable', async () => {
    assert.throws(() => new StillCompositor({ fontFile: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', isolation: 'local' }), /STILL_SANDBOX_REQUIRED/);
    assert.throws(() => new StillCompositor({ fontFile: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', isolation: 'none' }), /STILL_SANDBOX_REQUIRED/);
    const unavailable = new StillCompositor({ fontFile: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', spawn: () => { throw new Error('no bwrap here'); } });
    const [slide] = slidesFor(['One']); const e = await codeOf(unavailable.compose({ ...slide, profile: { aspect_ratio: '1:1' } }));
    assert.ok(e && ['STILL_SANDBOX_UNAVAILABLE', 'STILL_FONT_INVALID'].includes(e.code), `fails closed, got ${e && e.code}`); // font code if the font is absent in this container
  });

  it('carousel bounds are enforced before any composition or charge (1 and 11 slides)', async () => {
    const { world } = await prepared('onboarded');
    for (const n of [1, 11]) assert.equal((await codeOf(world.creative.carousel.assemble({ slides: slidesFor(Array.from({ length: n }, (_, i) => `S${i}`)), profile: { aspect_ratio: '1:1' } }))).code, 'CAROUSEL_SLIDE_COUNT_INVALID');
    assert.equal(world.creative.compositor.composeCalls, 0);
  });
});

describe('treatment adapter and mocked payment are exercised in isolation', () => {
  it('an invalid treatment yields no DNA and is not recorded', async () => {
    const { world } = await prepared('onboarded'); assert.equal(world.creative.treatmentToDna({ concept: {} }, { brandBrain: {} }), null);
  });
  it('the mocked checkout never reaches Stripe and unknown sessions are refused', async () => {
    const { world, scope } = await prepared('onboarded'); const e = await codeOf(world.billing.checkout.deliverCompleted({ eventId: 'evt_n_9', sessionId: 'cs_mock_unknown' })); assert.equal(e && e.code, 'MOCK_CHECKOUT_SESSION_UNKNOWN');
    const paid = await mockedPayment(world, scope.tenant_id); assert.equal(paid.balanceAfterGrant.ledger_balance, 60); assert.equal(world.billing.checkout.stripeNetworkCalls, 0);
  });
});
