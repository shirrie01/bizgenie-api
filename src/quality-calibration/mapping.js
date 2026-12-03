'use strict';
// Read-only mapping to the existing ADVISORY criteria in src/quality (lane B owns that module; it is only consumed, never edited) and a traceability stub for BG-CI-01..18.
const VIDEO_TO_QUALITY = Object.freeze({
  visual_quality_realism: ['technical_integrity'], product_brand_accuracy: ['product_accuracy', 'brand_fidelity'], commercial_persuasion: ['commercial_effectiveness'],
  character_scene_continuity: ['brand_fidelity', 'technical_integrity'], storytelling_retention: ['commercial_creative_quality', 'audience_relevance'], audio_voice_lipsync: ['technical_integrity'],
  originality_creativity: ['originality'], platform_audience_suitability: ['platform_suitability', 'audience_relevance'], editing_pacing_transitions: ['commercial_creative_quality'], technical_delivery_quality: ['technical_integrity'],
});
const GATE_TO_QUALITY = Object.freeze({ rights: ['compliance_rights'], consent: ['compliance_rights'], factual_accuracy: ['product_accuracy'], approved_product_claims: ['approved_claims'], security: [] }); // security has no src/quality counterpart: calibration-only gate
const defaultQualityCriteria = () => { try { return require('../quality/creativeAcceptance').CRITERIA; } catch { return null; } }; // small read-only interface; null if unavailable
function validateMapping(qualityCriteria = defaultQualityCriteria()) {
  if (!Array.isArray(qualityCriteria)) return ['QUALITY_CRITERIA_UNAVAILABLE'];
  const p = []; for (const [k, v] of [...Object.entries(VIDEO_TO_QUALITY), ...Object.entries(GATE_TO_QUALITY)]) for (const q of v) if (!qualityCriteria.includes(q)) p.push(`UNKNOWN_QUALITY_CRITERION:${k}:${q}`); return p;
}
const TBC = 'to be confirmed by register owner';
// Only the identifier range BG-CI-01..18 is confirmed from repo docs (EVIDENCE_REGISTER.md; BG_CREATIVE_INTELLIGENCE_02_ARCHITECTURE.md section 11). Requirement TEXT is private and not reproduced or invented.
const TRACEABILITY = Object.freeze(Array.from({ length: 18 }, (_, i) => Object.freeze({ id: `BG-CI-${String(i + 1).padStart(2, '0')}`, id_confirmed_in_repo_docs: true, requirement_text: TBC, calibration_coverage: TBC })));
// Candidate capability links from the architecture doc crosswalk (a proposal there, still unconfirmed against the register).
const CROSSWALK_CANDIDATES = Object.freeze([
  { crosswalk: 'X05', capability: 'Customer-visible quality assessment', calibration_artifact: 'scoring.js, rubrics.js', register_row: TBC },
  { crosswalk: 'X08', capability: 'Scene-level inspection', calibration_artifact: 'defects.js (defect model)', register_row: TBC },
  { crosswalk: 'X09', capability: 'Continuity controls', calibration_artifact: 'rubric criterion character_scene_continuity', register_row: TBC },
  { crosswalk: 'X10', capability: 'Targeted repair / selective regeneration', calibration_artifact: 'defects.js (planRepair)', register_row: TBC },
  { crosswalk: 'X12', capability: 'Private benchmark registry (+ rubrics and calibration)', calibration_artifact: 'benchmarkSchema.js, agreement.js, docs', register_row: TBC },
]);
module.exports = { VIDEO_TO_QUALITY, GATE_TO_QUALITY, validateMapping, TRACEABILITY, CROSSWALK_CANDIDATES };
