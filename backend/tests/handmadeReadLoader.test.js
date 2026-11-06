const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {loadHandmadeSnapshot:load}=require('../src/services/handmadeReadLoader');
const {adaptHandmadeData}=require('../src/services/handmadeDataAdapter');
const {getProgress}=require('../src/services/handmadeStateMachine');
const NOW='2026-10-25T05:00:00.000Z';
const actor={id:7,role:'customer'};
const source={table:'test_v2_audit'}; // Mock-only storage; never created on a MariaDB instance.
const fields={
 users:['id','role','full_name','password','email'],
 custom_requests:['id','user_id','status','created_at','updated_at','request_code','description'],
 custom_request_images:['id','custom_request_id','image_url','created_at'],
 design_samples:['id','custom_request_id','version','image_url','status','created_by','created_at','note'],
 design_revisions:['id','design_sample_id','customer_id','content','created_at'],
 quotations:['id','custom_request_id','unit_price','quantity','shipping_fee','total_amount','status','created_by','created_at','confirmed_at','quotation_code'],
 orders:['id','custom_request_id','user_id','subtotal','shipping_fee','total_amount','payment_method','payment_status','order_status','created_at','order_code'],
 order_items:['id','order_id','product_id','product_name','price','quantity','subtotal'],
 payments:['id','order_id','payment_method','amount','status','paid_at','created_at','transaction_code'],
 handmade_ai_batches:['id','custom_request_id','prompt','status','created_at'],
 handmade_ai_options:['id','batch_id','image_url','selected_at'],
 handmade_proposals:['id','custom_request_id','quotation_id','design_sample_id','ai_option_id','order_id','status','confirmation_token'],
 test_v2_audit:['custom_request_id','customer_id','workflow_json','evidence_json','system_principals_json'],
};
function fixture(){
 const columns=structuredClone(fields);for(const name of ['handmade_ai_batches','handmade_ai_options','handmade_proposals','test_v2_audit'])delete columns[name];
 return {columns,data:{users:[{id:7,role:'customer',full_name:'Test owner',password:'SECRET_HASH',email:'private@test.invalid'},{id:8,role:'customer',full_name:'Other customer'},{id:9,role:'admin',full_name:'Test admin'}],
 custom_requests:[{id:1,user_id:7,status:'accepted',created_at:NOW,request_code:'TEST-REQUEST'}],custom_request_images:[],design_samples:[],design_revisions:[],quotations:[],orders:[],order_items:[],payments:[]}};
}
function legacyOrder(f){
 f.data.custom_requests[0].status='converted_to_order';
 f.data.orders=[{id:500,custom_request_id:1,user_id:7,subtotal:'400000.00',shipping_fee:'30000.00',total_amount:'430000.00',payment_method:'bank_transfer',payment_status:'pending',order_status:'pending',created_at:NOW}];
 f.data.order_items=[{id:700,order_id:500,product_id:null,product_name:'Test item',price:'200000.00',quantity:2,subtotal:'400000.00'}];
 f.data.payments=[{id:600,order_id:500,payment_method:'bank_transfer',amount:'200000.00',status:'pending',paid_at:null,created_at:NOW}];return f;
}
function v2Fixture(phase='awaiting_production'){
 const phases=['awaiting_samples','generating_samples','choosing_sample','shop_review','shop_approved','quote_sent','quote_accepted','awaiting_deposit','awaiting_production','producing','awaiting_balance','awaiting_shipping','shipping','completed'];
 const events=['SUBMIT_REQUEST','AI_GENERATION_STARTED','AI_SAMPLES_READY','SELECT_SAMPLE','SHOP_APPROVE_SAMPLE','SEND_QUOTATION','ACCEPT_QUOTATION','CREATE_ORDER','CONFIRM_DEPOSIT','START_PRODUCTION','FINISH_PRODUCT','CONFIRM_BALANCE','SHIP_ORDER','COMPLETE_ORDER'];
 const index=phases.indexOf(phase);assert.ok(index>=0);const f=fixture();
 for(const name of ['handmade_ai_batches','handmade_ai_options','handmade_proposals','test_v2_audit']){f.columns[name]=structuredClone(fields[name]);f.data[name]=[];}
 f.columns.payments.push('payment_stage','confirmed_by','confirmation_key','confirmation_paid_before');
 const workflow={workflow_version:2,origin:'new_ai_request',custom_request_id:1,customer_id:7,initialized_at:NOW,phase,revision:index+1,current_batch_id:index>=2?10:null,selection_id:index>=3?41:null,shop_decision_id:index>=4?51:null,quotation_id:index>=5?300:null,order_id:index>=7?500:null};
 const evidence={history:events.slice(0,index+1).map((type,i)=>{const role=['AI_GENERATION_STARTED','AI_SAMPLES_READY','CREATE_ORDER'].includes(type)?'system':['SUBMIT_REQUEST','SELECT_SAMPLE','ACCEPT_QUOTATION'].includes(type)?'customer':'admin';return {revision:i+1,type,actor_id:role==='system'?'ai-worker':role==='customer'?7:9,actor_role:role,at:NOW};}),ai_batches:[],selections:[],shop_decisions:[],quote_versions:[],quote_acceptances:[]};
 if(index>=1){const status=index===1?'generating':'ready';f.data.handmade_ai_batches=[{id:10,custom_request_id:1,prompt:'Test fixture only',status,created_at:NOW}];evidence.ai_batches=[{batch_id:10,custom_request_id:1,kind:'image_generation',status,recorded_at:NOW,recorded_by:'ai-worker'}];}
 if(index>=2)f.data.handmade_ai_options=[101,102,103].map(id=>({id,batch_id:10,image_url:'/fixtures/mock-'+id+'.png',selected_at:index>=3&&id===101?NOW:null}));
 if(index>=3)evidence.selections=[{id:41,custom_request_id:1,batch_id:10,ai_option_id:101,customer_id:7,selected_at:NOW}];
 if(index>=4)evidence.shop_decisions=[{id:51,custom_request_id:1,selection_id:41,ai_option_id:101,decision:'approved',confirmed_by:9,confirmed_at:NOW}];
 if(index>=5){f.data.quotations=[{id:300,custom_request_id:1,unit_price:'200000.00',quantity:2,shipping_fee:'30000.00',total_amount:'430000.00',status:'sent',created_by:9,created_at:NOW,confirmed_at:null}];evidence.quote_versions=[{quotation_id:300,version:1,custom_request_id:1,ai_option_id:101,shop_decision_id:51,sent_at:NOW}];}
 if(index>=6){f.data.quotations[0].status='confirmed';f.data.quotations[0].confirmed_at=NOW;evidence.quote_acceptances=[{quotation_id:300,version:1,custom_request_id:1,customer_id:7,decision:'accepted',decided_at:NOW}];}
 if(index>=7){legacyOrder(f);f.data.payments[0].payment_stage='deposit';f.data.payments[0].confirmed_by=null;}
 if(index>=8){Object.assign(f.data.payments[0],{status:'paid',confirmed_by:9,paid_at:NOW});f.data.orders[0].payment_status='deposit_paid';f.data.orders[0].order_status='confirmed';}
 if(index>=9){workflow.production={started_at:NOW,started_by:9};f.data.orders[0].order_status='processing';}
 if(index>=10){Object.assign(workflow.production,{finished_at:NOW,finished_by:9});f.data.orders[0].order_status='ready';f.data.payments.push({id:601,order_id:500,payment_method:'bank_transfer',payment_stage:'balance',amount:'230000.00',status:'pending',paid_at:null,confirmed_by:null});}
 if(index>=11){Object.assign(f.data.payments[1],{status:'paid',paid_at:NOW,confirmed_by:9});f.data.orders[0].payment_status='paid';}
 if(index>=12){workflow.delivery={shipped_at:NOW,shipped_by:9};f.data.orders[0].order_status='shipping';}
 if(index>=13){Object.assign(workflow.delivery,{completed_at:NOW,completed_by:9});f.data.orders[0].order_status='completed';}
 f.data.test_v2_audit=[{custom_request_id:1,customer_id:7,workflow_json:workflow,evidence_json:evidence,system_principals_json:[{id:'ai-worker',role:'system'}]}];return f;
}
function executor(f,{unscoped,errorTable,rawRows=false}={}){
 const calls=[];const run=async(sql,params=[])=>{
  calls.push({sql,params});assert.match(sql,/^SELECT /);assert.doesNotMatch(sql,/;|FOR UPDATE|LOCK IN SHARE|SELECT \*/i);
  let result;
  if(sql.includes('information_schema.TABLES'))result=Object.keys(f.columns).filter(name=>params.includes(name)).map(TABLE_NAME=>({TABLE_NAME,TABLE_TYPE:'BASE TABLE'}));
  else if(sql.includes('information_schema.COLUMNS'))result=Object.entries(f.columns).filter(([name])=>params.includes(name)).flatMap(([TABLE_NAME,cols])=>cols.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME})));
  else{
   const table=sql.match(/FROM \x60([^\x60]+)\x60/)[1];
   if(table===errorTable)throw Object.assign(new Error('private password=DO_NOT_LEAK'),{code:'ER_TEST_FAILED'});
   assert.ok(f.columns[table],'Queried missing table '+table);
   const data=f.data[table]||[];
   if(table==='test_v2_audit')result=data.filter(row=>String(row.custom_request_id)===String(params[0])).map(row=>({source_request_id:row.custom_request_id,source_customer_id:row.customer_id,workflow_payload:row.workflow_json,evidence_payload:row.evidence_json,system_principals_payload:row.system_principals_json}));
   else if(table===unscoped)result=data;
   else if(table==='users')result=data.filter(row=>params.map(String).includes(String(row.id)));
   else if(table==='custom_requests')result=data.filter(row=>String(row.id)===String(params[0])&&(!sql.includes('AND')||String(row.user_id)===String(params[1])));
   else{const parent={design_revisions:'design_sample_id',payments:'order_id',order_items:'order_id',handmade_ai_options:'batch_id'}[table]||'custom_request_id';result=data.filter(row=>params.map(String).includes(String(row[parent])));}
  }
  result=structuredClone(result);return rawRows?result:[result,[]];
 };
 return {calls,run,db:{execute:run,getConnection(){throw Error('Must not acquire a connection');},beginTransaction(){throw Error('Must not start transaction');},commit(){throw Error('Must not commit');},rollback(){throw Error('Must not rollback');},end(){throw Error('Must not close caller connection');}}};
}
async function run(f,options={},mockOptions={}){const ex=executor(f,mockOptions);return {result:await load(ex.db,{requestId:1,actor,...options}),ex};}

test('loader imports only pure adapter and opens no connection on import',()=>{
 const sandbox={module:{exports:{}},require:name=>{assert.equal(name,'./handmadeDataAdapter');return {adaptHandmadeData};},structuredClone};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/services/handmadeReadLoader'),'utf8'),sandbox);assert.equal(typeof sandbox.module.exports.loadHandmadeSnapshot,'function');
});
test('legacy request reads owner/reference/design/revision/quote/order/payment snapshot without V2 inference',async()=>{
 const f=legacyOrder(fixture());f.data.custom_request_images=[{id:3,custom_request_id:1,image_url:'/fixtures/reference.png'}];f.data.design_samples=[{id:11,custom_request_id:1,version:1,image_url:'/fixtures/design.png',status:'approved',created_by:9}];f.data.design_revisions=[{id:12,design_sample_id:11,customer_id:7,content:'Test revision'}];f.data.quotations=[{id:300,custom_request_id:1,unit_price:'200000.00',quantity:2,shipping_fee:'30000.00',total_amount:'430000.00',status:'confirmed',created_by:9,created_at:NOW}];
 const {result:r}=await run(f);assert.equal(r.status,'ok');assert.equal(r.classification,'legacy');assert.equal(r.snapshot.owner.id,7);assert.equal(r.snapshot.tables.design_revisions[0].customer_id,7);assert.equal(r.snapshot.tables.payments[0].amount,'200000.00');assert.equal(r.adaptation.state,null);assert.equal(r.adaptation.legacy.alterActions,false);
});
test('missing optional AI tables are reported as unavailable, never queried or replaced with false completion',async()=>{
 const {result:r,ex}=await run(fixture());assert.equal(r.status,'ok');assert.equal(r.classification,'legacy');assert.equal(r.sources.handmade_ai_batches.available,false);assert.equal(Object.hasOwn(r.snapshot.tables,'handmade_ai_batches'),false);assert.equal(r.adaptation.progress,null);
 assert.equal(ex.calls.some(call=>/FROM \x60handmade_/.test(call.sql)),false);
});
test('existing optional tables are metadata-checked; incompatible optional columns are not queried',async()=>{
 const f=fixture();f.columns.handmade_ai_batches=['id'];const {result:r,ex}=await run(f);assert.equal(r.classification,'legacy');assert.equal(r.sources.handmade_ai_batches.compatible,false);assert.ok(r.warnings.some(w=>w.code==='OPTIONAL_COLUMNS_MISSING'));assert.equal(ex.calls.some(call=>call.sql.includes('FROM \x60handmade_ai_batches\x60')),false);
});
test('V2 generating, selected, quoted, ordered and deposited snapshots combine with adapter/state machine',async()=>{
 for(const phase of ['generating_samples','shop_review','quote_sent','awaiting_deposit','awaiting_production','completed']){
  const {result:r}=await run(v2Fixture(phase),{v2Source:source});assert.equal(r.status,'ok',JSON.stringify(r.issues));assert.equal(r.classification,'v2');assert.equal(r.adaptation.state.phase,phase);assert.deepEqual(r.adaptation.progress,getProgress(r.adaptation.state));assert.equal(r.adaptation.progress.steps.length,8);
  if(phase==='awaiting_deposit')assert.equal(r.adaptation.progress.amounts.collected,'0.00');
 }
});
test('V2 can load JSON strings from explicit source without assuming a database audit table by default',async()=>{
 const f=v2Fixture();const row=f.data.test_v2_audit[0];for(const key of ['workflow_json','evidence_json','system_principals_json'])row[key]=JSON.stringify(row[key]);
 const {result:r}=await run(f,{v2Source:source});assert.equal(r.classification,'v2');
 const {result:without,ex}=await run(v2Fixture('shop_review'));assert.equal(without.classification,'legacy');assert.equal(ex.calls.some(call=>call.sql.includes('FROM \x60test_v2_audit\x60')),false);
});
test('request version 2 without explicit audit source stays unknown and requires review',async()=>{
 const f=fixture();f.columns.custom_requests.push('workflow_version');f.data.custom_requests[0].workflow_version=2;const {result:r}=await run(f);assert.equal(r.status,'needs_review');assert.equal(r.classification,'unknown');assert.equal(r.adaptation.state,null);
});
test('customer access uses ownership filter; admin role is checked against the database',async()=>{
 const f=fixture();f.data.custom_requests[0].user_id=8;const {result:r,ex}=await run(f);assert.equal(r.status,'not_found');assert.equal(r.snapshot,null);assert.equal(ex.calls.some(call=>call.sql.includes('FROM \x60payments\x60')),false);
 const forged=await run(fixture(),{actor:{id:7,role:'admin'}});assert.equal(forged.result.status,'forbidden');assert.equal(forged.ex.calls.some(call=>call.sql.includes('FROM \x60custom_requests\x60')),false);
 const admin=await run(fixture(),{actor:{id:9,role:'admin'}});assert.equal(admin.result.status,'ok');
});
test('executor returning a foreign request despite SQL filter is rejected without leaking snapshot',async()=>{
 const f=fixture();f.data.custom_requests[0].user_id=8;const {result:r}=await run(f,{}, {unscoped:'custom_requests'});assert.equal(r.status,'forbidden');assert.equal(r.snapshot,null);
});
test('wrong request images, foreign revision customers and wrong order customers are rejected',async()=>{
 const image=fixture();image.data.custom_request_images=[{id:3,custom_request_id:2,image_url:'private.png'}];let r=(await run(image,{}, {unscoped:'custom_request_images'})).result;assert.equal(r.issues[0].code,'WRONG_REQUEST');assert.equal(r.snapshot,null);
 const revision=fixture();revision.data.design_samples=[{id:11,custom_request_id:1,version:1,image_url:'test.png',status:'approved'}];revision.data.design_revisions=[{id:12,design_sample_id:11,customer_id:8,content:'Private'}];r=(await run(revision)).result;assert.equal(r.issues[0].code,'WRONG_CUSTOMER');assert.equal(r.snapshot,null);
 const order=legacyOrder(fixture());order.data.orders[0].user_id=8;r=(await run(order)).result;assert.equal(r.issues[0].code,'WRONG_CUSTOMER');assert.equal(r.snapshot,null);
});
test('payment must belong to a validated request order even when a broken executor returns extra rows',async()=>{
 const f=legacyOrder(fixture());f.data.payments[0].order_id=999;const {result:r}=await run(f,{}, {unscoped:'payments'});assert.equal(r.issues[0].code,'WRONG_PARENT');assert.equal(r.snapshot,null);
});
test('duplicate rows and duplicate design versions are errors; multiple orders are not hidden by LIMIT 1',async()=>{
 const f=fixture();f.data.custom_requests.push({...f.data.custom_requests[0]});assert.equal((await run(f)).result.issues[0].code,'DUPLICATE_ROW');
 const d=fixture();d.data.design_samples=[{id:11,custom_request_id:1,version:1,image_url:'a',status:'approved'},{id:12,custom_request_id:1,version:1,image_url:'b',status:'approved'}];assert.equal((await run(d)).result.issues[0].code,'DUPLICATE_OR_INVALID_DESIGN_VERSION');
 const orders=legacyOrder(fixture());orders.data.orders.push({...orders.data.orders[0],id:501});const r=(await run(orders)).result;assert.equal(r.status,'needs_review');assert.equal(r.adaptation.issues[0].code,'MULTIPLE_ORDERS');
});
test('abnormal paid history is kept raw for review, not interpreted as V2 or fully paid',async()=>{
 const f=legacyOrder(fixture());f.data.orders[0].payment_status='paid';Object.assign(f.data.payments[0],{status:'paid',paid_at:NOW});const {result:r}=await run(f);assert.equal(r.status,'needs_review');assert.equal(r.classification,'legacy');assert.equal(r.snapshot.tables.payments[0].amount,'200000.00');assert.equal(r.snapshot.tables.payments[0].status,'paid');assert.equal(r.adaptation.state,null);
});
test('V2 payment method/amount/admin anomalies remain adapter review results with no invented receipts',async()=>{
 const f=v2Fixture();f.data.payments[0].amount='430000.00';const {result:r}=await run(f,{v2Source:source});assert.equal(r.classification,'unknown');assert.equal(r.status,'needs_review');assert.equal(r.adaptation.state,null);assert.equal(r.snapshot.tables.payments[0].amount,'430000.00');
});
test('SQL timestamps stay raw and timezone is supplied explicitly to the adapter',async()=>{
 const f=v2Fixture();f.data.payments[0].paid_at='2026-10-25 12:00:00';const a=await run(f,{v2Source:source});assert.equal(a.result.issues[0].code,'TIMEZONE_REQUIRED');assert.equal(a.result.snapshot.tables.payments[0].paid_at,'2026-10-25 12:00:00');
 const b=await run(f,{v2Source:source,databaseTimeZone:'+07:00'});assert.equal(b.result.status,'ok');assert.equal(b.result.adaptation.state.receipts[0].confirmedAt,NOW);
});
test('query failures never become empty valid collections and expose no driver message, SQL or private data',async()=>{
 const {result:r}=await run(legacyOrder(fixture()),{}, {errorTable:'payments'});assert.equal(r.status,'query_error');assert.equal(r.snapshot,null);assert.equal(r.adaptation,null);assert.equal(r.issues[0].driverCode,'ER_TEST_FAILED');assert.doesNotMatch(JSON.stringify(r),/DO_NOT_LEAK|password=/);
});
test('missing required table or column is detected by metadata before reading data',async()=>{
 const f=fixture();delete f.columns.payments;const {result:r,ex}=await run(f);assert.equal(r.issues[0].code,'MISSING_REQUIRED_TABLE');assert.equal(r.snapshot,null);assert.equal(ex.calls.length,2);
 const c=fixture();c.columns.orders=c.columns.orders.filter(name=>name!=='user_id');assert.equal((await run(c)).result.issues[0].code,'MISSING_REQUIRED_COLUMNS');
});
test('SELECT projections do not request passwords or unused tokens even if driver returns extra columns',async()=>{
 const f=fixture();const {result:r,ex}=await run(f);assert.equal(r.status,'ok');assert.doesNotMatch(JSON.stringify(r.snapshot),/SECRET_HASH|private@test.invalid/);
 for(const call of ex.calls){assert.match(call.sql,/^SELECT /);assert.doesNotMatch(call.sql,/password|confirmation_token|FOR UPDATE|INSERT|UPDATE |DELETE |ALTER |CREATE |DROP /i);}
});
test('executor can be a function, query-only object or mysql2 execute object, with raw rows or tuples',async()=>{
 const f=fixture();for(const rawRows of [false,true]){const ex=executor(f,{rawRows});for(const db of [ex.run,{query:ex.run},ex.db]){const r=await load(db,{requestId:1,actor});assert.equal(r.status,'ok');}}
});
test('invalid identity or SQL identifier does not execute any query',async()=>{
 for(const options of [{requestId:'1 OR 1=1'},{actor:null},{v2Source:{table:'users; DROP TABLE users'}}]){const {result:r,ex}=await run(fixture(),options);assert.equal(r.snapshot,null);assert.equal(ex.calls.length,0);}
});
test('cross-request V2 source, forged customer audit and system impersonation cannot leak a snapshot',async()=>{
 const f=v2Fixture();f.data.test_v2_audit[0].customer_id=8;assert.equal((await run(f,{v2Source:source})).result.issues[0].code,'WRONG_V2_OWNER');
 const c=v2Fixture();c.data.test_v2_audit[0].evidence_json.selections[0].customer_id=8;const r=(await run(c,{v2Source:source})).result;assert.equal(r.issues[0].code,'WRONG_CUSTOMER');assert.equal(r.snapshot,null);
 const s=v2Fixture();s.data.test_v2_audit[0].system_principals_json=[{id:'ai-worker',role:'admin'}];assert.equal((await run(s,{v2Source:source})).result.issues[0].code,'INVALID_SYSTEM_PRINCIPAL');
});
test('V2 duplicate audit records and malformed JSON cannot be picked arbitrarily',async()=>{
 const f=v2Fixture();f.data.test_v2_audit.push({...f.data.test_v2_audit[0]});assert.equal((await run(f,{v2Source:source})).result.issues[0].code,'DUPLICATE_V2_RECORD');
 const bad=v2Fixture();bad.data.test_v2_audit[0].workflow_json='{bad JSON';assert.equal((await run(bad,{v2Source:source})).result.issues[0].code,'INVALID_V2_JSON');
});
test('loader does not mutate source rows, returned dates or caller configuration',async()=>{
 const f=legacyOrder(fixture());f.data.orders[0].created_at=new Date(NOW);const before=structuredClone(f);const opts={requestId:1,actor};Object.freeze(opts);const ex=executor(f);const r=await load(ex.db,opts);assert.equal(r.status,'ok');assert.deepEqual(f,before);assert.ok(r.snapshot.tables.orders[0].created_at instanceof Date);r.snapshot.tables.payments[0].amount='1.00';assert.equal(f.data.payments[0].amount,'200000.00');
});

test('explicitly configured but missing/incompatible V2 storage is unknown, not silently legacy',async()=>{
 const absent=await run(fixture(),{v2Source:source});assert.equal(absent.result.status,'needs_review');assert.equal(absent.result.classification,'unknown');assert.equal(absent.result.issues[0].code,'V2_SOURCE_UNAVAILABLE');assert.equal(absent.ex.calls.some(call=>call.sql.includes('FROM \x60test_v2_audit\x60')),false);
 const partial=v2Fixture();partial.columns.test_v2_audit=partial.columns.test_v2_audit.filter(name=>name!=='evidence_json');assert.equal((await run(partial,{v2Source:source})).result.issues[0].code,'V2_SOURCE_UNAVAILABLE');
});
test('optional options table without a batch source is not queried with an unscoped fallback',async()=>{
 const f=fixture();f.columns.handmade_ai_options=structuredClone(fields.handmade_ai_options);f.data.handmade_ai_options=[{id:101,batch_id:999,image_url:'private'}];const {result:r,ex}=await run(f);assert.equal(r.status,'ok');assert.equal(r.classification,'legacy');assert.equal(Object.hasOwn(r.snapshot.tables,'handmade_ai_options'),false);assert.ok(r.warnings.some(row=>row.code==='OPTIONAL_PARENT_UNAVAILABLE'));assert.equal(ex.calls.some(call=>call.sql.includes('FROM \x60handmade_ai_options\x60')),false);
});
test('raw confirmed proposals do not enroll legacy requests and unused confirmation tokens are omitted',async()=>{
 const f=legacyOrder(fixture());f.data.design_samples=[{id:11,custom_request_id:1,version:1,image_url:'fixture.png',status:'approved',created_by:9}];f.data.quotations=[{id:300,custom_request_id:1,unit_price:'200000.00',quantity:2,shipping_fee:'30000.00',total_amount:'430000.00',status:'confirmed',created_by:9,created_at:NOW}];f.columns.handmade_proposals=structuredClone(fields.handmade_proposals);f.data.handmade_proposals=[{id:70,custom_request_id:1,quotation_id:300,design_sample_id:11,ai_option_id:null,order_id:500,status:'confirmed',confirmation_token:'SECRET_CONFIRMATION_TOKEN'}];
 const {result:r}=await run(f);assert.equal(r.status,'ok');assert.equal(r.classification,'legacy');assert.equal(r.snapshot.tables.handmade_proposals.length,1);assert.doesNotMatch(JSON.stringify(r.snapshot),/SECRET_CONFIRMATION_TOKEN/);
});
test('metadata query failure is reported safely and no application rows are subsequently read',async()=>{
 const calls=[];const r=await load(async sql=>{calls.push(sql);throw Object.assign(new Error('private connection information'),{code:'ER_ACCESS_DENIED_ERROR'});},{requestId:1,actor});assert.equal(r.status,'query_error');assert.equal(r.snapshot,null);assert.equal(calls.length,1);assert.equal(r.issues[0].source,'metadata.tables');assert.doesNotMatch(JSON.stringify(r),/private connection/);
});
test('read result must be rows, not an accidental mutation result or a partial-success placeholder',async()=>{
 const r=await load(async()=>({affectedRows:1}),{requestId:1,actor});assert.equal(r.status,'needs_review');assert.equal(r.issues[0].code,'INVALID_QUERY_RESULT');assert.equal(r.snapshot,null);
});

test('a partial row projection is not accepted as a complete backend snapshot',async()=>{
 const f=fixture();delete f.data.custom_requests[0].created_at;const {result:r}=await run(f);assert.equal(r.status,'needs_review');assert.equal(r.issues[0].code,'INCOMPLETE_ROW');assert.equal(r.snapshot,null);assert.equal(r.adaptation,null);
});
