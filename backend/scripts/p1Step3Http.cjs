// Uses ORIGINAL Express controllers/routes against a verified migrated clone ONLY.
const fs=require('fs'),path=require('path'),assert=require('assert/strict'),crypto=require('crypto');
const {connect,capture,restore}=require('./rehearseP1Migration.cjs');
const express=require('express'),multer=require('multer'),bcrypt=require('bcrypt');
const PROJECT=path.resolve(__dirname,'../..'),ROOT='D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb';
const database='p1_rehearsal_1793298681894',directory=ROOT+'/evidence/p1-step3-'+Date.now();fs.mkdirSync(directory,{recursive:true});
process.env.JWT_SECRET=crypto.randomBytes(48).toString('hex');process.env.HANDMADE_V2_ENABLED='false';process.env.HANDMADE_TEST_UPLOAD_ROOT=ROOT+'/website-uploads';
const env={HANDMADE_COMBINED_ENABLED:'true',HANDMADE_COMBINED_SCHEMA_VERIFIED:'true'},openDb=()=>connect(database);
let connections=new Set();
const pool={async execute(sql,p=[]){const db=await openDb();try{return await db.query(sql,p)}finally{await db.close()}},async query(sql,p=[]){return this.execute(sql,p)},async getConnection(){const db=await openDb();connections.add(db);let released=false;return {query:(s,p)=>db.query(s,p),execute:(s,p)=>db.query(s,p),beginTransaction:()=>db.query('START TRANSACTION'),commit:()=>db.query('COMMIT'),rollback:()=>db.query('ROLLBACK'),release:()=>{if(!released){released=true;connections.delete(db);db.close().catch(()=>{})}}}}};
// Injection before importing controllers: the live database module is NEVER evaluated.
const databaseModule=require.resolve('../src/config/database');require.cache[databaseModule]={id:databaseModule,filename:databaseModule,loaded:true,exports:pool};
const app=express();app.use(require('cors')({origin:'http://127.0.0.1:5174'}));app.use(express.json());
const uploadRoot=ROOT+'/website-uploads';app.use('/uploads',express.static(uploadRoot));
const parse=multer({storage:multer.memoryStorage(),limits:{files:5,fileSize:5*1024*1024}}).array('images',5);
async function resolveSamples(req){assert(req.files?.length);return Promise.all(req.files.map(async f=>{assert(require('../src/utils/imageValidation').validateImageContent(f.buffer,f.mimetype,f.originalname));const hash=crypto.createHash('sha256').update(f.buffer).digest('hex'),name='combined-'+hash+'.png',folder=uploadRoot+'/design-samples';fs.mkdirSync(folder,{recursive:true});const target=folder+'/'+name;if(!fs.existsSync(target))fs.writeFileSync(target,f.buffer,{flag:'wx'});assert.equal(crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex'),hash);return {id:'upload:'+hash,imageUrl:'/uploads/design-samples/'+name,verified:true}}))}
app.use('/api/auth',require('../src/routes/authRoutes'));
app.get('/api/custom-requests/create-mode',require('../src/middleware/authMiddleware').verifyToken,(_q,r)=>r.json({success:true,data:{mode:'v2'}}));
app.use('/api/custom-requests',require('../src/routes/handmadeCombinedTestRoutes').createCombinedTestRouter({env,repository:require('../src/repositories/handmadeCombinedRepository').createCombinedRepository({env,openDb,uploadRoot}),createRequest:require('../src/services/handmadeCombinedCreate').createCombinedRequestService({env,openDb,uploadRoot}),resolveSamples,upload:parse,requestUpload:parse}));
app.use('/api/custom-requests',require('../src/routes/customRequestRoutes'));
app.use('/api/orders',require('../src/routes/orderRoutes'));
app.use((err,_q,res,_next)=>res.status(500).json({success:false,code:err.code||'TEST_ERROR'}));
async function serveExisting(){
 const info=JSON.parse(fs.readFileSync(ROOT+'/evidence/p1-step3-1793299072539/http-result.json','utf8'));
 assert.equal(info.database,database);assert.equal(info.passed,true);assert.equal(info.requestId,'3');
 let server,vite;try{
  server=await new Promise((resolve,reject)=>{const s=app.listen(3001,'127.0.0.1',()=>resolve(s));s.on('error',reject)});
  const {createServer}=await import(require('node:url').pathToFileURL(PROJECT+'/frontend/node_modules/vite/dist/node/index.js').href);
  vite=await createServer({root:PROJECT+'/frontend',cacheDir:directory+'/vite-browser-cache',define:{'import.meta.env.VITE_API_URL':JSON.stringify('http://127.0.0.1:3001/api'),'import.meta.env.VITE_HANDMADE_TEST_COMBINED':JSON.stringify('true'),'import.meta.env.VITE_HANDMADE_TEST_CREATE_V2':JSON.stringify('true')},server:{host:'127.0.0.1',port:5174,strictPort:true}});
  await vite.listen();console.log(JSON.stringify({serving:true,frontend:'http://127.0.0.1:5174',backend:'http://127.0.0.1:3001',database,requestId:info.requestId,orderId:info.orderId}));
  await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve)});
 }finally{if(vite)await vite.close();if(server)await new Promise(r=>server.close(r))}
}
async function main(){let db=await openDb(),server,vite;const result={database,port:13306,checks:[]};
 const password=crypto.randomBytes(24).toString('base64url'),actors={};
 try{
 const original=require('dotenv').parse(fs.readFileSync(PROJECT+'/backend/.env'));assert.equal(original.DB_NAME,'handmade_shop');assert.equal(Number(original.DB_PORT||3306),3306);
 const source=await require('mysql2/promise').createConnection({host:original.DB_HOST,port:3306,database:'handmade_shop',user:original.DB_USER,password:original.DB_PASSWORD,multipleStatements:false});
 try{assert.equal(source.connection.stream.remotePort,3306);const [identity]=await source.query('SELECT DATABASE() AS db,@@port AS port');assert.equal(identity[0].db,'handmade_shop');assert.equal(Number(identity[0].port),3306);const [available]=await db.query('SHOW TABLES');const existing=new Set(available.map(r=>Object.values(r)[0]));const [names]=await source.query("SHOW FULL TABLES WHERE Table_type='BASE TABLE'");const missing=[];for(const row of names){const name=Object.values(row)[0];assert.match(name,/^[A-Za-z][A-Za-z0-9_]*$/);if(!existing.has(name)){const [ddl]=await source.query('SHOW CREATE TABLE `'+name+'`');missing.push({name,ddl:ddl[0]['Create Table'].replace(/ AUTO_INCREMENT=\d+/g,''),rows:[]})}}await restore(db,{tables:missing});result.additionalSchemaTables=missing.map(t=>t.name)}finally{await source.end()}
 const snapshot=JSON.stringify(await capture(db,database));fs.writeFileSync(directory+'/before.json',snapshot);fs.writeFileSync(directory+'/before.json.sha256',crypto.createHash('sha256').update(snapshot).digest('hex'));const hash=await bcrypt.hash(password,10);for(const [id,role]of [[1,'customer'],[2,'admin'],[3,'customer']]){const [u]=await db.query('SELECT email FROM users WHERE id=?',[id]);assert(u[0].email.endsWith('@p1.invalid'));await db.query('UPDATE users SET password=? WHERE id=?',[hash,id]);actors[id]={email:u[0].email,role}}
 await db.close();db=null;server=await new Promise((resolve,reject)=>{const s=app.listen(3001,'127.0.0.1',()=>resolve(s));s.on('error',reject)});
 async function http(label,method,url,body,token,expected=200,key){const headers={};if(token)headers.Authorization='Bearer '+token;if(key)headers['Idempotency-Key']=key;if(body&&!(body instanceof FormData)){headers['Content-Type']='application/json';body=JSON.stringify(body)}const r=await fetch('http://127.0.0.1:3001/api'+url,{method,headers,body});const data=await r.json();assert.equal(r.status,expected,label+': '+JSON.stringify(data));result.checks.push({label,status:r.status});return data}
 for(const id of [1,2,3])actors[id].token=(await http('JWT login '+actors[id].role+' '+id,'POST','/auth/login',{email:actors[id].email,password})).token;
 const token=actors[1].token,admin=actors[2].token,other=actors[3].token;
 await http('No JWT denied','GET','/custom-requests/v2/1/combined',null,null,401);
 const form=()=>{const f=new FormData();for(const [k,v]of Object.entries({product_type:'Túi len',title:'HTTP acceptance '+Date.now(),description:'Synthetic HTTP acceptance request for handmade.',color:'Xanh',size:'20cm',quantity:'2',expected_budget:'400000',desired_date:''}))f.append(k,v);return f};
 const createPayload=form(),key='P1_STEP3_CREATE_'+Date.now();const created=await http('Create request','POST','/custom-requests/v2/requests',createPayload,token,201,key),id=created.data.requestId;result.requestId=id;
 const again=await http('Create retry','POST','/custom-requests/v2/requests',createPayload,token,200,key);assert.equal(again.data.requestId,id);
 await http('Other customer read denied','GET','/custom-requests/v2/'+id+'/combined',null,other,404);
 await http('Customer cannot offer','POST','/custom-requests/v2/admin/'+id+'/combined-offer',{},token,403);
 const bytes=fs.readFileSync(PROJECT+'/frontend/public/images/about-finished-products.png');
 function offer(revision){const f=new FormData();f.append('expectedRevision',revision);f.append('pricing',JSON.stringify({baseUnitPrice:'150000.01',additionalUnitCost:'0',additionalCostNote:'',quantity:2,shippingFee:'25000.25',completionDays:7,expiresAt:null,note:'Shop sample, no AI call'}));f.append('images',new Blob([bytes],{type:'image/png'}),'sample.png');return f}
 await http('Admin sample and quote','POST','/custom-requests/v2/admin/'+id+'/combined-offer',offer(0),admin,200,'P1_STEP3_OFFER1_'+Date.now());
 await http('Customer revision','POST','/custom-requests/v2/'+id+'/combined-revision',{expectedRevision:1,input:{offerVersion:1,reason:'Please revise handle'}},token,200,'P1_STEP3_REVISE_'+Date.now());
 const offered=await http('Replacement sample quote','POST','/custom-requests/v2/admin/'+id+'/combined-offer',offer(2),admin,200,'P1_STEP3_OFFER2_'+Date.now());const sampleId=offered.data.state.offer.samples[0].id;
 const confirm={expectedRevision:3,input:{offerVersion:2,sampleId,delivery:{receiver_name:'HTTP Synthetic',receiver_phone:'0900000000',shipping_address:'Synthetic shipping address',accept_terms:true}}},confirmKey='P1_STEP3_CONFIRM_'+Date.now();
 await http('Old offer rejected','POST','/custom-requests/v2/'+id+'/combined-confirm',{...confirm,input:{...confirm.input,offerVersion:1}},token,409,'P1_STEP3_OLD_OFFER_'+Date.now());
 await http('Foreign confirmation denied','POST','/custom-requests/v2/'+id+'/combined-confirm',confirm,other,404,confirmKey);
 const confirmed=await Promise.all([http('Confirm concurrent A','POST','/custom-requests/v2/'+id+'/combined-confirm',confirm,token,200,confirmKey),http('Confirm concurrent B','POST','/custom-requests/v2/'+id+'/combined-confirm',confirm,token,200,confirmKey)]);const orderId=confirmed[0].data.state.orderId;assert.equal(confirmed[1].data.state.orderId,orderId);result.orderId=orderId;
 await http('Customer order detail','GET','/orders/'+orderId,null,token);await http('Admin order detail','GET','/orders/admin/'+orderId,null,admin);await http('Other order denied','GET','/orders/'+orderId,null,other,404);
 const deposit={payment_scope:'deposit',amount:'150000.00',expected_paid_amount:'0.00',confirmation_key:'P1_STEP3_DEPOSIT_'+Date.now()},balance={payment_scope:'balance',amount:'175000.27',expected_paid_amount:'150000.00',confirmation_key:'P1_STEP3_BALANCE_'+Date.now()},pay='/orders/admin/'+orderId+'/payment/confirm';
 await http('Customer payment denied','PATCH',pay,deposit,token,403);await http('Balance before deposit denied','PATCH',pay,balance,admin,409);
 await Promise.all([http('Deposit A','PATCH',pay,deposit,admin),http('Deposit retry B','PATCH',pay,deposit,admin)]);
 await http('Deposit replay','PATCH',pay,deposit,admin);await Promise.all([http('Balance A','PATCH',pay,balance,admin),http('Balance retry B','PATCH',pay,balance,admin)]);
 await http('Balance replay','PATCH',pay,balance,admin);await http('Excess receipt denied','PATCH',pay,{...balance,confirmation_key:'P1_STEP3_EXCESS_'+Date.now()},admin,409);
 const read=await http('Read after full payment','GET','/custom-requests/v2/'+id+'/combined',null,token);assert.equal(read.data.state.payment.collected,'325000.27');
 db=await openDb();assert.equal((await db.query('SELECT id FROM orders WHERE custom_request_id=?',[id]))[0].length,1);assert.equal((await db.query('SELECT id FROM payments WHERE order_id=?',[orderId]))[0].length,2);await db.close();db=null;
 result.passed=true;fs.writeFileSync(directory+'/http-result.json',JSON.stringify(result,null,2));fs.writeFileSync(directory+'/browser.private.json',JSON.stringify({password,actors:Object.fromEntries(Object.entries(actors).map(([id,a])=>[id,{email:a.email,role:a.role}])),requestId:id,orderId}));
 console.log(JSON.stringify({passed:true,checks:result.checks.length,requestId:id,orderId,directory}));
 if(process.argv.includes('--serve')){const {createServer}=await import(require('node:url').pathToFileURL(PROJECT+'/frontend/node_modules/vite/dist/node/index.js').href);vite=await createServer({root:PROJECT+'/frontend',cacheDir:directory+'/vite-cache',define:{'import.meta.env.VITE_API_URL':JSON.stringify('http://127.0.0.1:3001/api'),'import.meta.env.VITE_HANDMADE_TEST_COMBINED':JSON.stringify('true'),'import.meta.env.VITE_HANDMADE_TEST_CREATE_V2':JSON.stringify('true')},server:{host:'127.0.0.1',port:5174,strictPort:true}});await vite.listen();console.log('Original frontend served on isolated port 5174; original 5173 untouched');await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve)})}
 }catch(e){result.passed=false;result.error={code:e.code||e.name,message:e.message};fs.writeFileSync(directory+'/http-result.json',JSON.stringify(result,null,2));console.log(JSON.stringify({passed:false,error:result.error,directory}));process.exitCode=1}finally{if(db)await db.close();for(const c of connections)await c.close().catch(()=>{});if(vite)await vite.close();if(server)await new Promise(r=>server.close(r))}}
if(require.main===module){if(process.argv.includes('--serve-existing'))serveExisting().catch(e=>{console.error(JSON.stringify({serving:false,code:e.code||e.name}));process.exitCode=1});else main()}

