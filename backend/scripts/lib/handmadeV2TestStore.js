// TEST/DEMO fixture writer only. NOT imported by live API. No AI/network/order/payment writes.
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const machine=require('../../src/services/handmadeStateMachine');
const {loadHandmadeSnapshot}=require('../../src/services/handmadeReadLoader');
const WORKER={id:'TEST_DEMO_WORKER',role:'system'};
const json=value=>typeof value==='string'?JSON.parse(value):structuredClone(value);
const utc=iso=>iso.replace('T',' ').replace('Z','');
async function load(db,requestId,actor){
 const loaded=await loadHandmadeSnapshot(db,{requestId,actor,v2Source:{table:'handmade_workflows'},databaseTimeZone:'+00:00'});
 assert.equal(loaded.status,'ok',JSON.stringify(loaded.issues));assert.equal(loaded.requiresReview,false);
 return loaded;
}
async function audit(db,requestId,adaptation){
 const [rows]=await db.query('SELECT * FROM handmade_workflow_events WHERE custom_request_id=? ORDER BY revision',[requestId]);
 assert.equal(rows.length,adaptation.state.history.length);
 for(let i=0;i<rows.length;i++){
  const row=rows[i],h=adaptation.state.history[i];assert.equal(Number(row.revision),h.revision);assert.equal(row.event_type,h.type);assert.equal(row.actor_kind,h.role);assert.equal(String(row.actor_user_id??row.system_actor_id),h.by);
  assert.equal(new Date(row.recorded_at.replace(' ','T')+'Z').toISOString(),h.at);
 }
 return rows;
}
async function transaction(db,fn){await db.query('START TRANSACTION');try{const result=await fn();await db.query('COMMIT');return result;}catch(e){await db.query('ROLLBACK');throw e;}}
async function lock(db,requestId,actor){
 const [rows]=await db.query('SELECT * FROM custom_requests WHERE id=? FOR UPDATE',[requestId]);assert.equal(rows.length,1);const r=rows[0];
 assert.ok(r.request_code.startsWith('TEST_5C_'),'Only synthetic requests may use this fixture writer');
 if(actor.role==='system')assert.equal(actor.id,WORKER.id);
 else{const [users]=await db.query('SELECT id,role FROM users WHERE id=?',[actor.id]);assert.equal(users.length,1);assert.equal(users[0].role,actor.role);if(actor.role==='customer')assert.equal(Number(r.user_id),Number(actor.id),'Wrong request owner');}
 return r;
}
const history=state=>state.history.map(h=>({revision:h.revision,type:h.type,actor_id:h.by,actor_role:h.role,at:h.at}));
async function register(db,requestId,actor){return transaction(db,async()=>{
 const request=await lock(db,requestId,actor);assert.equal(actor.role,'customer');
 const [old]=await db.query('SELECT custom_request_id FROM handmade_workflows WHERE custom_request_id=?',[requestId]);assert.equal(old.length,0,'Already registered');
 for(const table of ['design_samples','quotations','orders']){const [r]=await db.query('SELECT id FROM '+table+' WHERE custom_request_id=?',[requestId]);assert.equal(r.length,0,'Do not enroll historical request');}
 const at=new Date(request.created_at.replace(' ','T')+'Z').toISOString();
 const state=machine.transition(machine.createState({requestId,customerId:actor.id}),{type:'SUBMIT_REQUEST',payload:{},expectedRevision:0},{actor,at});
 const workflow={workflow_version:2,origin:'new_ai_request',custom_request_id:requestId,customer_id:actor.id,initialized_at:at,phase:state.phase,revision:state.revision,current_batch_id:null,selection_id:null,shop_decision_id:null,quotation_id:null,order_id:null};
 const evidence={history:history(state),ai_batches:[],selections:[],shop_decisions:[],quote_versions:[],quote_acceptances:[]};
 await db.query('INSERT INTO handmade_workflows (custom_request_id,customer_id,workflow_version,origin,phase,revision,initialized_at,updated_at,workflow_json,evidence_json,system_principals_json) VALUES (?,?,2,?,?,?,?,?,?,?,?)',[requestId,actor.id,'new_ai_request',state.phase,state.revision,utc(at),utc(at),JSON.stringify(workflow),JSON.stringify(evidence),JSON.stringify([WORKER])]);
 await db.query('INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,system_actor_id,recorded_at,event_key,evidence_json) VALUES (?,?,1,?,?,?,?,?,?,?)',[requestId,actor.id,'SUBMIT_REQUEST','customer',actor.id,null,utc(at),'TEST_SUBMIT_'+crypto.randomUUID(),JSON.stringify({test_demo:true,at})]);
 const result=await load(db,requestId,actor);await audit(db,requestId,result.adaptation);return result;
 });}
async function apply(db,requestId,type,payload,actor){return transaction(db,async()=>{
 const request=await lock(db,requestId,actor);
 const [rows]=await db.query('SELECT * FROM handmade_workflows WHERE custom_request_id=? FOR UPDATE',[requestId]);assert.equal(rows.length,1);
 const stored=rows[0],workflow=json(stored.workflow_json),evidence=json(stored.evidence_json);
 const loaded=await load(db,requestId,{id:request.user_id,role:'customer'});await audit(db,requestId,loaded.adaptation);
 const state=loaded.adaptation.state;assert.equal(state.revision,Number(stored.revision));assert.equal(state.phase,stored.phase);
 const at=new Date(Date.parse(workflow.initialized_at)+(state.revision+1)*1000).toISOString();
 let context={actor,at},data={...payload},proof=null;
 if(type==='AI_GENERATION_STARTED'){
  machine.transition(state,{type,payload:data,expectedRevision:state.revision},context);
  const [attempts]=await db.query('SELECT COALESCE(MAX(attempt_no),0)+1 AS n FROM handmade_ai_batches WHERE custom_request_id=?',[requestId]);
  const [batch]=await db.query('INSERT INTO handmade_ai_batches (custom_request_id,attempt_no,generation_key,prompt,status,provider,model,is_demo,created_at,started_at) VALUES (?,?,?,?,?,?,?,?,?,?)',[requestId,attempts[0].n,'TEST_GENERATION_'+crypto.randomUUID(),'TEST/DEMO only; no AI was called','generating','TEST_DEMO','NOT_REAL_AI',1,utc(at),utc(at)]);
  proof={batch_id:batch.insertId,custom_request_id:requestId,kind:'image_generation',status:'generating',recorded_by:WORKER.id,recorded_at:at,is_demo:true};evidence.ai_batches.push(proof);
 }
 if(type==='AI_SAMPLES_READY'){

  assert.equal(payload.optionCount??3,3,'Exactly three mock options required');
  // Validate transition/role before inserting any batch projection.
  machine.transition(state,{type,payload:{},expectedRevision:state.revision},{...context,batch:{id:'900000001',requestId,origin:'ai',status:'ready',options:[1,2,3].map(n=>({id:'90000000'+(n+1),imageUrl:'/TEST_DEMO/NOT_REAL_AI_'+n+'.svg'}))}});
  const [pending]=await db.query("SELECT id FROM handmade_ai_batches WHERE custom_request_id=? AND status='generating'",[requestId]);
  let batch;
  if(pending.length){assert.equal(pending.length,1);batch={insertId:pending[0].id};await db.query('UPDATE handmade_ai_batches SET status=?,finished_at=? WHERE custom_request_id=? AND id=?',['ready',utc(at),requestId,batch.insertId]);}
  else{const [attempts]=await db.query('SELECT COALESCE(MAX(attempt_no),0)+1 AS n FROM handmade_ai_batches WHERE custom_request_id=?',[requestId]);[batch]=await db.query('INSERT INTO handmade_ai_batches (custom_request_id,attempt_no,generation_key,prompt,status,provider,model,is_demo,created_at,started_at,finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',[requestId,attempts[0].n,'TEST_GENERATION_'+crypto.randomUUID(),'TEST/DEMO only; no AI was called','ready','TEST_DEMO','NOT_REAL_AI',1,utc(at),utc(at),utc(at)]);}
  const options=[];for(let n=1;n<=3;n++){const imageUrl='/TEST_DEMO/NOT_REAL_AI/request-'+requestId+'-option-'+n+'.svg';const [option]=await db.query('INSERT INTO handmade_ai_options (custom_request_id,batch_id,option_number,image_url,selected_at,mime_type,is_demo,created_at) VALUES (?,?,?,?,NULL,?,?,?)',[requestId,batch.insertId,n,imageUrl,'image/svg+xml',1,utc(at)]);options.push({id:option.insertId,imageUrl});}
  context.batch={id:batch.insertId,requestId,origin:'ai',status:'ready',options};
  proof={batch_id:batch.insertId,custom_request_id:requestId,kind:'image_generation',status:'ready',recorded_by:WORKER.id,recorded_at:at,is_demo:true};const old=evidence.ai_batches.find(p=>p.batch_id===batch.insertId);if(old)Object.assign(old,proof);else evidence.ai_batches.push(proof);workflow.current_batch_id=batch.insertId;
 }
 if(type==='SEND_QUOTATION'){
  const trial=machine.transition(state,{type,payload:{...data,quoteId:'900000099'},expectedRevision:state.revision},context),quote=trial.quotes.at(-1);
  const [inserted]=await db.query('INSERT INTO quotations (custom_request_id,quotation_code,unit_price,quantity,shipping_fee,total_amount,note,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',[requestId,'TEST_5C_QUOTE_'+crypto.randomBytes(8).toString('hex'),quote.unitPrice,quote.quantity,quote.shippingFee,quote.total,'TEST/DEMO official quotation fixture','sent',actor.id,utc(at)]);
  data.quoteId=inserted.insertId;const version=evidence.quote_versions.length+1;
  const [image]=await db.query('SELECT image_url FROM handmade_ai_options WHERE id=? AND custom_request_id=?',[data.sampleId,requestId]);assert.equal(image.length,1);
  const [design]=await db.query('INSERT INTO design_samples (custom_request_id,version,image_url,note,status,created_by,created_at) VALUES (?,?,?,?,?,?,?)',[requestId,version,image[0].image_url,'TEST/DEMO not generated by AI','pending',actor.id,utc(at)]);
  await db.query('INSERT INTO handmade_proposals (custom_request_id,quotation_id,quotation_version,design_sample_id,ai_option_id,approval_event_id,completion_days,status,confirmation_token,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',[requestId,data.quoteId,version,design.insertId,data.sampleId,workflow.shop_decision_id,7,'sent',crypto.randomUUID(),utc(at)]);
  proof={quotation_id:data.quoteId,version,custom_request_id:requestId,ai_option_id:Number(data.sampleId),shop_decision_id:workflow.shop_decision_id,sent_at:at};evidence.quote_versions.push(proof);workflow.quotation_id=data.quoteId;
 }
 assert.ok(['AI_GENERATION_STARTED','AI_SAMPLES_READY','SELECT_SAMPLE','SHOP_APPROVE_SAMPLE','SHOP_REJECT_SAMPLE','SHOP_REQUEST_REVISION','SEND_QUOTATION','ACCEPT_QUOTATION'].includes(type),'Not released in phase 5C fixture writer');
 const next=machine.transition(state,{type,payload:data,expectedRevision:state.revision},context);
 if(type==='SELECT_SAMPLE'){
  await db.query('UPDATE handmade_ai_options SET selected_at=NULL WHERE custom_request_id=?',[requestId]);
  const [updated]=await db.query('UPDATE handmade_ai_options SET selected_at=? WHERE custom_request_id=? AND id=?',[utc(at),requestId,data.sampleId]);assert.equal(updated.affectedRows,1);
  proof={custom_request_id:requestId,batch_id:Number(next.selection.batchId),ai_option_id:Number(next.selection.sampleId),customer_id:request.user_id,selected_at:at};
 }
 if(type.startsWith('SHOP_'))proof={custom_request_id:requestId,selection_id:workflow.selection_id,ai_option_id:Number(data.sampleId),decision:next.shopDecision.decision,confirmed_by:actor.id,confirmed_at:at,...(data.reason?{reason:data.reason}:{})};
 if(type==='ACCEPT_QUOTATION'){
  await db.query('UPDATE quotations SET status=?,confirmed_at=? WHERE id=? AND custom_request_id=?',['confirmed',utc(at),data.quoteId,requestId]);
  proof={quotation_id:Number(data.quoteId),version:evidence.quote_versions.find(v=>v.quotation_id===Number(data.quoteId)).version,custom_request_id:requestId,customer_id:request.user_id,decision:'accepted',decided_at:at};evidence.quote_acceptances.push(proof);
 }
 const [event]=await db.query('INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,system_actor_id,recorded_at,event_key,evidence_json,ai_option_id,selection_event_id,selection_event_type) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',[requestId,request.user_id,next.revision,type,actor.role,actor.role==='system'?null:actor.id,actor.role==='system'?actor.id:null,utc(at),'TEST_EVENT_'+crypto.randomUUID(),JSON.stringify({test_demo:true,payload:data,proof,at}),type==='SELECT_SAMPLE'||type.startsWith('SHOP_')?Number(data.sampleId):null,type.startsWith('SHOP_')?workflow.selection_id:null,type.startsWith('SHOP_')?'SELECT_SAMPLE':null]);
 if(type==='SELECT_SAMPLE'){proof.id=event.insertId;evidence.selections.push(proof);workflow.selection_id=event.insertId;workflow.shop_decision_id=null;}
 if(type.startsWith('SHOP_')){proof.id=event.insertId;evidence.shop_decisions.push(proof);workflow.shop_decision_id=event.insertId;}
 Object.assign(workflow,{phase:next.phase,revision:next.revision});evidence.history=history(next);
 const [changed]=await db.query('UPDATE handmade_workflows SET phase=?,revision=?,updated_at=?,workflow_json=?,evidence_json=? WHERE custom_request_id=? AND revision=?',[next.phase,next.revision,utc(at),JSON.stringify(workflow),JSON.stringify(evidence),requestId,state.revision]);assert.equal(changed.affectedRows,1,'Stale revision');
 const result=await load(db,requestId,{id:request.user_id,role:'customer'});await audit(db,requestId,result.adaptation);return result;
 });}
module.exports={WORKER,json,utc,load,audit,register,apply,transaction};
