/**
 * PHASE 3: standalone, SELECT-only snapshot loader. Not imported by live APIs.
 * loadHandmadeSnapshot(executor, {requestId, actor, databaseTimeZone?, v2Source?})
 * executor: mysql2 connection/pool with execute/query, or async (sql,params).
 * It never gets/opens/closes connections or starts/changes transactions.
 * The caller must supply authenticated actor identity; DB role is cross-checked.
 * All queries target DATABASE(), with bound values and allowlisted projections.
 *
 * v2Source is OPTIONAL, explicit future backend audit storage, NOT an existing
 * table assumed by this code. Descriptor: {table, requestColumn?, customerColumn?,
 * workflowColumn?, evidenceColumn?, systemPrincipalsColumn?}. JSON envelopes must
 * match handmadeDataAdapter's phase-2 contract. Defaults are column names only;
 * there is no default table and no DDL. Configure only after source review.
 * System principals must be backend service IDs (role=system), never user roles.
 * Missing optional tables remain omitted, with availability diagnostics, not [].
 * Monetary/timestamp values remain raw. SQL timezones are never guessed.
 * Snapshots are INTERNAL backend data, not a ready-to-publish HTTP response.
 * Consistency is caller-managed: SELECTs on a pool alone are not atomic.
 */
const {adaptHandmadeData}=require('./handmadeDataAdapter');
const definitions={
 users:{required:['id','role'],fields:['id','role','full_name']},
 custom_requests:{required:['id','user_id','status','created_at'],fields:['id','user_id','request_code','product_type','title','description','color','size','quantity','expected_budget','desired_date','status','admin_note','cancel_reason','cancelled_at','cancelled_by','reject_reason','rejected_at','rejected_by','created_at','updated_at','workflow_version']},
 custom_request_images:{required:['id','custom_request_id','image_url'],fields:['id','custom_request_id','image_url','created_at']},
 design_samples:{required:['id','custom_request_id','version','image_url','status'],fields:['id','custom_request_id','version','image_url','note','status','created_by','created_at','updated_at']},
 design_revisions:{required:['id','design_sample_id','customer_id','content'],fields:['id','design_sample_id','customer_id','content','created_at']},
 quotations:{required:['id','custom_request_id','unit_price','quantity','shipping_fee','total_amount','status','created_by','created_at'],fields:['id','custom_request_id','quotation_code','unit_price','quantity','shipping_fee','total_amount','note','status','created_by','created_at','updated_at','confirmed_at','adjustment_note','adjustment_requested_at','rejection_reason','rejected_at']},
 orders:{required:['id','custom_request_id','user_id','subtotal','shipping_fee','total_amount','payment_method','payment_status','order_status','created_at'],fields:['id','custom_request_id','user_id','order_code','receiver_name','receiver_phone','shipping_address','subtotal','shipping_fee','total_amount','payment_method','payment_status','order_status','note','created_at','updated_at','cancel_request_status','cancel_request_reason','cancel_requested_at','cancel_request_decision_note','cancel_request_decided_at','cancel_request_decided_by']},
 order_items:{required:['id','order_id','product_id','product_name','price','quantity','subtotal'],fields:['id','order_id','product_id','product_name','price','quantity','subtotal']},
 payments:{required:['id','order_id','payment_method','amount','status','paid_at'],fields:['id','order_id','payment_method','amount','status','paid_at','transaction_code','created_at','updated_at','payment_stage','confirmed_by','confirmation_key','confirmation_paid_before']},
 handmade_ai_batches:{optional:true,required:['id','custom_request_id','status','created_at'],fields:['id','custom_request_id','prompt','status','created_at']},
 handmade_ai_options:{optional:true,required:['id','batch_id','image_url','selected_at'],fields:['id','batch_id','image_url','selected_at']},
 handmade_proposals:{optional:true,required:['id','custom_request_id','quotation_id','design_sample_id','ai_option_id','order_id','status'],fields:['id','custom_request_id','quotation_id','design_sample_id','ai_option_id','completion_days','status','order_id','confirmed_at','revision_note','created_at']},
};
const own=(value,key)=>Object.hasOwn(value,key);
const error=(code,source)=>Object.assign(new Error(code),{code,source});
const check=(condition,code,source)=>{if(!condition)throw error(code,source);};
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const id=(value,source)=>{check(['string','number'].includes(typeof value)&&/^[1-9][0-9]*$/.test(String(value))&&(typeof value!=='number'||Number.isSafeInteger(value)),'INVALID_ID',source);return String(value);};
const identifier=value=>{check(typeof value==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value),'INVALID_IDENTIFIER','v2Source');return value;};
const quote=value=>'`'+identifier(value)+'`';
const uniqueRows=(rows,source)=>{const seen=new Set();for(const row of rows){const key=id(row.id,source);check(!seen.has(key),'DUPLICATE_ROW',source);seen.add(key);}return rows;};
const pick=(row,fields)=>Object.fromEntries(fields.filter(field=>own(row,field)).map(field=>[field,structuredClone(row[field])]));
function parseJson(value,source){
 let parsed=value;
 if(typeof parsed==='string'){try{parsed=JSON.parse(parsed);}catch{throw error('INVALID_V2_JSON',source);}}
 check(object(parsed),'INVALID_V2_JSON',source);return structuredClone(parsed);
}
async function loadHandmadeSnapshot(executor,options={}){
 const sources={},warnings=[];
 const base={consistency:'caller_managed_selects',sources,warnings};
 const failed=(status,code,source,driverCode)=>({...base,status,classification:'unknown',requiresReview:status!=='not_found',issues:[{code,source,...(driverCode?{driverCode}:{})}],snapshot:null,adaptation:null});
 let currentSource='input';
 try{
  check(object(options),'INVALID_OPTIONS','options');
  const requestId=id(options.requestId,'requestId');
  check(object(options.actor)&&['customer','admin'].includes(options.actor.role),'FORBIDDEN','actor');
  const actorId=id(options.actor.id,'actor.id');
  const run=typeof executor==='function'?executor:typeof executor?.execute==='function'?executor.execute.bind(executor):typeof executor?.query==='function'?executor.query.bind(executor):null;
  check(run,'INVALID_EXECUTOR','executor');
  async function select(sql,params,source){
   // Fixed statements only: guard against accidental future write/locking clauses.
   check(/^SELECT\s/i.test(sql)&&!/[;]|--|\/\*/.test(sql)&&! /\b(?:INTO|FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE)\b/i.test(sql),'NON_READ_QUERY',source);
   currentSource=source;
   let result;
   try{result=await run(sql,params);}catch(failure){const safeCode=typeof failure?.code==='string'&&/^[A-Z0-9_]{1,64}$/.test(failure.code)?failure.code:'UNKNOWN';throw Object.assign(error('QUERY_FAILED',source),{driverCode:safeCode});}
   const rows=Array.isArray(result)&&result.length===2&&Array.isArray(result[0])?result[0]:result;
   check(Array.isArray(rows)&&rows.every(object),'INVALID_QUERY_RESULT',source);return rows;
  }
  let descriptor=null;
  if(options.v2Source!=null){
   check(object(options.v2Source),'INVALID_V2_SOURCE','v2Source');
   descriptor={table:identifier(options.v2Source.table),requestColumn:identifier(options.v2Source.requestColumn||'custom_request_id'),customerColumn:identifier(options.v2Source.customerColumn||'customer_id'),workflowColumn:identifier(options.v2Source.workflowColumn||'workflow_json'),evidenceColumn:identifier(options.v2Source.evidenceColumn||'evidence_json'),systemPrincipalsColumn:identifier(options.v2Source.systemPrincipalsColumn||'system_principals_json')};
   check(!own(definitions,descriptor.table)&&new Set(Object.values(descriptor).slice(1)).size===5,'INVALID_V2_SOURCE','v2Source');
  }
  const tableNames=Object.keys(definitions).concat(descriptor?[descriptor.table]:[]);
  const placeholders=tableNames.map(()=>'?').join(', ');
  const tableRows=await select('SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('+placeholders+')',tableNames,'metadata.tables');
  const columnRows=await select('SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('+placeholders+')',tableNames,'metadata.columns');
  const available=new Set(tableRows.filter(row=>row.TABLE_TYPE==='BASE TABLE').map(row=>row.TABLE_NAME));
  const columns=new Map();for(const row of columnRows){if(!columns.has(row.TABLE_NAME))columns.set(row.TABLE_NAME,new Set());columns.get(row.TABLE_NAME).add(row.COLUMN_NAME);}
  for(const[table,definition]of Object.entries(definitions)){
   const exists=available.has(table),missing=definition.required.filter(column=>!columns.get(table)?.has(column));
   sources[table]={available:exists,compatible:exists&&!missing.length,loaded:false,...(missing.length?{missingColumns:missing}:{})};
   if(!definition.optional)check(sources[table].compatible,exists?'MISSING_REQUIRED_COLUMNS':'MISSING_REQUIRED_TABLE',table);
   else if(!sources[table].compatible)warnings.push({code:exists?'OPTIONAL_COLUMNS_MISSING':'OPTIONAL_TABLE_MISSING',source:table});
  }
  async function read(table,where,params){
   check(sources[table]?.compatible,'SOURCE_UNAVAILABLE',table);
   const fields=definitions[table].fields.filter(field=>columns.get(table).has(field));
   const rows=await select('SELECT '+fields.map(quote).join(', ')+' FROM '+quote(table)+' WHERE '+where+' ORDER BY '+quote('id'),params,table);
   for(const row of rows)check(definitions[table].required.every(column=>own(row,column)),'INCOMPLETE_ROW',table);
   sources[table].loaded=true;return uniqueRows(rows.map(row=>pick(row,fields)),table);
  }
  const viewerRows=await read('users',quote('id')+' = ?',[actorId]);
  check(viewerRows.length===1&&id(viewerRows[0].id,'users')===actorId&&viewerRows[0].role===options.actor.role,'FORBIDDEN','actor');
  const where=quote('id')+' = ?'+(options.actor.role==='customer'?' AND '+quote('user_id')+' = ?':'');
  const requestRows=await read('custom_requests',where,options.actor.role==='customer'?[requestId,actorId]:[requestId]);
  if(!requestRows.length)return failed('not_found','NOT_FOUND','custom_requests');
  check(requestRows.length===1,'DUPLICATE_REQUEST','custom_requests');
  const request=requestRows[0];check(id(request.id,'custom_requests')===requestId,'WRONG_REQUEST','custom_requests');
  const customerId=id(request.user_id,'custom_requests.user_id');
  check(options.actor.role==='admin'||customerId===actorId,'FORBIDDEN','custom_requests');
  const ownerRows=customerId===actorId?viewerRows:await read('users',quote('id')+' = ?',[customerId]);
  check(ownerRows.length===1&&id(ownerRows[0].id,'users')===customerId,'MISSING_OWNER','users');
  const snapshot={request,owner:pick(ownerRows[0],['id','role','full_name']),tables:{},principals:[]};
  const scoped=async table=>{const rows=await read(table,quote('custom_request_id')+' = ?',[requestId]);for(const row of rows)check(id(row.custom_request_id,table)===requestId,'WRONG_REQUEST',table);return rows;};
  snapshot.tables.custom_request_images=await scoped('custom_request_images');
  snapshot.tables.design_samples=await scoped('design_samples');
  const sampleIds=snapshot.tables.design_samples.map(row=>id(row.id,'design_samples'));
  const versions=snapshot.tables.design_samples.map(row=>Number(row.version));
  check(versions.every(value=>Number.isSafeInteger(value)&&value>0)&&new Set(versions).size===versions.length,'DUPLICATE_OR_INVALID_DESIGN_VERSION','design_samples');
  const related=async(table,parentColumn,parentIds)=>{
   if(!parentIds.length){sources[table].loaded=true;return [];}
   const rows=await read(table,quote(parentColumn)+' IN ('+parentIds.map(()=>'?').join(', ')+')',parentIds);
   for(const row of rows)check(parentIds.includes(id(row[parentColumn],table)), 'WRONG_PARENT',table);return rows;
  };
  snapshot.tables.design_revisions=await related('design_revisions','design_sample_id',sampleIds);
  for(const row of snapshot.tables.design_revisions)check(id(row.customer_id,'design_revisions.customer_id')===customerId,'WRONG_CUSTOMER','design_revisions');
  snapshot.tables.quotations=await scoped('quotations');
  snapshot.tables.orders=await scoped('orders');
  for(const row of snapshot.tables.orders)check(id(row.user_id,'orders.user_id')===customerId,'WRONG_CUSTOMER','orders');
  const orderIds=snapshot.tables.orders.map(row=>id(row.id,'orders'));
  snapshot.tables.order_items=await related('order_items','order_id',orderIds);
  snapshot.tables.payments=await related('payments','order_id',orderIds);
  if(sources.handmade_ai_batches.compatible)snapshot.tables.handmade_ai_batches=await scoped('handmade_ai_batches');
  if(sources.handmade_ai_options.compatible){
   if(own(snapshot.tables,'handmade_ai_batches'))snapshot.tables.handmade_ai_options=await related('handmade_ai_options','batch_id',snapshot.tables.handmade_ai_batches.map(row=>id(row.id,'handmade_ai_batches')));
   else warnings.push({code:'OPTIONAL_PARENT_UNAVAILABLE',source:'handmade_ai_options'});
  }
  if(sources.handmade_proposals.compatible){
   const proposals=await scoped('handmade_proposals');
   const quoteIds=snapshot.tables.quotations.map(row=>String(row.id));
   const optionIds=snapshot.tables.handmade_ai_options?.map(row=>String(row.id));
   for(const row of proposals){
    check(quoteIds.includes(id(row.quotation_id,'handmade_proposals.quotation_id'))&&sampleIds.includes(id(row.design_sample_id,'handmade_proposals.design_sample_id')),'WRONG_PROPOSAL_PARENT','handmade_proposals');
    if(row.order_id!=null)check(orderIds.includes(id(row.order_id,'handmade_proposals.order_id')),'WRONG_PARENT','handmade_proposals');
    if(row.ai_option_id!=null)check(optionIds&&optionIds.includes(id(row.ai_option_id,'handmade_proposals.ai_option_id')),'UNVERIFIABLE_PROPOSAL_OPTION','handmade_proposals');
   }
   snapshot.tables.handmade_proposals=proposals; // Raw proposal != explicit V2 registration.
  }
  let systems=[];
  if(descriptor){
   const required=Object.values(descriptor).slice(1),exists=available.has(descriptor.table),missing=required.filter(name=>!columns.get(descriptor.table)?.has(name));
   sources[descriptor.table]={available:exists,compatible:exists&&!missing.length,loaded:false,...(missing.length?{missingColumns:missing}:{})};
   if(!sources[descriptor.table].compatible){
    warnings.push({code:exists?'V2_SOURCE_COLUMNS_MISSING':'V2_SOURCE_TABLE_MISSING',source:descriptor.table});
    throw error('V2_SOURCE_UNAVAILABLE',descriptor.table); // Configured but unreadable is NOT proven absence.
   }
   else{
    const projections=[[descriptor.requestColumn,'source_request_id'],[descriptor.customerColumn,'source_customer_id'],[descriptor.workflowColumn,'workflow_payload'],[descriptor.evidenceColumn,'evidence_payload'],[descriptor.systemPrincipalsColumn,'system_principals_payload']];
    const records=await select('SELECT '+projections.map(([column,alias])=>quote(column)+' AS '+quote(alias)).join(', ')+' FROM '+quote(descriptor.table)+' WHERE '+quote(descriptor.requestColumn)+' = ?',[requestId],descriptor.table);
    sources[descriptor.table].loaded=true;check(records.length<=1,'DUPLICATE_V2_RECORD',descriptor.table);
    if(records.length){
     const row=records[0];check(id(row.source_request_id,'v2Source')===requestId&&id(row.source_customer_id,'v2Source')===customerId,'WRONG_V2_OWNER',descriptor.table);
     snapshot.workflow=parseJson(row.workflow_payload,'workflow');snapshot.evidence=parseJson(row.evidence_payload,'evidence');
     check(id(snapshot.workflow.custom_request_id,'workflow')===requestId,'WRONG_V2_OWNER','workflow');
     if(snapshot.workflow.workflow_version!==1||snapshot.workflow.customer_id!=null)check(id(snapshot.workflow.customer_id,'workflow')===customerId,'WRONG_V2_OWNER','workflow');
     for(const key of ['ai_batches','selections','shop_decisions','quote_versions','quote_acceptances']){
      if(!own(snapshot.evidence,key))continue;
      check(Array.isArray(snapshot.evidence[key]),'INVALID_V2_EVIDENCE',key);
      for(const proof of snapshot.evidence[key]){
       check(object(proof)&&id(proof.custom_request_id,key)===requestId,'WRONG_REQUEST',key);
       if(own(proof,'customer_id'))check(id(proof.customer_id,key)===customerId,'WRONG_CUSTOMER',key);
      }
     }
     if(snapshot.evidence.history!=null){check(Array.isArray(snapshot.evidence.history),'INVALID_V2_EVIDENCE','history');for(const event of snapshot.evidence.history){check(object(event),'INVALID_V2_EVIDENCE','history');if(own(event,'custom_request_id'))check(id(event.custom_request_id,'history')===requestId,'WRONG_REQUEST','history');if(event.actor_role==='customer')check(id(event.actor_id,'history')===customerId,'WRONG_CUSTOMER','history');}}
     let rawSystems=row.system_principals_payload;
     if(typeof rawSystems==='string'){try{rawSystems=JSON.parse(rawSystems);}catch{throw error('INVALID_SYSTEM_PRINCIPALS','v2Source');}}
     check(Array.isArray(rawSystems),'INVALID_SYSTEM_PRINCIPALS','v2Source');
     systems=rawSystems.map(principal=>{check(object(principal)&&principal.role==='system'&&typeof principal.id==='string'&&/^[A-Za-z][A-Za-z0-9:_-]{0,127}$/.test(principal.id),'INVALID_SYSTEM_PRINCIPAL','v2Source');return {id:principal.id,role:'system'};});
     check(new Set(systems.map(row=>row.id)).size===systems.length,'DUPLICATE_SYSTEM_PRINCIPAL','v2Source');
    }
   }
  }
  const referenced=new Set([customerId]);
  const add=value=>{if(value!=null)referenced.add(id(value,'principal reference'));};
  for(const row of snapshot.tables.design_samples)add(row.created_by);
  for(const row of snapshot.tables.quotations)add(row.created_by);
  for(const row of snapshot.tables.payments)add(row.confirmed_by);
  for(const row of snapshot.tables.orders)add(row.cancel_request_decided_by);
  if(snapshot.evidence){
   for(const row of snapshot.evidence.selections||[])add(row.customer_id);
   for(const row of snapshot.evidence.shop_decisions||[])add(row.confirmed_by);
   for(const row of snapshot.evidence.quote_acceptances||[])add(row.customer_id);
   for(const row of snapshot.evidence.history||[])if(row.actor_role!=='system')add(row.actor_id);
   for(const source of [snapshot.workflow.production,snapshot.workflow.delivery,snapshot.workflow.terminal])if(source){check(object(source),'INVALID_WORKFLOW_EVIDENCE','workflow');for(const key of ['started_by','finished_by','shipped_by','completed_by','by'])add(source[key]);}
  }
  const principalIds=[...referenced];
  const principalRows=await read('users',quote('id')+' IN ('+principalIds.map(()=>'?').join(', ')+')',principalIds);
  check(principalRows.length===principalIds.length&&principalRows.every(row=>principalIds.includes(id(row.id,'users'))),'MISSING_OR_WRONG_PRINCIPAL','users');
  for(const row of principalRows)check(['customer','admin'].includes(row.role)&&(row.role!=='customer'||String(row.id)===customerId),'WRONG_CUSTOMER_PRINCIPAL','users');
  snapshot.principals=principalRows.map(row=>pick(row,['id','role'])).concat(systems);
  const adaptation=adaptHandmadeData(snapshot,{databaseTimeZone:options.databaseTimeZone});
  const unprovenVersion=request.workflow_version!=null&&request.workflow_version!==1&&!snapshot.workflow;
  const classification=unprovenVersion?'unknown':adaptation.mode==='legacy'?'legacy':adaptation.mode==='v2'&&!adaptation.requiresReview?'v2':'unknown';
  return {...base,status:adaptation.requiresReview?'needs_review':'ok',classification,requiresReview:adaptation.requiresReview,issues:adaptation.issues,snapshot,adaptation};
 }catch(failure){
  const status=failure.code==='FORBIDDEN'?'forbidden':failure.code==='QUERY_FAILED'?'query_error':'needs_review';
  return failed(status,failure.code||'INVALID_SNAPSHOT',failure.source||currentSource,failure.driverCode);
 }
}
module.exports={loadHandmadeSnapshot};
