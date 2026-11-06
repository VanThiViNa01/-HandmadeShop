const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {validateImageContent}=require('../utils/imageValidation');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const mimeExt={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
function createCombinedSampleResolver({uploadRoot=require('../config/uploadRoot')}={}){
 return async req=>{
  const files=req.files||[];if(files.length<1||files.length>3)throw Object.assign(new Error('INVALID_SAMPLE_COUNT'),{code:'INVALID_SAMPLE_COUNT',status:400});
  const folder=path.resolve(uploadRoot,'design-samples');await fs.mkdir(folder,{recursive:true});
  const realFolder=await fs.realpath(folder);if(path.resolve(realFolder)!==folder)throw Object.assign(new Error('UNSAFE_UPLOAD_PATH'),{code:'UNSAFE_UPLOAD_PATH',status:503});
  const output=[],seen=new Set();
  try{for(const file of files){const bytes=await fs.readFile(file.path);if(bytes.length<1||bytes.length>5*1024*1024||!mimeExt[file.mimetype]||!validateImageContent(bytes,file.mimetype,file.originalname))throw Object.assign(new Error('INVALID_IMAGE'),{code:'INVALID_IMAGE',status:400});
   const hash=digest(bytes);if(seen.has(hash))throw Object.assign(new Error('DUPLICATE_SAMPLE'),{code:'DUPLICATE_SAMPLE',status:400});seen.add(hash);const ext=mimeExt[file.mimetype],name='combined-'+hash+'.'+ext,target=path.join(folder,name);
   try{await fs.writeFile(target,bytes,{flag:'wx'})}catch(error){if(error.code!=='EEXIST')throw error;const existing=await fs.readFile(target);if(digest(existing)!==hash)throw Object.assign(new Error('UPLOAD_CONFLICT'),{code:'UPLOAD_CONFLICT',status:503})}
   if(path.resolve(await fs.realpath(target))!==target||digest(await fs.readFile(target))!==hash)throw Object.assign(new Error('UNSAFE_UPLOAD_PATH'),{code:'UNSAFE_UPLOAD_PATH',status:503});
   output.push({id:'upload:'+hash,imageUrl:'/uploads/design-samples/'+name,verified:true});
  }return output;}finally{await Promise.all(files.map(file=>fs.unlink(file.path).catch(()=>{})))}
 };
}
module.exports={createCombinedSampleResolver};
