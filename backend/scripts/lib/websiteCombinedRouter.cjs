// Test launcher wiring only; never imported from production server.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),multer=require('multer');
const uploadRoot=require('../../src/config/uploadRoot');
const {validateImageContent}=require('../../src/utils/imageValidation');
function createWebsiteCombinedRouter(){
 const boundary=require('../../src/services/handmadeWebsiteCreate').gate;
 const permitted=process.env.HANDMADE_TEST_COMBINED_ENABLED==='true'&&boundary({...process.env,HANDMADE_TEST_CREATE_V2_ENABLED:'true'});
 const env={...process.env,HANDMADE_COMBINED_ENABLED:String(permitted),HANDMADE_COMBINED_SCHEMA_VERIFIED:String(permitted)};
 const repository=require('../../src/repositories/handmadeCombinedRepository').createCombinedRepository({env,openDb:require('./handmadeTestDb').openTestDb,uploadRoot});
 const createRequest=require('../../src/services/handmadeCombinedCreate').createCombinedRequestService({env,openDb:require('./handmadeTestDb').openTestDb,uploadRoot});
 const requestParser=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:5,fields:8}}).array('images',5);
 const requestUpload=(req,res,next)=>requestParser(req,res,e=>e?res.status(400).json({success:false,code:'INVALID_IMAGES'}):next());
 const parse=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:3,fields:2}}).array('images',3);
 const upload=(req,res,next)=>parse(req,res,e=>e?res.status(400).json({success:false,code:'INVALID_IMAGES',message:'Tối đa 3 ảnh JPG/PNG/WEBP, mỗi ảnh 5MB.'}):next());
 async function resolveSamples(req){if(!req.files?.length)throw Object.assign(Error('Cần ít nhất một ảnh thiết kế'),{status:400,code:'IMAGE_REQUIRED'});const result=[];for(const f of req.files){if(!validateImageContent(f.buffer,f.mimetype,f.originalname))throw Object.assign(Error('Ảnh không hợp lệ'),{status:400,code:'INVALID_IMAGE'});const hash=crypto.createHash('sha256').update(f.buffer).digest('hex'),ext={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[f.mimetype],folder=path.join(uploadRoot,'design-samples');await fs.mkdir(folder,{recursive:true});if(await fs.realpath(folder)!==path.resolve(folder))throw Error('Unsafe upload directory');const file=path.join(folder,'combined-'+hash+'.'+ext);try{await fs.writeFile(file,f.buffer,{flag:'wx'})}catch(e){if(e.code!=='EEXIST')throw e;const existing=await fs.readFile(file);if(crypto.createHash('sha256').update(existing).digest('hex')!==hash)throw Error('Upload mismatch')}result.push({id:'test-upload:'+hash,imageUrl:'/uploads/design-samples/combined-'+hash+'.'+ext,verified:true})}return result}
 return require('../../src/routes/handmadeCombinedTestRoutes').createCombinedTestRouter({env,repository,resolveSamples,upload,createRequest,requestUpload});
}
module.exports={createWebsiteCombinedRouter};
