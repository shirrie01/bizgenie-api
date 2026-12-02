'use strict';
// BG-CREATIVE-QUALITY-GATE-01 — structured creative treatment (concept, hook, shot list, camera, lighting, editing, sound, CTA, platform variants, product-fidelity mode) validated BEFORE any paid generation.
// Pure; no provider call. It makes "a distinctive concept with deliberate direction" a checkable contract and records WHERE exact brand fidelity comes from (reference composite vs generated-only).
const str = (v, min = 3, max = 600) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const arr = (v, min, max) => Array.isArray(v) && v.length >= min && v.length <= max;
const GENERIC = /\b(?:stunning|amazing|high[- ]quality|cinematic shot|beautiful|engaging|dynamic|premium feel|eye[- ]catching)\b/i; // direction made only of these words is not direction
function validateTreatment(t, { brandBrain = {} } = {}) {
  const issues = []; const bad = (code) => issues.push(code);
  if (!t || typeof t !== 'object') return { valid: false, issues: ['TREATMENT_REQUIRED'] };
  const c = t.concept || {}; for (const k of ['title', 'big_idea', 'audience_tension', 'single_minded_proposition', 'what_makes_it_non_generic']) if (!str(c[k], k === 'title' ? 3 : 20)) bad(`CONCEPT_${k.toUpperCase()}_REQUIRED`);
  if (str(c.big_idea, 20) && c.big_idea.trim().toLowerCase() === (c.single_minded_proposition || '').trim().toLowerCase()) bad('CONCEPT_IS_JUST_THE_PROPOSITION');
  if (!str(t.hook?.first_three_seconds, 15) || !(t.hook?.duration_s > 0 && t.hook.duration_s <= 3)) bad('HOOK_MUST_LAND_WITHIN_THREE_SECONDS');
  if (!arr(t.narrative_beats, 3, 12) || t.narrative_beats.some((b) => !str(b, 8))) bad('NARRATIVE_NEEDS_THREE_OR_MORE_BEATS');
  const shots = Array.isArray(t.shots) ? t.shots : []; if (!arr(shots, 2, 40)) bad('SHOT_LIST_REQUIRED');
  shots.forEach((s, i) => { for (const k of ['framing', 'camera_move', 'lens_or_angle', 'lighting', 'action']) if (!str(s?.[k], 4)) bad(`SHOT_${i + 1}_${k.toUpperCase()}_REQUIRED`); else if (GENERIC.test(s[k]) && s[k].split(/\s+/).length < 4) bad(`SHOT_${i + 1}_${k.toUpperCase()}_TOO_GENERIC`); if (!(s?.duration_s > 0)) bad(`SHOT_${i + 1}_DURATION_REQUIRED`); });
  const total = shots.reduce((a, s) => a + (Number(s?.duration_s) || 0), 0); if (!(t.duration_s > 0) || Math.abs(total - t.duration_s) > 0.11) bad('SHOT_DURATIONS_MUST_EQUAL_TOTAL');
  if (!str(t.editing?.pace) || !str(t.editing?.transitions) || !str(t.sound?.music_direction) || !str(t.sound?.sfx)) bad('EDITING_AND_SOUND_DIRECTION_REQUIRED');
  if (!str(t.cta?.text, 3, 80) || !str(t.cta?.placement, 3)) bad('CTA_REQUIRED');
  if (!arr(t.platform_variants, 1, 8) || t.platform_variants.some((v) => !str(v?.platform, 2, 40) || !['9:16', '1:1', '4:5', '16:9'].includes(v?.aspect) || !(v?.max_duration_s > 0))) bad('PLATFORM_VARIANTS_REQUIRED');
  const f = t.product_fidelity || {}; if (!['reference_composite', 'generated_only'].includes(f.mode)) bad('PRODUCT_FIDELITY_MODE_REQUIRED');
  if (f.mode === 'reference_composite' && !arr(f.reference_asset_ids, 1, 10)) bad('REFERENCE_ASSETS_REQUIRED_FOR_COMPOSITE');
  if (f.mode === 'generated_only' && t.shows_branded_product === true) bad('BRANDED_PRODUCT_CANNOT_BE_GENERATED_ONLY');
  const approved = (brandBrain.commercial?.approved_claims || []).map((x) => String(x).toLowerCase()); for (const claim of t.claims_used || []) if (!approved.includes(String(claim).toLowerCase())) bad('CLAIM_NOT_APPROVED');
  return { valid: issues.length === 0, issues };
}
module.exports = { validateTreatment };
