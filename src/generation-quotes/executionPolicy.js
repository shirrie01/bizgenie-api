const {AsyncLocalStorage}=require('node:async_hooks');const {extractBearerToken}=require('../authentication');const {QuoteError}=require('./service');
class GenerationExecutionPolicy{
 constructor({mode='legacy',quoteService=null}={}){if(!['legacy','quoted_v1','closed'].includes(mode))throw new TypeError('Unknown generation execution policy');if(mode==='quoted_v1'&&!quoteService)throw new TypeError('Durable quote service required');this.mode=mode;this.quotes=quoteService;this.context=new AsyncLocalStorage();}
 guard(operation,jobOf=null){if(this.mode==='legacy')return operation;if(this.mode==='closed')return async function(){throw new QuoteError('DURABLE_EXECUTION_REQUIRED',503);};const policy=this;return async function(...args){const claim=policy.context.getStore();if(!claim?.active||claim.used||jobOf&&jobOf(args[0])!==claim.job_id)throw new QuoteError('DURABLE_EXECUTION_REQUIRED',503);claim.used=true;return operation.apply(this,args);};}
 provider(provider,method){if(this.mode==='legacy')return provider;const wrapped=Object.create(provider);if(Number.isInteger(provider.maxAttempts))wrapped.maxAttempts=1;wrapped[method]=this.guard(function(input){return provider[method].call(wrapped,input);},input=>input?.metadata?.generation_job_id);return wrapped;}
 async runClaim(claim,operation){if(this.mode==='legacy')return operation();if(this.mode==='closed')throw new QuoteError('DURABLE_EXECUTION_REQUIRED',503);return this.quotes.billing.withTransaction(async client=>{
  const r=await client.query("select claim_token,fence from public.generation_execution_claims where job_id=$1 and state='calling' for share",[claim.job_id]);
  if(r.rowCount!==1||r.rows[0].claim_token!==claim.token||Number(r.rows[0].fence)!==claim.fence)throw new QuoteError('EXECUTION_FENCE_STALE');
  // Hold the fence lock over the one external submit boundary. Recovery/finalization cannot race it.
  const capability={...claim,active:true,used:false};try{return await this.context.run(capability,operation);}finally{capability.active=false;}
 });}
 legacyBoundary({tokenVerifier,requireAdmin}){return async(req,res,next)=>{
  if(this.mode==='legacy')return next();
  // Match exactly as Express routes do: case-insensitive unless the app enables 'case sensitive routing' (a case variant such as /Customer/Generate-Image reaches the same handler).
  const path=req.app&&typeof req.app.enabled==='function'&&req.app.enabled('case sensitive routing')?req.path:req.path.toLowerCase();
  const admin=['/generate-script','/generate-image','/generate-video'].some(p=>path===p||path.startsWith(p+'/'));
  const customer=/^\/customer\/generate-(script|image|video)(\/|$)/.test(path)||/^\/customer\/campaigns\/[^/]+\/variants\/[^/]+\/generate\/?$/.test(path);
  if(!admin&&!customer)return next();
  const deny=()=>res.status(428).json({error:{code:'DURABLE_CONFIRMATION_REQUIRED',message:'Use a durable generation quote and explicit confirmation'}});
  if(admin)return requireAdmin(req,res,deny);
  try{await tokenVerifier.verifyAccessToken(extractBearerToken(req.header('authorization')));return deny();}
  catch{return res.status(401).json({error:{code:'AUTHENTICATION_REQUIRED',message:'Customer authentication is required'}});}
 };}
}
// BG-ACC10: the policy a SERVING process (index.js main) uses. A verified quoted_v1 policy always wins. Otherwise legacy dispatch stays closed
// ('closed': every legacy route answers 428 and every provider call is refused) unless ALLOW_LEGACY_GENERATION_DISPATCH=true is set explicitly
// outside production for diagnostics. Absent/false/empty = closed; any other value (malformed) throws; legacy in production always throws.
function resolveServingExecutionPolicy({env=process.env,premiumPolicy=null}={}){
 if(premiumPolicy)return premiumPolicy;
 const raw=env.ALLOW_LEGACY_GENERATION_DISPATCH;
 if(raw===undefined||raw===''||raw==='false')return new GenerationExecutionPolicy({mode:'closed'});
 if(raw!=='true')throw new TypeError('ALLOW_LEGACY_GENERATION_DISPATCH must be true or false');
 if(env.BIZGENIE_ENVIRONMENT==='production'||env.PRODUCTION_ACTIVATION_ENABLED==='true')throw new TypeError('Legacy generation dispatch is not allowed in production');
 return new GenerationExecutionPolicy({mode:'legacy'});
}
module.exports={GenerationExecutionPolicy,resolveServingExecutionPolicy};
