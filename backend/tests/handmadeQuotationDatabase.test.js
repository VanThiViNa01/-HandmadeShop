
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),vm=require('node:vm'),http=require('node:http'),net=require('node:net'),{Duplex}=require('node:stream');
const express=require('express'),jwt=require('jsonwebtoken');
const {openTestDb}=require('../scripts/lib/handmadeTestDb');
const {createHandmadeRequestService}=require('../src/services/handmadeCreateService');
const {createHandmadeDesignService}=require('../src/services/handmadeDesignService');
const {createHandmadeV2TestRouter}=require('../src/routes/handmadeV2TestRoutes');
const {readHandmadeStatus}=require('../src/services/handmadeReadService');
const decode=v=>typeof v==='string'?JSON.parse(v):v;
const tables=['users','custom_requests','custom_request_images','design_samples','design_revisions','quotations','orders','order_items','payments','handmade_workflows','handmade_workflow_events','handmade_ai_batches','handmade_ai_options','handmade_proposals'];
test('5D.5 guarded official quotation integration',{skip:process.env.RUN_HANDMADE_5D5_TESTS!=='yes'},async t=>{
 const db=await openTestDb(),identity=await db.verify(),tag='TEST_5D5_'+crypto.randomBytes(7).toString('hex');
 const rows=async()=>{const result={};for(const table of tables){const [r]=await db.query('SELECT * FROM '+table+' ORDER BY '+(table==='handmade_workflows'?'custom_request_id':'id'));result[table]=r;}return result;};
 const baseline=await rows(),service=createHandmadeDesignService(),create=createHandmadeRequestService(),newIds=[];
 const [customers]=await db.query("SELECT id,role FROM users WHERE role='customer' AND full_name LIKE 'TEST_5C_%' ORDER BY id DESC LIMIT 2");
 const [admins]=await db.query("SELECT id,role FROM users WHERE role='admin' AND full_name LIKE 'TEST_5C_%' ORDER BY id DESC LIMIT 1");
 assert.equal(customers.length,2);assert.equal(admins.length,1);
 const owner={id:customers[0].id,role:'customer'},other={id:customers[1].id,role:'customer'},admin={id:admins[0].id,role:'admin'};
 const input={baseUnitPrice:'100000.10',additionalUnitCost:'5000.20',additionalCostNote:'TEST/DEMO decoration per item',quantity:2,shippingFee:'30000.40',completionDays:7,note:'TEST/DEMO official quote',expiresAt:null};
 const base=v=>({...input,expectedRevision:v.revision,batchId:v.batch.id,optionId:v.selectedOptionId,selectionId:v.selectionId,approvalId:v.confirmedSample?.decisionId});
 const args=(v,actor,data,key=crypto.randomUUID())=>({actor,requestId:v.requestId,input:data,idempotencyKey:key});
 const decision=v=>({expectedRevision:v.revision,quoteId:v.quotation.id,quoteVersion:v.quotation.version});
 let main,rejected,expired,sentInput,quoteKey,acceptedRaw,expireTime;
 async function unchanged(fn){const b=await rows();await fn();assert.deepEqual(await rows(),b);}
 async function fixture(name,actor,approve=true){
  const id=(await create({actor,input:{title:'TEST/DEMO quote '+name,description:'TEST/DEMO official quotation validation fixture; no real customer data.'},idempotencyKey:tag+'_'+name})).requestId;
  newIds.push(id);let v=await service.publishDemo({actor:admin,requestId:id,input:{expectedRevision:1},idempotencyKey:tag+'_'+name+'_batch'});
  v=await service.select(args(v,actor,{expectedRevision:v.revision,batchId:v.batch.id,optionId:v.options[0].id}));
  if(approve)v=await service.approve(args(v,admin,{expectedRevision:v.revision,batchId:v.batch.id,optionId:v.selectedOptionId,selectionId:v.selectionId}));
  return v;
 }
 async function failMutation(v,method,data,pattern){
  let injected=false;const bad=createHandmadeDesignService({openDb:async()=>{const c=await openTestDb();return {verify:()=>c.verify(),close:()=>c.close(),execute:(...a)=>c.execute(...a),query:async(sql,p)=>{if(pattern.test(sql)){injected=true;throw Error('TEST_DEMO_QUOTE_ROLLBACK');}return c.query(sql,p);}};}});
  await unchanged(async()=>{await assert.rejects(bad[method](args(v,method==='sendQuote'?admin:owner,data)),e=>e.status===503);assert.equal(injected,true);});
 }
 const secret='TEST_ONLY_5D5_QUOTE_JWT',sandbox={module:{exports:{}},process:{env:{JWT_SECRET:secret}},require:n=>{assert.equal(n,'jsonwebtoken');return jwt;}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/middleware/authMiddleware'),'utf8'),sandbox);
 const app=express();app.use(express.json({limit:'12kb'}));app.use('/api/custom-requests',createHandmadeV2TestRouter({authenticate:sandbox.module.exports.verifyToken,designService:service}));app.use((_q,r)=>r.status(404).json({code:'NOT_FOUND'}));
 let listeners=0;
 async function request(method,url,body,who=owner,key=crypto.randomUUID()){
  const original=net.Server.prototype.listen;net.Server.prototype.listen=function(){listeners++;throw Error('No HTTP listener');};
  try{
   const chunks=[],socket=new Duplex({read(){},write(c,_e,cb){chunks.push(Buffer.from(c));cb();}});
   const req=new http.IncomingMessage(socket);req.method=method;req.url=url;req.httpVersion='1.1';req.httpVersionMajor=1;req.httpVersionMinor=1;req.headers={host:'harness.invalid','idempotency-key':key};
   if(who)req.headers.authorization='Bearer '+jwt.sign(who,secret,{expiresIn:'5m'});
   const payload=body===undefined?null:Buffer.from(JSON.stringify(body));if(payload){req.headers['content-type']='application/json';req.headers['content-length']=String(payload.length);}
   const res=new http.ServerResponse(req);res.assignSocket(socket);
   return await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.destroy();reject(Error('API timeout'));},8000);res.once('error',reject);res.once('finish',()=>{clearTimeout(timer);try{const raw=Buffer.concat(chunks).toString('utf8');resolve({status:res.statusCode,body:JSON.parse(raw.slice(raw.indexOf('\r\n\r\n')+4))});}catch(e){reject(e);}finally{socket.destroy();}});app.handle(req,res);if(payload)req.push(payload);req.complete=true;req.push(null);});
  }finally{net.Server.prototype.listen=original;}
 }
 const listUrl=v=>'/api/custom-requests/v2/'+v.requestId+'/quotations';
 const sendUrl=v=>'/api/custom-requests/v2/admin/'+v.requestId+'/quotations';
 const decideUrl=(v,action)=>listUrl(v)+'/'+v.quotation.id+'/'+action;
 try{
 await t.test('guard schema and quote constraints verified before writes',async()=>{
  assert.equal(identity.port,13306);assert.equal(identity.database_name,'handmade_shop_test');
  const [r]=await db.query("SELECT TABLE_NAME,COLUMN_NAME,DATA_TYPE,NUMERIC_PRECISION,NUMERIC_SCALE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='quotations' AND COLUMN_NAME IN ('unit_price','shipping_fee','total_amount')");
  assert.equal(r.length,3);assert.ok(r.every(x=>x.DATA_TYPE==='decimal'&&x.NUMERIC_PRECISION===12&&x.NUMERIC_SCALE===2));
 });
 await t.test('cannot quote before shop approval',async()=>{
  main=await fixture('main',owner,false);
  await unchanged(async()=>{await assert.rejects(service.sendQuote(args(main,admin,{...base(main),approvalId:999999})),e=>e.status===409&&e.code==='SHOP_APPROVAL_REQUIRED');});
  main=await service.approve(args(main,admin,{expectedRevision:main.revision,batchId:main.batch.id,optionId:main.selectedOptionId,selectionId:main.selectionId}));
  rejected=await fixture('rejection',other);expired=await fixture('expiry',owner);
 });
 await t.test('customer and forged admin cannot send quote',async()=>{await unchanged(async()=>{
  await assert.rejects(service.sendQuote(args(main,owner,base(main))),e=>e.status===403);
  await assert.rejects(service.sendQuote(args(main,{...owner,role:'admin'},base(main))),e=>e.status===403);
 });});
 await t.test('stale shop decision is rejected',async()=>{await unchanged(async()=>{await assert.rejects(service.sendQuote(args(main,admin,{...base(main),approvalId:'999999'})),e=>e.status===409);});});
 for(const [name,pattern]of[['after quotation insert',/^INSERT INTO design_samples/],['after design insert',/^INSERT INTO handmade_proposals/],['after audit before checkpoint',/^UPDATE handmade_workflows/]]) {
  await t.test('send rollback '+name,async()=>{await failMutation(main,'sendQuote',base(main),pattern);});
 }
 await t.test('admin sends exact official quote linked to approved sample',async()=>{
  sentInput=base(main);quoteKey=tag+'_main_quote';
  main=await service.sendQuote(args(main,admin,sentInput,quoteKey));
  assert.equal(main.phase,'quote_sent');assert.equal(main.quotation.status,'sent');assert.equal(main.quotation.version,1);
  assert.equal(main.quotation.unitPrice,'105000.30');assert.equal(main.quotation.subtotal,'210000.60');assert.equal(main.quotation.shippingFee,'30000.40');assert.equal(main.quotation.total,'240001.00');
  assert.equal(main.quotation.approvalId,sentInput.approvalId);assert.equal(main.quotation.sampleId,sentInput.optionId);assert.equal(main.quotation.expiresAt,null);
  const [p]=await db.query('SELECT * FROM handmade_proposals WHERE custom_request_id=?',[main.requestId]);assert.equal(p.length,1);assert.equal(p[0].order_id,null);assert.equal(String(p[0].approval_event_id),sentInput.approvalId);
 });
 await t.test('send retry does not create quote design proposal or event twice',async()=>{await unchanged(async()=>{const r=await service.sendQuote(args(main,admin,sentInput,quoteKey));assert.equal(r.replayed,true);assert.equal(r.quotation.id,main.quotation.id);});});
 await t.test('same key changed price conflicts and second official quote is blocked',async()=>{await unchanged(async()=>{
  await assert.rejects(service.sendQuote(args(main,admin,{...sentInput,shippingFee:'1'},quoteKey)),e=>e.status===409&&e.code==='IDEMPOTENCY_CONFLICT');
  await assert.rejects(service.sendQuote(args(main,admin,base(main))),e=>e.status===409);
 });});
 await t.test('owner reads quote through Express JWT, others denied',async()=>{
  const r=await request('GET',listUrl(main));assert.equal(r.status,200);assert.equal(r.body.data.quotation.total,'240001.00');
  assert.equal((await request('GET',listUrl(main),undefined,other)).status,404);
  assert.equal((await request('GET',listUrl(main),undefined,null)).status,401);
 });
 await t.test('admin sends second customer quote through API',async()=>{
  const r=await request('POST',sendUrl(rejected),base(rejected),admin);assert.equal(r.status,200);rejected=r.body.data;assert.equal(rejected.phase,'quote_sent');
 });
 await t.test('accepting foreign request or noncurrent quote ID/version is blocked',async()=>{await unchanged(async()=>{
  await assert.rejects(service.acceptQuote(args(main,other,decision(main))),e=>e.status===404);
  await assert.rejects(service.acceptQuote(args(main,owner,{...decision(main),quoteId:rejected.quotation.id})),e=>e.status===409);
  await assert.rejects(service.acceptQuote(args(main,owner,{...decision(main),quoteVersion:2})),e=>e.status===409);
 });});
 for(const [name,pattern]of[['after status update',/^INSERT INTO handmade_workflow_events/],['after decision audit',/^UPDATE handmade_workflows/],['before commit',/^COMMIT$/]]) {
  await t.test('accept rollback '+name,async()=>{await failMutation(main,'acceptQuote',decision(main),pattern);});
 }
 let acceptInput,acceptKey;
 await t.test('customer accepts through API without creating order or payment',async()=>{
  acceptInput=decision(main);acceptKey=tag+'_accept';
  const [before]=await db.query('SELECT unit_price,quantity,shipping_fee,total_amount FROM quotations WHERE id=?',[main.quotation.id]);acceptedRaw=before;
  const r=await request('POST',decideUrl(main,'accept'),acceptInput,owner,acceptKey);assert.equal(r.status,200);main=r.body.data;assert.equal(main.phase,'quote_accepted');assert.equal(main.quotation.status,'accepted');assert.equal(main.quotation.canAccept,false);
  const [after]=await db.query('SELECT unit_price,quantity,shipping_fee,total_amount FROM quotations WHERE id=?',[main.quotation.id]);assert.deepEqual(after,acceptedRaw);
  const [orders]=await db.query('SELECT id FROM orders WHERE custom_request_id=?',[main.requestId]);assert.equal(orders.length,0);
 });
 await t.test('accept retry stable; new key or changed prices cannot reconfirm',async()=>{await unchanged(async()=>{
  const r=await service.acceptQuote(args(main,owner,acceptInput,acceptKey));assert.equal(r.replayed,true);
  await assert.rejects(service.acceptQuote(args(main,owner,decision(main))),e=>e.status===409);
  await assert.rejects(service.sendQuote(args(main,admin,{...base(main),baseUnitPrice:'1'})),e=>e.status===409);
  assert.equal((await request('POST',decideUrl(main,'accept'),{...decision(main),total:'1'})).status,400);
 });});
 await t.test('reject rollback is atomic',async()=>{
  const input={...decision(rejected),reason:'TEST/DEMO rejection feedback'};
  let triggered=false;const bad=createHandmadeDesignService({openDb:async()=>{const c=await openTestDb();return {verify:()=>c.verify(),close:()=>c.close(),execute:(...a)=>c.execute(...a),query:async(s,p)=>{if(/^UPDATE handmade_workflows/.test(s)){triggered=true;throw Error('TEST_ROLLBACK');}return c.query(s,p);}};}});
  await unchanged(async()=>{await assert.rejects(bad.rejectQuote(args(rejected,other,input)),e=>e.status===503);assert.equal(triggered,true);});
 });
 await t.test('customer rejects with reason and safe retry',async()=>{
  const input={...decision(rejected),reason:'TEST/DEMO budget not suitable'},key=tag+'_reject',url=decideUrl(rejected,'reject');
  const r=await request('POST',url,input,other,key);assert.equal(r.status,200);rejected=r.body.data;assert.equal(rejected.phase,'rejected');assert.equal(rejected.quotation.status,'rejected');
  await unchanged(async()=>{const retry=await request('POST',url,input,other,key);assert.equal(retry.status,200);assert.equal(retry.body.data.replayed,true);});
 });
 await t.test('expired quote cannot be accepted; expiry clock is injected without system changes',async()=>{
  expireTime=new Date(Date.now()+3600000).toISOString();
  expired=await service.sendQuote(args(expired,admin,{...base(expired),expiresAt:expireTime}));
  const future=createHandmadeDesignService({clock:()=>new Date(Date.parse(expireTime)+1000)});
  const view=await future.list({actor:owner,requestId:expired.requestId});assert.equal(view.quotation.expired,true);assert.equal(view.quotation.canAccept,false);
  await unchanged(async()=>{await assert.rejects(future.acceptQuote(args(expired,owner,decision(expired))),e=>e.status===409&&e.code==='QUOTATION_EXPIRED');});
 });
 await t.test('accepted quote remains accepted when retried after an arbitrary later clock',async()=>{
  const future=createHandmadeDesignService({clock:()=>new Date(Date.parse(expireTime)+100000)});
  await unchanged(async()=>{const r=await future.acceptQuote(args(main,owner,acceptInput,acceptKey));assert.equal(r.replayed,true);assert.equal(r.phase,'quote_accepted');});
 });
 await t.test('read backend checks immutable price against SEND_QUOTATION audit',async()=>{
  const bad=createHandmadeDesignService({openDb:async()=>{const c=await openTestDb();const q=async(sql,p)=>{const r=await c.query(sql,p);if(/FROM\s+\x60?quotations\x60?/i.test(sql)&&!sql.includes('information_schema'))for(const row of r[0])if(String(row.id)===main.quotation.id){row.unit_price='1.00';row.total_amount='30002.40';}return r;};return {verify:()=>c.verify(),query:q,execute:q,close:()=>c.close()};}});
  await assert.rejects(bad.list({actor:owner,requestId:main.requestId}),e=>[409,503].includes(e.status));
 });
 await t.test('legacy still protected; no create-order or payment endpoint added',async()=>{
  const [legacy]=await db.query("SELECT id FROM custom_requests WHERE request_code LIKE 'TEST_5C_%_legacy' ORDER BY id DESC LIMIT 1");
  await unchanged(async()=>{await assert.rejects(service.sendQuote({actor:admin,requestId:legacy[0].id,input:sentInput,idempotencyKey:tag+'_legacy'}),e=>e.status===409);});
  assert.equal((await request('POST',listUrl(main)+'/create-order',{})).status,404);assert.equal(listeners,0);
  assert.equal((await readHandmadeStatus(db,{requestId:main.requestId,actor:owner})).featureEnabled,false);
 });
 await t.test('all previous rows unchanged and no orders or payments created',async()=>{
  const after=await rows();
  const allowed=['custom_requests','handmade_workflows','handmade_workflow_events','handmade_ai_batches','handmade_ai_options','quotations','design_samples','handmade_proposals'];
  for(const table of tables){const pk=table==='handmade_workflows'?'custom_request_id':'id',ids=new Set(baseline[table].map(r=>String(r[pk])));assert.deepEqual(after[table].filter(r=>ids.has(String(r[pk]))),baseline[table]);if(!allowed.includes(table))assert.deepEqual(after[table],baseline[table]);}
  console.log(JSON.stringify({testOnly:true,port:13306,newRequestIds:newIds,requestsAdded:after.custom_requests.length-baseline.custom_requests.length,quotesAdded:after.quotations.length-baseline.quotations.length,proposalsAdded:after.handmade_proposals.length-baseline.handmade_proposals.length,designsAdded:after.design_samples.length-baseline.design_samples.length,batchesAdded:after.handmade_ai_batches.length-baseline.handmade_ai_batches.length,optionsAdded:after.handmade_ai_options.length-baseline.handmade_ai_options.length,eventsAdded:after.handmade_workflow_events.length-baseline.handmade_workflow_events.length,priorRowsUnchanged:true,ordersCreated:0,paymentsCreated:0,httpListeners:listeners}));
 });
 }finally{await db.close();}
});
