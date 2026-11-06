
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),vm=require('node:vm'),http=require('node:http'),net=require('node:net'),{Duplex}=require('node:stream');
const express=require('express'),jwt=require('jsonwebtoken');
const {openTestDb}=require('../scripts/lib/handmadeTestDb');
const {createHandmadeRequestService}=require('../src/services/handmadeCreateService');
const {createHandmadeDesignService}=require('../src/services/handmadeDesignService');
const {createHandmadeV2TestRouter}=require('../src/routes/handmadeV2TestRoutes');
const tables=['users','custom_requests','custom_request_images','design_samples','design_revisions','quotations','orders','order_items','payments','handmade_workflows','handmade_workflow_events','handmade_ai_batches','handmade_ai_options','handmade_proposals'];
const decode=v=>typeof v==='string'?JSON.parse(v):v;
test('5D.3 guarded design workflow integration',{skip:process.env.RUN_HANDMADE_5D3_TESTS!=='yes'},async t=>{
 const db=await openTestDb(),identity=await db.verify(),tag='TEST_5D3_'+crypto.randomBytes(7).toString('hex');
 const rows=async()=>{const result={};for(const table of tables){const [r]=await db.query('SELECT * FROM '+table+' ORDER BY '+(table==='handmade_workflows'?'custom_request_id':'id'));result[table]=r;}return result;};
 const before=await rows(),service=createHandmadeDesignService(),create=createHandmadeRequestService();
 const [customers]=await db.query("SELECT id,role FROM users WHERE role='customer' AND full_name LIKE 'TEST_5C_%' ORDER BY id DESC LIMIT 2");
 const [admins]=await db.query("SELECT id,role FROM users WHERE role='admin' AND full_name LIKE 'TEST_5C_%' ORDER BY id DESC LIMIT 1");
 assert.equal(customers.length,2);assert.equal(admins.length,1);
 const owner={id:customers[0].id,role:'customer'},other={id:customers[1].id,role:'customer'},admin={id:admins[0].id,role:'admin'};
 let requestId,foreignId,current,foreign,batchOne,selectionInput,selectionKey,oldAudit;
 const args=(actor,input,key=crypto.randomUUID())=>({actor,requestId,input,idempotencyKey:key});
 async function unchanged(fn){const a=await rows();await fn();assert.deepEqual(await rows(),a);}
 async function broken(match,action,input){
 let injected=false;const bad=createHandmadeDesignService({openDb:async()=>{const c=await openTestDb();return {verify:()=>c.verify(),close:()=>c.close(),execute:(...a)=>c.execute(...a),query:async(sql,p)=>{if(match.test(sql)){injected=true;throw Error('TEST_DEMO_ROLLBACK');}return c.query(sql,p);}};}});
 await unchanged(async()=>{await assert.rejects(bad[action](args(action==='publishDemo'?admin:owner,input)),e=>e.status===503);assert.equal(injected,true);});
 }
 try{
 await t.test('guard and schema constraints verified before fixture writes',async()=>{
  assert.equal(identity.port,13306);assert.equal(identity.database_name,'handmade_shop_test');
  const [meta]=await db.query("SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('handmade_workflows','handmade_workflow_events','handmade_ai_batches','handmade_ai_options','handmade_proposals')");
  assert.equal(meta.length,5);assert.ok(meta.every(r=>r.ENGINE==='InnoDB'));
  const [indices]=await db.query("SELECT TABLE_NAME,INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('handmade_ai_options','handmade_ai_batches','handmade_workflow_events') AND NON_UNIQUE=0");
  for(const index of ['uq_ho_number','uq_hb_attempt','uq_he_revision','uq_he_key'])assert.ok(indices.some(r=>r.INDEX_NAME===index));
 });
 await t.test('create two synthetic V2 requests via existing 5D.2 service',async()=>{
  const input={title:'TEST/DEMO designs '+tag,description:'TEST/DEMO synthetic design selection and adjustment fixture.'};
  requestId=(await create({actor:owner,input,idempotencyKey:tag+'_owner'})).requestId;
  foreignId=(await create({actor:other,input,idempotencyKey:tag+'_other'})).requestId;
  current=await service.list({actor:owner,requestId});assert.equal(current.phase,'awaiting_samples');assert.equal(current.options.length,0);
 });
 await t.test('partial batch failure rolls back batch and options',async()=>{await broken(/^INSERT INTO handmade_ai_options/,'publishDemo',{expectedRevision:current.revision});});
 const publishKey=tag+'_publish1';
 await t.test('admin publishes exactly three labelled DEMO designs atomically',async()=>{
  current=await service.publishDemo(args(admin,{expectedRevision:1},publishKey));batchOne=current.batch.id;
  assert.equal(current.phase,'choosing_sample');assert.equal(current.options.length,3);assert.equal(current.aiCalled,false);
  assert.ok(current.options.every(o=>o.source==='DEMO'&&o.description.includes('DEMO')&&o.status==='available'));
  assert.equal(current.shopConfirmed,false);
 });
 await t.test('publish retry reuses batch and adds no audit',async()=>{await unchanged(async()=>{const r=await service.publishDemo(args(admin,{expectedRevision:1},publishKey));assert.equal(r.replayed,true);assert.equal(r.batch.id,batchOne);});});
 await t.test('second batch cannot be published without adjustment',async()=>{await unchanged(async()=>{await assert.rejects(service.publishDemo(args(admin,{expectedRevision:current.revision})),e=>e.status===409);});});
 await t.test('customer cannot publish or spoof an admin identity',async()=>{
  await unchanged(async()=>{await assert.rejects(service.publishDemo(args(owner,{expectedRevision:current.revision})),e=>e.status===403);
   await assert.rejects(service.publishDemo(args({...owner,role:'admin'},{expectedRevision:current.revision})),e=>e.status===403);});
 });
 await t.test('foreign request cannot be read or selected',async()=>{
  await assert.rejects(service.list({actor:other,requestId}),e=>e.status===404);
  await unchanged(async()=>{await assert.rejects(service.select(args(other,{expectedRevision:current.revision,batchId:batchOne,optionId:current.options[0].id})),e=>e.status===404);});
 });
 await t.test('create another customers batch for cross-request checks',async()=>{
  foreign=await service.publishDemo({actor:admin,requestId:foreignId,input:{expectedRevision:1},idempotencyKey:tag+'_foreign_batch'});assert.equal(foreign.options.length,3);
 });
 await t.test('option from another request is rejected despite supplied current batch ID',async()=>{await unchanged(async()=>{await assert.rejects(service.select(args(owner,{expectedRevision:current.revision,batchId:batchOne,optionId:foreign.options[0].id})),e=>e.status===409);});});
 await t.test('selection event failure restores selected_at and checkpoint',async()=>{await broken(/^INSERT INTO handmade_workflow_events/,'select',{expectedRevision:current.revision,batchId:batchOne,optionId:current.options[0].id});});
 await t.test('adjustment checkpoint failure rolls back event and feedback',async()=>{await broken(/^UPDATE handmade_workflows/,'adjust',{expectedRevision:current.revision,reason:'TEST/DEMO rollback feedback'});});
 await t.test('customer selects one sample; shop approval remains separate',async()=>{
  selectionInput={expectedRevision:current.revision,batchId:batchOne,optionId:current.options[0].id};selectionKey=tag+'_select1';
  current=await service.select(args(owner,selectionInput,selectionKey));assert.equal(current.phase,'shop_review');assert.equal(current.shopConfirmed,false);assert.equal(current.options.filter(o=>o.status==='selected').length,1);
  const [events]=await db.query('SELECT * FROM handmade_workflow_events WHERE custom_request_id=? ORDER BY revision',[requestId]);oldAudit=events;
 });
 await t.test('selection retry does not add a second selection event',async()=>{await unchanged(async()=>{const r=await service.select(args(owner,selectionInput,selectionKey));assert.equal(r.replayed,true);assert.equal(r.selectedOptionId,selectionInput.optionId);});});
 await t.test('retry key with changed option conflicts',async()=>{await unchanged(async()=>{await assert.rejects(service.select(args(owner,{...selectionInput,optionId:current.options[1].id},selectionKey)),e=>e.status===409&&e.code==='IDEMPOTENCY_CONFLICT');});});
 await t.test('two choices submitted with same revision leave exactly one current selection',async()=>{
  const revision=current.revision;
  current=await service.select(args(owner,{expectedRevision:revision,batchId:batchOne,optionId:current.options[1].id}));
  await assert.rejects(service.select(args(owner,{expectedRevision:revision,batchId:batchOne,optionId:current.options[2].id})),e=>e.status===409&&e.code==='STALE_REVISION');
  assert.equal(current.options.filter(o=>o.status==='selected').length,1);
  const [selected]=await db.query('SELECT id FROM handmade_ai_options WHERE custom_request_id=? AND selected_at IS NOT NULL',[requestId]);assert.equal(selected.length,1);
 });
 await t.test('new key cannot create a no-op duplicate selection',async()=>{await unchanged(async()=>{await assert.rejects(service.select(args(owner,{expectedRevision:current.revision,batchId:batchOne,optionId:current.selectedOptionId})),e=>e.status===409&&e.code==='ALREADY_SELECTED');});});
 let adjustInput,adjustKey;
 await t.test('adjustment preserves feedback history and invalidates current batch',async()=>{
  adjustInput={expectedRevision:current.revision,reason:'TEST/DEMO please change the color to blue'};adjustKey=tag+'_adjust1';
  current=await service.adjust(args(owner,adjustInput,adjustKey));assert.equal(current.phase,'awaiting_samples');assert.equal(current.batch,null);assert.equal(current.options.length,0);assert.equal(current.selectedOptionId,null);assert.equal(current.adjustments[0].reason,adjustInput.reason);
  const [batches]=await db.query('SELECT id FROM handmade_ai_batches WHERE custom_request_id=?',[requestId]);assert.equal(batches.length,1);
  const [feedback]=await db.query("SELECT evidence_json FROM handmade_workflow_events WHERE custom_request_id=? AND event_type='REQUEST_ADJUSTMENT'",[requestId]);assert.equal(decode(feedback[0].evidence_json).payload.reason,adjustInput.reason);
 });
 await t.test('adjustment retry adds no duplicate feedback',async()=>{await unchanged(async()=>{const r=await service.adjust(args(owner,adjustInput,adjustKey));assert.equal(r.replayed,true);assert.equal(r.adjustments.length,1);});});
 await t.test('old batch cannot be selected while waiting for replacements',async()=>{await unchanged(async()=>{await assert.rejects(service.select(args(owner,{expectedRevision:current.revision,batchId:batchOne,optionId:selectionInput.optionId})),e=>e.status===409&&e.code==='STALE_BATCH');});});
 await t.test('replacement batch keeps old batch and selection history',async()=>{
  current=await service.publishDemo(args(admin,{expectedRevision:current.revision}));assert.notEqual(current.batch.id,batchOne);assert.equal(current.options.length,3);
  const [batches]=await db.query('SELECT id FROM handmade_ai_batches WHERE custom_request_id=?',[requestId]);assert.equal(batches.length,2);
  const [events]=await db.query('SELECT * FROM handmade_workflow_events WHERE custom_request_id=? ORDER BY revision',[requestId]);assert.deepEqual(events.slice(0,oldAudit.length),oldAudit);
 });
 await t.test('old option and old batch stay invalid after replacements',async()=>{await unchanged(async()=>{await assert.rejects(service.select(args(owner,{expectedRevision:current.revision,batchId:batchOne,optionId:selectionInput.optionId})),e=>e.status===409);
  await assert.rejects(service.select(args(owner,{expectedRevision:current.revision,batchId:current.batch.id,optionId:selectionInput.optionId})),e=>e.status===409);});});
 await t.test('checkpoint failure after choosing replacement rolls back all writes',async()=>{await broken(/^UPDATE handmade_workflows/,'select',{expectedRevision:current.revision,batchId:current.batch.id,optionId:current.options[0].id});});
 await t.test('legacy request remains independent and cannot be enrolled by design API',async()=>{
  const [legacy]=await db.query("SELECT id FROM custom_requests WHERE request_code LIKE 'TEST_5C_%_legacy' ORDER BY id DESC LIMIT 1");
  await unchanged(async()=>{await assert.rejects(service.publishDemo({actor:admin,requestId:legacy[0].id,input:{expectedRevision:1},idempotencyKey:tag+'_legacy'}),e=>e.status===409);});
 });
 const secret='TEST_ONLY_5D3_JWT_NOT_PRODUCTION',sandbox={module:{exports:{}},process:{env:{JWT_SECRET:secret}},require:n=>{assert.equal(n,'jsonwebtoken');return jwt;}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/middleware/authMiddleware'),'utf8'),sandbox);
 const app=express();app.use(express.json({limit:'12kb'}));app.use('/api/custom-requests',createHandmadeV2TestRouter({authenticate:sandbox.module.exports.verifyToken,designService:service}));app.use((_q,r)=>r.status(404).json({code:'NOT_FOUND'}));
 let listeners=0;
 async function request(method,url,body,actor=owner,key=crypto.randomUUID()){
  const oldListen=net.Server.prototype.listen;net.Server.prototype.listen=function(){listeners++;throw Error('No HTTP listener');};
  try{
   const chunks=[],socket=new Duplex({read(){},write(c,_e,cb){chunks.push(Buffer.from(c));cb();}});
   const req=new http.IncomingMessage(socket);req.method=method;req.url=url;req.httpVersion='1.1';req.httpVersionMajor=1;req.httpVersionMinor=1;req.headers={host:'harness.invalid','idempotency-key':key};
   if(actor)req.headers.authorization='Bearer '+jwt.sign(actor,secret,{expiresIn:'5m'});
   const payload=body===undefined?null:Buffer.from(JSON.stringify(body));if(payload){req.headers['content-type']='application/json';req.headers['content-length']=String(payload.length);}
   const res=new http.ServerResponse(req);res.assignSocket(socket);
   return await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.destroy();reject(Error('API timeout'));},8000);res.once('error',reject);res.once('finish',()=>{clearTimeout(timer);try{const raw=Buffer.concat(chunks).toString('utf8'),text=raw.slice(raw.indexOf('\r\n\r\n')+4);resolve({status:res.statusCode,headers:res.getHeaders(),body:String(res.getHeader('content-type')).includes('application/json')?JSON.parse(text):text});}catch(e){reject(e);}finally{socket.destroy();}});app.handle(req,res);if(payload)req.push(payload);req.complete=true;req.push(null);});
  }finally{net.Server.prototype.listen=oldListen;}
 }
 const prefix='/api/custom-requests/v2/'+requestId;
 await t.test('Express JWT lists exactly three current DEMO options',async()=>{const r=await request('GET',prefix+'/options');assert.equal(r.status,200);assert.equal(r.body.data.options.length,3);assert.equal(r.body.data.source,'DEMO');});
 await t.test('public DEMO SVG serves real image bytes without exposing request data',async()=>{const r=await request('GET',current.options[0].imageUrl,undefined,null);assert.equal(r.status,200);assert.match(r.headers['content-type'],/image\/svg\+xml/);assert.match(r.body,/<svg/);assert.match(r.body,/DEMO/);assert.equal((await request('GET','/api/custom-requests/v2/demo-assets/not-found.svg',undefined,null)).status,404);});
 await t.test('Express rejects anonymous, foreign owner and customer publishing',async()=>{
  assert.equal((await request('GET',prefix+'/options',undefined,null)).status,401);
  assert.equal((await request('GET',prefix+'/options',undefined,other)).status,404);
  assert.equal((await request('POST','/api/custom-requests/v2/admin/'+requestId+'/demo-batches',{expectedRevision:current.revision})).status,403);
 });
 await t.test('Express selects sample and replays exact retry',async()=>{
  const body={expectedRevision:current.revision,batchId:current.batch.id},key=tag+'_api_select',url=prefix+'/options/'+current.options[0].id+'/select';
  const r=await request('POST',url,body,owner,key);assert.equal(r.status,200);current=r.body.data;assert.equal(current.phase,'shop_review');assert.equal(current.shopConfirmed,false);
  const [events]=await db.query('SELECT id FROM handmade_workflow_events WHERE custom_request_id=?',[requestId]);
  const retry=await request('POST',url,body,owner,key);assert.equal(retry.status,200);assert.equal(retry.body.data.replayed,true);
  const [after]=await db.query('SELECT id FROM handmade_workflow_events WHERE custom_request_id=?',[requestId]);assert.deepEqual(after,events);
 });
 await t.test('Express adjustment records feedback',async()=>{
  const r=await request('POST',prefix+'/adjustments',{expectedRevision:current.revision,reason:'TEST/DEMO API feedback for a softer handle'});
  assert.equal(r.status,200);current=r.body.data;assert.equal(current.phase,'awaiting_samples');assert.equal(current.adjustments.length,2);
 });
 await t.test('Express admin can publish new batch while forged admin is denied',async()=>{
  const url='/api/custom-requests/v2/admin/'+requestId+'/demo-batches',body={expectedRevision:current.revision};
  assert.equal((await request('POST',url,body,{...owner,role:'admin'})).status,403);
  const r=await request('POST',url,body,admin);assert.equal(r.status,200);current=r.body.data;assert.equal(current.options.length,3);assert.equal(listeners,0);
 });
 await t.test('all pre-existing rows untouched; no quotations orders payments or proposals created',async()=>{
  const after=await rows();
  for(const table of tables){
   const key=table==='handmade_workflows'?'custom_request_id':'id',oldIds=new Set(before[table].map(r=>String(r[key])));
   assert.deepEqual(after[table].filter(r=>oldIds.has(String(r[key]))),before[table]);
   if(!['custom_requests','handmade_workflows','handmade_workflow_events','handmade_ai_batches','handmade_ai_options'].includes(table))assert.deepEqual(after[table],before[table]);
  }
  assert.equal(after.custom_requests.length-before.custom_requests.length,2);
  console.log(JSON.stringify({testOnly:true,port:identity.port,newRequestIds:[requestId,foreignId],batchDelta:after.handmade_ai_batches.length-before.handmade_ai_batches.length,optionDelta:after.handmade_ai_options.length-before.handmade_ai_options.length,eventDelta:after.handmade_workflow_events.length-before.handmade_workflow_events.length,legacyPreserved:true,ordersCreated:0,paymentsCreated:0,quotationsCreated:0,httpListeners:listeners}));
 });
 }finally{await db.close();}
});
