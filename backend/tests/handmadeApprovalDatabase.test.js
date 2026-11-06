
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),vm=require('node:vm'),http=require('node:http'),net=require('node:net'),{Duplex}=require('node:stream');
const express=require('express'),jwt=require('jsonwebtoken');
const {openTestDb}=require('../scripts/lib/handmadeTestDb');
const {createHandmadeRequestService}=require('../src/services/handmadeCreateService');
const {createHandmadeDesignService}=require('../src/services/handmadeDesignService');
const {readHandmadeStatus}=require('../src/services/handmadeReadService');
const {loadHandmadeSnapshot}=require('../src/services/handmadeReadLoader');
const {createHandmadeV2TestRouter}=require('../src/routes/handmadeV2TestRoutes');
const {sqlUtc}=require('../src/services/handmadeTimestampPolicy');
const decode=x=>typeof x==='string'?JSON.parse(x):x;
const tables=['users','custom_requests','custom_request_images','design_samples','design_revisions','quotations','orders','order_items','payments','handmade_workflows','handmade_workflow_events','handmade_ai_batches','handmade_ai_options','handmade_proposals'];
test('5D.4 guarded sample approval integration',{skip:process.env.RUN_HANDMADE_5D4_TESTS!=='yes'},async t=>{
 const db=await openTestDb(),identity=await db.verify(),tag='TEST_5D4_'+crypto.randomBytes(7).toString('hex');
 const rows=async()=>{const result={};for(const table of tables){const [r]=await db.query('SELECT * FROM '+table+' ORDER BY '+(table==='handmade_workflows'?'custom_request_id':'id'));result[table]=r;}return result;};
 const baseline=await rows(),service=createHandmadeDesignService(),create=createHandmadeRequestService(),newIds=[];
 const [customers]=await db.query("SELECT id,role FROM users WHERE role='customer' AND full_name LIKE 'TEST_5C_%' ORDER BY id DESC LIMIT 2");
 const [admins]=await db.query("SELECT id,role FROM users WHERE role='admin' AND full_name LIKE 'TEST_5C_%' ORDER BY id DESC LIMIT 1");
 assert.equal(customers.length,2);assert.equal(admins.length,1);
 const owner={id:customers[0].id,role:'customer'},other={id:customers[1].id,role:'customer'},admin={id:admins[0].id,role:'admin'};
 const description={title:'TEST/DEMO shop approval '+tag,description:'TEST/DEMO only; sample approval audit and rollback fixture.'};
 let requestId,foreignId,current,foreign,oldBatch,oldSample,oldSelection,selectionAtCurrentBatch,approvalInput,approvalKey,approvalAudit;
 const args=(actor,input,key=crypto.randomUUID())=>({actor,requestId,input,idempotencyKey:key});
 const approval=view=>({expectedRevision:view.revision,batchId:view.batch.id,optionId:view.selectedOptionId,selectionId:view.selectionId});
 async function unchanged(fn){const before=await rows();await fn();assert.deepEqual(await rows(),before);}
 async function injectedRollback(pattern){
 let injected=false;
 const bad=createHandmadeDesignService({openDb:async()=>{const c=await openTestDb();return {verify:()=>c.verify(),close:()=>c.close(),execute:(...a)=>c.execute(...a),query:async(sql,p)=>{if(pattern.test(sql)){injected=true;throw Error('TEST_DEMO_APPROVAL_ROLLBACK');}return c.query(sql,p);}};}});
 await unchanged(async()=>{await assert.rejects(bad.approve(args(admin,approval(current))),e=>e.status===503);assert.equal(injected,true);});
 }
 try{
 await t.test('guard and approval foreign keys exist before writes',async()=>{
  assert.equal(identity.port,13306);assert.equal(identity.database_name,'handmade_shop_test');
  const [keys]=await db.query("SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='handmade_workflow_events' AND REFERENCED_TABLE_NAME IS NOT NULL");
  assert.ok(keys.some(k=>k.CONSTRAINT_NAME==='fk_he_selection'));assert.ok(keys.some(k=>k.CONSTRAINT_NAME==='fk_he_actor_role'));
 });
 await t.test('create fresh V2 requests and DEMO batches with existing services',async()=>{
  requestId=(await create({actor:owner,input:description,idempotencyKey:tag+'_main'})).requestId;
  foreignId=(await create({actor:other,input:description,idempotencyKey:tag+'_foreign'})).requestId;
  newIds.push(requestId,foreignId);
  current=await service.publishDemo(args(admin,{expectedRevision:1}));
  foreign=await service.publishDemo({actor:admin,requestId:foreignId,input:{expectedRevision:1},idempotencyKey:tag+'_foreign_batch'});
 });
 await t.test('admin cannot approve without customer selection',async()=>{await unchanged(async()=>{await assert.rejects(service.approve(args(admin,{expectedRevision:current.revision,batchId:current.batch.id,optionId:current.options[0].id,selectionId:999999})),e=>e.status===409);});});
 await t.test('customer selection exposes exact selected sample for admin review',async()=>{
  current=await service.select(args(owner,{expectedRevision:current.revision,batchId:current.batch.id,optionId:current.options[0].id}));
  oldBatch=current.batch.id;oldSample=current.selectedOptionId;oldSelection=current.selectionId;
  const view=await service.list({actor:admin,requestId});assert.equal(view.phase,'shop_review');assert.equal(view.selectionId,oldSelection);assert.equal(view.selectedOptionId,oldSample);assert.equal(view.shopConfirmed,false);assert.equal(view.confirmedSample,null);
 });
 await t.test('customer cannot approve and forged admin fails current DB role',async()=>{await unchanged(async()=>{
  await assert.rejects(service.approve(args(owner,approval(current))),e=>e.status===403);
  await assert.rejects(service.approve(args({...owner,role:'admin'},approval(current))),e=>e.status===403);
 });});
 await t.test('foreign sample and stale revision rejected without writes',async()=>{await unchanged(async()=>{
  await assert.rejects(service.approve(args(admin,{...approval(current),optionId:foreign.options[0].id})),e=>e.status===409);
  await assert.rejects(service.approve(args(admin,{...approval(current),expectedRevision:current.revision-1})),e=>e.status===409&&e.code==='STALE_REVISION');
 });});
 await t.test('customer adjustment invalidates the admin old selection',async()=>{
  current=await service.adjust(args(owner,{expectedRevision:current.revision,reason:'TEST/DEMO replace selected design before approval'}));
  await unchanged(async()=>{await assert.rejects(service.approve(args(admin,{expectedRevision:current.revision,batchId:oldBatch,optionId:oldSample,selectionId:oldSelection})),e=>e.status===409);});
 });
 await t.test('replacement batch does not permit approval of old sample',async()=>{
  current=await service.publishDemo(args(admin,{expectedRevision:current.revision}));
  current=await service.select(args(owner,{expectedRevision:current.revision,batchId:current.batch.id,optionId:current.options[0].id}));
  await unchanged(async()=>{await assert.rejects(service.approve(args(admin,{...approval(current),batchId:oldBatch,optionId:oldSample,selectionId:oldSelection})),e=>e.status===409&&e.code==='STALE_BATCH');});
 });
 await t.test('selecting the same option again via another choice invalidates old selection event ID',async()=>{
  selectionAtCurrentBatch=approval(current);const option=current.selectedOptionId;
  current=await service.select(args(owner,{expectedRevision:current.revision,batchId:current.batch.id,optionId:current.options[1].id}));
  current=await service.select(args(owner,{expectedRevision:current.revision,batchId:current.batch.id,optionId:option}));
  assert.notEqual(current.selectionId,selectionAtCurrentBatch.selectionId);
  await unchanged(async()=>{await assert.rejects(service.approve(args(admin,{...approval(current),selectionId:selectionAtCurrentBatch.selectionId})),e=>e.status===409&&e.code==='STALE_SELECTION');});
 });
 await t.test('approval event insert failure rolls back fully',async()=>{await injectedRollback(/^INSERT INTO handmade_workflow_events/);});
 await t.test('checkpoint failure rolls back approval event and projection',async()=>{await injectedRollback(/^UPDATE handmade_workflows/);});
 await t.test('failure before commit rolls back verified approval',async()=>{await injectedRollback(/^COMMIT$/);});
 await t.test('valid admin approval persists exact selection, actor, time, checkpoint and audit',async()=>{
  approvalInput=approval(current);approvalKey=tag+'_approve';
  current=await service.approve(args(admin,approvalInput,approvalKey));
  assert.equal(current.phase,'shop_approved');assert.equal(current.shopConfirmed,true);assert.equal(current.revision,approvalInput.expectedRevision+1);
  assert.equal(current.confirmedSample.id,approvalInput.optionId);assert.equal(current.confirmedSample.batchId,approvalInput.batchId);assert.equal(current.confirmedSample.selectionId,approvalInput.selectionId);assert.equal(current.confirmedSample.confirmedBy,String(admin.id));
  const [workflows]=await db.query('SELECT * FROM handmade_workflows WHERE custom_request_id=?',[requestId]);
  const [events]=await db.query("SELECT * FROM handmade_workflow_events WHERE custom_request_id=? AND event_type='SHOP_APPROVE_SAMPLE'",[requestId]);
  assert.equal(events.length,1);const w=workflows[0],e=events[0],workflow=decode(w.workflow_json),proof=decode(w.evidence_json).shop_decisions[0];
  assert.equal(w.phase,'shop_approved');assert.equal(workflow.phase,w.phase);assert.equal(workflow.revision,w.revision);
  assert.equal(String(workflow.shop_decision_id),String(e.id));assert.equal(String(e.actor_user_id),String(admin.id));assert.equal(e.actor_kind,'admin');
  assert.equal(String(e.selection_event_id),approvalInput.selectionId);assert.equal(e.selection_event_type,'SELECT_SAMPLE');assert.equal(String(e.ai_option_id),approvalInput.optionId);
  assert.equal(e.recorded_at,sqlUtc(proof.confirmed_at));assert.equal(proof.confirmed_at,current.confirmedSample.confirmedAt);assert.equal(String(proof.id),String(e.id));
  assert.equal(String(proof.selection_id),approvalInput.selectionId);assert.equal(proof.decision,'approved');approvalAudit=e;
 });
 await t.test('same key retry does not duplicate approval or change timestamp',async()=>{await unchanged(async()=>{
  const retry=await service.approve(args(admin,approvalInput,approvalKey));assert.equal(retry.replayed,true);assert.equal(retry.confirmedSample.decisionId,String(approvalAudit.id));assert.equal(retry.confirmedSample.confirmedAt,current.confirmedSample.confirmedAt);
 });});
 await t.test('same key changed selection conflicts',async()=>{await unchanged(async()=>{await assert.rejects(service.approve(args(admin,{...approvalInput,selectionId:oldSelection},approvalKey)),e=>e.status===409&&e.code==='IDEMPOTENCY_CONFLICT');});});
 await t.test('different key cannot approve twice even using fresh revision',async()=>{await unchanged(async()=>{await assert.rejects(service.approve(args(admin,approval(current))),e=>e.status===409&&e.code==='SAMPLE_NOT_AWAITING_APPROVAL');});});
 await t.test('loader adapter and read API distinguish shop approval from quote acceptance or order',async()=>{
  const result=await readHandmadeStatus(db,{requestId,actor:owner});assert.equal(result.phase,'shop_approved');assert.equal(result.featureEnabled,false);assert.equal(result.writesEnabled,false);
  const loaded=await loadHandmadeSnapshot(db,{requestId,actor:owner,databaseTimeZone:'+00:00',v2Source:{table:'handmade_workflows'}});
  assert.equal(loaded.requiresReview,false);assert.equal(loaded.adaptation.state.quotes.length,0);assert.equal(loaded.adaptation.state.order,null);assert.equal(loaded.adaptation.state.receipts.length,0);
  const view=await service.list({actor:owner,requestId});assert.equal(view.confirmedSample.confirmedBy,String(admin.id));
 });
 const secret='TEST_ONLY_5D4_APPROVAL_JWT',sandbox={module:{exports:{}},process:{env:{JWT_SECRET:secret}},require:n=>{assert.equal(n,'jsonwebtoken');return jwt;}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/middleware/authMiddleware'),'utf8'),sandbox);
 const app=express();app.use(express.json({limit:'12kb'}));app.use('/api/custom-requests',createHandmadeV2TestRouter({authenticate:sandbox.module.exports.verifyToken,designService:service}));app.use((_q,r)=>r.status(404).json({code:'NOT_FOUND'}));
 let listeners=0;
 async function request(method,url,body,who=owner,key=crypto.randomUUID()){
  const original=net.Server.prototype.listen;net.Server.prototype.listen=function(){listeners++;throw Error('No listening');};
  try{
   const chunks=[],socket=new Duplex({read(){},write(c,_e,cb){chunks.push(Buffer.from(c));cb();}});
   const req=new http.IncomingMessage(socket);req.method=method;req.url=url;req.httpVersion='1.1';req.httpVersionMajor=1;req.httpVersionMinor=1;req.headers={host:'harness.invalid','idempotency-key':key};
   if(who)req.headers.authorization='Bearer '+jwt.sign(who,secret,{expiresIn:'5m'});
   const payload=body===undefined?null:Buffer.from(JSON.stringify(body));if(payload){req.headers['content-type']='application/json';req.headers['content-length']=String(payload.length);}
   const res=new http.ServerResponse(req);res.assignSocket(socket);
   return await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.destroy();reject(Error('API timeout'));},8000);res.once('error',reject);res.once('finish',()=>{clearTimeout(timer);try{const raw=Buffer.concat(chunks).toString('utf8');resolve({status:res.statusCode,body:JSON.parse(raw.slice(raw.indexOf('\r\n\r\n')+4))});}catch(e){reject(e);}finally{socket.destroy();}});app.handle(req,res);if(payload)req.push(payload);req.complete=true;req.push(null);});
  }finally{net.Server.prototype.listen=original;}
 }
 let apiView,apiRequest;
 await t.test('5D.2 POST creation and retry still work through extended router',async()=>{
  const url='/api/custom-requests/v2',key=tag+'_api_create';
  const created=await request('POST',url,description,owner,key);assert.equal(created.status,201);apiRequest=created.body.data.requestId;newIds.push(apiRequest);
  const retry=await request('POST',url,description,owner,key);assert.equal(retry.status,200);assert.equal(retry.body.data.requestId,apiRequest);
 });
 await t.test('5D.3 publish view and customer select still work through extended router',async()=>{
  const prefix='/api/custom-requests/v2/';
  const batch=await request('POST',prefix+'admin/'+apiRequest+'/demo-batches',{expectedRevision:1},admin);assert.equal(batch.status,200);
  const list=await request('GET',prefix+apiRequest+'/options');assert.equal(list.status,200);assert.equal(list.body.data.options.length,3);
  const v=list.body.data,selected=await request('POST',prefix+apiRequest+'/options/'+v.options[0].id+'/select',{expectedRevision:v.revision,batchId:v.batch.id});
  assert.equal(selected.status,200);apiView=selected.body.data;assert.equal(apiView.phase,'shop_review');
 });
 const approvalUrl=()=>'/api/custom-requests/v2/admin/'+apiRequest+'/options/'+apiView.selectedOptionId+'/approve';
 await t.test('Express JWT denies anonymous customer and forged admin',async()=>{
  const payload=approval(apiView);
  assert.equal((await request('POST',approvalUrl(),payload,null)).status,401);
  assert.equal((await request('POST',approvalUrl(),payload,owner)).status,403);
  assert.equal((await request('POST',approvalUrl(),payload,{...owner,role:'admin'})).status,403);
 });
 await t.test('Express admin approves and retry adds no audit event',async()=>{
  const payload=approval(apiView),key=tag+'_api_approve';
  const r=await request('POST',approvalUrl(),payload,admin,key);assert.equal(r.status,200);assert.equal(r.body.data.phase,'shop_approved');assert.equal(r.body.data.confirmedSample.confirmedBy,String(admin.id));
  const before=await rows();const retry=await request('POST',approvalUrl(),payload,admin,key);assert.equal(retry.status,200);assert.equal(retry.body.data.replayed,true);assert.deepEqual(await rows(),before);assert.equal(listeners,0);
 });
 await t.test('legacy cannot be approved or converted by test API',async()=>{
  const [legacy]=await db.query("SELECT id FROM custom_requests WHERE request_code LIKE 'TEST_5C_%_legacy' ORDER BY id DESC LIMIT 1");
  await unchanged(async()=>{await assert.rejects(service.approve({actor:admin,requestId:legacy[0].id,input:approvalInput,idempotencyKey:tag+'_legacy'}),e=>e.status===409);});
 });
 await t.test('all earlier rows preserved; no quotations orders payments or proposals',async()=>{
  const after=await rows();
  for(const table of tables){
   const key=table==='handmade_workflows'?'custom_request_id':'id',ids=new Set(baseline[table].map(r=>String(r[key])));
   assert.deepEqual(after[table].filter(r=>ids.has(String(r[key]))),baseline[table]);
   if(!['custom_requests','handmade_workflows','handmade_workflow_events','handmade_ai_batches','handmade_ai_options'].includes(table))assert.deepEqual(after[table],baseline[table]);
  }
  console.log(JSON.stringify({testOnly:true,port:identity.port,newRequestIds:newIds,requestsAdded:after.custom_requests.length-baseline.custom_requests.length,batchesAdded:after.handmade_ai_batches.length-baseline.handmade_ai_batches.length,optionsAdded:after.handmade_ai_options.length-baseline.handmade_ai_options.length,eventsAdded:after.handmade_workflow_events.length-baseline.handmade_workflow_events.length,priorRowsUnchanged:true,quotationOrderPaymentCreated:0,httpListeners:listeners}));
 });
 }finally{await db.close();}
});
