'use strict';
// C2 adapter (lane B): a VALIDATED #278 creative treatment becomes a content-dna PLAN. Pure: no I/O, no clock, never writes, never throws.
// Provenance is `treatment_plan` and verified_against_output is always false: a plan derived from a treatment is intent, not a verified description of any output.
// Classification labels are not invented: the treatment has no hook/narrative/trigger/CTA taxonomy field, so they are `unknown` unless the caller passes an explicit, taxonomy-valid classification.
const { validateTreatment } = require('../quality/creativeTreatment');
const { sha } = require('../quality/creativeAcceptance');
const { TAXONOMY_VERSION, TAXONOMY, DnaPlanRecord } = require('../creative-intelligence/schema');
const TREATMENT_VERSION = 'creative-treatment.v1';
const clip = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 2000) : null);
function treatmentToDna(treatment, { brandBrain = {}, classification = {} } = {}) {
  try {
    if (!validateTreatment(treatment, { brandBrain }).valid) return null;
    const types = {};
    for (const k of Object.keys(TAXONOMY)) { const v = classification && classification[k] !== undefined ? classification[k] : 'unknown'; if (!TAXONOMY[k].includes(v)) return null; types[k] = v; }
    const candidate = {
      schema_version: 'content-dna.v1', classification_version: TAXONOMY_VERSION, ...types,
      hook: clip(treatment.hook.first_three_seconds),
      context: clip(treatment.concept.audience_tension),
      value: clip(treatment.concept.single_minded_proposition),
      engagement_trigger: null,
      closure_cta: clip(`${treatment.cta.text} (${treatment.cta.placement})`),
      provenance: 'treatment_plan', verified_against_output: false,
      treatment_ref: { sha256: sha(treatment), version: TREATMENT_VERSION },
    };
    const parsed = DnaPlanRecord.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
module.exports = { treatmentToDna, TREATMENT_VERSION };
