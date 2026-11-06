// Opt-in creation ONLY. Never registers/converts an existing legacy request.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {enabled}=require('./handmadeCombinedPolicy'),{CONTRACT}=require('./handmadeCombinedReadContract'),{POLICY,sqlUtc}=require('./handmadeTimestampPolicy'),{validateImageContent}=require('../utils/imageValidation'),{cents,decimal}=require('./handmadeQuotationRules');
const fail=(code,status=400)=>Object.assign(new Error(code),{code,status}),sha=s=>crypto.createHash('sha256').update(s).digest('hex');
function normalizeRequest(input,files=[]){
 const allowed=['product_type','title','description','color','size','quantity','expected_budget','desired_date'];if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))throw fail('INVALID_INPUT');
 const text=(key,max,min=1)=>{const v=input[key];if(typeof v!=='string'||v.trim().length<min||v.trim().length>max||Array.from(v).some(ch=>ch.charCodeAt(0)<32 && !(key==='description' && [9,10,13].includes(ch.charCodeAt(0)))))throw fail('INVALID_'+key.toUpperCase());return v.trim()};
 const fields={product_type:text('product_type',100),title:text('title',180,3),description:text('description',5000,10),color:text('color',100),size:text('size',100)};
 if(!['Thú len','Móc khóa len','Hoa len','Túi len','Đồ trang trí len','Phụ kiện len'].includes(fields.product_type))throw fail('INVALID_PRODUCT_TYPE');
 if(!/^[1-9][0-9]{0,4}$/.test(String(input.quantity))||Number(input.quantity)>10000)throw fail('INVALID_QUANTITY');fields.quantity=Number(input.quantity);
 fields.expected_budget=input.expected_budget==null||input.expected_budget===''?null:decimal(cents(input.expected_budget));
 const date=input.desired_date||'';if(date!==''&&(typeof date!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)))throw fail('INVALID_DATE');
 if(date){const d=new Date(date+'T00:00:00.000Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==date||Number(date.slice(0,4))<1000)throw fail('INVALID_DATE')}
 fields.desired_date=date||null;
 if(!Array.isArray(files)||files.length>5)throw fail('INVALID_IMAGES');
 const images=files.map(f=>{if(!Buffer.isBuffer(f.buffer)||!f.buffer.length||f.buffer.length>5*1024*1024||!validateImageContent(f.buffer,f.mimetype,f.originalname))throw fail('INVALID_IMAGE');return {digest:sha(f.buffer),mime:f.mimetype,ext:{'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[f.mimetype]}});
 return {fields,images};
}
function createCombinedRequestService({env=process.env,openDb,verifyConnection=d=>d.verify(),uploadRoot=require('../config/uploadRoot'),clock=()=>new Date()}={}){
 if(typeof openDb!=='function'||typeof verifyConnection!=='function'||typeof uploadRoot!=='string')throw fail('COMBINED_CONFIGURATION_REQUIRED',503);
 return async({actor,input,files=[],idempotencyKey})=>{
 if(!enabled(env))throw fail('COMBINED_DISABLED',403);if(actor?.role!=='customer'||!/^[1-9][0-9]*$/.test(String(actor.id)))throw fail('FORBIDDEN',403);
 if(typeof idempotencyKey!=='string'||!/^[A-Za-z0-9:_-]{16,100}$/.test(idempotencyKey))throw fail('INVALID_IDEMPOTENCY_KEY');
 const data=normalizeRequest(input,files),keyHash=sha(JSON.stringify([String(actor.id),idempotencyKey])),fingerprint=sha(JSON.stringify(data)),requestCode='HM_'+keyHash.slice(0,40);const db=await openDb();let begun=false;
 const q=async(sql,p=[])=>{await verifyConnection(db);return db.query(sql,p)};
 try{await q('START TRANSACTION');begun=true;const [users]=await q('SELECT id,role,status FROM users WHERE id=? FOR UPDATE',[actor.id]);if(users.length!==1||String(users[0].id)!==String(actor.id)||users[0].role!=='customer'||users[0].status!=='active')throw fail('FORBIDDEN',403);
 const [existing]=await q('SELECT cr.id,cr.user_id,wf.evidence_json FROM custom_requests cr LEFT JOIN handmade_workflows wf ON wf.custom_request_id=cr.id WHERE cr.request_code=? FOR UPDATE',[requestCode]);
 if(existing.length){const row=existing[0];let proof;try{proof=typeof row.evidence_json==='string'?JSON.parse(row.evidence_json):row.evidence_json}catch{}if(existing.length!==1||String(row.user_id)!==String(actor.id)||proof?.registration?.contract!==CONTRACT||proof.registration.key_hash!==keyHash||proof.registration.input_hash!==fingerprint)throw fail('IDEMPOTENCY_CONFLICT',409);await q('COMMIT');begun=false;return {requestId:String(row.id),requestCode,workflowVersion:2,contract:CONTRACT,replayed:true}}
 // Original custom_requests.created_at is TIMESTAMP(0); use a common exact second for registration evidence.
 const at=new Date(Math.floor(clock().getTime()/1000)*1000).toISOString(),stamp=sqlUtc(at),f=data.fields;
 const [created]=await q('INSERT INTO custom_requests (request_code,user_id,product_type,title,description,color,size,quantity,expected_budget,desired_date,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',[requestCode,actor.id,f.product_type,f.title,f.description,f.color,f.size,f.quantity,f.expected_budget,f.desired_date,'pending',stamp,stamp]);const id=String(created.insertId);
 const workflow={workflow_version:2,origin:'new_ai_request',custom_request_id:id,customer_id:String(actor.id),phase:'awaiting_samples',revision:1,initialized_at:at,timestamp_policy:POLICY,combined_contract:CONTRACT,current_batch_id:null,selection_id:null,shop_decision_id:null,quotation_id:null,order_id:null};
 const registration={contract:CONTRACT,key_hash:keyHash,input_hash:fingerprint};const evidence={registration,history:[{revision:1,type:'SUBMIT_REQUEST',actor_id:String(actor.id),actor_role:'customer',at}],ai_batches:[],selections:[],shop_decisions:[],adjustments:[],quote_versions:[],quote_acceptances:[]};
 await q('INSERT INTO handmade_workflows (custom_request_id,customer_id,workflow_version,origin,phase,revision,initialized_at,updated_at,workflow_json,evidence_json,system_principals_json) VALUES (?,?,2,?,?,1,?,?,?,?,?)',[id,actor.id,'new_ai_request','awaiting_samples',stamp,stamp,JSON.stringify(workflow),JSON.stringify(evidence),'[]']);
 const [role]=await q("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='handmade_workflow_events' AND COLUMN_NAME='actor_user_role'");
 await q('INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,system_actor_id,recorded_at,event_key,evidence_json'+(role.length?',actor_user_role':'')+') VALUES (?,?,1,?,?,?,NULL,?,?,?'+(role.length?',?':'')+')',[id,actor.id,'SUBMIT_REQUEST','customer',actor.id,stamp,'COMBINED_CREATE_'+keyHash,JSON.stringify({at,timestamp_policy:POLICY,registration}),...(role.length?['customer']:[])]);
 if(files.length){const folder=path.resolve(uploadRoot,'custom-requests');await fs.mkdir(folder,{recursive:true});if(await fs.realpath(folder)!==folder)throw fail('UNSAFE_UPLOAD_PATH',503);for(let i=0;i<files.length;i++){const image=data.images[i],name='combined-'+image.digest+'.'+image.ext,file=path.join(folder,name);try{await fs.writeFile(file,files[i].buffer,{flag:'wx'})}catch(e){if(e.code!=='EEXIST')throw e}if(await fs.realpath(file)!==file||sha(await fs.readFile(file))!==image.digest)throw fail('UPLOAD_MISMATCH',503);await q('INSERT INTO custom_request_images (custom_request_id,image_url,created_at) VALUES (?,?,?)',[id,'/uploads/custom-requests/'+name,stamp])}}
 await q('COMMIT');begun=false;return {requestId:id,requestCode,workflowVersion:2,contract:CONTRACT,replayed:false};
 }catch(e){if(begun)await q('ROLLBACK');throw e}finally{await db.close()}
 };
}
module.exports={createCombinedRequestService,normalizeRequest};

