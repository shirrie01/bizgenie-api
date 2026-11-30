'use strict';
// BG-CREATIVE-ACTIVATION-01: creative-mix selection, brand-consistency checks and the zero-spend seven-day plan. Synthetic brand only (no real Fonzo facts are invented).
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { buildContentPlan, ARC } = require('../src/campaigns/contentPlan'); const { selectCreativeMix } = require('../src/campaigns/creativeMix'); const { checkCreativeText, createTextPolicy } = require('../src/campaigns/brandConsistency');
const slots = ARC.map((s) => ({ key: s.key, lane: s.lane, platform: s.platform, placement: s.placement, purpose: s.purpose }));
const brain = { name: 'Synthetic Snack Co', identity: { description: 'A synthetic snack brand used only in tests', positioning: 'Honest everyday snacks' }, voice: { tone: 'warm', prohibited_terms: ['cheap'] }, audience: { summary: 'Shoppers and independent retailers' }, commercial: { approved_claims: ['Made in small batches'], prohibited_claims: ['miracle'], primary_cta: 'Find out more', differentiators: ['Small batches'] }, visual: { colours: ['#112233'] } };
const campaign = { campaign_id: '33333333-3333-4333-8333-333333333333', name: 'Launch week', goal: 'Launch the range and win stockists', display_timezone: 'Europe/London' };
const prices = { 'text.standard': 1, 'image.normal': 5, 'video.normal': 20 };
test('the default mix reproduces the accepted seven-day arc: 7 posts + key visual = 5 image slots and 3 video slots', () => {
  const mix = selectCreativeMix({ slots }); assert.deepEqual(mix.totals, { text: 0, image: 5, video: 3, hybrid_ugc: 0 }); assert.equal(mix.spends_credits, false);
  assert.deepEqual(mix.slots.map((s) => [s.key, s.format]), ARC.map((s) => [s.key, s.format]));
  const plan = buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix }); const base = buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07' });
  assert.deepEqual([plan.totals.posts, plan.totals.images, plan.totals.videos], [7, 5, 3]); assert.deepEqual(plan.items.map((i) => i.content_item), base.items.map((i) => i.content_item)); assert.deepEqual(plan.credit_requirements.by_execution_class, { 'text.standard': 0, 'image.normal': 5, 'video.normal': 3 });
  assert.equal(plan.items.filter((i) => i.is_post).length, 7); assert.equal(plan.items.filter((i) => !i.is_post).length, 1); assert.equal(plan.creative_mix.spends_credits, false);
});
test('unavailable capabilities and platform limits change the mix with an explanation: no video => stills, no profile => fallback, never an unsupported destination', () => {
  const noVideo = selectCreativeMix({ slots, caps: { video: false } }); assert.deepEqual(noVideo.totals, { text: 0, image: 8, video: 0, hybrid_ugc: 0 }); const nd2 = noVideo.slots.find((s) => s.key === 'd2'); assert.ok(nd2.reasons.some((r) => /video generation is not available/.test(r))); assert.equal(nd2.platform, 'instagram'); assert.equal(nd2.platform_changed_from, 'tiktok'); assert.ok(noVideo.slots.filter((s) => s.platform_changed_from).length === 1, 'only the TikTok slot moves');
  const igVideo = selectCreativeMix({ slots: slots.map((s) => (s.key === 'd2' ? { ...s, platform: 'instagram' } : s)) }); const d2 = igVideo.slots.find((s) => s.key === 'd2'); assert.equal(d2.format, 'image'); assert.ok(d2.reasons.some((r) => /no approved video preview profile for instagram feed/.test(r)));
  const noMedia = selectCreativeMix({ slots, caps: { video: false, image: false } }); assert.deepEqual(noMedia.totals, { text: 8, image: 0, video: 0, hybrid_ugc: 0 }); assert.ok(noMedia.slots.every((s) => ['instagram', 'facebook', 'linkedin'].includes(s.platform)));
  assert.throws(() => selectCreativeMix({ slots: [{ key: 'x', lane: 'consumer', platform: 'snapchat', placement: 'feed', purpose: 'recap' }] }), /MIX_SLOT_INVALID/);
  const noImages = selectCreativeMix({ slots, caps: { image: false } }); assert.deepEqual(noImages.totals, { text: 5, image: 0, video: 3, hybrid_ugc: 0 }); // video slots keep their platforms; still slots fall back to text on the same platform
  for (const bad of [[], null, [{ key: 'a', lane: 'x', platform: 'instagram', placement: 'feed', purpose: 'recap' }], [{ key: 'a', lane: 'both', platform: 'instagram', placement: 'feed', purpose: 'nope' }]]) assert.throws(() => selectCreativeMix({ slots: bad }), /MIX_SLOT/);
  assert.throws(() => selectCreativeMix({ slots, objective: 'viral' }), /MIX_OBJECTIVE_INVALID/);
});
test('objective changes which slots lose first under a budget; unknown prices and impossible budgets are refused; the mix never spends', () => {
  const full = selectCreativeMix({ slots, budget: { credits: 1000, prices } }); assert.equal(full.estimated_credits, 5 * 5 + 3 * 20); assert.deepEqual(full.downgraded, []);
  const tight = selectCreativeMix({ slots, objective: 'trade_enquiry', budget: { credits: 50, prices } }); assert.ok(tight.estimated_credits <= 50); assert.ok(tight.downgraded.length >= 1); assert.ok(tight.downgraded.every((d) => ['video', 'image'].includes(d.from)));
  const awareness = selectCreativeMix({ slots, objective: 'awareness', budget: { credits: 50, prices } }); const trade = tight; const vids = (m) => m.slots.filter((s) => s.format === 'video').map((s) => s.key).sort().join(); assert.notEqual(vids(awareness), vids(trade), 'objective decides which videos survive'); assert.ok(trade.slots.filter((s) => s.format === 'video').some((s) => ['d6'].includes(s.key)), 'trade objective keeps the trade explainer');
  assert.throws(() => selectCreativeMix({ slots, budget: { credits: 10, prices: { 'image.normal': 5 } } }), /MIX_PRICE_UNKNOWN/); assert.throws(() => selectCreativeMix({ slots, budget: { credits: 0, prices: { ...prices, 'text.standard': 1 } }, caps: { video: true } }), /MIX_OVER_BUDGET/); assert.throws(() => selectCreativeMix({ slots, budget: { credits: -1, prices } }), /MIX_BUDGET_INVALID/);
  const zero = selectCreativeMix({ slots, budget: { credits: 0, prices: { 'text.standard': 0, 'image.normal': 0, 'video.normal': 0 } } }); assert.equal(zero.estimated_credits, 0);
});
test('hybrid UGC is recommended only for consumer-facing motion slots, only when hybrid is enabled AND a rights-attested customer clip exists; trade slots never', () => {
  const needClip = selectCreativeMix({ slots, caps: { hybrid: true } }); assert.equal(needClip.totals.hybrid_ugc, 0); assert.ok(needClip.slots.find((s) => s.key === 'd2').reasons.some((r) => /needs a customer clip with a rights attestation/.test(r)));
  const ready = selectCreativeMix({ slots, caps: { hybrid: true, hybridSourceAssetAvailable: true } }); assert.deepEqual(ready.slots.filter((s) => s.execution_mode === 'hybrid').map((s) => s.key).sort(), ['d2', 'd4']); assert.equal(ready.slots.find((s) => s.key === 'd6').execution_mode, 'ai');
  assert.equal(selectCreativeMix({ slots, caps: { hybridSourceAssetAvailable: true } }).totals.hybrid_ugc, 0, 'a clip alone does not enable hybrid');
  const plan = buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix: ready }); assert.equal(plan.items.find((i) => i.key === 'd2').recommended_execution_mode, 'hybrid'); assert.equal(plan.items.find((i) => i.key === 'd6').recommended_execution_mode, 'ai'); assert.deepEqual(plan.items.find((i) => i.key === 'd2').execution_mode_options, ['ai', 'hybrid']);
});
test('the plan builder accepts only a well-formed mix and keeps platform/day/time fixed; a text slot is priced as text', () => {
  const mix = selectCreativeMix({ slots, caps: { image: false } }); assert.throws(() => buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix: { ...mix, slots: mix.slots.slice(1) } }), /PLAN_MIX_INVALID/);
  for (const bad of [{ ...mix, contract_version: 'x' }, { ...mix, slots: mix.slots.map((s, i) => (i === 0 ? { ...s, key: 'zzz' } : s)) }, { ...mix, slots: mix.slots.map((s, i) => (i === 0 ? { ...s, format: 'audio' } : s)) }, { ...mix, slots: mix.slots.map((s) => ({ ...s, key: 'd1' })) }]) assert.throws(() => buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix: bad }), /PLAN_MIX_INVALID/);
  const textual = buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix }); assert.deepEqual(textual.credit_requirements.by_execution_class, { 'text.standard': 5, 'image.normal': 0, 'video.normal': 3 }); assert.equal(textual.totals.text_generations, 5);
  const base = buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07' }); assert.deepEqual(textual.items.map((i) => [i.content_item.platform, i.day, i.schedule && i.schedule.scheduled_for]), base.items.map((i) => [i.content_item.platform, i.day, i.schedule && i.schedule.scheduled_for]));
  assert.ok(textual.items.filter((i) => i.content_item.format === 'text').every((i) => /Short text post/.test(i.generation_steps[0].execution_brief)));
});
test('brand-consistency: prohibited terms, unapproved health/nutrition/certification/price/partnership claims and unverified contacts are flagged by code only; approved claims pass', () => {
  assert.deepEqual(checkCreativeText(['Made in small batches. Find out more.'], brain), []);
  const issues = checkCreativeText(['A miracle snack', 'So cheap!', 'Sugar-free and award-winning', 'Only £2.99 with free delivery', 'Now stocked in Tesco', 'Call +44 7700 900123 or see www.example.com', ' '], brain);
  const codes = issues.map((i) => i.code + (i.category ? ':' + i.category : '')); for (const c of ['PROHIBITED_TERM', 'UNAPPROVED_CLAIM:nutrition', 'UNAPPROVED_CLAIM:certification', 'UNAPPROVED_CLAIM:price', 'UNAPPROVED_CLAIM:partnership', 'UNVERIFIED_CONTACT_OR_LINK', 'EMPTY_TEXT']) assert.ok(codes.includes(c), c);
  assert.ok(issues.every((i) => Object.keys(i).every((k) => ['index', 'code', 'category'].includes(k))), 'issues never echo the text');
  const withClaim = { ...brain, commercial: { ...brain.commercial, approved_claims: ['Sugar-free'] } }; assert.deepEqual(checkCreativeText(['Sugar-free snacks'], withClaim), []);
  assert.deepEqual(checkCreativeText(['Uncheap'], { voice: { prohibited_terms: ['cheap'] } }), [], 'whole-word matching only'); assert.throws(() => checkCreativeText('x', brain), /TEXTS_REQUIRED/);
});
test('the text policy plugs into the compositor contract and the generated plan copy for the synthetic brand has no consistency issues', async () => {
  assert.deepEqual(await createTextPolicy(brain)(['Made in small batches']), []); assert.equal((await createTextPolicy(brain)(['A miracle'])).length, 1);
  const plan = buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix: selectCreativeMix({ slots }) }); assert.deepEqual(checkCreativeText(plan.items.map((i) => i.initial_content.body), brain), []);
});
test('zero-spend proof: building the seven-day plan makes no network call and uses no credit/provider module; the CLI prints counts and writes the plan privately', () => {
  const realFetch = globalThis.fetch; let called = 0; globalThis.fetch = () => { called++; throw new Error('network is forbidden'); };
  try { buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix: selectCreativeMix({ slots, budget: { credits: 500, prices } }) }); } finally { globalThis.fetch = realFetch; } assert.equal(called, 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-week-')); fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify(brain)); fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify(campaign));
  const run = (...a) => spawnSync('node', [path.join(__dirname, '..', 'scripts', 'creative', 'fonzo-week-plan.js'), ...a], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } });
  const ok = run('--brand', path.join(dir, 'b.json'), '--campaign', path.join(dir, 'c.json'), '--start', '2026-12-07', '--out', path.join(dir, 'plan.json')); assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /posts 7 \| content items 8 \| images 5 \| videos 3 \| hybrid UGC 0 \| spends credits: no/); assert.match(ok.stdout, /brand-consistency issues in draft copy: 0/); assert.doesNotMatch(ok.stdout, /Synthetic Snack Co|Made in small batches/, 'no brand text on stdout'); assert.equal(fs.statSync(path.join(dir, 'plan.json')).mode & 0o777, 0o600);
  assert.equal(run('--brand', path.join(dir, 'b.json')).status, 1); assert.equal(run('--brand', path.join(dir, 'nope.json'), '--campaign', path.join(dir, 'c.json'), '--start', '2026-12-07').status, 1); assert.equal(run('--brand', path.join(dir, 'b.json'), '--campaign', path.join(dir, 'c.json'), '--start', '2026-02-30').status, 1);
  const budget = run('--brand', path.join(dir, 'b.json'), '--campaign', path.join(dir, 'c.json'), '--start', '2026-12-07', '--credits', '60', '--price-image', '5', '--price-video', '20'); assert.equal(budget.status, 0, budget.stderr); assert.match(budget.stdout, /estimated credits/); assert.equal(run('--brand', path.join(dir, 'b.json'), '--campaign', path.join(dir, 'c.json'), '--start', '2026-12-07', '--credits', '60').status, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('a rerouted slot is carried into the plan: platform, preview support and schedule stay valid', () => {
  const noVideo = selectCreativeMix({ slots, caps: { video: false } }); const plan = buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix: noVideo });
  const d2 = plan.items.find((i) => i.key === 'd2'); assert.equal(d2.content_item.platform, 'instagram'); assert.equal(d2.content_item.format, 'image'); assert.equal(d2.content_item.destination_label, 'Instagram'); assert.ok(d2.schedule.scheduled_for); assert.deepEqual([plan.totals.images, plan.totals.videos, plan.totals.posts], [8, 0, 7]);
  assert.throws(() => buildContentPlan({ campaign, brandBrain: brain, startDate: '2026-12-07', mix: { ...noVideo, slots: noVideo.slots.map((s) => (s.key === 'd2' ? { ...s, platform: 'snapchat' } : s)) } }), /PLAN_MIX_INVALID/);
});
