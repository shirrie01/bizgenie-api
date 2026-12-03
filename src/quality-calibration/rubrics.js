'use strict';
// FD-11 calibration only. Rubric registry: pure data + pure helpers. NOT a threshold, NOT wired to any route, NOT publication-blocking.
// The whole registry is versioned and pinned by a canonical SHA-256 (RUBRIC_CONFIG_DIGEST). Any edit without re-pinning fails loudly at load.
const { createHash } = require('node:crypto');
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));
const sha256 = (v) => createHash('sha256').update(canonical(v)).digest('hex');
const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };

const RUBRIC_VERSION = 'calibration-rubrics.v1';
const BAND_STATUS = 'provisional'; // bands are calibration labels; enforcement is a separate later founder-approved step
const BANDS = [
  { id: 'unacceptable', min: 0, max: 69 },
  { id: 'draft', min: 70, max: 79 },
  { id: 'professional', min: 80, max: 89 },
  { id: 'premium', min: 90, max: 94 },
  { id: 'exceptional', min: 95, max: 100 },
];
const BAND_ANCHOR_TEXT = {
  unacceptable: 'Material defects visible to a typical viewer or reader; not usable without substantial rework.',
  draft: 'Usable as a working draft; noticeable weaknesses a reviewer would mark for revision.',
  professional: 'Meets a competent agency standard; only minor, non-distracting imperfections.',
  premium: 'Clearly above standard; polished, distinctive, with at most trivial imperfections.',
  exceptional: 'Best-in-class; distinctive, flawless on inspection, would be cited as a reference example.',
};
const c = (id, label, weight, description, evidence_required) => ({ id, label, weight, description, evidence_required, min_evidence_refs: 1 });
const VIDEO = [
  c('visual_quality_realism', 'Visual quality and realism', 15, 'Image fidelity, realism, absence of artefacts, lighting and composition.', ['frame sample refs', 'technical inspection ref']),
  c('product_brand_accuracy', 'Product and brand accuracy', 15, 'Product shown correctly; brand identity, palette and logo respected.', ['product reference ref', 'brand brain ref', 'frame refs']),
  c('commercial_persuasion', 'Commercial persuasion', 15, 'Clear value proposition, proof and call to action likely to move the target buyer.', ['treatment ref', 'cta timestamp ref']),
  c('character_scene_continuity', 'Character and scene continuity', 10, 'Characters, props and settings stay consistent across shots.', ['per-scene frame refs', 'scene list ref']),
  c('storytelling_retention', 'Storytelling and audience retention', 10, 'Hook, narrative arc and pacing that sustain attention.', ['hook timestamp ref', 'structure ref']),
  c('audio_voice_lipsync', 'Audio, voice and lip-sync', 10, 'Voice quality, mix, music fit and lip-sync accuracy.', ['audio inspection ref', 'sync sample refs']),
  c('originality_creativity', 'Originality and creativity', 10, 'Distinctive concept not derivative of a known reference.', ['originality check ref', 'treatment ref']),
  c('platform_audience_suitability', 'Platform and audience suitability', 5, 'Format, length and tone suit the platform and audience.', ['platform spec ref', 'audience brief ref']),
  c('editing_pacing_transitions', 'Editing, pacing and transitions', 5, 'Cuts, rhythm and transitions are intentional and smooth.', ['cut list ref', 'timeline ref']),
  c('technical_delivery_quality', 'Technical delivery quality', 5, 'Resolution, codec, loudness, captions and file delivery specification.', ['technical inspection ref']),
];
const CATEGORIES = {
  text: [
    c('brand_voice_fit', 'Brand voice fit', 20, 'Copy matches the brand voice and vocabulary.', ['brand brain ref', 'copy ref']),
    c('message_clarity', 'Message clarity', 20, 'One clear message, easy to follow.', ['copy ref']),
    c('commercial_persuasion', 'Commercial persuasion', 20, 'Benefit, proof and call to action are compelling.', ['copy ref', 'cta ref']),
    c('originality_creativity', 'Originality and creativity', 15, 'Fresh angle, not boilerplate.', ['originality check ref']),
    c('platform_audience_fit', 'Platform and audience fit', 15, 'Length, tone and format suit platform and reader.', ['platform spec ref', 'audience brief ref']),
    c('language_quality', 'Language quality', 10, 'Grammar, spelling, rhythm and readability.', ['copy ref']),
  ],
  image: [
    c('visual_quality_realism', 'Visual quality and realism', 20, 'Fidelity, lighting, absence of artefacts.', ['image ref', 'technical inspection ref']),
    c('product_brand_accuracy', 'Product and brand accuracy', 20, 'Product and brand shown correctly.', ['product reference ref', 'brand brain ref']),
    c('commercial_persuasion', 'Commercial persuasion', 15, 'Image supports the offer and desire to act.', ['treatment ref']),
    c('composition_design', 'Composition and design', 15, 'Hierarchy, framing, typography and negative space.', ['image ref']),
    c('originality_creativity', 'Originality and creativity', 15, 'Distinctive visual concept.', ['originality check ref']),
    c('platform_audience_suitability', 'Platform and audience suitability', 5, 'Aspect ratio, safe zones and tone suit the platform.', ['platform spec ref']),
    c('technical_delivery_quality', 'Technical delivery quality', 10, 'Resolution, format, file size and colour handling.', ['technical inspection ref']),
  ],
  carousel: [
    c('narrative_flow', 'Narrative flow across slides', 20, 'Slides build a coherent sequence with a reason to swipe.', ['slide order ref']),
    c('slide_visual_quality', 'Per-slide visual quality', 15, 'Each slide is clean, legible and realistic.', ['per-slide image refs']),
    c('product_brand_accuracy', 'Product and brand accuracy', 15, 'Product and brand shown correctly on every slide.', ['product reference ref', 'brand brain ref']),
    c('commercial_persuasion', 'Commercial persuasion', 15, 'Offer, proof and call to action land.', ['cta slide ref']),
    c('hook_cta_strength', 'First-slide hook and closing call to action', 15, 'Slide one earns the swipe; last slide converts.', ['first slide ref', 'last slide ref']),
    c('originality_creativity', 'Originality and creativity', 10, 'Distinctive concept and layout.', ['originality check ref']),
    c('platform_technical_suitability', 'Platform and technical suitability', 10, 'Slide count, ratios and file specs suit the platform.', ['platform spec ref', 'technical inspection ref']),
  ],
  ugc: [
    c('authenticity', 'Authenticity and believability', 20, 'Reads as a real person, not an advert; no uncanny cues.', ['frame refs', 'audio inspection ref']),
    c('product_brand_accuracy', 'Product and brand accuracy', 15, 'Product shown and described correctly.', ['product reference ref', 'brand brain ref']),
    c('commercial_persuasion', 'Commercial persuasion', 15, 'Testimonial or demo drives a clear action.', ['cta timestamp ref']),
    c('audio_voice_lipsync', 'Audio, voice and lip-sync', 15, 'Natural voice, clean audio, accurate sync.', ['audio inspection ref', 'sync sample refs']),
    c('visual_quality_realism', 'Visual quality and realism', 10, 'Handheld-style realism without defects.', ['frame refs']),
    c('storytelling_retention', 'Storytelling and audience retention', 10, 'Hook and arc keep attention.', ['hook timestamp ref']),
    c('platform_audience_suitability', 'Platform and audience suitability', 10, 'Native to the platform and audience.', ['platform spec ref']),
    c('technical_delivery_quality', 'Technical delivery quality', 5, 'Resolution, loudness, captions, delivery spec.', ['technical inspection ref']),
  ],
  short_form_video: VIDEO,
  long_form_advertising: VIDEO.map((x) => ({ ...x, evidence_required: [...x.evidence_required, 'full-length timeline ref'] })),
};
const CONFIG = {
  version: RUBRIC_VERSION, band_status: BAND_STATUS, bands: BANDS, band_anchor_text: BAND_ANCHOR_TEXT, total_weight: 100,
  gates: ['rights', 'consent', 'factual_accuracy', 'approved_product_claims', 'security'],
  categories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, list]) => [k, {
    criteria: list.map((x) => ({ ...x, anchors: Object.fromEntries(BANDS.map((b) => [b.id, `${x.label}: ${BAND_ANCHOR_TEXT[b.id]}`])) })),
  }])),
};
const RUBRIC_CONFIG_DIGEST = '66c07397e3a815684db4bd2d024635fcc5ec520fabc7d2e100eca80498f4d29a';
function verifyConfig(config, pin) { return !!config && typeof pin === 'string' && /^[0-9a-f]{64}$/.test(pin) && sha256(config) === pin; }
function validateConfig(config) { // structural invariants: weights sum to 100 per category, unique ids, contiguous bands
  const p = [];
  for (const [k, cat] of Object.entries(config.categories)) {
    const sum = cat.criteria.reduce((a, x) => a + x.weight, 0); if (sum !== config.total_weight) p.push(`WEIGHT_SUM:${k}:${sum}`);
    if (new Set(cat.criteria.map((x) => x.id)).size !== cat.criteria.length) p.push(`DUP_CRITERION:${k}`);
  }
  config.bands.forEach((b, i) => { if (i === 0 ? b.min !== 0 : b.min !== config.bands[i - 1].max + 1) p.push(`BAND_GAP:${b.id}`); }); if (config.bands[config.bands.length - 1].max !== 100) p.push('BAND_TOP');
  return p;
}
if (validateConfig(CONFIG).length) throw new Error('RUBRIC_CONFIG_INVALID');
if (RUBRIC_CONFIG_DIGEST !== sha256(CONFIG)) throw new Error('RUBRIC_CONFIG_DIGEST_MISMATCH'); // tamper/edit without re-pin fails at load
deepFreeze(CONFIG);
const getRubric = (category) => (Object.hasOwn(CONFIG.categories, category) ? CONFIG.categories[category] : null);
// Lower-bound semantics: a fractional total below the next band minimum stays in the lower band (89.9 -> professional, 69.5 -> unacceptable).
function bandFor(total) { if (typeof total !== 'number' || !Number.isFinite(total) || total < 0 || total > 100) return null; let out = BANDS[0].id; for (const b of BANDS) if (total >= b.min) out = b.id; return out; }
module.exports = { RUBRIC_VERSION, RUBRIC_CONFIG_DIGEST, CONFIG, BANDS, canonical, sha256, deepFreeze, verifyConfig, validateConfig, getRubric, bandFor };
