'use strict';
// Lane H: the deterministic, fully offline synthetic-founder walk. Used by test/acc01-founder-journey.test.js and by `npm run journey:offline`.
// Real production code behind the real express app and real services; in-memory repositories and fakes only; evidenceClass is always SIMULATED.
const assert = require('node:assert/strict');
const { createWorld, FOUNDER_ID } = require('./world');
const { sha256, canonical, FIXED_NOW } = require('./determinism');
const { InMemoryMediaAssetRepository, RightsAwareMediaReferenceLoader, objectKey } = require('../../../src/media');
const { decideRelease } = require('../../../src/reference-studio/referenceGuard');
const { evidenceDigest } = require('../../../src/quality/creativeAcceptance');
const { createHash } = require('node:crypto');
const GENERATE_REFS = ['image.generate.reference', 'video.generate.reference'];

const SCHEMA = 'acc01-offline-journey.v1';
const FOUNDER_ACTOR = Object.freeze({ kind: 'customer', auth_user_id: FOUNDER_ID });
const RIGHTS_OWNED = Object.freeze({ source_kind: 'upload', rights_basis: 'owned', use_scope: 'brand_asset', people_present: false, retention_class: 'campaign', expires_at: '2027-12-01T00:00:00Z' });
// reference_only fixtures declare EVERY other C5 fact (people_present, consent where people appear, a future expiry), so no other guard
// (PEOPLE_UNDECLARED, CONSENT_MISSING, ASSET_EXPIRED) can mask the REFERENCE_ONLY branch: it is the only thing that can deny them.
const RIGHTS_REFERENCE_ONLY = Object.freeze({ source_kind: 'upload', rights_basis: 'reference_only', people_present: false, retention_class: 'short', expires_at: '2027-06-01T00:00:00Z' });
const RIGHTS_REFERENCE_ONLY_WITH_CONSENT = Object.freeze({ ...RIGHTS_REFERENCE_ONLY, people_present: true, consent_ref: 'CONSENT-SYN-REF-1' });
const SLIDE_TEXTS = Object.freeze(['Meet the maker', 'Made in small batches', 'Follow for more']);

const codeOfPromise = (p) => p.then(() => null, (e) => e);
const calendarQuery = (scope) => ({ tenant_id: scope.tenant_id, project_id: scope.project_id, from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z' });

// ---- individual phases (each returns { ids, hashes, checks }) so tests can reuse them against a world they prepared ----
async function onboard(world) {
  const { as, client } = world; const checks = [];
  const ok = (name, cond, extra) => { assert.ok(cond, `${name}${extra ? ` ${extra}` : ''}`); checks.push(name); };
  ok('unauthenticated workspace read is refused (401)', (await client.get('/customer/workspace')).status === 401);
  ok('signed-in founder starts with no workspace', (await as(client.get('/customer/workspace'), 'founder-fresh')).body.status === 'missing_workspace');
  const created = await world.bootstrapWorkspace('founder', 'Synthetic Atelier'); ok('workspace bootstrap creates tenant/project/brand', created.status === 201, JSON.stringify(created.body));
  const ws = created.body.workspace; world.projectId = ws.project_id; const scope = { tenant_id: ws.tenant_id, project_id: ws.project_id, brand_id: ws.brand_id };
  const again = await as(client.post('/customer/workspace/bootstrap'), 'founder-fresh').send({ business_name: 'Must not create another' });
  ok('bootstrap is idempotent', again.status === 201 && again.body.workspace.brand_id === ws.brand_id);
  const draft = { idempotency_key: 'h.onboarding.partial', expected_version: 0, current_step: 3, sector_key: 'perfume', sector_source: 'customer', channels: ['instagram'], channels_source: 'customer', draft: { business_name: 'Synthetic Atelier', description: 'Synthetic independent maker of small-batch goods', goal: 'Get more customers for my business' } };
  const saved = await as(client.put('/customer/workspace/onboarding')).send(draft); ok('onboarding draft saved (version 1)', saved.status === 200 && saved.body.onboarding.version === 1, JSON.stringify(saved.body));
  const incomplete = await as(client.put('/customer/workspace/onboarding')).send({ idempotency_key: 'h.onboarding.incomplete', expected_version: 1, complete: true });
  ok('draft description cannot silently become a confirmed Brand Brain (422)', incomplete.status === 422);
  const replay = await as(client.put('/customer/workspace/onboarding')).send(draft); ok('replayed onboarding save is flagged replayed', replay.status === 200 && replay.body.replayed === true);
  const stale = await as(client.put('/customer/workspace/onboarding')).send({ ...draft, idempotency_key: 'h.onboarding.stale' }); ok('stale onboarding version is refused (409)', stale.status === 409);
  const resumed = await as(client.get('/customer/workspace/onboarding')); ok('onboarding resumes with the saved step', resumed.body.onboarding.current_step === 3);
  const brainBody = { name: 'Synthetic Atelier', identity: { description: draft.draft.description }, audience: { summary: 'Synthetic local customers' }, commercial: { differentiators: ['Hand finished'], approved_claims: ['Made in small batches'] } };
  const brain = await as(client.put('/customer/workspace/brand-brain')).send(brainBody); ok('Brand Brain corrected by the owner', brain.status === 200, JSON.stringify(brain.body));
  const done = await as(client.put('/customer/workspace/onboarding')).send({ idempotency_key: 'h.onboarding.confirm', expected_version: 1, complete: true }); ok('onboarding completed', done.status === 200 && done.body.onboarding.status === 'completed', JSON.stringify(done.body));
  return { scope, ids: { tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id }, hashes: { brand_brain_sha256: sha256({ ...brain.body.brand_brain, metadata: { version: brain.body.brand_brain.metadata && brain.body.brand_brain.metadata.version } }) }, checks };
}

async function intakeAssets(world, scope) {
  const checks = []; const ok = (name, cond) => { assert.ok(cond, name); checks.push(name); };
  const owned = await world.intake.ingest(FOUNDER_ACTOR, scope, { filename: 'product-packshot.png', seed: 'owned-product', idempotency_key: 'h.intake.owned', ...RIGHTS_OWNED });
  ok('owned product asset is ready with its C5 rights fields echoed', owned.ready.state === 'ready' && owned.ready.rights_basis === 'owned' && owned.ready.use_scope === 'brand_asset' && owned.ready.people_present === false && owned.ready.retention_class === 'campaign');
  const ref = await world.intake.ingest(FOUNDER_ACTOR, scope, { filename: 'competitor-style-reference.png', seed: 'reference-only', idempotency_key: 'h.intake.reference', ...RIGHTS_REFERENCE_ONLY });
  ok('reference_only asset is accepted for analysis with use_scope derived as reference_only', ref.ready.state === 'ready' && ref.ready.rights_basis === 'reference_only' && ref.ready.use_scope === 'reference_only');
  const right = { requiredRight: 'image.generate.reference' };
  const released = await world.intake.service.referenceForGeneration(FOUNDER_ACTOR, owned.asset_id, scope, right);
  ok('owned asset is released for generation with matching bytes', released.sha256 === owned.sha256 && Buffer.compare(released.bytes, owned.bytes) === 0);
  let refusal = null; try { await world.intake.service.referenceForGeneration(FOUNDER_ACTOR, ref.asset_id, scope, right); } catch (e) { refusal = e; }
  ok('reference_only asset is REFUSED for generation (RESOURCE_NOT_AVAILABLE 404)', refusal && refusal.code === 'RESOURCE_NOT_AVAILABLE' && refusal.status === 404);
  // (1) Only the reference_only branch can deny these assets: every other fact is declared and clean, the reason is exactly REFERENCE_ONLY,
  // and flipping ONLY the reference_only markers makes the very same row releasable.
  const refWithConsent = await world.intake.ingest(FOUNDER_ACTOR, scope, { filename: 'competitor-people-reference.png', seed: 'reference-only-consent', idempotency_key: 'h.intake.reference.consent', ...RIGHTS_REFERENCE_ONLY_WITH_CONSENT });
  const now = world.now(); const gen = { kind: 'generation_provider', tenant_id: scope.tenant_id };
  for (const [label, asset] of [['people_present=false', ref], ['people_present=true with consent', refWithConsent]]) {
    const row = world.intake.intakes.get(asset.asset_id);
    ok(`reference_only fixture (${label}) declares every other guard fact and is unexpired`, row.people_present === (label === 'people_present=false' ? false : true) && (row.people_present === false || Boolean(row.consent_ref)) && new Date(row.expires_at) > now && row.state === 'ready');
    const verdict = decideRelease({ asset: row, destination: gen, now });
    ok(`reference_only (${label}) is denied by the REFERENCE_ONLY branch and by nothing else`, verdict.allowed === false && verdict.reason === 'REFERENCE_ONLY', verdict.reason);
    const unmarked = decideRelease({ asset: { ...row, use_scope: 'brand_asset', rights_basis: 'owned' }, destination: gen, now });
    ok(`the same row without reference_only markers (${label}) is releasable: no other guard was masking the branch`, unmarked.allowed === true, unmarked.reason);
    let e = null; try { await world.intake.service.referenceForGeneration(FOUNDER_ACTOR, asset.asset_id, scope, right); } catch (err) { e = err; }
    ok(`service refuses the reference_only asset (${label}) with the generic 404`, e && e.code === 'RESOURCE_NOT_AVAILABLE' && e.status === 404);
  }
  // (3a) Insert-time rights stripping: complete() withholds *.generate.reference from media_assets.allowed_uses for reference_only assets.
  const usesOf = (a) => world.intake.mediaAssets.get(a.asset_id).allowed_uses;
  ok('insert-time stripping: owned asset keeps image.generate.reference in allowed_uses', usesOf(owned).includes('image.generate.reference'));
  for (const a of [ref, refWithConsent]) ok('insert-time stripping: reference_only asset allowed_uses lacks every *.generate.reference right but keeps campaign.preview', GENERATE_REFS.every((r) => !usesOf(a).includes(r)) && usesOf(a).includes('campaign.preview'), JSON.stringify(usesOf(a)));
  // (3b) Read-time/loader denial, tested separately: even when allowed_uses WRONGLY advertises the right (legacy or tampered row), release is still denied.
  const real = usesOf(ref).slice(); world.intake.mediaAssets.get(ref.asset_id).allowed_uses = [...real, 'image.generate.reference'];
  let forgedErr = null; try { await world.intake.service.referenceForGeneration(FOUNDER_ACTOR, ref.asset_id, scope, right); } catch (err) { forgedErr = err; } finally { world.intake.mediaAssets.get(ref.asset_id).allowed_uses = real; }
  ok('service denies a reference_only asset even though allowed_uses wrongly advertises image.generate.reference', forgedErr && forgedErr.code === 'RESOURCE_NOT_AVAILABLE');
  const loaderCase = async (intakeRow, assetId) => { // the REAL RightsAwareMediaReferenceLoader over the real in-memory media repository
    const repository = new InMemoryMediaAssetRepository(); const reads = []; const png = world.intake.syntheticPng('loader');
    await repository.create({ asset_id: assetId, tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id, source_kind: 'reference', media_kind: 'image', storage_bucket: 'media-bucket', storage_key: objectKey({ tenantId: scope.tenant_id, projectId: scope.project_id, mediaKind: 'image', assetId, extension: 'png' }), mime_type: 'image/png', allowed_uses: ['campaign.preview', 'image.generate.reference'], status: 'active', created_at: now.toISOString() });
    repository.setIntake(assetId, intakeRow);
    const loader = new RightsAwareMediaReferenceLoader({ repository, storage: { bucket: 'media-bucket', download: async (x) => { reads.push(x); return png; } }, delivery: 'bytes', now: () => now });
    return codeOfPromise(loader.load({ asset_id: assetId, tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id, required_right: 'image.generate.reference' })).then((e) => ({ e, reads }));
  };
  const refRow = world.intake.intakes.get(ref.asset_id); const loaderDenied = await loaderCase(refRow, ref.asset_id);
  ok('loader denies a reference_only asset whose allowed_uses advertises the right, and reads no bytes', loaderDenied.e && loaderDenied.e.code === 'MEDIA_ASSET_NOT_AVAILABLE' && loaderDenied.reads.length === 0);
  const loaderAllowed = await loaderCase({ ...world.intake.intakes.get(owned.asset_id) }, owned.asset_id);
  ok('control: the same loader serves the owned asset (so the denial above is the reference_only branch, not a broken loader)', loaderAllowed.e === null && loaderAllowed.reads.length === 1);
  return { owned, ref, ids: { owned_asset_id: owned.asset_id, reference_only_asset_id: ref.asset_id, reference_only_consent_asset_id: refWithConsent.asset_id }, hashes: { owned_asset_sha256: owned.sha256, reference_only_asset_sha256: ref.sha256, reference_only_consent_asset_sha256: refWithConsent.sha256 }, checks, refusalCode: refusal.code };
}

async function createCampaign(world, scope) {
  const { as, client } = world; const checks = []; const ok = (name, cond, extra) => { assert.ok(cond, `${name}${extra ? ` ${extra}` : ''}`); checks.push(name); };
  const goal = { ...scope, goal: 'Get more customers for my business', display_timezone: 'Europe/London', idempotency_key: 'h.recommendation' };
  const rec = await as(client.post('/customer/campaign-recommendations')).send(goal); ok('goal recommendation created without invented performance evidence', rec.status === 201 && rec.body.recommendation.not_enough_data_yet === true, JSON.stringify(rec.body).slice(0, 200));
  const recAgain = await as(client.post('/customer/campaign-recommendations')).send(goal); ok('recommendation replay returns the same record', JSON.stringify(recAgain.body.recommendation) === JSON.stringify(rec.body.recommendation));
  const payload = { ...rec.body.recommendation.create_campaign_payload, idempotency_key: 'h.campaign' };
  const made = await as(client.post('/customer/campaigns')).send(payload); ok('campaign created', made.status === 201, JSON.stringify(made.body));
  const replay = await as(client.post('/customer/campaigns')).send(payload); ok('campaign create replay returns the same campaign', replay.body.campaign.campaign_id === made.body.campaign.campaign_id);
  const campaignId = made.body.campaign.campaign_id;
  return { campaignId, version: made.body.result.campaign_version, ids: { recommendation_id: rec.body.recommendation.recommendation_id, campaign_id: campaignId }, hashes: { recommendation_sha256: sha256(rec.body.recommendation) }, checks };
}

async function planAndItems(world, scope, campaignId, version) {
  const { as, client } = world; const checks = []; const ok = (name, cond, extra) => { assert.ok(cond, `${name}${extra ? ` ${extra}` : ''}`); checks.push(name); };
  const planRes = await as(client.get(`/customer/campaigns/${campaignId}/content-plan`).query({ tenant_id: scope.tenant_id, project_id: scope.project_id, start_date: '2026-12-07' }));
  ok('deterministic content plan is read-only and provider-free', planRes.status === 200 && planRes.body.plan.contract_version === 'content-plan.v1', JSON.stringify(planRes.body).slice(0, 200));
  const plan = planRes.body.plan; const imageItem = plan.items.find((i) => i.content_item && i.content_item.format === 'image' && i.is_post);
  ok('plan contains a planned image post', Boolean(imageItem));
  const base = { tenant_id: scope.tenant_id, project_id: scope.project_id };
  const text = await as(client.post(`/customer/campaigns/${campaignId}/content-items`)).send({ ...base, idempotency_key: 'h.item.text', expected_campaign_version: version, name: 'Launch post', format: 'text', platform: 'instagram', placement: 'feed', destination_label: 'Instagram', initial_content: { title: null, body: 'Synthetic customer-written launch post.', caption: null, alt_text: null, asset_refs: [] } });
  ok('customer-written text content item added', text.status === 201, JSON.stringify(text.body));
  const textReplay = await as(client.post(`/customer/campaigns/${campaignId}/content-items`)).send({ ...base, idempotency_key: 'h.item.text', expected_campaign_version: version, name: 'Launch post', format: 'text', platform: 'instagram', placement: 'feed', destination_label: 'Instagram', initial_content: { title: null, body: 'Synthetic customer-written launch post.', caption: null, alt_text: null, asset_refs: [] } });
  ok('content item replay returns the same variant', textReplay.body.result.created_ids.variant_ids[0] === text.body.result.created_ids.variant_ids[0]);
  const image = await as(client.post(`/customer/campaigns/${campaignId}/content-items`)).send({ ...base, idempotency_key: 'h.item.image', expected_campaign_version: text.body.campaign.version, ...imageItem.content_item, initial_content: imageItem.initial_content });
  ok('planned image content item added as a draft (no media yet)', image.status === 201, JSON.stringify(image.body));
  const findVariant = (body, name) => body.campaign.items.find((i) => i.name === name).variants[0];
  const textVariant = findVariant(image.body, 'Launch post'); const imageVariant = findVariant(image.body, imageItem.content_item.name);
  const itemId = (name) => image.body.campaign.items.find((i) => i.name === name).content_item_id;
  return { plan, planSha256: sha256(plan), version: image.body.campaign.version, textVariant, imageVariant, textItemId: itemId('Launch post'), imageItemId: itemId(imageItem.content_item.name), checks,
    ids: { text_variant_id: textVariant.variant_id, image_variant_id: imageVariant.variant_id }, hashes: { content_plan_sha256: sha256(plan) } };
}

async function treatmentAndQuality(world, { scope, campaignId, imageItemId, imageVariant, textItemId, textVariant, brandBrainVersion }) {
  const checks = []; const ok = (name, cond, extra) => { assert.ok(cond, `${name}${extra ? ` ${extra}` : ''}`); checks.push(name); };
  const treatment = world.creative.treatment(); const dna = world.creative.treatmentToDna(treatment, { brandBrain: {} });
  ok('treatment -> content DNA plan adapter returns a plan record', dna !== null && dna.provenance === 'treatment_plan' && dna.verified_against_output === false && /^[0-9a-f]{64}$/.test(dna.treatment_ref.sha256));
  const dnaRecords = new Map([[imageVariant.current_revision_id, dna]]); // stand-in store: the Postgres DNA persistence is not wired offline
  const scopeFor = (itemId, variant) => ({ tenant_id: scope.tenant_id, project_id: scope.project_id, brand_id: scope.brand_id, campaign_id: campaignId, content_item_id: itemId, variant_id: variant.variant_id });
  const subject = { content_kind: 'image', asset_version_id: `treatment:${dna.treatment_ref.sha256.slice(0, 16)}`, asset_sha256: dna.treatment_ref.sha256, campaign_brief_id: campaignId, brand_brain_version: String(brandBrainVersion), provider: 'fake.still.v1', model: 'none' };
  // One criterion deliberately FAILS: the quality service must report it and record it, but must never block anything downstream.
  const imageScope = scopeFor(imageItemId, imageVariant); const failing = await world.quality.service.assess({ scope: imageScope, revision_id: imageVariant.current_revision_id, subject, evidence: world.quality.buildEvidence(subject, { brand_fidelity: { verdict: 'fail', score: 2 } }, imageScope, imageVariant.current_revision_id) });
  ok('advisory quality record stored for the image revision', failing.recorded === true && failing.advisory === true, JSON.stringify(failing).slice(0, 300));
  ok('failing criterion is reported but does not block (eligible=false, blocks=false)', failing.eligible === false && failing.blocks === false && failing.requires_customer_review === true);
  const textSubject = { ...subject, content_kind: 'copy', asset_version_id: 'text:launch-post', asset_sha256: sha256('Synthetic customer-written launch post.') };
  // (2) Forged / unkeyed evidence is refused (M-B1 HMAC integrity). Every criterion below WOULD pass (verdict pass, score 9 >= 8) if its digest were trusted,
  // so the only thing that can make it ineligible is the integrity check; removing that check makes this step red.
  const textSubject0 = { ...subject, content_kind: 'copy', asset_version_id: 'text:forged-launch-post', asset_sha256: sha256('Synthetic forged launch post.') };
  const scope0 = scopeFor(textItemId, textVariant); const rev0 = textVariant.current_revision_id; const honest = world.quality.buildEvidence(textSubject0, {}, scope0, rev0);
  const retag = (fn) => Object.fromEntries(Object.entries(honest).map(([c, e]) => [c, { ...e, evidence_digest: fn(c, e) }]));
  const unkeyed = retag((c, e) => createHash('sha256').update(canonical({ c, v: e.verdict, s: e.score, e: e.evaluator, b: e.basis_ref, fp: e.subject_fingerprint })).digest('hex')); // old unkeyed scheme
  const wrongKey = retag((c, e) => evidenceDigest(c, e, e.subject_fingerprint, 'q7Zk-different-harness-key-M4xV9pLw2RtB8nYc'));
  const garbage = retag(() => '0'.repeat(64)); const missing = retag(() => undefined);
  for (const [label, evidence] of [['unkeyed SHA-256 digests', unkeyed], ['digests under the wrong key', wrongKey], ['all-zero digests', garbage], ['absent digests', missing]]) {
    const r = await world.quality.service.assess({ scope: scopeFor(textItemId, textVariant), revision_id: textVariant.current_revision_id, subject: textSubject0, evidence });
    ok(`forged evidence (${label}) is never eligible and is flagged EVIDENCE_INTEGRITY`, r.eligible === false && r.blocks === false && JSON.stringify(r.reasons || r).includes('EVIDENCE_INTEGRITY'), JSON.stringify(r).slice(0, 300));
  }
  const honestVerdict = await world.quality.service.assess({ scope: scopeFor(textItemId, textVariant), revision_id: textVariant.current_revision_id, subject: textSubject0, evidence: honest });
  ok('control: the same evidence with keyed HMAC digests is eligible, so only integrity separated it from the forged variants', honestVerdict.eligible === true);
  const textScope = scopeFor(textItemId, textVariant); const passing = await world.quality.service.assess({ scope: textScope, revision_id: textVariant.current_revision_id, subject: textSubject, evidence: world.quality.buildEvidence(textSubject, {}, textScope, textVariant.current_revision_id) });
  ok('a passing assessment is also advisory-only', passing.eligible === true && passing.blocks === false);
  return { dna, dnaRecords, failing, passing, checks, ids: { quality_record_image: failing.record_id || null, quality_record_text: passing.record_id || null }, hashes: { dna_sha256: sha256(dna), treatment_sha256: dna.treatment_ref.sha256, quality_image_record_sha256: failing.record_sha256, quality_text_record_sha256: passing.record_sha256 } };
}

async function mockedPayment(world, tenantId) {
  const checks = []; const ok = (name, cond, extra) => { assert.ok(cond, `${name}${extra ? ` ${extra}` : ''}`); checks.push(name); };
  const b = world.billing; const before = await b.paidRun({ tenantId, projectId: world.projectId, executionClass: 'image.normal', generationId: 'gen_pre_payment', idempotencyKey: 'h.pre', produce: async () => { throw new Error('must not run'); } }).then(() => null, (e) => e);
  ok('generation is BLOCKED before any entitlement exists (nothing produced)', before && before.code === 'ENTITLEMENT_INACTIVE', before && before.code);
  const session = b.checkout.createSession({ tenantId, planCode: 'standard' }); ok('mock checkout session created (never Stripe)', session.mode === 'mock' && session.livemode === false && /^cs_mock_/.test(session.session_id));
  const evt = await b.checkout.deliverCompleted({ eventId: 'evt_mock_0001', sessionId: session.session_id }); ok('mock payment event activates the entitlement and grants monthly credits', evt.replayed === false && Boolean(evt.grant_entry_id));
  const replay = await b.checkout.deliverCompleted({ eventId: 'evt_mock_0001', sessionId: session.session_id }); ok('replayed payment event changes nothing', replay.replayed === true);
  const balance = await b.billingService.readBalance({ tenantId }); ok('balance is exactly one monthly grant after the replay (60)', balance.ledger_balance === 60 && balance.reserved_balance === 0, JSON.stringify(balance));
  return { checks, ids: { checkout_session_id: session.session_id, event_id: 'evt_mock_0001', entitlement_id: evt.entitlement_id }, hashes: { grant_entry_sha256: sha256(b.repository.listLedger(tenantId)[0]) }, balanceAfterGrant: balance };
}

async function composeCarousel(world, { scope, ownedAsset, tenantId }) {
  const checks = []; const ok = (name, cond, extra) => { assert.ok(cond, `${name}${extra ? ` ${extra}` : ''}`); checks.push(name); };
  const released = await world.intake.service.referenceForGeneration(FOUNDER_ACTOR, ownedAsset.asset_id, scope, { requiredRight: 'image.generate.reference' });
  ok('only the rights-cleared owned asset is released into composition', released.sha256 === ownedAsset.sha256);
  const run = await world.billing.paidRun({ tenantId, projectId: scope.project_id, executionClass: 'image.normal', generationId: 'gen_carousel_001', idempotencyKey: 'h.carousel',
    produce: () => world.creative.assemblerFor(world.brandBrainRepository.getByProjectAndBrand(scope.project_id, scope.brand_id)).assemble({ slides: world.creative.slidesFor(SLIDE_TEXTS), profile: { aspect_ratio: '1:1' } }) });
  const { manifest, slides } = run.output;
  ok('carousel assembled through the real assembler (3 slides, bg-carousel.v1)', manifest.version === 'bg-carousel.v1' && manifest.slide_count === 3 && slides.length === 3);
  ok('carousel verifies against its manifest', world.creative.verifyCarousel(manifest, [...slides]) === true);
  ok('composition used the injected fake, not a sandbox (no process was spawned)', world.creative.compositor.composeCalls === 3 && world.creative.compositor.processesSpawned === 0);
  const balance = await world.billing.billingService.readBalance({ tenantId }); ok('credits debited exactly once for the carousel (60 - 2 = 58)', balance.ledger_balance === 58 && balance.reserved_balance === 0, JSON.stringify(balance));
  return { manifest, slides, run, checks, balance, ids: { reservation_entry_id: run.reservation.ledger_entry_id, debit_entry_id: run.debit.ledger_entry_id }, hashes: { carousel_manifest_sha256: manifest.manifest_sha256, slide_sha256: manifest.slides.map((s) => s.sha256), released_asset_sha256: released.sha256 } };
}

async function scheduleDraft(world, { scope, campaignId, variant, version }) {
  const { as, client } = world; const checks = []; const ok = (name, cond, extra) => { assert.ok(cond, `${name}${extra ? ` ${extra}` : ''}`); checks.push(name); };
  const base = `/customer/campaigns/${campaignId}/variants/${variant.variant_id}`; const body = { tenant_id: scope.tenant_id, project_id: scope.project_id }; let ver = version; const rev = variant.current_revision_id;
  const post = async (path, extra) => as(client.post(base + path)).send({ ...body, ...extra });
  const early = await post('/schedule', { idempotency_key: 'h.schedule.early', expected_campaign_version: ver, revision_id: rev, scheduled_for: '2026-12-07T09:00:00.000Z', timezone: 'Europe/London', local_datetime: '2026-12-07T09:00:00.000', utc_offset_minutes: 0 });
  ok('scheduling an unapproved draft is refused (400/409) and leaves no schedule', [400, 409].includes(early.status), JSON.stringify(early.body));
  const review = await post('/review', { idempotency_key: 'h.review', expected_campaign_version: ver, revision_id: rev }); ok('submitted for review', review.status === 200); ver = review.body.campaign.version;
  const render = await post('/preview-renders', { idempotency_key: 'h.render', revision_id: rev }); ok('trusted preview rendered', render.status === 201);
  const ack = await post('/preview-acknowledgements', { idempotency_key: 'h.ack', expected_campaign_version: ver, revision_id: rev, render_receipt_id: render.body.preview.render_receipt_id, acknowledged: true }); ok('preview acknowledged by the owner', ack.status === 200); ver = ack.body.campaign.version;
  const approve = await post('/approval', { idempotency_key: 'h.approve', expected_campaign_version: ver, revision_id: rev, preview_id: ack.body.result.created_ids.preview_ids[0], approved: true }); ok('owner approval recorded', approve.status === 200 && approve.body.campaign.items.flatMap((i) => i.variants).find((v) => v.variant_id === variant.variant_id).workflow === 'approved', JSON.stringify(approve.body).slice(0, 200)); ver = approve.body.campaign.version;
  const sched = await post('/schedule', { idempotency_key: 'h.schedule', expected_campaign_version: ver, revision_id: rev, scheduled_for: '2026-12-07T09:00:00.000Z', timezone: 'Europe/London', local_datetime: '2026-12-07T09:00:00.000', utc_offset_minutes: 0 });
  ok('variant scheduled on the calendar', sched.status === 200 && sched.body.result.created_ids.schedule_ids.length === 1, JSON.stringify(sched.body).slice(0, 300));
  const cal = await as(client.get('/customer/calendar').query(calendarQuery(scope)));
  const entry = cal.body.entries.find((e) => e.variant_id === variant.variant_id);
  ok('calendar shows the item as scheduled with NO publication', cal.status === 200 && entry && entry.occurrence_kind === 'scheduled' && entry.publication_id === null && entry.workflow === 'scheduled');
  // The in-memory campaign repository has no listPublicationHistory (PostgreSQL only; reported in lanes/H.md), so publication evidence is read from the campaign detail DTO and the repository state.
  const detail = await as(client.get(`/customer/campaigns/${campaignId}`).query({ tenant_id: scope.tenant_id, project_id: scope.project_id }));
  const variants = detail.body.campaign.items.flatMap((i) => i.variants); const state = world.campaignRepository.state.campaigns.get(campaignId);
  const statePublications = state.publications.size + (state.attempts ? state.attempts.size : 0);
  const publishedItems = cal.body.entries.filter((e) => e.occurrence_kind === 'published' || e.publication_id).length + variants.filter((v) => v.workflow === 'published' || v.publication).length + statePublications;
  ok('campaign detail and repository state show zero publications or attempts', detail.status === 200 && publishedItems === 0, `published=${publishedItems}`);
  return { checks, publishedItems, version: sched.body.campaign.version, calendar: cal.body, ids: { schedule_id: sched.body.result.created_ids.schedule_ids[0], approval_id: approve.body.result.created_ids.approval_ids[0] }, hashes: { calendar_sha256: sha256(cal.body) } };
}

// ---- the whole journey ----
async function runFounderJourney({ guard = null, nowIso = FIXED_NOW } = {}) {
  const world = createWorld({ nowIso }); const steps = []; const context = {};
  const run = async (id, name, fn) => {
    const step = { n: steps.length + 1, id, name, status: 'FAIL', ids: {}, hashes: {}, checks: [] }; steps.push(step);
    try { const out = await fn(); Object.assign(context, out.context || {}); step.ids = out.ids || {}; step.hashes = out.hashes || {}; step.checks = out.checks || []; step.status = 'PASS'; }
    catch (error) { step.error = String(error && error.message || error).slice(0, 500); throw error; }
  };
  let failure = null;
  try {
    await run('onboarding', 'Workspace onboarding and Brand Brain confirmation', async () => { const o = await onboard(world); world.projectId = o.scope.project_id; return { ...o, context: { scope: o.scope } }; });
    await run('brand_product_intake', 'Brand/product intake with C5 rights fields (owned + reference_only)', async () => { const i = await intakeAssets(world, context.scope); return { ...i, context: { owned: i.owned, ref: i.ref } }; });
    await run('campaign', 'Goal recommendation and campaign creation', async () => { const c = await createCampaign(world, context.scope); return { ...c, context: { campaignId: c.campaignId, version: c.version } }; });
    await run('content_plan_items', 'Content plan and content items', async () => { const p = await planAndItems(world, context.scope, context.campaignId, context.version); return { ...p, context: { items: p } }; });
    await run('treatment_dna_quality', 'Treatment to DNA adapter and advisory quality record', async () => {
      const brain = world.brandBrainRepository.getByProjectAndBrand(context.scope.project_id, context.scope.brand_id);
      const q = await treatmentAndQuality(world, { scope: context.scope, campaignId: context.campaignId, imageItemId: context.items.imageItemId, imageVariant: context.items.imageVariant, textItemId: context.items.textItemId, textVariant: context.items.textVariant, brandBrainVersion: brain.metadata.version }); return { ...q, context: { quality: q } };
    });
    await run('mocked_payment_entitlement', 'MOCKED checkout, entitlement and credit grant', async () => mockedPayment(world, context.scope.tenant_id));
    await run('still_carousel_composition', 'Still/carousel composition behind a credit reservation (fake sandbox)', async () => { const c = await composeCarousel(world, { scope: context.scope, ownedAsset: context.owned, tenantId: context.scope.tenant_id }); return { ...c, context: { carousel: c } }; });
    await run('calendar_draft_schedule', 'Calendar scheduling (no publication)', async () => { const s = await scheduleDraft(world, { scope: context.scope, campaignId: context.campaignId, variant: context.items.textVariant, version: context.items.version }); return { ...s, context: { schedule: s } }; });
  } catch (error) { failure = error; }
  const stepsPassed = steps.filter((s) => s.status === 'PASS').length;
  const publishedItems = context.schedule ? context.schedule.publishedItems : 0;
  const report = {
    schema: SCHEMA, evidenceClass: 'SIMULATED', status: failure ? 'FAIL' : 'PASS', networkAttempts: guard ? guard.attempts : null, publishedItems,
    loopbackConnections: guard ? guard.loopbackConnections : null, fixedClock: nowIso, stripeNetworkCalls: world.billing.checkout.stripeNetworkCalls, providerCalls: 0,
    ids: { tenant_id: context.scope && context.scope.tenant_id, project_id: context.scope && context.scope.project_id, brand_id: context.scope && context.scope.brand_id, campaign_id: context.campaignId },
    steps: steps.map(({ n, id, name, status, ids, hashes, checks, error }) => ({ n, id, name, status, ids, hashes, checks: checks.length, ...(error ? { error } : {}) })),
    stepsPassed, stepsTotal: 8,
  };
  const deterministic = steps.map((s) => ({ id: s.id, status: s.status, hashes: s.hashes }));
  report.hashes = { journey_digest_sha256: sha256(canonical(deterministic)), note: 'digest covers content hashes only (random intake asset ids are excluded)' };
  report.status = failure || stepsPassed !== 8 ? 'FAIL' : 'PASS';
  if (failure) report.failure = String(failure.message || failure).slice(0, 500);
  return { report, world, context };
}
module.exports = { runFounderJourney, onboard, intakeAssets, createCampaign, planAndItems, treatmentAndQuality, mockedPayment, composeCarousel, scheduleDraft, FOUNDER_ACTOR, RIGHTS_OWNED, RIGHTS_REFERENCE_ONLY, RIGHTS_REFERENCE_ONLY_WITH_CONSENT, SLIDE_TEXTS, calendarQuery, SCHEMA };
