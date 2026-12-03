'use strict';

const { z } = require('zod');
const { DnaPlanRecord } = require('./schema');

// Project only public creative classifications and their provenance. Stored
// provider identity, asset bindings and internal hashes never leave the read.
const publicPlan = z.object(DnaPlanRecord.shape).omit({ treatment_ref: true }).strip();
function projectDnaReadRow(row) {
  const { treatment_ref, ...plan } = z.object(DnaPlanRecord.shape).strip().parse(row.payload);
  const validated = DnaPlanRecord.parse(treatment_ref ? { ...plan, treatment_ref } : plan);
  return {
    dna_id: row.dna_id,
    job_id: row.job_id,
    campaign_id: row.campaign_id,
    variant_id: row.variant_id,
    revision_id: row.revision_id,
    approval_id: row.approval_id,
    created_at: new Date(row.created_at).toISOString(),
    payload: publicPlan.parse(validated),
  };
}

const dnaListBody = z.object({
  contract_version: z.literal('content-dna-list.v2'),
  dna: z.array(z.object({
    dna_id: z.string().uuid(), job_id: z.string().min(1), campaign_id: z.string().uuid(), variant_id: z.string().uuid(),
    revision_id: z.string().uuid(), approval_id: z.string().uuid().nullable(),
    created_at: z.string().datetime({ offset: true }), payload: publicPlan.strict(),
  }).strict()),
  next_cursor: z.string().uuid().nullable(),
}).strict();

module.exports = { projectDnaReadRow, dnaListBody };
