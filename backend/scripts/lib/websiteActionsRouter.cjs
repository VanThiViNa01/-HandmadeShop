// Website test launcher only. No production registration or unguarded pool.
const express=require('express');
const {verifyToken}=require('../../src/middleware/authMiddleware');
const {requireAdmin}=require('../../src/middleware/adminMiddleware');
const {ROOT,gate:createBoundary}=require('../../src/services/handmadeWebsiteCreate');
const {orderEnabled,createWebsiteOrder}=require('../../src/services/handmadeWebsiteOrder');
function actionsEnabled(env=process.env){return env.HANDMADE_TEST_ACTIONS_ENABLED==='true'&&createBoundary({...env,HANDMADE_TEST_CREATE_V2_ENABLED:'true'});}
async function guardedOpen(){
 const db=await require('./handmadeTestDb').openTestDb();
 const query=async(...args)=>{await db.verify();return db.query(...args)};
 return {verify:()=>db.verify(),query,execute:query,close:()=>db.close()};
}
function createWebsiteActionsRouter({env=process.env,service,openDb=guardedOpen,createOrder=createWebsiteOrder({env,openDb})}={}){
 const router=express.Router();
 const enabled=(_req,res,next)=>{if(!actionsEnabled(env))return res.status(403).json({success:false,code:'V2_ACTIONS_DISABLED',message:'Thao tác Handmade V2 thử nghiệm chưa được bật.'});next()};
 router.get('/action-mode',verifyToken,(_req,res)=>res.set('Cache-Control','no-store').json({success:true,data:{enabled:actionsEnabled(env),orderCreationEnabled:orderEnabled(env),testOnly:true}}));
 async function active(req,res,next){let db;try{db=await openDb();await db.verify();const [rows]=await db.query('SELECT id,role,status FROM users WHERE id = ? LIMIT 2',[req.user.id]);if(rows.length!==1||String(rows[0].id)!==String(req.user.id)||rows[0].role!==req.user.role||rows[0].status!=='active')return res.status(403).json({success:false,code:'FORBIDDEN'});next()}catch{return res.status(503).json({success:false,code:'AUTH_CHECK_UNAVAILABLE'})}finally{if(db)await db.close()}}
 // Lazy initialization keeps gate-OFF paths free of writer/service connection work.
 let handlers;
 const handler=method=>(req,res)=>{
  if(!handlers){const base=service||require('../../src/services/handmadeDesignService').createHandmadeDesignService({openDb});const actual={...base,acceptQuote:async args=>{const accepted=await base.acceptQuote(args);if(!orderEnabled(env))return accepted;const order=await createOrder({actor:args.actor,requestId:args.requestId,input:{expectedRevision:accepted.revision},idempotencyKey:args.idempotencyKey});return {...await base.list(args),order}}};handlers=require('../../src/controllers/handmadeDesignController').createHandmadeDesignHandlers({service:actual});}
  res.set('Cache-Control','no-store');return handlers[method](req,res);
 };
 router.get('/v2/:id/options',verifyToken,enabled,active,handler('list'));
 router.get('/v2/:id/quotations',verifyToken,enabled,active,handler('list'));
 router.post('/v2/admin/:id/demo-batches',verifyToken,enabled,requireAdmin,active,handler('publishDemo'));
 router.post('/v2/:id/options/:optionId/select',verifyToken,enabled,active,handler('select'));
 router.post('/v2/:id/adjustments',verifyToken,enabled,active,handler('adjust'));
 router.post('/v2/admin/:id/options/:optionId/approve',verifyToken,enabled,requireAdmin,active,handler('approve'));
 router.post('/v2/admin/:id/quotations',verifyToken,enabled,requireAdmin,active,handler('sendQuote'));
 router.post('/v2/:id/quotations/:quoteId/accept',verifyToken,enabled,active,handler('acceptQuote'));
 router.post('/v2/:id/quotations/:quoteId/reject',verifyToken,enabled,active,handler('rejectQuote'));
 router.post('/v2/:id/orders',verifyToken,enabled,(req,res,next)=>{if(!orderEnabled(env))return res.status(403).json({success:false,code:'V2_ORDER_DISABLED'});if(req.user.role!=='customer')return res.status(403).json({success:false,code:'FORBIDDEN'});next()},active,async(req,res)=>{try{const data=await createOrder({actor:req.user,requestId:req.params.id,input:req.body,idempotencyKey:req.get('Idempotency-Key')});res.set('Cache-Control','no-store');return res.status(data.replayed?200:201).json({success:true,data})}catch(e){const status=[400,401,403,404,409].includes(e.status)?e.status:503;return res.status(status).json({success:false,code:e.code||'ORDER_UNCONFIRMED',message:status===503?'Chưa xác minh được kết quả tạo đơn. Hãy thử lại cùng yêu cầu.':e.message})}});
 return router;
}
module.exports={actionsEnabled,createWebsiteActionsRouter,guardedOpen};

