
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net'),{Duplex}=require('node:stream'),jwt=require('jsonwebtoken'),express=require('express');
const {createHandmadeDemoApp,DEMO_PASSWORD}=require('../scripts/handmadeDemoApp');
const {ROOT}=require('../scripts/lib/handmadeTestDb');
const accounts=[{id:7,role:'customer',login:'khach-a',name:'Khách DEMO A',dbName:'TEST_WEB_DEMO_A'},{id:8,role:'customer',login:'khach-b',name:'Khách DEMO B',dbName:'TEST_WEB_DEMO_B'},{id:9,role:'admin',login:'admin-demo',name:'Admin DEMO',dbName:'TEST_WEB_DEMO_ADMIN'}];
const secret='UNIT_TEST_DEMO_SECRET_012345678901234567890';
const identity={port:13306,server_id:513306,version:'11.5.2-MariaDB',bind_address:'127.0.0.1',database_name:'handmade_shop_test',datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log'};
function fixture(patch={}){
 const calls=[],requests=[{id:1,user_id:7,title:'TEST A',status:'pending',created_at:'2026-10-29 01:00:00.000'},{id:2,user_id:8,title:'TEST B',status:'pending',created_at:'2026-10-29 01:00:00.000'},{id:99,user_id:16,title:'PREVIOUS_TEST'}];
 const query=async(sql,params=[])=>{
  calls.push(sql);assert.match(sql,/^SELECT /);let rows=[];
  if(sql.includes('information_schema'))rows=[];
  else if(sql.includes('FROM users'))rows=accounts.filter(a=>String(a.id)===String(params[0])).map(a=>({id:a.id,role:a.role,full_name:a.dbName}));
  else if(sql.includes('FROM custom_requests cr'))rows=requests.filter(r=>params.map(String).includes(String(r.user_id)));
  else if(sql.includes('FROM custom_requests')){
   rows=requests.filter(r=>String(r.id)===String(params[0]));
   if(sql.includes('user_id IN'))rows=rows.filter(r=>params.slice(1).map(String).includes(String(r.user_id)));
   if(sql.includes('AND user_id ='))rows=rows.filter(r=>String(r.user_id)===String(params[1]));
  }else throw Error('Unexpected SQL');
  return [structuredClone(rows),[]];
 };
 const openDb=async()=>({verify:async()=>({...identity,...patch}),query,execute:query,close:async()=>{}});
 const createRouter=()=>{const r=express.Router();r.post('/v2/:id/ping',(_q,s)=>s.json({success:true}));return r;};
 return {app:createHandmadeDemoApp({enabled:true,accounts,secret,openDb,createRouter}),calls};
}
async function request(app,method,url,body,{token,host='127.0.0.1:13307',origin}={}){
 const oldConnect=net.Socket.prototype.connect,oldListen=net.Server.prototype.listen;
 net.Socket.prototype.connect=function(){throw Error('No network');};net.Server.prototype.listen=function(){throw Error('No listener');};
 try{
 const chunks=[],socket=new Duplex({read(){},write(c,_e,cb){chunks.push(Buffer.from(c));cb();}});
 const req=new http.IncomingMessage(socket);req.method=method;req.url=url;req.httpVersion='1.1';req.httpVersionMajor=1;req.httpVersionMinor=1;req.headers={host};if(origin)req.headers.origin=origin;if(token)req.headers.authorization='Bearer '+token;
 const payload=body===undefined?null:Buffer.from(JSON.stringify(body));if(payload){req.headers['content-type']='application/json';req.headers['content-length']=String(payload.length);}
 const res=new http.ServerResponse(req);res.assignSocket(socket);
 return await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.destroy();reject(Error('Timeout'));},4000);res.once('finish',()=>{clearTimeout(timer);try{const raw=Buffer.concat(chunks).toString('utf8');resolve({status:res.statusCode,body:JSON.parse(raw.slice(raw.indexOf('\r\n\r\n')+4))});}catch(e){reject(e);}finally{socket.destroy();}});app.handle(req,res);if(payload)req.push(payload);req.complete=true;req.push(null);});
 }finally{net.Socket.prototype.connect=oldConnect;net.Server.prototype.listen=oldListen;}
}
const token=a=>jwt.sign({id:a.id,role:a.role},secret,{algorithm:'HS256',issuer:'len-nha-minh-demo',audience:'handmade-test-only',expiresIn:'5m'});
test('demo defaults OFF before any database operation',()=>{assert.throws(()=>createHandmadeDemoApp({accounts,secret}),/OFF/);});
test('wrong database identity fails closed',async()=>{const r=await request(fixture({port:3306}).app,'GET','/api/demo/status');assert.equal(r.status,503);});
test('host and cross origin are rejected before database reads',async()=>{const f=fixture();assert.equal((await request(f.app,'GET','/api/demo/status',undefined,{host:'localhost:13307'})).status,403);assert.equal((await request(f.app,'POST','/api/demo/login',{}, {origin:'http://evil.invalid'})).status,403);assert.equal(f.calls.length,0);});
test('login maps a synthetic account on backend; client role/id ignored',async()=>{const r=await request(fixture().app,'POST','/api/demo/login',{login:'khach-a',password:DEMO_PASSWORD,role:'admin',id:9});assert.equal(r.status,200);assert.equal(r.body.user.role,'customer');assert.equal(r.body.user.id,7);assert.equal(jwt.verify(r.body.token,secret).role,'customer');});
test('wrong demo password denied',async()=>{assert.equal((await request(fixture().app,'POST','/api/demo/login',{login:'admin-demo',password:'wrong'})).status,401);});
test('unsigned and production-style tokens cannot authenticate',async()=>{const f=fixture();assert.equal((await request(f.app,'GET','/api/demo/me')).status,401);assert.equal((await request(f.app,'GET','/api/demo/me',undefined,{token:jwt.sign({id:7,role:'customer'},secret)})).status,401);});
test('me is verified against backend account and DB role',async()=>{const r=await request(fixture().app,'GET','/api/demo/me',undefined,{token:token(accounts[0])});assert.equal(r.status,200);assert.equal(r.body.data.login,'khach-a');});
test('customer list contains only own requests',async()=>{const r=await request(fixture().app,'GET','/api/demo/requests',undefined,{token:token(accounts[0])});assert.equal(r.status,200);assert.deepEqual(r.body.data.map(r=>r.id),[1]);});
test('admin list only includes this demo accounts, never prior fixtures',async()=>{const r=await request(fixture().app,'GET','/api/demo/requests',undefined,{token:token(accounts[2])});assert.deepEqual(r.body.data.map(r=>r.id),[1,2]);});
test('customer cannot access another account or older fixture through writer',async()=>{const f=fixture(),opts={token:token(accounts[0])};assert.equal((await request(f.app,'POST','/api/custom-requests/v2/2/ping',{},opts)).status,404);assert.equal((await request(f.app,'POST','/api/custom-requests/v2/99/ping',{},opts)).status,404);});
test('missing metadata returns requiresReview read response, without mutation',async()=>{const f=fixture(),r=await request(f.app,'GET','/api/demo/requests/1',undefined,{token:token(accounts[0])});assert.equal(r.status,200);assert.equal(r.body.data.classification,'requiresReview');assert.equal(r.body.data.requiresReview,true);assert.equal(r.body.data.progress,null);assert.ok(f.calls.every(s=>s.startsWith('SELECT ')));});

const machine=require('../src/services/handmadeStateMachine');
test('progress current step comes from backend, not frontend status inference',()=>{
 let state=machine.createState({requestId:1,customerId:7}),at='2026-10-29T01:00:00.000Z';
 const go=(type,payload,actor,context={})=>{state=machine.transition(state,{type,payload,expectedRevision:state.revision},{actor,at,...context});};
 go('SUBMIT_REQUEST',{}, {id:7,role:'customer'});assert.equal(machine.getProgress(state).currentStep,2);
 go('AI_SAMPLES_READY',{}, {id:'DEMO_WORKER',role:'system'},{batch:{id:1,requestId:1,origin:'ai',status:'ready',options:[1,2,3].map(id=>({id,imageUrl:'/DEMO.svg'}))}});
 go('SELECT_SAMPLE',{sampleId:1},{id:7,role:'customer'});assert.equal(machine.getProgress(state).currentStep,3);
 go('SHOP_APPROVE_SAMPLE',{sampleId:1},{id:9,role:'admin'});
 go('SEND_QUOTATION',{sampleId:1,quoteId:1,unitPrice:'100000',quantity:1,shippingFee:'30000'},{id:9,role:'admin'});
 go('ACCEPT_QUOTATION',{quoteId:1},{id:7,role:'customer'});
 const p=machine.getProgress(state);assert.equal(p.currentStep,4);assert.equal(p.steps.length,8);assert.ok(p.steps.slice(0,3).every(s=>s.status==='completed'));assert.notEqual(p.steps[3].status,'completed');assert.ok(p.steps.slice(4).every(s=>s.status==='waiting'));assert.equal(p.amounts,null);
});
test('legacy progress remains requiresReview without fabricated payment progress',()=>{assert.equal(machine.getProgress({status:'quotation_confirmed'}).requiresReview,true);});
