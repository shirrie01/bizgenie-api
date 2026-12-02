const {z}=require('zod');const {uuid}=require('../campaigns/schema');const {QuoteError,digest}=require('../generation-quotes/service');const {Scope}=require('../social-publishing/service');
class GrowthReadModel{
 constructor({billingRepository,enabled=false,now=()=>new Date()}){Object.assign(this,{billing:billingRepository,enabled,now});}
 async read(actor,input){if(!this.enabled)throw new QuoteError('GROWTH_UNAVAILABLE',503);const b=Scope.extend({section:z.enum(['overview','campaigns','jobs','approvals','publications','experiments','learning']).default('overview'),limit:z.coerce.number().int().min(1).max(100).default(25),cursor:z.string().max(1024).optional()}).strict().safeParse(input);if(!b.success)throw new QuoteError('VALIDATION_ERROR',400);const {section,limit,cursor,...scope}=b.data,binding=digest([actor?.auth_user_id,scope,section]);let after=null;if(cursor){try{const c=JSON.parse(Buffer.from(cursor,'base64url'));if(c.binding!==binding||!uuid.safeParse(c.id).success)throw Error();after=c.id;}catch{throw new QuoteError('VALIDATION_ERROR',400);}}
  return this.billing.withTransaction(async c=>{
   if(actor?.kind!=='customer'||!uuid.safeParse(actor.auth_user_id).success)throw new QuoteError('RESOURCE_NOT_AVAILABLE',404);
   const a=(await c.query("select m.role from tenant_memberships m join projects p using(tenant_id)join brand_brains b on b.project_id=p.project_id where m.tenant_id=$1 and p.project_id=$2 and b.brand_id=$3 and m.auth_user_id=$4 and m.role in ('owner','member')",[scope.tenant_id,scope.project_id,scope.brand_id,actor.auth_user_id])).rows[0];if(!a)throw new QuoteError('RESOURCE_NOT_AVAILABLE',404);await c.query("set local statement_timeout='2000ms'");
   const base={contract_version:'growth-control-centre.v1',scope,section,read_at:this.now().toISOString(),freshness:'database_snapshot_not_provider_refresh',synthetic_data_status:'not_inferred',next_cursor:null};
   if(section==='overview'){
    const stats=(await c.query(`select count(*)filter(where archived_at is null)::int active_campaigns from campaigns where tenant_id=$1 and project_id=$2 and brand_id=$3`,[scope.tenant_id,scope.project_id,scope.brand_id])).rows[0];let credits={state:'unavailable',reason:a.role==='owner'?'account_missing':'owner_required'};if(a.role==='owner'){const balance=(await c.query('select coalesce(sum(l.balance_delta-l.reserved_delta),0)::text available from credit_accounts a left join credit_ledger l using(account_id)where a.tenant_id=$1 group by a.account_id',[scope.tenant_id])).rows[0];if(balance&&Number.isSafeInteger(Number(balance.available)))credits={state:'available',available_credits:Number(balance.available),source:'credit_ledger'};}
    const objectives=(await c.query('select distinct on(campaign_id)campaign_id,version,objective,metric from campaign_performance_objectives where tenant_id=$1 and project_id=$2 and brand_id=$3 order by campaign_id,version desc limit 100',[scope.tenant_id,scope.project_id,scope.brand_id])).rows;
    return {...base,...stats,credits,objectives,objectives_limit:100,customer_actions:[{code:'review_pending_approvals',section:'approvals'},{code:'reconcile_uncertain_jobs',section:'jobs'}],provider_measurements_refreshed:false};
   }
   // Every section is a projection of existing authority, not a mutable dashboard store.
   const queries={
    campaigns:{id:'campaign_id',sql:'select campaign_id id,campaign_id,name,goal,version,archived_at,updated_at from campaigns where tenant_id=$1 and project_id=$2 and brand_id=$3'},
    jobs:{id:'quote_id',sql:`select q.quote_id id,q.job_id,q.request->>'campaign_id' campaign_id,e.state,e.error_code,q.created_at from generation_quotes q join generation_execution_claims e using(job_id)where q.tenant_id=$1 and q.project_id=$2 and q.brand_id=$3 and ($4::boolean or q.auth_user_id=$5)`},
    approvals:{id:'revision_id',sql:`select v.current_revision_id id,v.campaign_id,v.variant_id,v.current_revision_id revision_id,v.workflow from campaign_platform_variants v join campaigns c using(tenant_id,project_id,campaign_id)join campaign_content_items i using(tenant_id,project_id,campaign_id,content_item_id) where v.tenant_id=$1 and v.project_id=$2 and v.brand_id=$3 and c.archived_at is null and i.archived_at is null and v.workflow in ('draft','review')`},
    publications:{id:'dispatch_id',sql:'select dispatch_id id,campaign_id,variant_id,revision_id,state,scheduled_for,published_at,publication_url,publication_id,case when state=\'published\' then \'platform_api\' else null end evidence_kind from social_dispatches where tenant_id=$1 and project_id=$2 and brand_id=$3'},
    experiments:{id:'experiment_id',sql:`select e.experiment_id id,e.campaign_id,v.version,v.payload->>'objective' objective,coalesce(x.payload->>'state','planned') state from creative_experiments e join lateral(select version,payload from creative_experiment_versions where experiment_id=e.experiment_id order by version desc limit 1)v on true left join lateral(select payload from creative_experiment_evaluations where experiment_id=e.experiment_id and version=v.version order by evaluation_version desc limit 1)x on true where e.tenant_id=$1 and e.project_id=$2 and e.brand_id=$3`},
    learning:{id:'recommendation_id',sql:'select recommendation_id id,objective,created_at from learning_recommendations where tenant_id=$1 and project_id=$2 and brand_id=$3'}
   };
   const sectionQuery=queries[section],isJobs=section==='jobs',params=[scope.tenant_id,scope.project_id,scope.brand_id,...(isJobs?[a.role==='owner',actor.auth_user_id]:[]),after,limit+1],p=isJobs?6:4;
   const rows=(await c.query(`select * from (${sectionQuery.sql}) records where ($${p}::uuid is null or id>$${p}) order by id limit $${p+1}`,params)).rows,selected=rows.slice(0,limit),last=selected.at(-1);return {...base,records:selected,next_cursor:rows.length>limit?Buffer.from(JSON.stringify({binding,id:last.id})).toString('base64url'):null,source_refresh:'not_requested'};
  },{readOnly:true});
 }
}
function createGrowthReadModel(deps = {}) {
  if (deps.enabled !== true) return null;
  if (typeof deps.billingRepository?.withTransaction !== 'function') {
    throw new TypeError('GrowthReadModel requires its existing scoped service dependencies');
  }
  return new GrowthReadModel(deps);
}

module.exports={createGrowthReadModel,GrowthReadModel};
