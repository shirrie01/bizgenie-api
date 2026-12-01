'use strict';
const assert = require('node:assert/strict'); const { describe, it } = require('node:test');
const { evaluate, policyTemplate, subjectFingerprint, authoriseRegeneration, CRITERIA } = require('../src/quality/creativeAcceptance'); const { validateTreatment } = require('../src/quality/creativeTreatment');
const SUBJECT = { content_kind: 'video', asset_version_id: 'asset-v1', asset_sha256: 'a'.repeat(64), campaign_brief_id: 'brief-1', brand_brain_version: '7', provider: 'google-vertex-ai', model: 'veo-3.1-fast-generate-001' };
const approvedPolicy = () => { const p = policyTemplate(); p.version = 'policy-v1'; p.approved_by_ref = 'founder-approval-1'; for (const c of CRITERIA) p.criteria[c].min_score = 8; return p; };
const allPass = (subject = SUBJECT, policy = approvedPolicy(), over = {}) => Object.fromEntries(CRITERIA.map((c) => [c, { verdict: 'pass', score: 9, evaluator: policy.criteria[c].allowed_evaluators[0], basis_ref: `ev-${c}`, subject_fingerprint: subjectFingerprint(subject), ...(over[c] || {}) }]));
describe('creative acceptance record', () => {
  it('is eligible only when EVERY mandatory criterion passes with an allowed evaluator, an approved threshold and evidence bound to this exact asset version/brief/Brand Brain/provider-model; customer review stays required', () => {
    const r = evaluate({ subject: SUBJECT, evidence: allPass(), policy: approvedPolicy() }); assert.equal(r.eligible, true); assert.equal(r.requires_customer_review, true); assert.deepEqual(r.hard_fails, []); assert.equal(r.aggregate_informational_only, 9); assert.match(r.record_sha256, /^[0-9a-f]{64}$/);
  });
  it('NO invented thresholds: without a founder-approved policy or a min_score every criterion is unverified and nothing is eligible', () => {
    const t = policyTemplate(); const r = evaluate({ subject: SUBJECT, evidence: allPass(SUBJECT, t), policy: t }); assert.equal(r.eligible, false); assert.ok(r.reasons.includes('POLICY_NOT_APPROVED')); assert.equal(r.unverified.length, CRITERIA.length);
    const p = approvedPolicy(); p.criteria.originality.min_score = null; const r2 = evaluate({ subject: SUBJECT, evidence: allPass(SUBJECT, p), policy: p }); assert.equal(r2.eligible, false); assert.deepEqual(r2.unverified, ['originality']); assert.ok(r2.reasons.includes('THRESHOLD_NOT_APPROVED:originality'));
  });
  it('a high aggregate never overrides a hard fail (branding, product accuracy, claims, rights, technical) or a missing mandatory criterion', () => {
    for (const c of ['brand_fidelity', 'product_accuracy', 'approved_claims', 'compliance_rights', 'technical_integrity']) { const p = approvedPolicy(); const r = evaluate({ subject: SUBJECT, evidence: allPass(SUBJECT, p, { [c]: { verdict: 'fail', score: 10 } }), policy: p }); assert.equal(r.eligible, false, c); assert.deepEqual(r.hard_fails, [c]); assert.ok(r.aggregate_informational_only >= 9); }
    const p = approvedPolicy(); const e = allPass(SUBJECT, p); delete e.commercial_effectiveness; const r = evaluate({ subject: SUBJECT, evidence: e, policy: p }); assert.equal(r.eligible, false); assert.deepEqual(r.unverified, ['commercial_effectiveness']);
  });
  it('a technically excellent but generic asset is not commercially ready: originality and commercial effectiveness below threshold, or judged only by a model, block eligibility', () => {
    const p = approvedPolicy(); const low = evaluate({ subject: SUBJECT, evidence: allPass(SUBJECT, p, { originality: { score: 4 }, commercial_effectiveness: { score: 5 } }), policy: p }); assert.equal(low.eligible, false); assert.deepEqual(low.unverified.sort(), ['commercial_effectiveness', 'originality']);
    const modelOnly = evaluate({ subject: SUBJECT, evidence: allPass(SUBJECT, p, { originality: { evaluator: 'model' } }), policy: p }); assert.equal(modelOnly.eligible, false); assert.ok(modelOnly.reasons.includes('EVALUATOR_NOT_ALLOWED:originality'));
    assert.equal(evaluate({ subject: SUBJECT, evidence: allPass(SUBJECT, p, { technical_integrity: { score: 10 } }), policy: p }).eligible, true, 'technical excellence alone is neither needed nor sufficient');
  });
  it('evidence is bound to the exact asset version, brief, Brand Brain version and provider/model: any change makes it stale', () => {
    const p = approvedPolicy(); const e = allPass(SUBJECT, p); for (const change of [{ asset_sha256: 'b'.repeat(64) }, { asset_version_id: 'asset-v2' }, { campaign_brief_id: 'brief-2' }, { brand_brain_version: '8' }, { provider: 'other' }, { model: 'veo-3.1-generate-001' }]) { const r = evaluate({ subject: { ...SUBJECT, ...change }, evidence: e, policy: p }); assert.equal(r.eligible, false, JSON.stringify(change)); assert.ok(r.reasons.some((x) => x.startsWith('STALE_OR_MISBOUND_EVIDENCE'))); }
  });
  it('rejects malformed subjects and unknown content kinds; every content kind in scope is accepted', () => {
    assert.throws(() => subjectFingerprint({ ...SUBJECT, content_kind: 'podcast' }), /QUALITY_SUBJECT_INVALID/); assert.throws(() => subjectFingerprint({ ...SUBJECT, asset_sha256: 'x' }), /QUALITY_SUBJECT_INVALID/);
    for (const k of ['copy', 'recommendation', 'image', 'video', 'hybrid_ugc', 'audio_voiceover', 'caption_offer_cta', 'platform_variant']) assert.match(subjectFingerprint({ ...SUBJECT, content_kind: k }), /^[0-9a-f]{64}$/);
  });
  it('regeneration is never automatic: consent, credits, remaining approved spend, a NEW idempotency key and the attempt ceiling are all required', () => {
    const ok = { customer_consent_ref: 'consent-1', credits_available: 100, credits_cost: 5, approved_spend_remaining_minor: 500, estimated_cost_minor: 40, idempotency_key: 'regen-1', used_idempotency_keys: [], attempts_so_far: 0, max_attempts: 1 }; assert.equal(authoriseRegeneration(ok).allowed, true);
    for (const [bad, code] of [[{ customer_consent_ref: undefined }, 'CONSENT_REQUIRED'], [{ credits_available: 4 }, 'INSUFFICIENT_CREDITS'], [{ estimated_cost_minor: 501 }, 'APPROVED_SPEND_EXCEEDED'], [{ used_idempotency_keys: ['regen-1'] }, 'IDEMPOTENCY_KEY_REQUIRED_AND_NEW'], [{ attempts_so_far: 1 }, 'ATTEMPT_LIMIT_REACHED']]) { const r = authoriseRegeneration({ ...ok, ...bad }); assert.equal(r.allowed, false, code); assert.ok(r.reasons.includes(code), code); }
    assert.equal(authoriseRegeneration({}).allowed, false);
  });
});
const T = () => ({ duration_s: 8, shows_branded_product: true,
  concept: { title: 'The first crack', big_idea: 'The sound of the can opening is the hook: a frosted ridge breaks and the colour floods out of the dark.', audience_tension: 'Energy drinks all look the same on a crowded shelf.', single_minded_proposition: 'Fonzo Blue Raspberry is the one you notice first.', what_makes_it_non_generic: 'Sound-led opening and one continuous macro move instead of floating-can stock effects.' },
  hook: { first_three_seconds: 'Black screen, a sharp pull-tab crack, then an ice-blue light cuts across the can top.', duration_s: 2.5 },
  narrative_beats: ['Crack in the dark: sound before sight', 'Macro slide over condensation to the logo edge', 'Pour over ice reveals the colour', 'Held packshot with the call to action'],
  shots: [{ duration_s: 2.5, framing: 'extreme close-up on tab', camera_move: 'slow push-in 20 percent', lens_or_angle: '100mm macro low angle', lighting: 'single hard rim light, cold blue', action: 'tab breaks seal, mist escapes' }, { duration_s: 3, framing: 'medium close on can side', camera_move: 'lateral slide left to right', lens_or_angle: '50mm eye level', lighting: 'soft top light with edge kicker', action: 'condensation beads run over the logo area' }, { duration_s: 2.5, framing: 'hero packshot centred', camera_move: 'locked off', lens_or_angle: '85mm slight low', lighting: 'even gradient backdrop', action: 'pack holds while ice settles' }],
  editing: { pace: 'cut on the crack, then one continuous slide, hold the last second', transitions: 'hard cut then match move' }, sound: { music_direction: 'sparse sub bass pulse, no melody until the packshot', sfx: 'tab crack, fizz, ice settle' }, cta: { text: 'Find Fonzo near you', placement: 'lower third in the final 2 seconds, safe area' },
  platform_variants: [{ platform: 'TikTok', aspect: '9:16', max_duration_s: 8 }, { platform: 'Instagram Reels', aspect: '9:16', max_duration_s: 8 }], product_fidelity: { mode: 'reference_composite', reference_asset_ids: ['fonzo-bluerasp-packshot-v1'] }, claims_used: [] });
describe('creative treatment contract', () => {
  it('accepts a complete treatment with deliberate camera, lighting, editing, sound, CTA and variants', () => assert.deepEqual(validateTreatment(T()), { valid: true, issues: [] }));
  it('rejects generic, incomplete or inconsistent treatments before any paid generation', () => {
    const cut = (f) => { const t = T(); f(t); return validateTreatment(t).issues; };
    assert.ok(cut((t) => { t.concept.what_makes_it_non_generic = ''; }).includes('CONCEPT_WHAT_MAKES_IT_NON_GENERIC_REQUIRED')); assert.ok(cut((t) => { t.hook.duration_s = 6; }).includes('HOOK_MUST_LAND_WITHIN_THREE_SECONDS')); assert.ok(cut((t) => { t.narrative_beats = ['one']; }).includes('NARRATIVE_NEEDS_THREE_OR_MORE_BEATS'));
    assert.ok(cut((t) => { t.shots[0].lighting = 'stunning'; }).includes('SHOT_1_LIGHTING_TOO_GENERIC')); assert.ok(cut((t) => { delete t.shots[1].camera_move; }).includes('SHOT_2_CAMERA_MOVE_REQUIRED')); assert.ok(cut((t) => { t.shots[0].duration_s = 4; }).includes('SHOT_DURATIONS_MUST_EQUAL_TOTAL'));
    assert.ok(cut((t) => { t.sound.sfx = ''; }).includes('EDITING_AND_SOUND_DIRECTION_REQUIRED')); assert.ok(cut((t) => { t.cta = {}; }).includes('CTA_REQUIRED')); assert.ok(cut((t) => { t.platform_variants = []; }).includes('PLATFORM_VARIANTS_REQUIRED')); assert.ok(cut((t) => { t.concept.big_idea = t.concept.single_minded_proposition; }).includes('CONCEPT_IS_JUST_THE_PROPOSITION'));
  });
  it('product fidelity is explicit: a branded product cannot be generated-only, a composite needs real reference assets, and claims must be approved', () => {
    const cut = (f, bb) => { const t = T(); f(t); return validateTreatment(t, { brandBrain: bb }).issues; };
    assert.ok(cut((t) => { t.product_fidelity = { mode: 'generated_only' }; }).includes('BRANDED_PRODUCT_CANNOT_BE_GENERATED_ONLY')); assert.ok(cut((t) => { t.product_fidelity = { mode: 'reference_composite', reference_asset_ids: [] }; }).includes('REFERENCE_ASSETS_REQUIRED_FOR_COMPOSITE'));
    assert.ok(cut((t) => { t.claims_used = ['zero sugar']; }, { commercial: { approved_claims: ['Bold blue raspberry flavour'] } }).includes('CLAIM_NOT_APPROVED')); assert.deepEqual(cut((t) => { t.claims_used = ['Bold blue raspberry flavour']; }, { commercial: { approved_claims: ['bold blue raspberry flavour'] } }), []);
  });
});
