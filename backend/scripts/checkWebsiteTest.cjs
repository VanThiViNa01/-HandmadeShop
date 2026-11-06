const fs=require('node:fs'),assert=require('node:assert/strict');
const root='D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb',project='D:/HandmadeShop';
const {createWebsiteTestPool}=require(project+'/backend/scripts/lib/websiteTestPool.cjs');
const c=JSON.parse(fs.readFileSync(root+'/config/test-credentials.private.json')),seed=JSON.parse(fs.readFileSync(root+'/config/website-e2e.private.json'));
assert.equal(c.port,13306);assert.equal(c.database,'handmade_shop_test');
process.env.JWT_SECRET=seed.jwtSecret;
const pool=createWebsiteTestPool({host:'127.0.0.1',port:13306,database:'handmade_shop_test',user:'handmade_test',password:c.appPassword,multipleStatements:false});
const id=require.resolve(project+'/backend/src/config/database');require.cache[id]={id,filename:id,loaded:true,exports:pool};
const passed=[];
async function invoke(name,fn,req){let body,status=200;const res={status(s){status=s;return this},set(){return this},json(b){body=b;return this}};await fn(req,res);assert.equal(status,200,name+' returned '+status);assert(body.success,name+' failed');passed.push(name);return body;}
(async()=>{try{
const auth=require(project+'/backend/src/controllers/authController');
for(const a of seed.accounts){const r=await invoke('login-'+a.role,auth.login,{body:{email:a.email,password:a.password}});const decoded=require(project+'/backend/node_modules/jsonwebtoken').verify(r.token,seed.jwtSecret);assert.equal(decoded.role,a.role)}
const customer=seed.accounts.find(a=>a.role==='customer'),admin=seed.accounts.find(a=>a.role==='admin');
await invoke('categories',require(project+'/backend/src/controllers/categoryController').getCategories,{});
await invoke('products',require(project+'/backend/src/controllers/productController').getProducts,{user:{id:customer.id,role:'customer'},query:{}});
await invoke('cart',require(project+'/backend/src/controllers/cartController').getCart,{user:{id:customer.id}});
const custom=require(project+'/backend/src/controllers/customRequestController');
await invoke('customer-requests',custom.getMyCustomRequests,{user:{id:customer.id,role:'customer'}});
await invoke('admin-requests',custom.getAdminCustomRequests,{user:{id:admin.id,role:'admin'},query:{}});
await invoke('admin-detail',custom.getAdminCustomRequestDetail,{params:{id:'1'},user:{id:admin.id,role:'admin'}});
await invoke('messages',custom.getRequestMessages,{params:{id:'1'},user:{id:admin.id,role:'admin'}});
await invoke('dashboard',require(project+'/backend/src/controllers/dashboardController').getDashboardSummary,{user:{id:admin.id,role:'admin'}});
const [workflows]=await pool.query('SELECT custom_request_id AS id,phase FROM handmade_workflows ORDER BY custom_request_id');
const read=require(project+'/backend/src/controllers/handmadeReadController');const classifications={};
for(const w of workflows){const r=await invoke('workflow-detail',read.getReadDetail,{params:{id:String(w.id)},user:{id:admin.id,role:'admin'}});classifications[r.data.classification]=(classifications[r.data.classification]||0)+1;}
const result={passedHandlers:passed.filter(p=>p!=='workflow-detail'),workflowReads:workflows.length,classifications,serverStarted:false};fs.writeFileSync(root+'/evidence/webprep-api-check.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await pool.end()}})().catch(e=>{console.log(JSON.stringify({failed:true,code:e.code||e.name,message:e.message}));process.exitCode=1});
