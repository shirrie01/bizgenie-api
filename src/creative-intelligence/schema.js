const { z } = require('zod');
const { identifier, uuid } = require('../campaigns/schema');
const label = z.string().trim().min(1).max(100);
const block = z.string().trim().max(2000).nullable();
// C2: bg-dna-taxonomy.v1 enumerates the classification labels; any other classification_version keeps free-text labels (back-compatible).
const TAXONOMY_VERSION = 'bg-dna-taxonomy.v1';
const TAXONOMY = Object.freeze({
  hook_type: Object.freeze(['curiosity', 'shock', 'problem', 'authority', 'list', 'unknown']),
  narrative_framework: Object.freeze(['story', 'educational', 'demonstration', 'breakdown', 'unknown']),
  engagement_trigger_type: Object.freeze(['question', 'opinion', 'community', 'save', 'unknown']),
  cta_type: Object.freeze(['follow', 'comment', 'share', 'link_click', 'product_exploration', 'unknown']),
});
const PROVENANCE = Object.freeze(['customer_declared_plan', 'treatment_plan', 'model_estimated', 'human_confirmed', 'unclassified']);
const DnaBase = z.object({
  schema_version: z.literal('content-dna.v1'),
  classification_version: label,
  hook_type: label, narrative_framework: label, engagement_trigger_type: label, cta_type: label,
  hook: block, context: block, value: block, engagement_trigger: block, closure_cta: block,
}).strict();
const taxonomyRefine = (d, ctx) => {
  if (d.classification_version !== TAXONOMY_VERSION) return;
  for (const k of Object.keys(TAXONOMY)) if (!TAXONOMY[k].includes(d[k])) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [k], message: `${k} is not in ${TAXONOMY_VERSION}` });
};
const DnaInput = DnaBase.superRefine(taxonomyRefine);
const TreatmentRef = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), version: label }).strict();
// A complete stored/derived plan record. verified_against_output may only be true when a human confirmed it; a treatment_plan must carry the treatment it came from.
const DnaPlanRecord = DnaBase.extend({
  provenance: z.enum(PROVENANCE), verified_against_output: z.boolean(), treatment_ref: TreatmentRef.optional(),
}).passthrough().superRefine((d, ctx) => {
  taxonomyRefine(d, ctx);
  if (d.verified_against_output === true && d.provenance !== 'human_confirmed') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['verified_against_output'], message: 'verified_against_output requires human_confirmed provenance' });
  if (d.provenance === 'treatment_plan' && !d.treatment_ref) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['treatment_ref'], message: 'treatment_plan requires treatment_ref' });
});
const unknownDna = () => ({ schema_version:'content-dna.v1', classification_version:'unclassified.v1',hook_type:'unknown',narrative_framework:'unknown',engagement_trigger_type:'unknown',cta_type:'unknown',hook:null,context:null,value:null,engagement_trigger:null,closure_cta:null });
function plan(request,binding) {
  return { ...DnaInput.parse(request.content_dna || unknownDna()), provenance:request.content_dna?'customer_declared_plan':'unclassified',verified_against_output:false,
    customer_objective:binding.goal,measurement_objective:binding.measurement_objective||null,platform:binding.platform,placement:binding.placement,format:binding.format,
    brand_snapshot_id:binding.brand_snapshot.id,brand_snapshot_hash:binding.brand_snapshot.hash };
}
const Assignment=z.object({variant_id:uuid,revision_id:uuid,label:label,audience_ref:identifier.nullable()}).strict();
const Experiment=z.object({campaign_id:uuid,objective:identifier,hypothesis:z.string().trim().min(1).max(2000),
  category:z.enum(['hook_ab','cta_ab','offer_ab','creative_format','image_concept','video_concept','platform','audience_message']),tested_variable:label,
  assignments:z.array(Assignment).min(2).max(10),metric:z.enum(['reach','views','impressions','clicks','leads','conversions','sales','revenue']),unit:z.enum(['count','gbp','usd','eur']),
  period:z.object({from:z.string().datetime({offset:true}),to:z.string().datetime({offset:true})}).strict(),
  attribution:z.enum(['organic','paid']),attribution_policy:identifier,
  decision_policy:z.literal('observational.v1'),
}).strict().refine(e=>new Set(e.assignments.map(a=>a.variant_id)).size===e.assignments.length&&Date.parse(e.period.from)<Date.parse(e.period.to)&&Date.parse(e.period.to)-Date.parse(e.period.from)<=93*86400000&&(e.metric==='revenue'?e.unit!=='count':e.unit==='count'));
module.exports={TAXONOMY_VERSION,TAXONOMY,PROVENANCE,TreatmentRef,DnaPlanRecord,DnaInput,unknownDna,plan,Experiment};
