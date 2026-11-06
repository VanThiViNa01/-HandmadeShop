// Mounted ONLY by the guarded test launcher, ahead of the unchanged legacy router.
const express=require('express'),multer=require('multer');
const {verifyToken}=require('../../src/middleware/authMiddleware');
const {gate,createWebsiteRequest}=require('../../src/services/handmadeWebsiteCreate');
function createWebsiteCreateRouter({env=process.env,createRequest=createWebsiteRequest({env})}={}){
 const router=express.Router();
 router.get('/create-mode',verifyToken,(req,res)=>res.set('Cache-Control','no-store').json({success:true,data:{mode:gate(env)?'v2':'legacy',testOnly:true}}));
 const upload=multer({storage:multer.memoryStorage(),limits:{files:5,fileSize:5*1024*1024,fields:8,fieldSize:20000,parts:13}}).array('images',5);
 router.post('/v2/requests',verifyToken,(req,res,next)=>{if(!gate(env))return res.status(403).json({success:false,code:'CREATE_V2_DISABLED',message:'Tạo Handmade V2 thử nghiệm chưa được bật.'});if(req.user.role!=='customer')return res.status(403).json({success:false,code:'FORBIDDEN'});next()},(req,res)=>upload(req,res,async error=>{
  if(error)return res.status(400).json({success:false,code:'INVALID_IMAGES',message:'Tối đa 5 ảnh JPG/PNG/WEBP, mỗi ảnh 5MB; không bỏ ảnh tự động.'});
  try{const data=await createRequest({actor:req.user,input:req.body,files:req.files||[],idempotencyKey:req.get('Idempotency-Key')});res.set('Cache-Control','no-store');return res.status(data.replayed?200:201).json({success:true,data})}
  catch(e){const status=[400,401,403,409,503].includes(e.status)?e.status:503;return res.status(status).json({success:false,code:status===503?'CREATE_UNCONFIRMED':e.code,message:status===503?'Chưa xác minh được kết quả. Hãy thử lại cùng nội dung và mã gửi.':e.message})}
 }));return router;
}
module.exports={createWebsiteCreateRouter};
