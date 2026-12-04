// Read-only monitoring of internally absorbed provider cost (BG-COST-ALLOCATION-20261204). Source of truth: the committed claim result of each released job.
// The money itself is capped by the existing provider-spend controls (a dispatched reservation keeps its full upper bound as exposure; GBP 100/month, 10 customers). This view attributes it.
const { POLICY } = require('./localRejection');
async function summarizeAbsorbedProviderCost({ pool, tenantId = null, since, until = null, flagAtOrAbove = 3 } = {}) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('COST_MONITOR_POOL_REQUIRED');
  if (!(since instanceof Date) || Number.isNaN(since.getTime())) throw new TypeError('COST_MONITOR_SINCE_REQUIRED');
  const r = await pool.query(
    `select q.tenant_id, count(*)::int as rejections, sum((e.result->'cost_allocation'->>'provider_calls_returned')::int)::int as provider_calls, min(e.updated_at) as first_at, max(e.updated_at) as last_at
       from public.generation_execution_claims e join public.generation_quotes q on q.quote_id=e.quote_id and q.job_id=e.job_id
      where e.state='failed' and e.result->'cost_allocation'->>'policy'=$1 and e.updated_at>=$2 and ($3::timestamptz is null or e.updated_at<$3) and ($4::text is null or q.tenant_id=$4)
      group by q.tenant_id order by rejections desc, q.tenant_id`, [POLICY, since, until, tenantId]);
  return r.rows.map((x) => ({ tenant_id: x.tenant_id, rejections: x.rejections, provider_calls: x.provider_calls, first_at: x.first_at, last_at: x.last_at, flagged: x.rejections >= flagAtOrAbove }));
}
module.exports = { summarizeAbsorbedProviderCost };
