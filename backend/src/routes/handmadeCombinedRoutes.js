// Shared P1 routes. Production mounts are safe while locked; testOnly is display metadata only.
const express=require('express');
const {verifyToken}=require('../middleware/authMiddleware');
const {requireAdmin}=require('../middleware/adminMiddleware');
const {enabled}=require('../services/handmadeCombinedPolicy');
const {createCombinedController}=require('../controllers/handmadeCombinedController');
function createCombinedRouter({env=process.env,repository,resolveSamples,upload,createRequest,requestUpload,testOnly=false}){
 const router=express.Router(),handler=createCombinedController({repository,resolveSamples});
 const gate=(_req,res,next)=>enabled(env)?next():res.status(403).json({success:false,code:'COMBINED_DISABLED'});
 const customer=(req,res,next)=>req.user?.role==='customer'?next():res.status(403).json({success:false,code:'FORBIDDEN'});
 router.get('/create-mode',verifyToken,(_req,res)=>res.set('Cache-Control','no-store').json({success:true,data:{mode:enabled(env)?'v2':'legacy',testOnly}}));
 router.get('/combined-mode',verifyToken,(_req,res)=>res.set('Cache-Control','no-store').json({success:true,data:{enabled:enabled(env),testOnly}}));
 if(createRequest&&requestUpload)router.post('/v2/requests',verifyToken,gate,customer,requestUpload,async(req,res)=>{try{const data=await createRequest({actor:req.user,input:req.body,files:req.files||[],idempotencyKey:req.get('Idempotency-Key')});return res.status(data.replayed?200:201).json({success:true,data})}catch(e){return res.status([400,401,403,409].includes(e.status)?e.status:503).json({success:false,code:e.code||'COMBINED_CREATE_UNAVAILABLE'})}});
 router.get('/v2/:id/combined',verifyToken,gate,handler('read'));
 router.post('/v2/admin/:id/combined-offer',verifyToken,gate,requireAdmin,upload||((_q,res)=>res.status(503).json({success:false,code:'COMBINED_UPLOAD_NOT_READY'})),handler('offer'));
 router.post('/v2/:id/combined-confirm',verifyToken,gate,customer,handler('confirm'));
 router.post('/v2/:id/combined-revision',verifyToken,gate,customer,handler('revise'));
 return router;
}
const createCombinedProductionRouter=options=>createCombinedRouter({...options,testOnly:false});
module.exports={createCombinedRouter,createCombinedProductionRouter};
