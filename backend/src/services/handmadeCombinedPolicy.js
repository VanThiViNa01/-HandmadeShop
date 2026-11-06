// Shared P1 domain policy. Production requires a third, production-only opt-in.
const crypto=require('node:crypto');
const {normalizeQuote,commercial,cents,decimal}=require('./handmadeQuotationRules');
const fail=(code,status=409)=>Object.assign(new Error(code),{code,status});
const baseEnabled=(env=process.env)=>env.HANDMADE_COMBINED_ENABLED==='true'&&env.HANDMADE_COMBINED_SCHEMA_VERIFIED==='true';
const isProductionDatabase=(env=process.env)=>env.DB_NAME==='handmade_shop'||Number(env.DB_PORT||0)===3306;
const productionEnabled=(env=process.env)=>baseEnabled(env)&&isProductionDatabase(env)&&env.HANDMADE_P1_PRODUCTION_ENABLED==='true'&&Number(env.DB_PORT||3306)===3306&&['localhost','127.0.0.1'].includes(String(env.DB_HOST||'localhost').toLowerCase());
const enabled=(env=process.env)=>baseEnabled(env)&&(isProductionDatabase(env)?productionEnabled(env):true);
function normalizeDelivery(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||value.accept_terms!==true)throw fail('DELIVERY_REQUIRED',400);
 const text=(key,max)=>{const v=value[key];if(typeof v!=='string'||!v.trim()||v.trim().length>max||/[\x00-\x1f]/.test(v))throw fail('INVALID_DELIVERY',400);return v.trim()};
 const delivery={receiver_name:text('receiver_name',150),receiver_phone:text('receiver_phone',30),shipping_address:text('shipping_address',1500),accept_terms:true};
 if(!/^\+?[0-9 .-]{8,20}$/.test(delivery.receiver_phone)||delivery.receiver_phone.replace(/[^0-9]/g,'').length<8||delivery.receiver_phone.replace(/[^0-9]/g,'').length>15)throw fail('INVALID_PHONE',400);return delivery;
}
function transition(current,{actor,key,expectedRevision,action,input}, {env=process.env,now=new Date().toISOString()}={}){
 if(!enabled(env))throw fail('COMBINED_DISABLED',403);
 if(!actor||!['admin','customer'].includes(actor.role))throw fail('FORBIDDEN',403);
 if(actor.role==='customer'&&String(actor.id)!==String(current.customerId))throw fail('NOT_FOUND',404);
 if(typeof key!=='string'||!/^[A-Za-z0-9:_-]{16,100}$/.test(key))throw fail('INVALID_IDEMPOTENCY_KEY',400);
 if(!['offer','confirm','revise'].includes(action))throw fail('INVALID_ACTION',400);
 if((action==='offer')!==(actor.role==='admin'))throw fail('FORBIDDEN',403);
 if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||!input||typeof input!=='object'||Array.isArray(input))throw fail('INVALID_INPUT',400);
 if(!Number.isFinite(Date.parse(now)))throw fail('INVALID_TIME',400);
 const fingerprint=crypto.createHash('sha256').update(JSON.stringify([String(actor.id),action,expectedRevision,input])).digest('hex');
 const saved=(current.operations||[]).find(o=>o.key===key&&o.actorId===String(actor.id));
 if(saved){if(saved.fingerprint!==fingerprint)throw fail('IDEMPOTENCY_CONFLICT');return {state:structuredClone(current),replayed:true,effects:[]}}
 if(current.revision!==expectedRevision)throw fail('STALE_REVISION');
 if(current.orderId||current.phase==='confirmed')throw fail('ALREADY_CONFIRMED');
 const state=structuredClone(current),effects=[];
 if(action==='offer'){
  const pricing=normalizeQuote(input.pricing||{});if(pricing.expiresAt&&Date.parse(pricing.expiresAt)<=Date.parse(now))throw fail('QUOTATION_EXPIRED');
  if(!Array.isArray(input.samples)||input.samples.length<1||input.samples.length>3||new Set(input.samples.map(s=>s.id)).size!==input.samples.length||input.samples.some(s=>!/^(?:test-)?upload:[A-Za-z0-9_-]+$/.test(s.id)||typeof s.imageUrl!=='string'||!s.imageUrl.startsWith('/uploads/')))throw fail('INVALID_VERIFIED_SAMPLES',400);
  // Samples MUST be resolved/verified by a future transaction repository, never trust HTTP image paths.
  if(!input.samples.every(s=>s.verified===true))throw fail('UNVERIFIED_SAMPLE',400);
  if(state.offer)effects.push({type:'SUPERSEDE_OFFER',version:state.offer.version});
  state.offer={version:(state.offer?.version||0)+1,pricing,samples:input.samples.map(s=>({id:s.id,imageUrl:s.imageUrl})),sentBy:String(actor.id),sentAt:now,status:'sent'};
  state.phase='awaiting_confirmation';effects.push({type:'SAVE_SAMPLE_AND_QUOTATION',offer:structuredClone(state.offer)});
 }else{
  if(state.phase!=='awaiting_confirmation'||!state.offer||state.offer.status!=='sent'||input.offerVersion!==state.offer.version)throw fail('STALE_OFFER');
  if(action==='revise'){
   if(typeof input.reason!=='string'||!input.reason.trim()||input.reason.trim().length>2000)throw fail('INVALID_REASON',400);
   state.offer.status='revision_requested';state.phase='awaiting_shop';state.reason=input.reason.trim();effects.push({type:'INVALIDATE_QUOTATION',version:state.offer.version});
  }else{
   if(state.offer.pricing.expiresAt&&Date.parse(now)>=Date.parse(state.offer.pricing.expiresAt))throw fail('QUOTATION_EXPIRED');
   if(!state.offer.samples.some(s=>s.id===input.sampleId))throw fail('INVALID_SAMPLE',400);
   const quote=commercial(state.offer.pricing),deposit=((cents(quote.subtotal)+100n)/200n)*100n;if(deposit<=0n)throw fail('INVALID_DEPOSIT',400);
   const delivery=normalizeDelivery(input.delivery);state.delivery=delivery;
   state.offer.status='accepted';state.selectedSampleId=input.sampleId;state.phase='confirmed';
   effects.push({type:'ACCEPT_QUOTATION_AND_CREATE_ORDER',requestId:String(state.requestId),customerId:String(state.customerId),offerVersion:state.offer.version,sampleId:input.sampleId,delivery,...quote,deposit:decimal(deposit),balance:decimal(cents(quote.total)-deposit),paymentStatus:'unpaid'});
  }
 }
 state.revision++;state.operations=[...(state.operations||[]),{key,actorId:String(actor.id),fingerprint}];
 return {state,replayed:false,effects};
}
module.exports={enabled,productionEnabled,baseEnabled,transition,normalizeDelivery};

