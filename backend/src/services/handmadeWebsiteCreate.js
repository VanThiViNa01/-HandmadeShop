// Test-only create writer. Never imported by the production server/router.
const crypto=require('node:crypto');
const machine=require('./handmadeStateMachine');
const {POLICY,sqlUtc}=require('./handmadeTimestampPolicy');
const {validateImageContent}=require('../utils/imageValidation');
const ROOT='D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb';
const fail=(status,code,message=code)=>Object.assign(new Error(message),{status,code});
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function gate(env=process.env){return env.HANDMADE_TEST_CREATE_V2_ENABLED==='true'&&env.HANDMADE_WEBSITE_TEST==='true'
 &&env.DB_HOST==='127.0.0.1'&&env.DB_PORT==='13306'&&env.DB_NAME==='handmade_shop_test'&&env.PORT==='3001'
 &&env.HANDMADE_V2_ENABLED==='false'&&env.HANDMADE_TEST_UPLOAD_ROOT===ROOT+'/website-uploads';}
function normalize(actor,input,files,key){
 if(!actor||!/^\d+$/.test(String(actor.id))||Number(actor.id)<1)throw fail(401,'AUTH_REQUIRED');
 if(actor.role!=='customer')throw fail(403,'FORBIDDEN');
 const names=['product_type','title','description','color','size','quantity','expected_budget','desired_date'];
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!names.includes(k)))throw fail(400,'INVALID_INPUT','Thông tin yêu cầu không hợp lệ.');
 const text=(name,min,max)=>{const v=input[name];if(typeof v!=='string'||v.trim().length<min||v.trim().length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))throw fail(400,'INVALID_INPUT','Trường '+name+' không hợp lệ.');return v.trim()};
 const fields={product_type:text('product_type',1,100),title:text('title',3,180),description:text('description',10,5000),color:text('color',1,100),size:text('size',1,100)};
 if(!['Thú len','Móc khóa len','Hoa len','Túi len','Đồ trang trí len','Phụ kiện len'].includes(fields.product_type))throw fail(400,'INVALID_INPUT');
 if(!/^[1-9]\d{0,3}$/.test(String(input.quantity))&&String(input.quantity)!=='10000')throw fail(400,'INVALID_INPUT','Số lượng phải là số nguyên từ 1 đến 10000.');fields.quantity=Number(input.quantity);
 const budget=input.expected_budget??'';if(typeof budget!=='string'||(budget!==''&&!/^\d{1,10}(\.\d{1,2})?$/.test(budget)))throw fail(400,'INVALID_INPUT','Ngân sách không hợp lệ.');
 fields.expected_budget=budget===''?null:BigInt(budget.split('.')[0]).toString()+'.'+(budget.split('.')[1]||'').padEnd(2,'0');
 const date=input.desired_date??'';if(typeof date!=='string'||(date!==''&&(!/^\d{4}-\d\d-\d\d$/.test(date)||Number(date.slice(0,4))<1000||!Number.isFinite(Date.parse(date+'T00:00:00.000Z'))||new Date(date+'T00:00:00.000Z').toISOString().slice(0,10)!==date)))throw fail(400,'INVALID_INPUT','Ngày mong muốn không hợp lệ.');fields.desired_date=date||null;
 if(!Array.isArray(files)||files.length>5)throw fail(400,'INVALID_IMAGES','Tối đa 5 ảnh.');
 const images=files.map(f=>{if(!Buffer.isBuffer(f.buffer)||f.buffer.length===0||f.buffer.length>5*1024*1024||!validateImageContent(f.buffer,f.mimetype,f.originalname))throw fail(400,'INVALID_IMAGES','Ảnh phải là JPG/PNG/WEBP hợp lệ, tối đa 5MB.');return {digest:hash(f.buffer),mime:f.mimetype,ext:{'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'}[f.mimetype]}});
 if(typeof key!=='string'||!/^[A-Za-z0-9:_-]{16,100}$/.test(key))throw fail(400,'INVALID_IDEMPOTENCY_KEY');
 const keyHash=hash(JSON.stringify(['WEBSITE_V2_CREATE',String(actor.id),key]));
 return {fields,images,keyHash,eventKey:'WEB_CREATE_'+keyHash,requestCode:'TEST_WEB_'+keyHash.slice(0,48),inputHash:hash(JSON.stringify({fields,images}))};
}
function diskStore(){
 const fs=require('node:fs/promises'),path=require('node:path'),directory=ROOT+'/website-uploads/custom-requests';
 async function ready(){const base=await fs.realpath(ROOT);if(base.replaceAll('\\','/').toLowerCase()!==ROOT.toLowerCase())throw fail(503,'UPLOAD_PATH_UNSAFE');await fs.mkdir(directory,{recursive:true});if((await fs.realpath(directory)).replaceAll('\\','/').toLowerCase()!==directory.toLowerCase())throw fail(503,'UPLOAD_PATH_UNSAFE');}
 function target(name){if(!/^[a-f0-9]{64}-[0-4]\.(jpg|png|webp)$/.test(name))throw fail(503,'UPLOAD_PATH_UNSAFE');return path.join(directory,name)}
 return {async put(name,buffer){await ready();try{await fs.writeFile(target(name),buffer,{flag:'wx'});return true}catch(e){if(e.code!=='EEXIST')throw e;if(hash(await fs.readFile(target(name)))!==hash(buffer))throw fail(503,'UPLOAD_CONFLICT');return false}},async check(name,digest){await ready();if(hash(await fs.readFile(target(name)))!==digest)throw fail(503,'UPLOAD_CONFLICT')},async remove(name){await fs.unlink(target(name))}};
}
function createWebsiteRequest({env=process.env,openDb,store,readStatus,clock=()=>new Date()}={}){
 return async ({actor,input,files=[],idempotencyKey})=>{
  if(!gate(env))throw fail(403,'CREATE_V2_DISABLED','Tạo Handmade V2 thử nghiệm chưa được bật.');
  const data=normalize(actor,input,files,idempotencyKey),uploads=store||diskStore();
  const db=await (openDb||require('../../scripts/lib/handmadeTestDb').openTestDb)();
  const created=[];let begun=false,commitAttempted=false;
  async function q(sql,params=[]){const identity=await db.verify();require('../../scripts/verifyHandmadeTestInstance').validateIdentity(identity,{datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log'},'handmade_shop_test');return db.query(sql,params)}
  try{
   await q('START TRANSACTION');begun=true;
   const [users]=await q('SELECT id,role,status FROM users WHERE id = ? FOR UPDATE',[actor.id]);
   if(users.length!==1||String(users[0].id)!==String(actor.id)||users[0].role!=='customer'||users[0].status!=='active')throw fail(403,'FORBIDDEN');
   const [events]=await q('SELECT custom_request_id,customer_id,evidence_json FROM handmade_workflow_events WHERE event_key = ? LIMIT 2',[data.eventKey]);
   let requestId,replayed=false;
   if(events.length){const e=events[0],proof=typeof e.evidence_json==='string'?JSON.parse(e.evidence_json):e.evidence_json;
    if(events.length!==1||String(e.customer_id)!==String(actor.id)||proof.input_hash!==data.inputHash||proof.idempotency_hash!==data.keyHash||proof.timestamp_policy!==POLICY)throw fail(409,'IDEMPOTENCY_CONFLICT','Lần gửi trước có nội dung khác.');
    requestId=e.custom_request_id;replayed=true;
    const [requests]=await q('SELECT id FROM custom_requests WHERE id = ? AND user_id = ? FOR UPDATE',[requestId,actor.id]);if(requests.length!==1)throw fail(409,'DATA_REQUIRES_REVIEW');
    for(let i=0;i<data.images.length;i++)await uploads.check(data.keyHash+'-'+i+data.images[i].ext,data.images[i].digest);
   }else{
    const at=clock().toISOString(),stamp=sqlUtc(at),f=data.fields;
    const [inserted]=await q('INSERT INTO custom_requests (user_id,request_code,product_type,title,description,color,size,quantity,expected_budget,desired_date,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',[actor.id,data.requestCode,f.product_type,f.title,f.description,f.color,f.size,f.quantity,f.expected_budget,f.desired_date,'pending',stamp,stamp]);requestId=inserted.insertId;
    const state=machine.transition(machine.createState({requestId,customerId:actor.id}),{type:'SUBMIT_REQUEST',payload:{},expectedRevision:0},{actor:{id:actor.id,role:'customer'},at});
    const workflow={workflow_version:2,origin:'new_ai_request',custom_request_id:requestId,customer_id:actor.id,initialized_at:at,timestamp_policy:POLICY,phase:state.phase,revision:state.revision,current_batch_id:null,selection_id:null,shop_decision_id:null,quotation_id:null,order_id:null};
    const evidence={history:state.history.map(h=>({revision:h.revision,type:h.type,actor_id:h.by,actor_role:h.role,at:h.at})),ai_batches:[],selections:[],shop_decisions:[],quote_versions:[],quote_acceptances:[]};
    await q('INSERT INTO handmade_workflows (custom_request_id,customer_id,workflow_version,origin,phase,revision,initialized_at,updated_at,workflow_json,evidence_json,system_principals_json) VALUES (?,?,2,?,?,?,?,?,?,?,?)',[requestId,actor.id,'new_ai_request',state.phase,state.revision,stamp,stamp,JSON.stringify(workflow),JSON.stringify(evidence),'[]']);
    for(let i=0;i<files.length;i++){const name=data.keyHash+'-'+i+data.images[i].ext;if(await uploads.put(name,files[i].buffer))created.push(name);await q('INSERT INTO custom_request_images (custom_request_id,image_url,created_at) VALUES (?,?,?)',[requestId,'/uploads/custom-requests/'+name,stamp]);}
    await q('INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,system_actor_id,recorded_at,event_key,evidence_json) VALUES (?,?,1,?,?,?,NULL,?,?,?)',[requestId,actor.id,'SUBMIT_REQUEST','customer',actor.id,stamp,data.eventKey,JSON.stringify({website_test:true,timestamp_policy:POLICY,at,input_hash:data.inputHash,idempotency_hash:data.keyHash,images:data.images})]);
   }
   const status=await (readStatus||require('./handmadeReadService').readHandmadeStatus)({execute:q,query:q},{requestId,actor});
   if(status.classification!=='v2'||status.requiresReview)throw fail(409,'DATA_REQUIRES_REVIEW','Bằng chứng yêu cầu cần kiểm tra.');
   commitAttempted=true;await q('COMMIT');begun=false;return {requestId:String(requestId),requestCode:data.requestCode,replayed,workflowVersion:2};
  }catch(e){let rolledBack=false;if(begun)try{await q('ROLLBACK');rolledBack=true}catch{}
   // A lost COMMIT response can mean success: retain files and key for retry.
   if(!commitAttempted&&rolledBack)for(const name of created)await uploads.remove(name);
   if([400,401,403,409].includes(e.status))throw e;throw fail(503,'CREATE_UNCONFIRMED','Chưa xác minh được kết quả. Hãy thử lại cùng nội dung và mã gửi.');
  }finally{await db.close()}
 };
}
module.exports={ROOT,gate,normalize,createWebsiteRequest};
