// Reusable transaction boundary. No runtime mounts this repository automatically.
const policy=require('../services/handmadeCombinedPolicy');
const failure=(code,status=409)=>Object.assign(new Error(code),{code,status});
function createCombinedRepository({env=process.env,openDb,verifyConnection=connection=>connection.verify(),uploadRoot=require('../config/uploadRoot'),loadVerified:load=loadVerified,materialize:apply=materialize,persistVerified:save=persistVerified}={}){
 // Real SQL storage defaults; injection is retained only for focused tests.
 if(typeof openDb!=='function'||typeof verifyConnection!=='function'||typeof uploadRoot!=='string')throw failure('COMBINED_CONFIGURATION_REQUIRED',503);
 if([load,apply,save].some(f=>typeof f!=='function'))throw failure('COMBINED_STORAGE_NOT_READY',503);
 return {read:args=>readCombinedState({...args,env,openDb,verifyConnection,uploadRoot}),async execute({requestId,actor,...command}){
  if(!policy.enabled(env))throw failure('COMBINED_DISABLED',403);
  if(!/^[1-9][0-9]*$/.test(String(requestId)))throw failure('INVALID_REQUEST_ID',400);
  if(!actor||!['admin','customer'].includes(actor.role)||!/^[1-9][0-9]*$/.test(String(actor.id)))throw failure('FORBIDDEN',403);
  const db=await openDb();let begun=false;
  const q=async(sql,params=[])=>{await verifyConnection(db);return db.query(sql,params)};
  try{
   await q('START TRANSACTION');begun=true;
   const [users]=await q('SELECT id,role,status FROM users WHERE id=? FOR UPDATE',[actor.id]);
   if(users.length!==1||String(users[0].id)!==String(actor.id)||users[0].role!==actor.role||users[0].status!=='active')throw failure('FORBIDDEN',403);
   const [requests]=await q('SELECT * FROM custom_requests WHERE id=?'+(actor.role==='customer'?' AND user_id=?':'')+' FOR UPDATE',actor.role==='customer'?[requestId,actor.id]:[requestId]);
   if(requests.length!==1)throw failure('NOT_FOUND',404);
   const [workflows]=await q('SELECT * FROM handmade_workflows WHERE custom_request_id=? FOR UPDATE',[requestId]);
   if(workflows.length!==1||Number(workflows[0].workflow_version)!==2||String(workflows[0].customer_id)!==String(requests[0].user_id))throw failure('DATA_REQUIRES_REVIEW');
   const connection={query:q,execute:q,uploadRoot};const state=await load(connection,{request:requests[0],workflow:workflows[0],actor});
   if(String(state.requestId)!==String(requestId)||String(state.customerId)!==String(requests[0].user_id))throw failure('DATA_REQUIRES_REVIEW');
   const result=policy.transition(state,{...command,actor},{env});
   if(!result.replayed){
    const generated=await apply(connection,{request:requests[0],workflow:workflows[0],state:result.state,effects:result.effects,actor});
    await save(connection,{previous:state,next:result.state,generated,workflow:workflows[0],actor,command});
    const reread=await load(connection,{request:requests[0],workflow:workflows[0],actor,refresh:true});
    if(reread.revision!==result.state.revision)throw failure('COMBINED_READBACK_MISMATCH');
    await q('COMMIT');begun=false;return {state:reread,replayed:false};
   }
   await q('COMMIT');begun=false;return {state,replayed:true};
  }catch(e){if(begun)await q('ROLLBACK');throw e}finally{await db.close()}
 }};
}
module.exports={createCombinedRepository,loadVerified,materialize,persistVerified};


// Storage contract is explicitly separate from the original eight-step read adapter.
// No caller should mount this writer until the combined read endpoint is connected.
const crypto=require('node:crypto'),fs=require('node:fs/promises'),path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {sqlUtc,POLICY}=require('../services/handmadeTimestampPolicy');
const CONTRACT='HANDMADE_COMBINED_TEST_V1',WORKER='COMBINED_TEST_ORDER_WORKER';
const decode=value=>typeof value==='string'?JSON.parse(value):structuredClone(value);
const check=(ok,code='DATA_REQUIRES_REVIEW')=>{if(!ok)throw failure(code)};
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const tokenId=v=>String(v);
async function rows(db,sql,params=[]){return (await db.query(sql,params))[0]}
async function loadVerified(db,{request,workflow,actor}){
 check(actor&&['admin','customer'].includes(actor.role));
 check(!['cancelled','rejected'].includes(request.status),'REQUEST_CLOSED');
 check(actor.role==='admin'||String(actor.id)===String(request.user_id),'NOT_FOUND');
 const wf=await rows(db,'SELECT * FROM handmade_workflows WHERE custom_request_id=? FOR UPDATE',[request.id]);
 check(wf.length===1);const row=wf[0],checkpoint=decode(row.workflow_json),evidence=decode(row.evidence_json);
 check(Number(row.workflow_version)===2&&row.origin==='new_ai_request'&&String(row.customer_id)===String(request.user_id));
 check(checkpoint.workflow_version===2&&checkpoint.origin===row.origin&&String(checkpoint.custom_request_id)===String(request.id)&&String(checkpoint.customer_id)===String(request.user_id)&&checkpoint.phase===row.phase&&Number(checkpoint.revision)===Number(row.revision));
 if(!evidence.combined){
  check(checkpoint.combined_contract===CONTRACT&&evidence.registration?.contract===CONTRACT,'EXISTING_WORKFLOW_NOT_CONVERTIBLE');
  check(row.phase==='awaiting_samples'&&Number(row.revision)===1,'COMBINED_INITIAL_STATE_REQUIRED');
  const status=await require('../services/handmadeReadService').readHandmadeStatus(db,{requestId:request.id,actor});
  check(status.classification==='v2'&&!status.requiresReview&&status.revision===1);
  for(const table of ['design_samples','quotations','orders','handmade_ai_batches']){
   const found=await rows(db,'SELECT id FROM '+table+' WHERE custom_request_id=? LIMIT 1',[request.id]);check(found.length===0,'EXISTING_WORKFLOW_NOT_CONVERTIBLE');
  }
  return {requestId:String(request.id),customerId:String(request.user_id),revision:0,phase:'awaiting_shop',operations:[]};
 }
 const saved=evidence.combined;check(saved.contract===CONTRACT&&saved.state&&saved.links&&Array.isArray(saved.state.operations));
 const state=structuredClone(saved.state);
 check(String(state.requestId)===String(request.id)&&String(state.customerId)===String(request.user_id)&&Number.isSafeInteger(state.revision)&&state.revision>0&&state.operations.length===state.revision);
 check(row.phase==='combined_'+state.phase&&checkpoint.combined_contract===CONTRACT);
 const events=await rows(db,'SELECT * FROM handmade_workflow_events WHERE custom_request_id=? ORDER BY revision FOR UPDATE',[request.id]);
 check(events.length===Number(row.revision));
 for(let i=0;i<events.length;i++){
  const e=events[i];check(Number(e.revision)===i+1&&String(e.customer_id)===String(request.user_id));
  check(e.actor_kind==='system'?e.actor_user_id==null&&Boolean(e.system_actor_id):e.system_actor_id==null&&e.actor_user_id!=null);
  if(e.actor_kind==='customer')check(String(e.actor_user_id)===String(request.user_id));
 }
 const tail=decode(events.at(-1).evidence_json);check(tail.contract===CONTRACT&&isDeepStrictEqual(tail.combined,saved),'COMBINED_AUDIT_MISMATCH');
 check(Array.isArray(evidence.history)&&evidence.history.length===events.length);
 for(let i=0;i<events.length;i++){const h=evidence.history[i],e=events[i];check(h.revision===Number(e.revision)&&h.type===e.event_type&&String(h.actor_id)===String(e.actor_user_id??e.system_actor_id)&&h.actor_role===e.actor_kind)}
 const links=saved.links[String(state.offer.version)];check(Array.isArray(links)&&links.length===state.offer.samples.length);
 for(const sample of state.offer.samples){
  await verifiedUpload(sample,db.uploadRoot);
  const link=links.find(l=>l.sampleId===sample.id);check(link);
  const q=await rows(db,'SELECT * FROM quotations WHERE id=? AND custom_request_id=? FOR UPDATE',[link.quoteId,request.id]);
  const d=await rows(db,'SELECT * FROM design_samples WHERE id=? AND custom_request_id=? FOR UPDATE',[link.designId,request.id]);
  const p=await rows(db,'SELECT * FROM handmade_proposals WHERE id=? AND custom_request_id=? FOR UPDATE',[link.proposalId,request.id]);
  const o=await rows(db,'SELECT * FROM handmade_ai_options WHERE id=? AND custom_request_id=? FOR UPDATE',[link.optionId,request.id]);
  check(q.length===1&&d.length===1&&p.length===1&&o.length===1);
  check(d[0].image_url===sample.imageUrl&&o[0].image_url===sample.imageUrl&&String(p[0].quotation_id)===link.quoteId&&String(p[0].design_sample_id)===link.designId&&String(p[0].ai_option_id)===link.optionId&&p[0].approval_event_type==='SHOP_OFFER_SAMPLE');
  const approval=events.find(e=>String(e.id)===String(p[0].approval_event_id));check(approval&&approval.event_type==='SHOP_OFFER_SAMPLE'&&approval.actor_kind==='admin'&&String(approval.actor_user_id)===state.offer.sentBy&&String(approval.ai_option_id)===link.optionId&&!approval.selection_event_id);
  const pricing=state.offer.pricing;check(q[0].unit_price===pricing.unitPrice&&Number(q[0].quantity)===pricing.quantity&&q[0].shipping_fee===pricing.shippingFee&&q[0].total_amount===pricing.total&&String(q[0].created_by)===state.offer.sentBy,'COMBINED_PRICE_MISMATCH');
  const accepted=state.phase==='confirmed'&&state.selectedSampleId===sample.id;
  check(q[0].status===(accepted?'confirmed':state.offer.status==='sent'?'sent':state.offer.status==='revision_requested'?'adjustment_requested':'cancelled'));
  if(accepted)check(String(p[0].order_id)===String(state.orderId)&&p[0].status==='confirmed');
 }
 const orders=await rows(db,'SELECT * FROM orders WHERE custom_request_id=? FOR UPDATE',[request.id]);
 if(state.phase!=='confirmed'){check(orders.length===0&&!state.orderId);return state}
 check(orders.length===1&&String(orders[0].id)===String(state.orderId)&&String(orders[0].user_id)===String(request.user_id));
 const selected=links.find(l=>l.sampleId===state.selectedSampleId);check(selected&&String(state.quotationId)===selected.quoteId);
 const quote=state.offer.pricing,order=orders[0];if(state.delivery)check(order.receiver_name===state.delivery.receiver_name&&order.receiver_phone===state.delivery.receiver_phone&&order.shipping_address===state.delivery.shipping_address,'DELIVERY_SNAPSHOT_MISMATCH');check(order.subtotal===quote.subtotal&&order.shipping_fee===quote.shippingFee&&order.total_amount===quote.total&&order.payment_method==='bank_transfer'&&['unpaid','pending','deposit_paid','paid'].includes(order.payment_status)&&order.order_status==='pending');
 const items=await rows(db,'SELECT * FROM order_items WHERE order_id=?',[state.orderId]);check(items.length===1&&items[0].product_id==null&&items[0].price===quote.unitPrice&&Number(items[0].quantity)===quote.quantity&&items[0].subtotal===quote.subtotal);
 const payments=await rows(db,'SELECT * FROM payments WHERE order_id=? FOR UPDATE',[state.orderId]);
 const {cents,decimal}=require('../services/handmadeQuotationRules');const deposit=decimal(((cents(quote.subtotal)+100n)/200n)*100n);
 // Read actual receipts through the existing money rules, never infer paid from acceptance.
 const finance=require('../services/paymentService').paymentState(order,payments);
 check(payments.length>=1&&payments.length<=2&&payments.some(p=>p.payment_stage==='deposit'),'COMBINED_PAYMENT_MISMATCH');
 for(const p of payments){
  check(['deposit','balance'].includes(p.payment_stage),'COMBINED_PAYMENT_MISMATCH');
  if(p.status==='paid'){
   check(/^[1-9][0-9]*$/.test(String(p.confirmed_by))&&typeof p.confirmation_key==='string'&&/^[A-Za-z0-9_-]{16,64}$/.test(p.confirmation_key),'COMBINED_PAYMENT_MISMATCH');
   const administrators=await rows(db,'SELECT id,role FROM users WHERE id=?',[p.confirmed_by]);check(administrators.length===1&&administrators[0].role==='admin','COMBINED_PAYMENT_MISMATCH');
   check(p.confirmation_paid_before===(p.payment_stage==='deposit'?'0.00':deposit),'COMBINED_PAYMENT_MISMATCH');
  }else check(p.paid_at==null&&p.confirmed_by==null&&p.confirmation_key==null&&p.confirmation_paid_before==null,'COMBINED_PAYMENT_MISMATCH');
 }
 state.payment={status:order.payment_status,collected:decimal(finance.paid),remaining:decimal(finance.total-finance.paid),nextStage:finance.stage,nextAmount:decimal(finance.amount)};
 return state;
}
async function verifiedUpload(sample,uploadRoot){
 check(/^(?:test-)?upload:[a-f0-9]{64}$/.test(sample.id),'INVALID_UPLOAD_REFERENCE');
 const match=/^\/uploads\/design-samples\/combined-([a-f0-9]{64})\.(png|jpg|webp)$/.exec(sample.imageUrl);check(match&&sample.id.replace(/^test-/, '')==='upload:'+match[1],'INVALID_UPLOAD_REFERENCE');
 const folder=path.resolve(uploadRoot,'design-samples'),file=path.join(folder,'combined-'+match[1]+'.'+match[2]);
 const real=await fs.realpath(file);check(path.relative(folder,real)==='combined-'+match[1]+'.'+match[2],'UNSAFE_UPLOAD_PATH');
 const bytes=await fs.readFile(real);check(bytes.length>0&&bytes.length<=5*1024*1024&&digest(bytes)===match[1],'UPLOAD_HASH_MISMATCH');
 const mime={png:'image/png',jpg:'image/jpeg',webp:'image/webp'}[match[2]];
 check(require('../utils/imageValidation').validateImageContent(bytes,mime,path.basename(file)),'INVALID_IMAGE');return mime;
}
async function appendEvent(db,g,type,actor,proof,optionId=null){
 g.globalRevision++;
 const roleColumns=await rows(db,"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='handmade_workflow_events' AND COLUMN_NAME='actor_user_role'");
 const roleSuffix=roleColumns.length?',actor_user_role':'';const roleValues=roleColumns.length?',?':'';
 const [result]=await db.query('INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,system_actor_id,recorded_at,event_key,evidence_json,ai_option_id'+roleSuffix+') VALUES (?,?,?,?,?,?,?,?,?,?,?'+roleValues+')',[g.requestId,g.customerId,g.globalRevision,type,actor.role,actor.role==='system'?null:actor.id,actor.role==='system'?actor.id:null,g.stamp,'COMBINED_'+digest(g.requestId+':'+g.operationKey+':'+g.globalRevision),JSON.stringify({contract:CONTRACT,at:g.at,timestamp_policy:POLICY,...proof}),optionId,...(roleColumns.length?[actor.role==='system'?null:actor.role]:[])]);
 g.history.push({revision:g.globalRevision,type,actor_id:String(actor.id),actor_role:actor.role,at:g.at});return String(result.insertId);
}
async function materialize(db,{request,workflow,state,effects,actor}){
 const checkpoint=decode(workflow.workflow_json),evidence=decode(workflow.evidence_json);
 const g={requestId:String(request.id),customerId:String(request.user_id),at:new Date().toISOString(),globalRevision:Number(workflow.revision),history:structuredClone(evidence.history||[]),links:structuredClone(evidence.combined?.links||{}),operationKey:state.operations.at(-1).key};g.stamp=sqlUtc(g.at);check(!g.history.length||Date.parse(g.at)>=Date.parse(g.history.at(-1).at),'NON_MONOTONIC_AUDIT_TIME');
 for(const effect of effects){
  if(effect.type==='SUPERSEDE_OFFER'||effect.type==='INVALIDATE_QUOTATION'){
   const links=g.links[String(effect.version)];check(links&&links.length,'STALE_OFFER');
   for(const l of links){const status=effect.type==='SUPERSEDE_OFFER'?'cancelled':'adjustment_requested';const [changed]=await db.query('UPDATE quotations SET status=?,updated_at=? WHERE id=? AND custom_request_id=? AND status IN (?,?)',[status,g.stamp,l.quoteId,request.id,'sent','adjustment_requested']);check(changed.affectedRows===1,'STALE_OFFER');await db.query('UPDATE handmade_proposals SET status=?,revision_note=? WHERE id=? AND custom_request_id=? AND order_id IS NULL',[effect.type==='SUPERSEDE_OFFER'?'superseded':'revision_requested',state.reason||null,l.proposalId,request.id]);}
  }else if(effect.type==='SAVE_SAMPLE_AND_QUOTATION'){
   const offer=state.offer;check(String(actor.id)===offer.sentBy&&actor.role==='admin');
   const [counts]=await db.query('SELECT COALESCE(MAX(attempt_no),0)+1 AS n FROM handmade_ai_batches WHERE custom_request_id=?',[request.id]);
   const [batch]=await db.query('INSERT INTO handmade_ai_batches (custom_request_id,attempt_no,generation_key,prompt,status,provider,model,is_demo,created_at,started_at,finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',[request.id,counts[0].n,'COMBINED_'+digest(request.id+':'+g.operationKey),'Admin uploaded design; no AI generated image','ready','SHOP_UPLOAD','MANUAL_UPLOAD',0,g.stamp,g.stamp,g.stamp]);
   const [versions]=await db.query('SELECT COALESCE(MAX(version),0) AS n FROM design_samples WHERE custom_request_id=?',[request.id]);
   const [proposals]=await db.query('SELECT COALESCE(MAX(quotation_version),0) AS n FROM handmade_proposals WHERE custom_request_id=?',[request.id]);
   const links=[];let i=0;
   for(const sample of offer.samples){const mime=await verifiedUpload(sample,db.uploadRoot);i++;
    const [option]=await db.query('INSERT INTO handmade_ai_options (custom_request_id,batch_id,option_number,image_url,mime_type,is_demo,created_at) VALUES (?,?,?,?,?,0,?)',[request.id,batch.insertId,i,sample.imageUrl,mime,g.stamp]);
    const [design]=await db.query('INSERT INTO design_samples (custom_request_id,version,image_url,note,status,created_by,created_at) VALUES (?,?,?,?,?,?,?)',[request.id,Number(versions[0].n)+i,sample.imageUrl,offer.pricing.note,'pending',actor.id,g.stamp]);
    const approval=await appendEvent(db,g,'SHOP_OFFER_SAMPLE',actor,{sampleId:sample.id,designId:String(design.insertId),source:'SHOP_UPLOAD',aiCalled:false},option.insertId);
    const price=offer.pricing;const [quote]=await db.query('INSERT INTO quotations (custom_request_id,quotation_code,unit_price,quantity,shipping_fee,total_amount,note,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',[request.id,'HM-Q-'+crypto.randomUUID(),price.unitPrice,price.quantity,price.shippingFee,price.total,price.note,'sent',actor.id,g.stamp]);
    const [proposal]=await db.query('INSERT INTO handmade_proposals (custom_request_id,quotation_id,quotation_version,design_sample_id,ai_option_id,approval_event_id,approval_event_type,completion_days,status,confirmation_token,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',[request.id,quote.insertId,Number(proposals[0].n)+i,design.insertId,option.insertId,approval,'SHOP_OFFER_SAMPLE',price.completionDays,'sent',crypto.randomUUID(),g.stamp]);
    links.push({sampleId:sample.id,designId:String(design.insertId),optionId:String(option.insertId),quoteId:String(quote.insertId),proposalId:String(proposal.insertId)});
   }g.links[String(offer.version)]=links;
  }else if(effect.type==='ACCEPT_QUOTATION_AND_CREATE_ORDER'){
   const links=g.links[String(effect.offerVersion)],selected=links?.find(l=>l.sampleId===effect.sampleId);check(selected,'STALE_OFFER');
   const existing=await rows(db,'SELECT id FROM orders WHERE custom_request_id=? FOR UPDATE',[request.id]);check(existing.length===0,'ORDER_ALREADY_EXISTS');
   await require('../services/paymentService').requirePaymentSchema(db);
   const [changed]=await db.query('UPDATE quotations SET status=?,confirmed_at=? WHERE id=? AND custom_request_id=? AND status=?',['confirmed',g.stamp,selected.quoteId,request.id,'sent']);check(changed.affectedRows===1,'STALE_OFFER');
   await appendEvent(db,g,'SELECT_SAMPLE',actor,{sampleId:effect.sampleId,source:'SHOP_UPLOAD'},selected.optionId);
   await db.query('UPDATE handmade_ai_options SET selected_at=? WHERE id=? AND custom_request_id=?',[g.stamp,selected.optionId,request.id]);
   await db.query('UPDATE design_samples SET status=?,updated_at=? WHERE id=? AND custom_request_id=?',['approved',g.stamp,selected.designId,request.id]);
   const [order]=await db.query('INSERT INTO orders (custom_request_id,user_id,order_code,receiver_name,receiver_phone,shipping_address,subtotal,shipping_fee,total_amount,payment_method,payment_status,order_status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',[request.id,request.user_id,'HM-'+request.id+'-'+crypto.randomUUID(),effect.delivery.receiver_name,effect.delivery.receiver_phone,effect.delivery.shipping_address,effect.subtotal,effect.shippingFee,effect.total,'bank_transfer','unpaid','pending',g.stamp]);
   await db.query('INSERT INTO order_items (order_id,product_id,product_name,price,quantity,subtotal) VALUES (?,NULL,?,?,?,?)',[order.insertId,request.title,effect.unitPrice,effect.quantity,effect.subtotal]);
   await db.query('INSERT INTO payments (order_id,payment_method,amount,status,payment_stage,paid_at,confirmed_by) VALUES (?,?,?,?,?,NULL,NULL)',[order.insertId,'bank_transfer',effect.deposit,'pending','deposit']);
   const [linked]=await db.query('UPDATE handmade_proposals SET status=?,order_id=?,confirmed_at=? WHERE id=? AND custom_request_id=? AND status=? AND order_id IS NULL',['confirmed',order.insertId,g.stamp,selected.proposalId,request.id,'sent']);check(linked.affectedRows===1,'STALE_OFFER');
   for(const l of links)if(l!==selected){await db.query('UPDATE quotations SET status=? WHERE id=? AND custom_request_id=?',['cancelled',l.quoteId,request.id]);await db.query('UPDATE handmade_proposals SET status=? WHERE id=? AND custom_request_id=?',['superseded',l.proposalId,request.id]);}
   state.orderId=String(order.insertId);state.quotationId=selected.quoteId;state.deposit=effect.deposit;state.balance=effect.balance;
   await appendEvent(db,g,'CREATE_ORDER',{id:WORKER,role:'system'},{orderId:state.orderId,quotationId:selected.quoteId,total:effect.total,deposit:effect.deposit,paymentStatus:'unpaid'});
  }else throw failure('UNKNOWN_COMBINED_EFFECT');
 }
 return g;
}
async function persistVerified(db,{previous,next,generated:g,workflow,actor,command}){
 check(next.revision===previous.revision+1&&g.requestId===String(workflow.custom_request_id),'STALE_REVISION');
 const checkpoint=decode(workflow.workflow_json),evidence=decode(workflow.evidence_json),principals=decode(workflow.system_principals_json);
 const combined={contract:CONTRACT,state:next,links:g.links};
 await appendEvent(db,g,{offer:'COMBINED_OFFER_SENT',revise:'COMBINED_REVISION',confirm:'COMBINED_CONFIRMED'}[command.action],actor,{combined});
 checkpoint.combined_contract=CONTRACT;checkpoint.phase='combined_'+next.phase;checkpoint.revision=g.globalRevision;
 if(next.orderId){checkpoint.order_id=next.orderId;checkpoint.quotation_id=next.quotationId;if(!principals.some(p=>p.id===WORKER))principals.push({id:WORKER,role:'system'})}
 evidence.combined=combined;evidence.history=g.history;
 const [changed]=await db.query('UPDATE handmade_workflows SET phase=?,revision=?,updated_at=?,workflow_json=?,evidence_json=?,system_principals_json=? WHERE custom_request_id=? AND revision=?',[checkpoint.phase,g.globalRevision,g.stamp,JSON.stringify(checkpoint),JSON.stringify(evidence),JSON.stringify(principals),workflow.custom_request_id,workflow.revision]);
 check(changed.affectedRows===1,'STALE_REVISION');
}


async function readCombinedState({env,openDb,verifyConnection,uploadRoot,requestId,actor}){
 if(!policy.enabled(env))throw failure('COMBINED_DISABLED',403);
 if(!/^[1-9][0-9]*$/.test(String(requestId))||!actor||!['admin','customer'].includes(actor.role))throw failure('FORBIDDEN',403);
 const db=await openDb();let begun=false;const q=async(sql,p=[])=>{await verifyConnection(db);return db.query(sql,p)};
 try{await q('START TRANSACTION');begun=true;const users=await rows({query:q},'SELECT id,role,status FROM users WHERE id=?',[actor.id]);if(users.length!==1||users[0].role!==actor.role||users[0].status!=='active')throw failure('FORBIDDEN',403);const requests=await rows({query:q},'SELECT * FROM custom_requests WHERE id=?'+(actor.role==='customer'?' AND user_id=?':'')+' FOR UPDATE',actor.role==='customer'?[requestId,actor.id]:[requestId]);if(requests.length!==1)throw failure('NOT_FOUND',404);const registered=await rows({query:q},'SELECT custom_request_id FROM handmade_workflows WHERE custom_request_id=?',[requestId]);if(!registered.length){const status=await require('../services/handmadeReadService').readHandmadeStatus({query:q,execute:q},{requestId,actor});if(status.classification!=='legacy')throw failure('DATA_REQUIRES_REVIEW');await q('COMMIT');begun=false;return {legacy:true}}const state=await loadVerified({query:q,execute:q,uploadRoot},{request:requests[0],actor});await q('COMMIT');begun=false;return state}catch(e){if(begun)await q('ROLLBACK');throw e}finally{await db.close()}
}
