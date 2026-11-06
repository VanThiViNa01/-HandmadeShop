const test=require('node:test'),assert=require('node:assert/strict');
const {ROOT,gate,normalize,createWebsiteRequest}=require('../src/services/handmadeWebsiteCreate');
const env={HANDMADE_WEBSITE_TEST:'true',HANDMADE_TEST_CREATE_V2_ENABLED:'true',DB_HOST:'127.0.0.1',DB_PORT:'13306',DB_NAME:'handmade_shop_test',PORT:'3001',HANDMADE_V2_ENABLED:'false',HANDMADE_TEST_UPLOAD_ROOT:ROOT+'/website-uploads'};
const actor={id:22,role:'customer'},input={product_type:'Túi len',title:'Túi len thử nghiệm',description:'Mô tả ý tưởng thử nghiệm đầy đủ',color:'Tím nhạt',size:'20 cm',quantity:'2',expected_budget:'250000.50',desired_date:'2026-12-01'},key='WEBSITE_CREATE_UNIT_KEY_00001';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const files=[{originalname:'reference.png',mimetype:'image/png',buffer:png}];
const identity={port:13306,server_id:513306,bind_address:'127.0.0.1',version:'11.5.2-MariaDB',database_name:'handmade_shop_test',datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log'};
function fixture({failSQL,commitFail=false,role='customer',badIdentity=false}={}){
 const state={queries:[],events:[],requests:[],images:[],checks:0,closed:0},disk=new Map();let snapshot;
 const db={async verify(){state.checks++;return {...identity,...(badIdentity?{port:3306}:{})}},async close(){state.closed++},async query(sql,params=[]){state.queries.push(sql);if(failSQL&&sql.includes(failSQL))throw Error('PRIVATE_SQL');
  if(sql==='START TRANSACTION'){snapshot=structuredClone({events:state.events,requests:state.requests,images:state.images});return [[],[]]}
  if(sql==='ROLLBACK'){Object.assign(state,snapshot);return [[],[]]}
  if(sql==='COMMIT'){if(commitFail)throw Error('COMMIT_RESPONSE_LOST');return [[],[]]}
  if(sql.includes('SELECT id,role,status'))return [[{id:22,role,status:'active'}],[]];
  if(sql.includes('SELECT custom_request_id'))return [state.events,[]];
  if(sql.includes('SELECT id FROM custom_requests'))return [state.requests.map(r=>({id:r.id})),[]];
  if(sql.startsWith('INSERT INTO custom_requests')){state.requests.push({id:100,params});return [{insertId:100},[]]}
  if(sql.startsWith('INSERT INTO custom_request_images')){state.images.push(params);return [{insertId:1},[]]}
  if(sql.startsWith('INSERT INTO handmade_workflow_events'))state.events.push({custom_request_id:params[0],customer_id:params[1],evidence_json:params.at(-1)});
  return [{insertId:1},[]];
 }};
 const store={async put(n,b){const fresh=!disk.has(n);disk.set(n,Buffer.from(b));return fresh},async check(n){assert(disk.has(n))},async remove(n){disk.delete(n)}};
 return {state,disk,service:createWebsiteRequest({env,openDb:async()=>db,store,readStatus:async()=>({classification:'v2',requiresReview:false}),clock:()=>new Date('2026-10-29T10:00:00.123Z')})};
}
test('gate is default OFF and requires all isolated test settings',()=>{assert.equal(gate({}),false);assert.equal(gate(env),true);for(const [k,v]of Object.entries({HANDMADE_WEBSITE_TEST:'false',HANDMADE_TEST_CREATE_V2_ENABLED:'false',DB_HOST:'localhost',DB_PORT:'3306',DB_NAME:'handmade_shop',PORT:'3000',HANDMADE_V2_ENABLED:'true',HANDMADE_TEST_UPLOAD_ROOT:'D:/production'}))assert.equal(gate({...env,[k]:v}),false)});
test('preserves every form field and hashes image bytes',()=>{const n=normalize(actor,input,files,key);assert.deepEqual(n.fields,{...input,quantity:2});assert.equal(n.images.length,1);assert.equal(n.images[0].digest.length,64);assert.notEqual(n.inputHash,normalize(actor,{...input,color:'Đỏ'},files,key).inputHash);assert.notEqual(n.inputHash,normalize(actor,input,[],key).inputHash)});
test('validates actor, unknown fields, dates, quantities, money and images before connecting',async()=>{
 const cases=[{actor:null},{actor:{id:22,role:'admin'}},{input:{...input,user_id:1}},{input:{...input,quantity:'1.5'}},{input:{...input,quantity:'10001'}},{input:{...input,expected_budget:'1e5'}},{input:{...input,desired_date:'2026-02-30'}},{input:{...input,desired_date:'0000-01-01'}},{files:Array(6).fill(files[0])},{files:[{...files[0],buffer:Buffer.from('not an image')}]},{files:[{...files[0],originalname:'reference.svg'}]},{idempotencyKey:'bad'}];let opens=0;
 const service=createWebsiteRequest({env,openDb:async()=>{opens++;throw Error('No DB')}});
 for(const patch of cases)await assert.rejects(service({actor,input,files,idempotencyKey:key,...patch}));assert.equal(opens,0);
});
test('creates complete request and references once; same key replays, altered payload conflicts',async()=>{const f=fixture(),args={actor,input,files,idempotencyKey:key};const first=await f.service(args);assert.equal(first.requestId,'100');assert.equal(first.replayed,false);assert.equal(f.state.requests[0].params[2],input.product_type);assert.equal(f.state.requests[0].params[5],input.color);assert.equal(f.state.images.length,1);assert.equal(f.disk.size,1);assert.equal((await f.service(args)).replayed,true);assert.equal(f.state.requests.length,1);await assert.rejects(f.service({...args,input:{...input,size:'30 cm'}}),{code:'IDEMPOTENCY_CONFLICT'});assert.equal(f.state.requests.length,1);assert(f.state.checks>=f.state.queries.length)});
test('checks DB role and identity; rolls back known failures and cleans only owned files',async()=>{for(const options of [{role:'admin'},{badIdentity:true},{failSQL:'INSERT INTO handmade_workflow_events'}]){const f=fixture(options);await assert.rejects(f.service({actor,input,files,idempotencyKey:key}));assert.equal(f.state.requests.length,0);assert.equal(f.disk.size,0);assert.equal(f.state.closed,1)}});
test('retains files on uncertain COMMIT for idempotent retry',async()=>{const f=fixture({commitFail:true});await assert.rejects(f.service({actor,input,files,idempotencyKey:key}),{code:'CREATE_UNCONFIRMED'});assert.equal(f.disk.size,1)});
test('disabled gate does not connect or touch files',async()=>{let opens=0;await assert.rejects(createWebsiteRequest({env:{},openDb:async()=>opens++})({actor,input,files,idempotencyKey:key}),{code:'CREATE_V2_DISABLED'});assert.equal(opens,0)});
test('test router rejects gate OFF before multipart/service; production router is untouched',()=>{const {createWebsiteCreateRouter}=require('../scripts/lib/websiteCreateRouter.cjs');let calls=0;const router=createWebsiteCreateRouter({env:{},createRequest:()=>calls++});const route=router.stack.find(l=>l.route?.path==='/v2/requests').route;const res={status(code){this.statusCode=code;return this},json(body){this.body=body;return this}};route.stack[1].handle({user:actor},res,()=>{throw Error('Gate bypass')});assert.equal(res.statusCode,403);assert.equal(res.body.code,'CREATE_V2_DISABLED');assert.equal(calls,0);assert(!require('node:fs').readFileSync(require.resolve('../src/routes/customRequestRoutes'),'utf8').includes('websiteCreateRouter'))});
