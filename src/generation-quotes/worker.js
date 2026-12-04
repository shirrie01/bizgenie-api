const {randomUUID}=require('node:crypto');const {QuoteError,digest}=require('./service');
const localSlots=new WeakMap();
async function bounded(worker,kind,operation){const key=worker.billing.pool||worker.billing;let counts=localSlots.get(key);if(!counts){counts={run:0,reconcile:0,total:0};localSlots.set(key,counts);}if(counts.total>=2)throw new QuoteError('EXECUTION_BUSY',429);counts[kind]++;counts.total++;try{return await operation();}finally{counts[kind]--;counts.total--;}}
class FencedGenerationWorker{
constructor({quoteService,provider,executionPolicy=null,fault=async()=>{},providerScope=async(_claim,dispatch)=>dispatch()}){this.quotes=quoteService;this.billing=quoteService.billing;this.provider=provider;this.executionPolicy=executionPolicy;if(quoteService.executionLimits&&this.billing.pool?.options?.max<4)throw new TypeError('At least four database connections plus request headroom required');this.fault=fault;if(typeof providerScope!=='function')throw new TypeError('Provider scope must be a server function');this.providerScope=providerScope;if(executionPolicy?.mode==='quoted_v1'&&executionPolicy.quotes!==quoteService)throw new TypeError('Mismatched quote execution policy');if(executionPolicy?.mode==='quoted_v1'&&provider.executionPolicy!==executionPolicy)throw new TypeError('Provider must share durable execution policy');}
 async load(client,jobId){await this.quotes.preflight(client);const r=await client.query('select e.*,q.tenant_id,q.project_id,q.brand_id,q.auth_user_id,q.reservation_id,q.request,q.profile,q.credit_cost from public.generation_execution_claims e join public.generation_quotes q on q.quote_id=e.quote_id and q.job_id=e.job_id where e.job_id=$1 for update of e',[jobId]);if(r.rowCount!==1)throw new QuoteError('RESOURCE_NOT_AVAILABLE',404);return r.rows[0];}
 match(row,claim){if(row.claim_token!==claim.token||Number(row.fence)!==claim.fence)throw new QuoteError('EXECUTION_FENCE_STALE');}
 async claim(jobId,{recoverBeforeCall=false}={}){return this.billing.withTransaction(async client=>{
  const row=await this.load(client,jobId);if(row.state!=='queued'&&!(recoverBeforeCall&&row.state==='claimed'))throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);
  const actor={kind:'customer',auth_user_id:row.auth_user_id};await this.quotes.authorize(client,actor,row.tenant_id,row.project_id,row.brand_id,true);
  const token=randomUUID(),fence=Number(row.fence)+1;
  await client.query("update public.generation_execution_claims set state='claimed',claim_token=$2,fence=$3,claimed_at=$4,updated_at=$4 where job_id=$1",[jobId,token,fence,this.quotes.now()]);
  return {job_id:jobId,token,fence};
 });}
 async start(claim){return this.billing.withTransaction(async client=>{
  const row=await this.load(client,claim.job_id);this.match(row,claim);if(row.state!=='claimed')throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);
  await this.quotes.authorize(client,{kind:'customer',auth_user_id:row.auth_user_id},row.tenant_id,row.project_id,row.brand_id,true);
  const binding=await this.quotes.binding(client,row.request);if(digest(await this.quotes.workflow(client,{kind:'customer',auth_user_id:row.auth_user_id},row.request,row.brand_id))!==digest(row.profile.strategy_context??null))throw new QuoteError('QUOTE_CHANGED');if(digest(require('../creative-intelligence/schema').plan(row.request,binding))!==digest(row.profile.content_dna))throw new QuoteError('QUOTE_CHANGED');if(digest(binding.preview_profile)!==digest(row.profile.preview_profile)||digest(binding.brand_snapshot)!==digest(row.profile.brand_snapshot))throw new QuoteError('QUOTE_CHANGED');if(digest(await this.quotes.learning(client,{kind:'customer',auth_user_id:row.auth_user_id},row.request,row.brand_id))!==digest(row.profile.learning_context??null))throw new QuoteError('QUOTE_CHANGED');const refs=await this.quotes.rights(client,row.request,row.brand_id);if(digest(refs)!==digest(row.profile.reference_bindings||[]))throw new QuoteError('QUOTE_CHANGED');
  await client.query("update public.generation_execution_claims set state='calling',updated_at=$2 where job_id=$1",[claim.job_id,this.quotes.now()]);return row;
 });}
 async abortBeforeCall(claim,code){return this.billing.withTransaction(async client=>{
  const row=await this.load(client,claim.job_id);this.match(row,claim);
  // A committed calling boundary is never proof that no paid work occurred.
  if(row.state!=='claimed')throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);
  const account=await this.billing.requireLockedAccount(client,row.tenant_id),reservation=await this.billing.requireRelatedEntry(client,account,row.reservation_id,'reservation');
  await this.billing.appendLocked(client,account,{tenant_id:row.tenant_id,entry_type:'reservation_release',amount:reservation.amount,balance_delta:0,reserved_delta:-reservation.amount,project_id:reservation.project_id,generation_id:reservation.generation_id,execution_id:reservation.execution_id,transaction_correlation_id:reservation.transaction_correlation_id,reservation_entry_id:reservation.ledger_entry_id,idempotency_key:`quote:settle:${row.quote_id}`});
  await client.query("update public.generation_execution_claims set state='cancelled',fence=fence+1,claim_token=null,error_code=$2,updated_at=$3 where job_id=$1",[claim.job_id,code,this.quotes.now()]);if(this.quotes.executionLimits)await this.quotes.executionLimits.releaseCompleted(client,claim.job_id);
 });}
 async recovery(claim,reference=null){return this.billing.withTransaction(async client=>{
  const row=await this.load(client,claim.job_id);this.match(row,claim);if(['succeeded','failed'].includes(row.state))return;
  if(!['calling','recovery_required'].includes(row.state))throw new QuoteError('EXECUTION_FENCE_STALE');
  await client.query("update public.generation_execution_claims set state='recovery_required',provider_reference=coalesce($2,provider_reference),updated_at=$3 where job_id=$1",[claim.job_id,reference,this.quotes.now()]);
 });}
 // Durable provider result, stored while the claim is still unsettled (state recovery_required, same fence/token). Only a definitive outcome is stored; first writer wins and a different later result is refused.
 async persistOutcome(claim,outcome){
  if(!outcome||!(outcome.status==='succeeded'||outcome.status==='failed'&&outcome.definitive===true))return false;
  let serialized;try{serialized=JSON.stringify(outcome);}catch{return false;}if(Buffer.byteLength(serialized)>65536)return false;
  try{return await this.billing.withTransaction(async client=>{
   const row=await this.load(client,claim.job_id);this.match(row,claim);
   if(['succeeded','failed'].includes(row.state))return false;
   if(!['calling','recovery_required'].includes(row.state))return false;
   if(row.result!==null&&row.result!==undefined){if(digest(row.result)!==digest(outcome))throw new QuoteError('EXECUTION_RESULT_CONFLICT');return true;}
   await client.query("update public.generation_execution_claims set state='recovery_required',result=$2,provider_reference=coalesce($3,provider_reference),updated_at=$4 where job_id=$1",[claim.job_id,outcome,outcome.provider_reference||null,this.quotes.now()]);return true;
  });}catch(error){if(error&&error.code==='EXECUTION_RESULT_CONFLICT')throw error;return false;}
 }
 async finalize(claim,outcome){
  if(!outcome||!['succeeded','failed'].includes(outcome.status)||outcome.status==='failed'&&outcome.definitive!==true)throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);
  const serialized=JSON.stringify(outcome);if(Buffer.byteLength(serialized)>65536)throw new QuoteError('PROVIDER_RESULT_INVALID',503);
  return this.billing.withTransaction(async client=>{
   const row=await this.load(client,claim.job_id);this.match(row,claim);
   if(['succeeded','failed'].includes(row.state)){if(digest(row.result)!==digest(outcome))throw new QuoteError('EXECUTION_RESULT_CONFLICT');return {status:row.state,replay:true};}
   if(!['calling','recovery_required'].includes(row.state))throw new QuoteError('EXECUTION_FENCE_STALE');
   const account=await this.billing.requireLockedAccount(client,row.tenant_id),reservation=await this.billing.requireRelatedEntry(client,account,row.reservation_id,'reservation');
   const success=outcome.status==='succeeded';
   // Video debit boundary: prove the persisted object and hold the media-row lock in THIS transaction until the debit commits. No fence configured = no debit (reservation stays held).
   if(success&&String(row.request?.execution_class||'').startsWith('video.')&&row.request?.execution_mode!=='hybrid'){
    if(typeof this.assetSettlementFence!=='function')throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);
    try{await this.assetSettlementFence({client,row,outcome});}catch{throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);}
   }
   await this.billing.appendLocked(client,account,{tenant_id:row.tenant_id,entry_type:success?'debit':'reservation_release',amount:reservation.amount,balance_delta:success?-reservation.amount:0,reserved_delta:-reservation.amount,project_id:reservation.project_id,generation_id:reservation.generation_id,execution_id:reservation.execution_id,transaction_correlation_id:reservation.transaction_correlation_id,reservation_entry_id:reservation.ledger_entry_id,idempotency_key:`quote:settle:${row.quote_id}`});
   await client.query('update public.generation_execution_claims set state=$2,provider_reference=$3,result=$4,updated_at=$5,error_code=coalesce($6,error_code) where job_id=$1',[claim.job_id,outcome.status,outcome.provider_reference||row.provider_reference,outcome,this.quotes.now(),!success&&/^[A-Z][A-Z0-9_]{2,63}$/.test(outcome.error_code||'')?outcome.error_code:null]);if(this.quotes.executionLimits)await this.quotes.executionLimits.releaseCompleted(client,claim.job_id);await this.fault('settlement_before_commit');
   return {status:outcome.status,replay:false};
  });
 }
 async run(claim){return bounded(this,'run',()=>this._run(claim));}
 async _run(claim){if(this.quotes.executionLimits)await this.quotes.executionLimits.acquire(claim);let row;try{row=await this.start(claim);}catch(error){if(['WORKFLOW_CANCELLED','CREATIVE_TARGET_UNAVAILABLE','QUOTE_CHANGED','VERSION_CONFLICT','RESOURCE_NOT_AVAILABLE','OPERATION_UNSUPPORTED','PREVIEW_VERSION_UNAVAILABLE'].includes(error.code))await this.abortBeforeCall(claim,error.code);throw error;}try{
  await this.fault('after_call_boundary_before_provider');
const submit=()=>this.providerScope(claim,()=>this.provider.submit({idempotency_key:claim.job_id,profile:row.profile,request:row.request}));
  const outcome=await (this.executionPolicy?this.executionPolicy.runClaim(claim,submit):submit());
  // Write-ahead of the provider's committed outcome: if this process dies before finalize, a fresh worker settles from the stored result and never calls the provider again.
  await this.persistOutcome(claim,outcome);
  await this.fault('after_provider_before_settlement');
  if(outcome?.status==='pending'||outcome?.status==='unknown'){await this.recovery(claim,outcome.provider_reference);return {status:'recovery_required'};}
  return await this.finalize(claim,outcome);
 }catch(error){await this.recovery(claim).catch(()=>{});throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);}}
 async reconciliationClaim(jobId){return this.billing.withTransaction(async client=>{const row=await this.load(client,jobId);if(!['calling','recovery_required'].includes(row.state))throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);return {job_id:jobId,token:row.claim_token,fence:Number(row.fence)};});}
 async reconcile(claim){return bounded(this,'reconcile',()=>this.billing.withTransaction(async client=>{
  const lock=await client.query('select pg_try_advisory_xact_lock(hashtextextended($1,0)) acquired',['quoted-reconcile:'+claim.job_id]);
  if(!lock.rows[0].acquired)throw new QuoteError('EXECUTION_BUSY',429);
  return this._reconcile(claim);
 }));}
 async _reconcile(claim){
  const row=await this.billing.withTransaction(async client=>{const r=await this.load(client,claim.job_id);this.match(r,claim);if(!['calling','recovery_required','succeeded','failed'].includes(r.state))throw new QuoteError('EXECUTION_FENCE_STALE');return r;});
  if(['succeeded','failed'].includes(row.state))return {status:row.state,replay:true};
  // A durably stored provider outcome is the original committed result: settle from it. No provider call, no fabricated result.
  if(row.result&&(row.result.status==='succeeded'||row.result.status==='failed'&&row.result.definitive===true))return this.finalize(claim,row.result);
  if(typeof this.provider.reconcile!=='function')throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);
  if(this.quotes.executionLimits)await this.quotes.executionLimits.reconcileBudget(claim);
  // Reconciliation must query by stable provider identity, never submit again.
  const outcome=await this.providerScope(claim,()=>this.provider.reconcile({idempotency_key:claim.job_id,provider_reference:row.provider_reference,profile:row.profile}));
  if(!outcome||!['succeeded','failed'].includes(outcome.status)){await this.recovery(claim,outcome?.provider_reference);throw new QuoteError('EXECUTION_RECONCILIATION_REQUIRED',503);}
  return this.finalize(claim,outcome);
 }
}
module.exports={FencedGenerationWorker};
