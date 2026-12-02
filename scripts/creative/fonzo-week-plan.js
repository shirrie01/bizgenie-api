#!/usr/bin/env node
'use strict';
// BG-CREATIVE-ACTIVATION-01: prepare the seven-day launch-week plan (7 posts + the campaign key visual = 5 image slots and 3 video slots) for a brand, WITHOUT any generation or spend.
// Usage: node scripts/creative/fonzo-week-plan.js --brand brand-brain.json --campaign campaign.json --start 2026-12-07 [--objective awareness|consideration|trade_enquiry] [--credits N --price-text N --price-image N --price-video N] [--hybrid-source] [--out plan.json]
// Inputs are private local JSON files (never fetched, never uploaded). Output on stdout is a slot grid and counts only; the full plan goes to --out (mode 600) if requested. Provider-free: no network, credit or database access.
const fs = require('node:fs');
const { buildContentPlan, ARC } = require('../../src/campaigns/contentPlan');
const { selectCreativeMix } = require('../../src/campaigns/creativeMix');
const { checkCreativeText } = require('../../src/campaigns/brandConsistency');
const args = process.argv.slice(2); const opt = (name) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined; }; const flag = (name) => args.includes('--' + name);
function fail(msg) { console.error('STOP: ' + msg); process.exit(1); }
const read = (p, what) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fail(`cannot read ${what}`); } };
if (!opt('brand') || !opt('campaign') || !opt('start')) fail('--brand, --campaign and --start are required');
const brandBrain = read(opt('brand'), 'the Brand Brain file'), campaign = read(opt('campaign'), 'the campaign file');
const credits = opt('credits') === undefined ? null : Number(opt('credits')); const prices = { 'text.standard': Number(opt('price-text') ?? 0), 'image.normal': Number(opt('price-image') ?? 0), 'video.normal': Number(opt('price-video') ?? 0) };
if (credits !== null && (!Number.isFinite(credits) || credits < 0 || Object.values(prices).some((p) => !Number.isFinite(p) || p < 0) || opt('price-image') === undefined || opt('price-video') === undefined)) fail('a credit budget needs --credits and the server prices --price-image and --price-video (and optionally --price-text)');
let plan, mix;
try {
  mix = selectCreativeMix({ slots: ARC.map((s) => ({ key: s.key, lane: s.lane, platform: s.platform, placement: s.placement, purpose: s.purpose })), objective: opt('objective') || 'awareness', caps: { image: true, video: true, hybrid: flag('hybrid-source'), hybridSourceAssetAvailable: flag('hybrid-source') }, budget: { credits, prices } });
  plan = buildContentPlan({ campaign, brandBrain, startDate: opt('start'), mix });
} catch (e) { fail(`plan refused (${e.message})`); }
const issues = checkCreativeText(plan.items.map((i) => i.initial_content.body), brandBrain);
console.log(`plan ${plan.plan_id} for campaign ${String(plan.campaign_id).slice(0, 8)}…  timezone ${plan.display_timezone}`);
console.log(`posts ${plan.totals.posts} | content items ${plan.totals.content_items} | images ${plan.totals.images} | videos ${plan.totals.videos} | hybrid UGC ${mix.totals.hybrid_ugc} | spends credits: no`);
for (const it of plan.items) console.log(`  ${String(it.day ?? '-').padStart(1)}  ${it.key.padEnd(11)} ${it.content_item.platform.padEnd(9)} ${it.content_item.format.padEnd(6)} ${(it.recommended_execution_mode || '-').padEnd(7)} ${it.schedule ? it.schedule.scheduled_for : '(asset, unscheduled)'}`);
console.log(`credit requirements by class: ${JSON.stringify(plan.credit_requirements.by_execution_class)}${mix.estimated_credits === null ? '' : `  estimated credits ${mix.estimated_credits}`}`);
console.log(`brand-consistency issues in draft copy: ${issues.length}${issues.length ? ' (' + [...new Set(issues.map((i) => i.code + (i.category ? ':' + i.category : '')))].join(', ') + ')' : ''}`);
console.log(`assumptions to confirm: ${plan.assumptions_to_confirm.length}`);
if (opt('out')) { fs.writeFileSync(opt('out'), JSON.stringify(plan, null, 2), { mode: 0o600 }); console.log('full plan written (mode 600)'); }
