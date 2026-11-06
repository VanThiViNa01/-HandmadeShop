// Explicit local DEMO runtime. Never imported by the production server.
const express = require('express'), jwt = require('jsonwebtoken'), path = require('node:path');
const { ROOT, openTestDb } = require('./lib/handmadeTestDb');
const { validateIdentity } = require('./verifyHandmadeTestInstance');
const { createHandmadeV2TestRouter } = require('../src/routes/handmadeV2TestRoutes');
const { createHandmadeDesignService } = require('../src/services/handmadeDesignService');
const { readHandmadeStatus } = require('../src/services/handmadeReadService');
const ORIGIN = 'http://127.0.0.1:13307', DEMO_PASSWORD = 'LENNHA-DEMO-ONLY';
const expected = { datadir:ROOT+'/data', basedir:ROOT+'/runtime', pid_file:ROOT+'/run/mariadb.pid', tmpdir:ROOT+'/tmp', log_error:ROOT+'/logs/mariadb-error.log' };
async function verified(openDb, fn) {
 const db=await openDb();try {validateIdentity(await db.verify(),expected,'handmade_shop_test');return await fn(db);}finally{await db.close();}
}
function createHandmadeDemoApp({enabled=false,accounts,secret,staticDir,openDb=openTestDb,createRouter=createHandmadeV2TestRouter}={}) {
 if(enabled!==true)throw Error('HANDMADE_DEMO_OFF');
 if(!Array.isArray(accounts)||accounts.length!==3||new Set(accounts.map(a=>a.id)).size!==3||new Set(accounts.map(a=>a.login)).size!==3||accounts.filter(a=>a.role==='customer').length!==2||accounts.filter(a=>a.role==='admin').length!==1||typeof secret!=='string'||secret.length<32)throw Error('Invalid demo accounts');
 const app=express(),design=createHandmadeDesignService(),customers=accounts.filter(a=>a.role==='customer').map(a=>a.id);
 app.disable('x-powered-by');
 app.use((req,res,next)=>{
  if(req.headers.host!=='127.0.0.1:13307'||(req.headers.origin&&req.headers.origin!==ORIGIN))return res.status(403).json({code:'DEMO_ORIGIN_ONLY',message:'Chỉ sử dụng địa chỉ DEMO loopback đã chốt.'});
  res.set('X-Content-Type-Options','nosniff');
  res.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'");
  next();
 });
 app.use(express.json({limit:'16kb'}));
 app.use('/api',async(_req,res,next)=>{res.set('Cache-Control','no-store');try{await verified(openDb,async()=>{});next();}catch{res.status(503).json({code:'DEMO_IDENTITY_FAILED',message:'Không xác minh được database thử nghiệm; thao tác đã khóa.'});}});
 async function auth(req,res,next){
  try {
   const token=req.headers.authorization?.startsWith('Bearer ')?req.headers.authorization.slice(7):null;
   if(!token)return res.status(401).json({code:'AUTH_REQUIRED',message:'Vui lòng đăng nhập tài khoản DEMO.'});
   const claim=jwt.verify(token,secret,{algorithms:['HS256'],issuer:'len-nha-minh-demo',audience:'handmade-test-only'});
   const account=accounts.find(a=>String(a.id)===String(claim.id)&&a.role===claim.role);
   if(!account)return res.status(403).json({code:'FORBIDDEN',message:'Tài khoản không thuộc phiên DEMO.'});
   const user=await verified(openDb,async db=>{const [r]=await db.query('SELECT id,role,full_name FROM users WHERE id=?',[account.id]);return r[0];});
   if(!user||user.role!==account.role||user.full_name!==account.dbName)return res.status(403).json({code:'FORBIDDEN',message:'Quyền DEMO không còn hợp lệ.'});
   req.user={id:account.id,role:account.role};req.demoAccount=account;next();
  }catch{res.status(401).json({code:'INVALID_TOKEN',message:'Phiên DEMO hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.'});}
 }
 app.get('/api/demo/status',(_req,res)=>res.json({success:true,data:{demo:true,database:'handmade_shop_test',port:13306,origin:ORIGIN,productionEnabled:false}}));
 app.get('/api/demo/accounts',(_req,res)=>res.json({success:true,data:accounts.map(({login,name,role})=>({login,name,role}))}));
 app.post('/api/demo/login',async(req,res)=>{
  const a=accounts.find(a=>a.login===req.body?.login);
  if(!a||req.body?.password!==DEMO_PASSWORD)return res.status(401).json({message:'Tài khoản hoặc mật khẩu DEMO không đúng.'});
  try {
   const valid=await verified(openDb,async db=>{const [r]=await db.query('SELECT id,role,full_name FROM users WHERE id=?',[a.id]);return r.length===1&&r[0].role===a.role&&r[0].full_name===a.dbName;});
   if(!valid)return res.status(403).json({message:'Quyền DEMO cần kiểm tra.'});
   const user={id:a.id,role:a.role,name:a.name,login:a.login};
   res.json({success:true,token:jwt.sign({id:a.id,role:a.role},secret,{algorithm:'HS256',issuer:'len-nha-minh-demo',audience:'handmade-test-only',expiresIn:'2h'}),user});
  }catch{res.status(503).json({message:'Không thể xác minh tài khoản DEMO.'});}
 });
 app.get('/api/demo/me',auth,(req,res)=>res.json({success:true,data:{id:req.user.id,role:req.user.role,name:req.demoAccount.name,login:req.demoAccount.login}}));
 async function scopedRequest(req,res,next){
  try {
   const id=req.params.id;
   if(!/^[1-9][0-9]*$/.test(String(id)))return res.status(400).json({message:'Mã yêu cầu không hợp lệ.'});
   const row=await verified(openDb,async db=>{const [r]=await db.query('SELECT id,user_id,request_code,title,description FROM custom_requests WHERE id=? AND user_id IN (?,?)',[id,...customers]);return r[0];});
   if(!row||(req.user.role==='customer'&&String(row.user_id)!==String(req.user.id)))return res.status(404).json({message:'Không tìm thấy yêu cầu DEMO của bạn.'});
   req.demoRequest=row;next();
  }catch{res.status(503).json({message:'Không thể đọc yêu cầu DEMO.'});}
 }
 app.get('/api/demo/requests',auth,async(req,res)=>{
  try {
   const result=await verified(openDb,async db=>{
    const ids=req.user.role==='admin'?customers:[req.user.id];
    const [rows]=await db.query('SELECT cr.id,cr.user_id,cr.title,cr.request_code,hw.phase,hw.revision FROM custom_requests cr LEFT JOIN handmade_workflows hw ON hw.custom_request_id=cr.id WHERE cr.user_id IN ('+ids.map(()=>'?').join(',')+') ORDER BY cr.id DESC LIMIT 100',ids);
    return rows.map(r=>({...r,customerName:accounts.find(a=>a.id===r.user_id)?.name||'Khách DEMO'}));
   });res.json({success:true,data:result});
  }catch{res.status(503).json({message:'Không thể tải danh sách DEMO.'});}
 });
 app.get('/api/demo/requests/:id',auth,scopedRequest,async(req,res)=>{
  try{
   const status=await verified(openDb,db=>readHandmadeStatus(db,{requestId:req.params.id,actor:req.user}));
   const data=status.classification==='v2'?await design.list({requestId:req.params.id,actor:req.user}):status;
   res.json({success:true,data:{...data,request:req.demoRequest,classification:status.classification,requiresReview:status.requiresReview}});
  }catch(e){res.status(e.status||503).json({code:e.code||'READ_UNAVAILABLE',message:'Yêu cầu cần tải lại hoặc kiểm tra; chưa cho phép ghi từ màn hình này.'});}
 });
 // Protect the test router from accidental access to previous fixtures or production identities.
 app.use('/api/custom-requests',async(req,res,next)=>{
  if(req.method==='GET'&&req.path.startsWith('/v2/demo-assets/'))return next();
  auth(req,res,()=>{
   const match=req.path.match(/^\/v2\/(?:admin\/)?([1-9][0-9]*)(?:\/|$)/);
   if(!match)return next();
   req.params.id=match[1];scopedRequest(req,res,next);
  });
 });
 app.use('/api/custom-requests',createRouter({authenticate:auth}));
 app.use('/api',(_req,res)=>res.status(404).json({code:'DEMO_ROUTE_NOT_FOUND',message:'API này không nằm trong phạm vi DEMO.'}));
 if(staticDir){app.use(express.static(path.resolve(staticDir),{index:false}));app.get('/',(_q,r)=>r.redirect('/handmade-demo.html'));}
 app.use((_q,r)=>r.status(404).json({message:'Không tìm thấy trang DEMO.'}));
 app.use((_error,_req,res,_next)=>res.status(400).json({message:'Dữ liệu gửi lên không hợp lệ.'}));
 return app;
}
module.exports={ORIGIN,DEMO_PASSWORD,verified,createHandmadeDemoApp};
