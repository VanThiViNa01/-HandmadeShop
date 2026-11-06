const {projectCombined}=require('../services/handmadeCombinedReadContract');
// Dependency-injected controller; no application pool or production registration.
function createCombinedController({repository,resolveSamples}){
 return action=>async(req,res)=>{try{
  let input=req.body?.input;
  if(action!=='read'&&(req.body?.expectedRevision==null||req.body.expectedRevision===''))throw Object.assign(Error('Thiếu revision'),{status:400,code:'INVALID_REVISION'});
  if(action==='read'){const state=await repository.read({requestId:req.params.id,actor:req.user});return res.set('Cache-Control','no-store').json({success:true,data:projectCombined(state)})}
  if(action==='offer'){
   if(typeof resolveSamples!=='function')throw Object.assign(new Error(),{status:503,code:'COMBINED_UPLOAD_NOT_READY'});
   // Resolver validates content/ownership/storage. Never accept verified/image paths from HTTP.
   input={pricing:typeof req.body?.pricing==='string'?JSON.parse(req.body.pricing):req.body?.pricing,samples:await resolveSamples(req)};
  }
  const data=await repository.execute({requestId:req.params.id,actor:req.user,key:req.get('Idempotency-Key'),expectedRevision:Number(req.body?.expectedRevision),action,input});
  return res.set('Cache-Control','no-store').json({success:true,data:{...projectCombined(data.state),replayed:data.replayed}});
 }catch(e){const status=[400,401,403,404,409,503].includes(e.status)?e.status:503;return res.status(status).json({success:false,code:e.code||'COMBINED_UNAVAILABLE',message:status===503?'Chưa xác minh được kết quả thao tác kết hợp.':e.message})}};
}
module.exports={createCombinedController};
