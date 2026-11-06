const crypto=require('node:crypto');
const machine=require('./handmadeStateMachine');
const {POLICY,sqlUtc}=require('./handmadeTimestampPolicy');
const {ROOT,gate:boundary}=require('./handmadeWebsiteCreate');
const WORKER={id:'WEBSITE_TEST_ORDER_WORKER',role:'system'};
const fail=(code,status=409)=>Object.assign(new Error(code),{code,status});
function orderEnabled(env=process.env){return env.HANDMADE_TEST_ORDERS_ENABLED==='true'&&env.HANDMADE_TEST_ACTIONS_ENABLED==='true'&&boundary({...env,HANDMADE_TEST_CREATE_V2_ENABLED:'true'})}
async function verified(db,requestId,actor){
 const status=await require('./handmadeReadService').readHandmadeStatus(db,{requestId,actor});
 if(status.classification!=='v2'||status.requiresReview)throw fail('DATA_REQUIRES_REVIEW');
 const loaded=await require('./handmadeReadLoader').loadHandmadeSnapshot(db,{requestId,actor,databaseTimeZone:'+00:00',v2Source:{table:'handmade_workflows'}});
 if(loaded.requiresReview||loaded.adaptation?.state?.revision!==status.revision||loaded.snapshot.workflow.timestamp_policy!==POLICY)throw fail('DATA_REQUIRES_REVIEW');
 const official=await require('./handmadeQuotationRules').readOfficialQuotation(db,loaded,new Date().toISOString());
 if(!official||official.status!=='accepted')throw fail('QUOTATION_NOT_ACCEPTED');return loaded;
}
function orderSummary(state,code){const o=state.order;return {id:o.id,orderCode:code,requestId:o.requestId,quotationId:o.quoteId,sampleId:state.selection.sampleId,status:'pending',paymentStatus:'unpaid',subtotal:o.subtotal,shippingFee:o.shippingFee,total:o.total,deposit:o.deposit,balance:o.balance,collected:'0.00'}}
function createWebsiteOrder({env=process.env,openDb,readVerified=verified,clock=()=>new Date()}={}){
 return async({actor,requestId,input={},idempotencyKey})=>{
  if(!orderEnabled(env))throw fail('V2_ORDER_DISABLED',403);
  if(!actor||! /^[1-9]\d*$/.test(String(actor.id)))throw fail('AUTH_REQUIRED',401);
  if(actor.role!=='customer')throw fail('FORBIDDEN',403);
  if(!/^[1-9]\d*$/.test(String(requestId))||!input||Object.keys(input).some(k=>k!=='expectedRevision')||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<1)throw fail('INVALID_INPUT',400);
  if(typeof idempotencyKey!=='string'||!/^[A-Za-z0-9:_-]{16,100}$/.test(idempotencyKey))throw fail('INVALID_IDEMPOTENCY_KEY',400);
  const db=await(openDb||require('../../scripts/lib/handmadeTestDb').openTestDb)();let begun=false;
  async function q(sql,params=[]){const identity=await db.verify();require('../../scripts/verifyHandmadeTestInstance').validateIdentity(identity,{datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log'},'handmade_shop_test');return db.query(sql,params)}
  const read={query:q,execute:q};
  try{
   await q('START TRANSACTION');begun=true;
   const [users]=await q('SELECT id,role,status,full_name,phone FROM users WHERE id = ? FOR UPDATE',[actor.id]);
   if(users.length!==1||String(users[0].id)!==String(actor.id)||users[0].role!=='customer'||users[0].status!=='active')throw fail('FORBIDDEN',403);
   const [requests]=await q('SELECT * FROM custom_requests WHERE id = ? AND user_id = ? FOR UPDATE',[requestId,actor.id]);if(requests.length!==1)throw fail('NOT_FOUND',404);
   const [registrations]=await q('SELECT * FROM handmade_workflows WHERE custom_request_id = ? FOR UPDATE',[requestId]);if(registrations.length!==1)throw fail('V2_REGISTRATION_REQUIRED');
   const loaded=await readVerified(read,requestId,actor),state=loaded.adaptation.state;
   const quote=state.quotes.find(r=>r.id===state.quoteId);
   if(!quote||quote.status!=='accepted'||state.shopDecision?.decision!=='approved'||state.selection?.sampleId!==quote.sampleId)throw fail('QUOTATION_NOT_ACCEPTED');
   const code='TEST_V2_ORDER_'+requestId;
   if(state.order){await q('COMMIT');begun=false;return {...orderSummary(state,code),replayed:true}}
   if(state.revision!==input.expectedRevision)throw fail('STALE_REVISION');
   if(state.phase!=='quote_accepted')throw fail('QUOTATION_NOT_ACCEPTED');
   const at=clock().toISOString(),stamp=sqlUtc(at);
   const [inserted]=await q('INSERT INTO orders (custom_request_id,user_id,order_code,receiver_name,receiver_phone,subtotal,shipping_fee,total_amount,payment_method,payment_status,order_status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',[requestId,actor.id,code,users[0].full_name,users[0].phone,quote.subtotal,quote.shippingFee,quote.total,'bank_transfer','unpaid','pending',stamp]);
   const orderId=String(inserted.insertId);
   await q('INSERT INTO order_items (order_id,product_id,product_name,price,quantity,subtotal) VALUES (?,NULL,?,?,?,?)',[orderId,requests[0].title,quote.unitPrice,quote.quantity,quote.subtotal]);
   await q('INSERT INTO payments (order_id,payment_method,amount,status,paid_at,payment_stage,confirmed_by) VALUES (?,?,?,?,NULL,?,NULL)',[orderId,'bank_transfer',quote.deposit,'pending','deposit']);
   const [linked]=await q("UPDATE handmade_proposals SET order_id = ? WHERE custom_request_id = ? AND quotation_id = ? AND ai_option_id = ? AND status = 'confirmed' AND order_id IS NULL",[orderId,requestId,quote.id,quote.sampleId]);if(linked.affectedRows!==1)throw fail('ORDER_LINK_MISMATCH');
   const next=machine.transition(state,{type:'CREATE_ORDER',payload:{},expectedRevision:state.revision},{actor:WORKER,at,order:{id:orderId,requestId,customerId:actor.id,quoteId:quote.id,status:'pending',subtotal:quote.subtotal,shippingFee:quote.shippingFee,total:quote.total}});
   const workflow=structuredClone(loaded.snapshot.workflow),evidence=structuredClone(loaded.snapshot.evidence),principals=loaded.snapshot.principals.filter(p=>p.role==='system');
   if(!principals.some(p=>p.id===WORKER.id))principals.push(WORKER);
   Object.assign(workflow,{order_id:orderId,phase:next.phase,revision:next.revision});
   evidence.history=next.history.map(h=>({revision:h.revision,type:h.type,actor_id:h.by,actor_role:h.role,at:h.at}));
   const proof={orderId,requestId:String(requestId),customerId:String(actor.id),quotationId:quote.id,sampleId:quote.sampleId,subtotal:quote.subtotal,shippingFee:quote.shippingFee,total:quote.total,deposit:quote.deposit,balance:quote.balance};
   const eventKey='ORDER_CREATE_'+crypto.createHash('sha256').update(String(requestId)).digest('hex');
   await q('INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,system_actor_id,recorded_at,event_key,evidence_json) VALUES (?,?,?,?,?,NULL,?,?,?,?)',[requestId,actor.id,next.revision,'CREATE_ORDER','system',WORKER.id,stamp,eventKey,JSON.stringify({timestamp_policy:POLICY,at,requested_by:actor.id,proof})]);
   const [updated]=await q('UPDATE handmade_workflows SET phase=?,revision=?,updated_at=?,workflow_json=?,evidence_json=?,system_principals_json=? WHERE custom_request_id=? AND revision=?',[next.phase,next.revision,stamp,JSON.stringify(workflow),JSON.stringify(evidence),JSON.stringify(principals),requestId,state.revision]);if(updated.affectedRows!==1)throw fail('STALE_REVISION');
   const checked=await readVerified(read,requestId,actor);if(checked.adaptation.state.order?.id!==orderId)throw fail('ORDER_LINK_MISMATCH');
   await q('COMMIT');begun=false;return {...orderSummary(next,code),replayed:false};
  }catch(e){if(begun)try{await q('ROLLBACK')}catch{throw fail('ROLLBACK_UNCONFIRMED',503)}if([400,401,403,404,409].includes(e.status))throw e;throw fail('ORDER_UNCONFIRMED',503)}finally{await db.close()}
 };
}
module.exports={WORKER,orderEnabled,createWebsiteOrder,orderSummary};
