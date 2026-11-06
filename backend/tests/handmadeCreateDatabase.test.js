
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),vm=require('node:vm'),http=require('node:http'),net=require('node:net'),{Duplex}=require('node:stream');
const express=require('express'),jwt=require('jsonwebtoken');
const {openTestDb}=require('../scripts/lib/handmadeTestDb');
const {createHandmadeRequestService}=require('../src/services/handmadeCreateService');
const {readHandmadeStatus}=require('../src/services/handmadeReadService');
const {createHandmadeV2TestRouter}=require('../src/routes/handmadeV2TestRoutes');
const {resolveHandmadeAccess}=require('../src/services/handmadeActivation');
const {loadHandmadeSnapshot}=require('../src/services/handmadeReadLoader');
const {POLICY,sqlUtc}=require('../src/services/handmadeTimestampPolicy');
const tables=['users','custom_requests','custom_request_images','design_samples','design_revisions','quotations','orders','order_items','payments','handmade_workflows','handmade_workflow_events','handmade_ai_batches','handmade_ai_options','handmade_proposals'];
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const decode=value=>typeof value==='string'?JSON.parse(value):value;
test('5D.2 guarded MariaDB test instance only',{skip:process.env.RUN_HANDMADE_5D2_TESTS!=='yes'},async t=>{
 const db=await openTestDb(),identity=await db.verify(),tag='TEST_5D2_'+crypto.randomBytes(8).toString('hex'),newIds=[];
 async function rows(){const result={};for(const table of tables){const [r]=await db.query('SELECT * FROM '+table+' ORDER BY '+(table==='handmade_workflows'?'custom_request_id':'id'));result[table]=r;}return result;}
 const baseline=await rows(),baselineDigest=digest(baseline);
 const [users]=await db.query("SELECT id,role FROM users WHERE role='customer' AND full_name LIKE 'TEST_5C_%' ORDER BY id DESC LIMIT 2");
 assert.equal(users.length,2);const actor={id:users[0].id,role:'customer'},other={id:users[1].id,role:'customer'};
 const input={title:'TEST/DEMO '+tag,description:'TEST/DEMO synthetic Handmade request; no real customer information.'};
 const create=createHandmadeRequestService();let first;
 try{
 await t.test('guard confirms exact isolated identity',()=>{assert.equal(identity.port,13306);assert.equal(identity.database_name,'handmade_shop_test');assert.match(identity.datadir,/instance_20261027_93f745bb[\\/]data[\\/]?$/);});
 await t.test('valid creation atomically creates request workflow and initial audit',async()=>{
  first=await create({actor,input,idempotencyKey:tag+'_valid'});newIds.push(first.requestId);
  assert.equal(first.replayed,false);assert.equal(first.workflow.classification,'v2');assert.equal(first.workflow.phase,'awaiting_samples');assert.equal(first.workflow.revision,1);assert.equal(first.workflow.progress.steps.length,8);assert.equal(first.workflow.featureEnabled,false);
  const [w]=await db.query('SELECT * FROM handmade_workflows WHERE custom_request_id=?',[first.requestId]);const [e]=await db.query('SELECT * FROM handmade_workflow_events WHERE custom_request_id=?',[first.requestId]);
  assert.equal(w.length,1);assert.equal(e.length,1);assert.equal(decode(w[0].workflow_json).timestamp_policy,POLICY);assert.equal(decode(e[0].evidence_json).timestamp_policy,POLICY);assert.equal(w[0].initialized_at,sqlUtc(decode(w[0].workflow_json).initialized_at));assert.equal(e[0].recorded_at,w[0].initialized_at);
 });
 await t.test('retry same key same input returns same request without duplicate event',async()=>{
  const before=await rows(),retry=await create({actor,input,idempotencyKey:tag+'_valid'});
  assert.equal(retry.replayed,true);assert.equal(retry.requestId,first.requestId);assert.equal(digest(await rows()),digest(before));
 });
 await t.test('retry key with changed input rejected without writes',async()=>{
  const before=await rows();await assert.rejects(create({actor,input:{...input,description:input.description+' Changed.'},idempotencyKey:tag+'_valid'}),e=>e.status===409);assert.equal(digest(await rows()),digest(before));
 });
 for(const [name,payload,status]of[
  ['anonymous',{actor:null,input,idempotencyKey:tag+'_anon'},401],
  ['invalid input',{actor,input:{title:'x',description:'short'},idempotencyKey:tag+'_invalid'},400],
  ['forged owner',{actor,input:{...input,user_id:other.id},idempotencyKey:tag+'_spoof'},400],
  ['forged admin claim',{actor:{...actor,role:'admin'},input,idempotencyKey:tag+'_admin'},403]]) {
  await t.test(name+' rejected without data changes',async()=>{const before=await rows();await assert.rejects(create(payload),e=>e.status===status);assert.equal(digest(await rows()),digest(before));});
 }
 for(const [label,match]of[['after request insert',/^INSERT INTO handmade_workflows/],['after workflow insert',/^INSERT INTO handmade_workflow_events/],['after audit before commit',/^COMMIT$/]]){
  await t.test('rollback '+label,async()=>{
   const before=await rows();let injected=false;
   const broken=createHandmadeRequestService({openDb:async()=>{const conn=await openTestDb();return {verify:()=>conn.verify(),close:()=>conn.close(),execute:(...args)=>conn.execute(...args),query:async(sql,p)=>{if(match.test(sql)){injected=true;throw Error('TEST_DEMO_INJECTED_FAILURE');}return conn.query(sql,p);}};}});
   await assert.rejects(broken({actor,input,idempotencyKey:tag+'_'+label.replaceAll(' ','_')}),e=>e.status===503);assert.equal(injected,true);assert.equal(digest(await rows()),digest(before));
  });
 }
 await t.test('new UTC registration reads without caller timezone and rejects conflicts',async()=>{
  const r=await readHandmadeStatus(db,{requestId:first.requestId,actor});assert.equal(r.classification,'v2');
  assert.equal((await readHandmadeStatus(db,{requestId:first.requestId,actor,databaseTimeZone:'+07:00'})).requiresReview,true);
  const loaded=await loadHandmadeSnapshot(db,{requestId:first.requestId,actor,databaseTimeZone:'+00:00',v2Source:{table:'handmade_workflows'}});assert.equal(loaded.requiresReview,false);assert.equal(loaded.adaptation.state.phase,'awaiting_samples');
 });
 await t.test('unmarked 5C data still requires explicit timezone and legacy stays legacy',async()=>{
  const [v]=await db.query("SELECT id,user_id FROM custom_requests WHERE request_code LIKE 'TEST_5C_%_main' ORDER BY id DESC LIMIT 1");
  const a={id:v[0].user_id,role:'customer'};
  assert.equal((await readHandmadeStatus(db,{requestId:v[0].id,actor:a})).requiresReview,true);
  assert.equal((await readHandmadeStatus(db,{requestId:v[0].id,actor:a,databaseTimeZone:'+00:00'})).classification,'v2');
  const [legacy]=await db.query("SELECT id,user_id FROM custom_requests WHERE request_code LIKE 'TEST_5C_%_legacy' ORDER BY id DESC LIMIT 1");
  const r=await readHandmadeStatus(db,{requestId:legacy[0].id,actor:{id:legacy[0].user_id,role:'customer'}});
  assert.equal(r.classification,'legacy');assert.equal(r.legacyAllowed,true);
  const [request]=await db.query('SELECT * FROM custom_requests WHERE id=?',[first.requestId]);
  const access=await resolveHandmadeAccess(db,request[0],actor,{databaseTimeZone:'+00:00',env:{}});assert.equal(access.legacy_allowed,false);assert.equal(access.writes_enabled,false);
 });
 const secret='TEST_ONLY_5D2_API_NOT_PRODUCTION';
 const sandbox={module:{exports:{}},require:name=>{assert.equal(name,'jsonwebtoken');return jwt;},process:{env:{JWT_SECRET:secret}}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/middleware/authMiddleware'),'utf8'),sandbox);
 const app=express();app.use(express.json({limit:'8kb'}));app.use('/api/custom-requests',createHandmadeV2TestRouter({authenticate:sandbox.module.exports.verifyToken,createRequest:create}));
 let listenerAttempts=0;
 async function post(body,who=actor,key=tag+'_api'){
  const original=net.Server.prototype.listen;net.Server.prototype.listen=function(){listenerAttempts++;throw Error('No listening allowed');};
  try{
   const chunks=[],socket=new Duplex({read(){},write(c,_e,cb){chunks.push(Buffer.from(c));cb();}});
   const req=new http.IncomingMessage(socket);req.method='POST';req.url='/api/custom-requests/v2';req.httpVersion='1.1';req.httpVersionMajor=1;req.httpVersionMinor=1;
   const payload=Buffer.from(JSON.stringify(body));req.headers={host:'harness.invalid','content-type':'application/json','content-length':String(payload.length),'idempotency-key':key};
   if(who)req.headers.authorization='Bearer '+jwt.sign(who,secret,{expiresIn:'5m'});
   const res=new http.ServerResponse(req);res.assignSocket(socket);
   return await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.destroy();reject(Error('API timeout'));},8000);res.once('error',reject);res.once('finish',()=>{clearTimeout(timer);try{const s=Buffer.concat(chunks).toString('utf8');resolve({status:res.statusCode,body:JSON.parse(s.slice(s.indexOf('\r\n\r\n')+4))});}catch(e){reject(e);}finally{socket.destroy();}});app.handle(req,res);req.push(payload);req.complete=true;req.push(null);});
  }finally{net.Server.prototype.listen=original;}
 }
 await t.test('Express JWT real SQL creates and replays without public HTTP listener',async()=>{
  const r=await post(input);assert.equal(r.status,201);newIds.push(r.body.data.requestId);assert.equal(r.body.data.workflow.phase,'awaiting_samples');
  const retry=await post(input);assert.equal(retry.status,200);assert.equal(retry.body.data.requestId,r.body.data.requestId);assert.equal(listenerAttempts,0);
 });
 await t.test('API rejects anonymous and client owner injection',async()=>{assert.equal((await post(input,null)).status,401);assert.equal((await post({...input,user_id:other.id})).status,400);});
 await t.test('all baseline rows unchanged; only new request workflow audit allowed',async()=>{
  const after=await rows();const oldOnly={};for(const table of tables){const ids=new Set(baseline[table].map(r=>String(table==='handmade_workflows'?r.custom_request_id:r.id)));oldOnly[table]=after[table].filter(r=>ids.has(String(table==='handmade_workflows'?r.custom_request_id:r.id)));
   if(!['custom_requests','handmade_workflows','handmade_workflow_events'].includes(table))assert.deepEqual(after[table],baseline[table]);
  }assert.equal(digest(oldOnly),baselineDigest);
  assert.equal(after.custom_requests.length-baseline.custom_requests.length,2);assert.equal(after.handmade_workflows.length-baseline.handmade_workflows.length,2);assert.equal(after.handmade_workflow_events.length-baseline.handmade_workflow_events.length,2);
 });
 console.log(JSON.stringify({testOnly:true,port:identity.port,database:identity.database_name,newRequestIds:newIds,baselinePreserved:true,ordersCreated:0,paymentsCreated:0,httpListeners:listenerAttempts}));
 }finally{await db.close();}
});

test('5D.2 marked UTC GET controller uses backend policy without caller timezone',{skip:process.env.RUN_HANDMADE_5D2_TESTS!=='yes'},async()=>{
 const db=await openTestDb();
 try{
 const [requests]=await db.query("SELECT id,user_id FROM custom_requests WHERE request_code LIKE 'TEST_5D2_%' ORDER BY id DESC LIMIT 1");assert.equal(requests.length,1);
 const request=requests[0],secret='TEST_ONLY_5D2_READ_CONTROLLER';
 const auth={module:{exports:{}},process:{env:{JWT_SECRET:secret}},require:name=>{assert.equal(name,'jsonwebtoken');return jwt;}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/middleware/authMiddleware'),'utf8'),auth);
 const controller={module:{exports:{}},require:name=>{if(name==='../config/database')return db;if(name==='../services/handmadeReadService')return {readHandmadeStatus};throw Error('Unexpected dependency');}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/controllers/handmadeReadController'),'utf8'),controller);
 const app=express();app.get('/api/custom-requests/:id/workflow-status',auth.module.exports.verifyToken,(q,r,n)=>Promise.resolve(controller.module.exports.getReadStatus(q,r,n)));
 const original=net.Server.prototype.listen;let attempts=0;net.Server.prototype.listen=function(){attempts++;throw Error('No listener');};
 try{
 const chunks=[],socket=new Duplex({read(){},write(c,_e,cb){chunks.push(Buffer.from(c));cb();}});
 const req=new http.IncomingMessage(socket);req.method='GET';req.url='/api/custom-requests/'+request.id+'/workflow-status';req.httpVersion='1.1';req.httpVersionMajor=1;req.httpVersionMinor=1;
 req.headers={host:'harness.invalid',authorization:'Bearer '+jwt.sign({id:request.user_id,role:'customer'},secret,{expiresIn:'5m'})};
 const res=new http.ServerResponse(req);res.assignSocket(socket);
 const result=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.destroy();reject(Error('GET timeout'));},8000);res.once('finish',()=>{clearTimeout(timer);try{const raw=Buffer.concat(chunks).toString('utf8');resolve({status:res.statusCode,body:JSON.parse(raw.slice(raw.indexOf('\r\n\r\n')+4))});}catch(e){reject(e);}finally{socket.destroy();}});app.handle(req,res);req.complete=true;req.push(null);});
 assert.equal(result.status,200);assert.equal(result.body.data.classification,'v2');assert.equal(result.body.data.phase,'awaiting_samples');assert.equal(result.body.data.requiresReview,false);assert.equal(result.body.data.writesEnabled,false);assert.equal(attempts,0);assert.equal(db.writes,0);
 }finally{net.Server.prototype.listen=original;}
 }finally{await db.close();}
});
