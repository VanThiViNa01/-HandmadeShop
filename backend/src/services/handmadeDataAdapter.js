/**
 * Read-only adapter for a COMPLETE, request-scoped backend snapshot; no SQL/I/O.
 * Never pass an HTTP body here. Authentication and source completeness belong
 * to a future backend loader. No live code imports this module in phase 2.
 *
 * Input: { request: custom_requests row, tables: { design_samples, quotations,
 * orders, payments, order_items?, handmade_ai_batches?, handmade_ai_options? },
 * principals: [{id,role}], workflow?, evidence? }.
 * Existing snake_case table columns are retained at this boundary.
 * workflow/evidence are EXPLICIT backend V2 audit records, not columns/tables
 * assumed to exist today. Without them ordinary historical rows stay legacy.
 * workflow: workflow_version, origin='new_ai_request', custom_request_id,
 * customer_id, initialized_at, phase, revision, current_batch_id, selection_id,
 * shop_decision_id, quotation_id, order_id; optional production/delivery/terminal.
 * evidence: history, ai_batches, selections, shop_decisions, quote_versions,
 * quote_acceptances. Missing records block V2 adaptation, never create proofs.
 * SQL timestamps without offsets require options.databaseTimeZone explicitly.
 * Output state is a snapshot, NOT a reducer replay; transition() is never called.
 * Legacy gets progress=null so consumers must preserve existing legacy UI/actions.
 */
const { VERSION, PHASES, EVENT_ROLES, createState, getProgress } = require('./handmadeStateMachine');
const fail=(code,path)=>Object.assign(new Error(code),{code,path});
const check=(condition,code,path)=>{if(!condition)throw fail(code,path);};
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const id=(value,path)=>{
 check(['string','number'].includes(typeof value)&&/^[1-9][0-9]*$/.test(String(value))&&(typeof value!=='number'||Number.isSafeInteger(value)),'INVALID_ID',path);return String(value);
};
const cash=(value,path)=>{
 check(['string','number'].includes(typeof value)&&/^\d{1,10}(\.\d{1,2})?$/.test(String(value)),'INVALID_AMOUNT',path);
 const[whole,fraction='']=String(value).split('.');const result=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));check(result<=999999999999n,'INVALID_AMOUNT',path);return result;
};
const decimal=value=>(value/100n)+'.'+String(value%100n).padStart(2,'0');
const amount=(value,path)=>decimal(cash(value,path));
function timestamp(value,options,path){
 if(value instanceof Date){check(Number.isFinite(value.getTime()),'INVALID_TIMESTAMP',path);return value.toISOString();}
 check(typeof value==='string','MISSING_TIMESTAMP',path);
 let iso=value;
 if(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,3})?$/.test(value)){
  check(typeof options.databaseTimeZone==='string'&&/^[+-](?:0\d|1[0-3]):[0-5]\d$|^[+-]14:00$/.test(options.databaseTimeZone),'TIMEZONE_REQUIRED',path);
  iso=value.replace(' ','T')+options.databaseTimeZone;
 }
 check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(iso)&&Number.isFinite(Date.parse(iso)),'INVALID_TIMESTAMP',path);
 check(new Date(iso.slice(0,10)+'T00:00:00.000Z').toISOString().slice(0,10)===iso.slice(0,10),'INVALID_TIMESTAMP',path);
 return new Date(iso).toISOString();
}
const noTime=value=>value==null||value==='';
function adaptHandmadeData(snapshot,options={}){
 let mode=null,legacy=null;
 const result=(issues,state=null,progress=null)=>({mode,requiresReview:issues.length>0,issues,state,progress,legacy});
 try{
  check(object(snapshot)&&object(snapshot.request),'MISSING_REQUEST','request');
  if(snapshot.workflow==null||snapshot.workflow.workflow_version===1){mode='legacy';legacy={status:snapshot.request.status,preserveExistingWorkflow:true,alterActions:false};}
  const request=snapshot.request,requestId=id(request.id,'request.id'),customerId=id(request.user_id,'request.user_id');
  check(typeof request.status==='string'&&request.status.length>0,'MISSING_STATUS','request.status');
  const tables=object(snapshot.tables)?snapshot.tables:{};
  const rows=(source,key,required=true)=>{
   if(!Object.hasOwn(source,key)){check(!required,'SOURCE_NOT_LOADED',key);return [];}
   check(Array.isArray(source[key]),'INVALID_COLLECTION',key);return source[key];
  };
  const unique=(list,key,path)=>{
   const seen=new Set();for(const row of list){check(object(row),'INVALID_ROW',path);const value=id(row[key],path+'.'+key);check(!seen.has(value),'DUPLICATE_RECORD',path);seen.add(value);}return list;
  };
  const scoped=(list,key,path)=>{for(const row of list)check(id(row[key],path+'.'+key)===requestId,'WRONG_REQUEST',path);return list;};
  const designs=scoped(unique(rows(tables,'design_samples'),'id','design_samples'),'custom_request_id','design_samples');
  const quotations=scoped(unique(rows(tables,'quotations'),'id','quotations'),'custom_request_id','quotations');
  const orders=scoped(unique(rows(tables,'orders'),'id','orders'),'custom_request_id','orders');
  const payments=unique(rows(tables,'payments'),'id','payments');
  const orderIds=new Set(orders.map(row=>id(row.id,'orders.id')));
  for(const row of payments)check(orderIds.has(id(row.order_id,'payments.order_id')),'WRONG_PAYMENT_ORDER','payments');
  const workflow=snapshot.workflow;
  if(workflow==null||workflow.workflow_version===1){
   mode='legacy';legacy={status:request.status,preserveExistingWorkflow:true,alterActions:false,requestId,customerId};
   if(workflow)check(id(workflow.custom_request_id,'workflow.custom_request_id')===requestId,'WRONG_REQUEST','workflow');
   check(request.workflow_version==null||request.workflow_version===1,'UNPROVEN_V2_REGISTRATION','request.workflow_version');
   const issues=[];const add=(code,path)=>issues.push({code,path});
   if(orders.length>1)add('MULTIPLE_ORDERS','orders');
   if(request.status==='design_approved'&&!designs.some(row=>row.status==='approved'))add('MISSING_LEGACY_APPROVED_DESIGN','design_samples');
   if(request.status==='quotation_confirmed'&&!quotations.some(row=>row.status==='confirmed'))add('MISSING_LEGACY_CONFIRMED_QUOTE','quotations');
   if(request.status==='converted_to_order'&&orders.length!==1)add('MISSING_LEGACY_ORDER','orders');
   if(snapshot.evidence||workflow?.workflow_version===1&&Object.hasOwn(workflow,'phase'))add('UNCLASSIFIED_V2_EVIDENCE','workflow');
   for(const order of orders){
    check(id(order.user_id,'orders.user_id')===customerId,'WRONG_CUSTOMER','orders');
    const total=cash(order.total_amount,'orders.total_amount');check(total>0n&&total===cash(order.subtotal,'orders.subtotal')+cash(order.shipping_fee,'orders.shipping_fee'),'ORDER_TOTAL_MISMATCH','orders');
    const receipts=payments.filter(payment=>String(payment.order_id)===String(order.id));let collected=0n;
    for(const payment of receipts){
     check(payment.payment_method===order.payment_method&&['cod','bank_transfer'].includes(payment.payment_method),'PAYMENT_METHOD_MISMATCH','payments');
     const value=cash(payment.amount,'payments.amount');check(value>0n&&value<=total,'PAYMENT_EXCEEDS_ORDER','payments');
     check(['pending','unpaid','paid','failed'].includes(payment.status),'INVALID_PAYMENT_STATUS','payments');
     if(payment.status==='paid'){
      collected+=value;if(noTime(payment.paid_at))add('MISSING_PAID_AT','payments');
      if(payment.confirmed_by==null||!Array.isArray(snapshot.principals)||!snapshot.principals.some(person=>String(person.id)===String(payment.confirmed_by)&&person.role==='admin'))add('LEGACY_ADMIN_CONFIRMATION_UNVERIFIABLE','payments');
      if(!noTime(payment.paid_at)){const at=timestamp(payment.paid_at,options,'payments.paid_at');check(Date.parse(at)>=Date.parse(timestamp(order.created_at,options,'orders.created_at')),'PAYMENT_BEFORE_ORDER','payments');}
     }else if(!noTime(payment.paid_at))add('UNPAID_WITH_PAID_AT','payments');
     if(payment.status==='failed')add('FAILED_PAYMENT_REQUIRES_REVIEW','payments');
    }
    if(!receipts.length)add('MISSING_PAYMENT','payments');
    if(collected>total)add('OVERPAYMENT','payments');
    const deposit=((cash(order.subtotal,'orders.subtotal')+100n)/200n)*100n;
    if(!['unpaid','pending','deposit_paid','paid','failed'].includes(order.payment_status))add('INVALID_ORDER_PAYMENT_STATUS','orders');
    else if(order.payment_status==='paid'&&collected!==total||order.payment_status==='deposit_paid'&&collected!==deposit
     ||['pending','unpaid'].includes(order.payment_status)&&collected!==0n)add('PAYMENT_STATUS_MISMATCH','orders');
   }
   return result(issues);
  }
  check(object(workflow)&&workflow.workflow_version===VERSION,'UNSUPPORTED_WORKFLOW_VERSION','workflow');
  check(request.workflow_version==null||request.workflow_version===VERSION,'WORKFLOW_VERSION_CONFLICT','request.workflow_version');
  check(workflow.origin==='new_ai_request'&&id(workflow.custom_request_id,'workflow.custom_request_id')===requestId
   &&id(workflow.customer_id,'workflow.customer_id')===customerId,'UNPROVEN_V2_REGISTRATION','workflow');
  const initializedAt=timestamp(workflow.initialized_at,options,'workflow.initialized_at');
  const createdAt=timestamp(request.created_at,options,'request.created_at');
  check(Date.parse(initializedAt)>=Date.parse(createdAt),'REGISTRATION_BEFORE_REQUEST','workflow.initialized_at');
  mode='v2';
  check(PHASES.includes(workflow.phase)&&Number.isSafeInteger(workflow.revision)&&workflow.revision>=0,'INVALID_WORKFLOW_STATE','workflow');
  const evidence=object(snapshot.evidence)?snapshot.evidence:{};
  const principals=rows(snapshot,'principals');const principalMap=new Map();
  for(const principal of principals){check(object(principal)&&['customer','admin','system'].includes(principal.role),'INVALID_PRINCIPAL','principals');const key=principal.role==='system'?String(principal.id||''):id(principal.id,'principals.id');check(key&&!principalMap.has(key),'DUPLICATE_PRINCIPAL','principals');principalMap.set(key,principal.role);}
  const actor=(value,role,path)=>{const key=role==='system'?String(value||''):id(value,path);check(principalMap.get(key)===role,'UNVERIFIED_ACTOR',path);return key;};
  actor(customerId,'customer','request.user_id');
  const history=rows(evidence,'history').map(row=>{
   check(object(row)&&Object.hasOwn(EVENT_ROLES,row.type)&&Number.isSafeInteger(row.revision)&&row.revision>0,'INVALID_HISTORY','history');
   const role=principalMap.get(String(row.actor_id));check(role&&role===row.actor_role&&EVENT_ROLES[row.type].split('|').includes(role),'UNVERIFIED_ACTOR','history');
   const by=actor(row.actor_id,role,'history.actor_id');check(role!=='customer'||by===customerId,'WRONG_CUSTOMER','history');
   return {type:row.type,by,role,at:timestamp(row.at,options,'history.at'),revision:row.revision};
  }).sort((a,b)=>a.revision-b.revision);
  check(history.length===workflow.revision&&history.every((row,index)=>row.revision===index+1
   &&Date.parse(row.at)>=Date.parse(index?history[index-1].at:initializedAt)),'INCOMPLETE_HISTORY','history');
  const lastEvents={draft:[],awaiting_samples:['SUBMIT_REQUEST','REQUEST_ADJUSTMENT','AI_FAILED'],generating_samples:['AI_GENERATION_STARTED'],choosing_sample:['AI_SAMPLES_READY'],shop_review:['SELECT_SAMPLE'],sample_rejected:['SHOP_REJECT_SAMPLE'],shop_revision_requested:['SHOP_REQUEST_REVISION'],shop_approved:['SHOP_APPROVE_SAMPLE'],quote_sent:['SEND_QUOTATION'],quote_accepted:['ACCEPT_QUOTATION'],awaiting_deposit:['CREATE_ORDER'],awaiting_production:['CONFIRM_DEPOSIT'],producing:['START_PRODUCTION'],awaiting_balance:['FINISH_PRODUCT'],awaiting_shipping:['CONFIRM_BALANCE'],shipping:['SHIP_ORDER'],completed:['COMPLETE_ORDER'],cancelled:['CANCEL_REQUEST'],rejected:['REJECT_QUOTATION']};
  check(workflow.phase==='draft'?history.length===0:lastEvents[workflow.phase].includes(history.at(-1)?.type),'PHASE_HISTORY_MISMATCH','workflow.phase');
  const matchEvent=(type,by,at)=>{const entry=history.findLast(row=>row.type===type);check(entry&&entry.by===by&&entry.at===at,'AUDIT_EVIDENCE_MISMATCH',type);};
  const state=createState({requestId,customerId});state.phase=workflow.phase;state.revision=workflow.revision;state.history=history;
  check(history.filter(row=>row.type==='SUBMIT_REQUEST').length<2,'DUPLICATE_REQUEST_SUBMISSION','history');
  const submitted=history.find(row=>row.type==='SUBMIT_REQUEST');state.request.submittedAt=submitted?.at||null;
  const batches=scoped(unique(rows(tables,'handmade_ai_batches'),'id','handmade_ai_batches'),'custom_request_id','handmade_ai_batches');
  const optionsRows=unique(rows(tables,'handmade_ai_options'),'id','handmade_ai_options');
  const batchIds=new Set(batches.map(row=>String(row.id)));
  for(const option of optionsRows)check(batchIds.has(id(option.batch_id,'handmade_ai_options.batch_id')),'WRONG_BATCH','handmade_ai_options');
  const attestations=scoped(unique(rows(evidence,'ai_batches'),'batch_id','ai_batches'),'custom_request_id','ai_batches');
  check(attestations.length===batches.length&&attestations.every(row=>batchIds.has(String(row.batch_id))),'AI_ATTESTATION_LINK_MISMATCH','ai_batches');
  const batchTimes=new Map();
  for(const batch of batches){
   check(['generating','ready','failed'].includes(batch.status),'INVALID_BATCH_STATUS','handmade_ai_batches');
   const proof=attestations.find(row=>String(row.batch_id)===String(batch.id));
   check(proof?.kind==='image_generation'&&proof.status===batch.status,'UNVERIFIED_AI_IMAGE_GENERATION','ai_batches');actor(proof.recorded_by,'system','ai_batches.recorded_by');
   const recordedAt=timestamp(proof.recorded_at,options,'ai_batches.recorded_at');
   check(Date.parse(recordedAt)>=Date.parse(timestamp(batch.created_at,options,'handmade_ai_batches.created_at')),'AI_ATTESTATION_BEFORE_BATCH','ai_batches');
   batchTimes.set(String(batch.id),recordedAt);
   if(batch.status==='ready'){
    const choices=optionsRows.filter(row=>String(row.batch_id)===String(batch.id));
    check(choices.length===3,'INVALID_AI_OPTION_COUNT','handmade_ai_options');
    check(choices.every(row=>typeof row.image_url==='string'&&row.image_url.trim()),'MISSING_IMAGE_URL','handmade_ai_options');
    state.batches.push({id:String(batch.id),requestId,origin:'ai',status:'ready',options:choices.map(row=>({id:String(row.id),imageUrl:row.image_url}))});
   }
  }
  state.currentBatchId=workflow.current_batch_id==null?null:id(workflow.current_batch_id,'workflow.current_batch_id');
  if(workflow.phase==='generating_samples')check(batches.filter(row=>row.status==='generating').length===1,'MISSING_GENERATING_BATCH','handmade_ai_batches');
  const selections=scoped(unique(rows(evidence,'selections'),'id','selections'),'custom_request_id','selections');
  const decisions=scoped(unique(rows(evidence,'shop_decisions'),'id','shop_decisions'),'custom_request_id','shop_decisions');
  function selectionFor(value,active=false){
   const row=selections.find(row=>String(row.id)===id(value,'selection_id'));check(row,'MISSING_SELECTION','selections');
   const option=optionsRows.find(option=>String(option.id)===id(row.ai_option_id,'selections.ai_option_id'));
   check(option&&String(option.batch_id)===id(row.batch_id,'selections.batch_id'),'SELECTION_BATCH_MISMATCH','selections');
   check(actor(row.customer_id,'customer','selections.customer_id')===customerId,'WRONG_CUSTOMER','selections');
   const at=timestamp(row.selected_at,options,'selections.selected_at');
   const sourceBatch=batches.find(batch=>String(batch.id)===String(row.batch_id));
   check(sourceBatch?.status==='ready'&&Date.parse(at)>=Date.parse(batchTimes.get(String(sourceBatch.id))),'SELECTION_BEFORE_READY_BATCH','selections');
   if(active){check(!noTime(option.selected_at)&&timestamp(option.selected_at,options,'handmade_ai_options.selected_at')===at,'SELECTION_TIME_MISMATCH','selections');matchEvent('SELECT_SAMPLE',customerId,at);}
   return {sampleId:String(option.id),batchId:String(option.batch_id),by:customerId,role:'customer',at};
  }
  function decisionFor(value){
   const row=decisions.find(row=>String(row.id)===id(value,'shop_decision_id'));check(row,'MISSING_SHOP_DECISION','shop_decisions');
   const selection=selectionFor(row.selection_id);check(selection.sampleId===id(row.ai_option_id,'shop_decisions.ai_option_id'),'SHOP_SELECTION_MISMATCH','shop_decisions');
   check(['approved','rejected','revision_requested'].includes(row.decision),'INVALID_SHOP_DECISION','shop_decisions');
   if(row.reason!=null)check(typeof row.reason==='string','INVALID_SHOP_DECISION_REASON','shop_decisions');
   if(row.decision!=='approved')check(typeof row.reason==='string'&&Boolean(row.reason.trim()),'MISSING_SHOP_DECISION_REASON','shop_decisions');
   const by=actor(row.confirmed_by,'admin','shop_decisions.confirmed_by'),at=timestamp(row.confirmed_at,options,'shop_decisions.confirmed_at');
   check(Date.parse(at)>=Date.parse(selection.at),'SHOP_DECISION_BEFORE_SELECTION','shop_decisions');
   return {sampleId:selection.sampleId,decision:row.decision,by,role:'admin',at,...(typeof row.reason==='string'?{reason:row.reason.trim()}:{})};
  }
  for(const row of selections)selectionFor(row.id);
  for(const row of decisions)decisionFor(row.id);
  if(workflow.selection_id!=null)state.selection=selectionFor(workflow.selection_id,true);
  if(workflow.shop_decision_id!=null){
   const rawDecision=decisions.find(row=>String(row.id)===String(workflow.shop_decision_id));
   check(rawDecision&&workflow.selection_id!=null&&String(rawDecision.selection_id)===String(workflow.selection_id),'STALE_SHOP_DECISION','workflow.shop_decision_id');
   state.shopDecision=decisionFor(workflow.shop_decision_id);
   matchEvent({approved:'SHOP_APPROVE_SAMPLE',rejected:'SHOP_REJECT_SAMPLE',revision_requested:'SHOP_REQUEST_REVISION'}[state.shopDecision.decision],state.shopDecision.by,state.shopDecision.at);
  }
  if(state.currentBatchId){const selectedRows=optionsRows.filter(row=>String(row.batch_id)===state.currentBatchId&&!noTime(row.selected_at));check(state.selection?selectedRows.length===1&&String(selectedRows[0].id)===state.selection.sampleId:selectedRows.length===0,'AMBIGUOUS_CURRENT_SELECTION','handmade_ai_options');}
  const versions=scoped(unique(rows(evidence,'quote_versions'),'quotation_id','quote_versions'),'custom_request_id','quote_versions');
  check(new Set(versions.map(row=>row.version)).size===versions.length&&versions.every(row=>Number.isSafeInteger(row.version)&&row.version>0),'DUPLICATE_QUOTE_VERSION','quote_versions');
  check(versions.slice().sort((a,b)=>a.version-b.version).every((row,index)=>row.version===index+1),'MISSING_QUOTE_VERSION','quote_versions');
  const acceptances=scoped(rows(evidence,'quote_acceptances'),'custom_request_id','quote_acceptances');
  const quotationIds=new Set(quotations.map(row=>String(row.id)));
  check(acceptances.every(row=>quotationIds.has(String(row.quotation_id))&&['accepted','rejected'].includes(row.decision)),'QUOTE_ACCEPTANCE_LINK_MISMATCH','quote_acceptances');
  check(new Set(acceptances.map(row=>id(row.quotation_id,'quote_acceptances.quotation_id'))).size===acceptances.length,'DUPLICATE_QUOTE_ACCEPTANCE','quote_acceptances');
  check(versions.length===quotations.length,'MISSING_QUOTE_VERSION','quote_versions');
  for(const quote of quotations){
   const version=versions.find(row=>String(row.quotation_id)===String(quote.id));check(version,'MISSING_QUOTE_VERSION','quote_versions');
   const decision=decisionFor(version.shop_decision_id);check(decision.decision==='approved'&&decision.sampleId===id(version.ai_option_id,'quote_versions.ai_option_id'),'QUOTE_BEFORE_SHOP_APPROVAL','quote_versions');
   const unit=cash(quote.unit_price,'quotations.unit_price'),shipping=cash(quote.shipping_fee,'quotations.shipping_fee'),quantity=Number(quote.quantity);
   check(unit>0n&&Number.isInteger(quantity)&&quantity>0&&quantity<=10000,'INVALID_QUOTE_PRICE','quotations');
   const subtotal=unit*BigInt(quantity),total=subtotal+shipping,deposit=((subtotal+100n)/200n)*100n;
   check(deposit>0n&&deposit<=total&&total===cash(quote.total_amount,'quotations.total_amount'),'QUOTE_TOTAL_MISMATCH','quotations');
   const sentAt=timestamp(version.sent_at,options,'quote_versions.sent_at');check(Date.parse(sentAt)>=Date.parse(decision.at),'QUOTE_BEFORE_SHOP_APPROVAL','quotations');
   const statuses={sent:'sent',confirmed:'accepted',rejected:'rejected',cancelled:'superseded',adjustment_requested:'superseded'};
   check(Object.hasOwn(statuses,quote.status),'INVALID_QUOTE_STATUS','quotations');
   const normalized={id:String(quote.id),version:version.version,sampleId:decision.sampleId,unitPrice:decimal(unit),quantity,shippingFee:decimal(shipping),subtotal:decimal(subtotal),total:decimal(total),deposit:decimal(deposit),balance:decimal(total-deposit),status:statuses[quote.status],sentBy:actor(quote.created_by,'admin','quotations.created_by'),sentRole:'admin',sentAt};
   const acceptance=acceptances.find(row=>String(row.quotation_id)===String(quote.id));
   if(quote.status==='confirmed'){
    check(acceptance?.decision==='accepted'&&acceptance.version===version.version,'MISSING_OR_STALE_QUOTE_ACCEPTANCE','quote_acceptances');
    check(actor(acceptance.customer_id,'customer','quote_acceptances.customer_id')===customerId,'WRONG_CUSTOMER','quote_acceptances');
    normalized.acceptedAt=timestamp(acceptance.decided_at,options,'quote_acceptances.decided_at');normalized.acceptedBy=customerId;
    check(!noTime(quote.confirmed_at)&&timestamp(quote.confirmed_at,options,'quotations.confirmed_at')===normalized.acceptedAt,'QUOTE_CONFIRMATION_MISMATCH','quotations');
   }else check(!acceptance||quote.status==='rejected'&&acceptance.decision==='rejected','QUOTE_CONFIRMATION_MISMATCH','quote_acceptances');
   if(String(quote.id)===String(workflow.quotation_id)){
    check(String(version.shop_decision_id)===String(workflow.shop_decision_id),'STALE_QUOTE_SHOP_DECISION','quote_versions');
    matchEvent('SEND_QUOTATION',normalized.sentBy,sentAt);
    if(normalized.status==='accepted')matchEvent('ACCEPT_QUOTATION',customerId,normalized.acceptedAt);
   }
   state.quotes.push(normalized);
  }
  state.quoteId=workflow.quotation_id==null?null:id(workflow.quotation_id,'workflow.quotation_id');
  if(state.quoteId){const active=state.quotes.find(row=>row.id===state.quoteId);check(active&&active.version===Math.max(...versions.map(row=>row.version)),'STALE_ACTIVE_QUOTE','workflow.quotation_id');}
  check(orders.length<=1,'MULTIPLE_ORDERS','orders');
  const order=orders[0];
  if(order){
   check(workflow.order_id!=null&&String(order.id)===id(workflow.order_id,'workflow.order_id'),'ORDER_LINK_MISMATCH','orders');
   check(id(order.user_id,'orders.user_id')===customerId&&order.payment_method==='bank_transfer','WRONG_ORDER_OWNER_OR_METHOD','orders');
   const quote=state.quotes.find(row=>row.id===state.quoteId);check(quote?.status==='accepted','ORDER_BEFORE_ACCEPTANCE','orders');
   check(['subtotal','shipping_fee','total_amount'].every((field,index)=>cash(order[field],'orders.'+field)===cash(quote[['subtotal','shippingFee','total'][index]],'quote')),'ORDER_TOTAL_MISMATCH','orders');
   const items=unique(rows(tables,'order_items'),'id','order_items');
   check(items.length===1&&id(items[0].order_id,'order_items.order_id')===String(order.id)&&items[0].product_id==null
    &&cash(items[0].price,'order_items.price')===cash(quote.unitPrice,'quote')&&Number(items[0].quantity)===quote.quantity&&cash(items[0].subtotal,'order_items.subtotal')===cash(quote.subtotal,'quote'),'ORDER_ITEM_MISMATCH','order_items');
   state.order={id:String(order.id),requestId,customerId,quoteId:quote.id,subtotal:quote.subtotal,shippingFee:quote.shippingFee,total:quote.total,deposit:quote.deposit,balance:quote.balance,createdAt:timestamp(order.created_at,options,'orders.created_at')};
   const stageSet=new Set();let collected=0n;
   check(payments.length>0,'MISSING_PAYMENT','payments');
   for(const payment of payments){
    check(['deposit','balance'].includes(payment.payment_stage)&&!stageSet.has(payment.payment_stage),'UNKNOWN_OR_DUPLICATE_PAYMENT_STAGE','payments');stageSet.add(payment.payment_stage);
    check(payment.payment_method==='bank_transfer'&&['pending','unpaid','paid'].includes(payment.status),'INVALID_PAYMENT','payments');
    check(cash(payment.amount,'payments.amount')===cash(quote[payment.payment_stage],'quote'),'PAYMENT_AMOUNT_MISMATCH','payments');
    if(payment.status==='paid'){
     const confirmedBy=actor(payment.confirmed_by,'admin','payments.confirmed_by');const confirmedAt=timestamp(payment.paid_at,options,'payments.paid_at');
     matchEvent(payment.payment_stage==='deposit'?'CONFIRM_DEPOSIT':'CONFIRM_BALANCE',confirmedBy,confirmedAt);
     collected+=cash(payment.amount,'payments.amount');
     state.receipts.push({id:String(payment.id),orderId:String(order.id),stage:payment.payment_stage,status:'paid',amount:amount(payment.amount,'payments.amount'),confirmedBy,confirmedRole:'admin',confirmedAt});
    }else check(noTime(payment.paid_at)&&payment.confirmed_by==null,'PENDING_PAYMENT_HAS_CONFIRMATION','payments');
   }
   const expected=collected===cash(quote.total,'quote')?'paid':collected===cash(quote.deposit,'quote')?'deposit_paid':collected===0n?null:'invalid';
   check(collected<=cash(quote.total,'quote')&&(expected===null?['pending','unpaid'].includes(order.payment_status):order.payment_status===expected),'PAYMENT_STATUS_MISMATCH','orders');
  }else check(workflow.order_id==null&&payments.length===0,'MISSING_ORDER','orders');
  const production=workflow.production||{},delivery=workflow.delivery||{};
  for(const [source,target,pairs]of [[production,state.production,[['started_at','startedAt','started_by','startedBy'],['finished_at','finishedAt','finished_by','finishedBy']]],
   [delivery,state.delivery,[['shipped_at','shippedAt','shipped_by','shippedBy'],['completed_at','completedAt','completed_by','completedBy']]]]){
   for(const [rawTime,targetTime,rawActor,targetActor]of pairs){if(!noTime(source[rawTime])){target[targetTime]=timestamp(source[rawTime],options,rawTime);target[targetActor]=actor(source[rawActor],'admin',rawActor);}}
  }
  if(workflow.terminal){const terminal=workflow.terminal;check(['cancelled','rejected'].includes(terminal.kind),'INVALID_TERMINAL','workflow.terminal');const role=principalMap.get(String(terminal.by));check(role==='admin'||role==='customer','UNVERIFIED_ACTOR','terminal.by');const by=actor(terminal.by,role,'terminal.by');check(role!=='customer'||by===customerId,'WRONG_CUSTOMER','terminal.by');check(typeof terminal.reason==='string'&&Boolean(terminal.reason.trim()),'MISSING_TERMINAL_REASON','workflow.terminal');state.terminal={kind:terminal.kind,previousPhase:terminal.previous_phase,reason:terminal.reason.trim(),by,at:timestamp(terminal.at,options,'terminal.at')};}
  const progress=getProgress(state);check(!progress.requiresReview,'STATE_MACHINE_INCOMPATIBLE',progress.issue||'state');
  // Raw order lifecycle is cross-checked, not used to invent production evidence.
  if(order){
   const allowed={awaiting_deposit:['pending'],awaiting_production:['pending','confirmed'],producing:['processing'],awaiting_balance:['ready'],awaiting_shipping:['ready'],shipping:['shipping'],completed:['delivered','completed']};
   check(allowed[state.phase]?.includes(order.order_status),'ORDER_PHASE_MISMATCH','orders.order_status');
  }
  return result([],state,progress);
 }catch(error){return result([{code:error.code||'INVALID_SNAPSHOT',path:error.path||'snapshot'}]);}
}
module.exports={adaptHandmadeData};
