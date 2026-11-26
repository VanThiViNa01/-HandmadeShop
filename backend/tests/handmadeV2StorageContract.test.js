// Activation is tested with the real gate in handmadeActivation.test.js; injected gates below isolate existing algorithms.
// Phase 4 only: every image, record, executor and AI response below is synthetic.
// No schema creation, disk upload, network call or live API integration.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const machine=require('../src/services/handmadeStateMachine');
const {adaptHandmadeData:adapt}=require('../src/services/handmadeDataAdapter');
const {loadHandmadeSnapshot:load}=require('../src/services/handmadeReadLoader');
const NOW='2026-10-26T05:00:00.000Z';
const owner={id:7,role:'customer'},admin={id:9,role:'admin'},worker={id:'ai-worker',role:'system'};
const roles={SUBMIT_REQUEST:owner,AI_GENERATION_STARTED:worker,AI_SAMPLES_READY:worker,SELECT_SAMPLE:owner,SHOP_APPROVE_SAMPLE:admin,SHOP_REJECT_SAMPLE:admin,SHOP_REQUEST_REVISION:admin,REQUEST_ADJUSTMENT:owner,SEND_QUOTATION:admin,ACCEPT_QUOTATION:owner,CREATE_ORDER:worker};
function storage(){
 let state=machine.createState({requestId:1,customerId:7});
 const tables={custom_request_images:[],design_samples:[],design_revisions:[],quotations:[],orders:[],order_items:[],payments:[],handmade_ai_batches:[],handmade_ai_options:[],handmade_proposals:[]};
 const evidence={ai_batches:[],selections:[],shop_decisions:[],quote_versions:[],quote_acceptances:[]};
 const pointers={current_batch_id:null,selection_id:null,shop_decision_id:null,quotation_id:null,order_id:null};
 const request={id:1,user_id:7,status:'pending',created_at:NOW};
 const principals=[owner,admin,worker];
 return {get state(){return state;},
  apply(type,payload={},context={},actor=roles[type]){
   const next=machine.transition(state,{type,payload,expectedRevision:state.revision},{actor,at:NOW,...context});
   if(type==='AI_SAMPLES_READY'){
    const batch=context.batch;tables.handmade_ai_batches.push({id:batch.id,custom_request_id:1,prompt:'Mock imagery only',status:'ready',created_at:NOW});
    for(const image of batch.options)tables.handmade_ai_options.push({id:image.id,batch_id:batch.id,image_url:image.imageUrl,selected_at:null});
    evidence.ai_batches.push({batch_id:batch.id,custom_request_id:1,kind:'image_generation',status:'ready',recorded_by:worker.id,recorded_at:NOW});pointers.current_batch_id=batch.id;
   }
   if(type==='SELECT_SAMPLE'){
    for(const option of tables.handmade_ai_options)option.selected_at=null;
    const option=tables.handmade_ai_options.find(option=>String(option.id)===String(payload.sampleId));option.selected_at=NOW;
    const id=41+evidence.selections.length;evidence.selections.push({id,custom_request_id:1,batch_id:option.batch_id,ai_option_id:option.id,customer_id:7,selected_at:NOW});pointers.selection_id=id;pointers.shop_decision_id=null;
   }
   if(type.startsWith('SHOP_')){
    const id=51+evidence.shop_decisions.length;evidence.shop_decisions.push({id,custom_request_id:1,selection_id:pointers.selection_id,ai_option_id:payload.sampleId,decision:next.shopDecision.decision,confirmed_by:9,confirmed_at:NOW,...(payload.reason?{reason:payload.reason}:{})});pointers.shop_decision_id=id;
   }
   if(type==='REQUEST_ADJUSTMENT'){
    if(pointers.quotation_id!=null){tables.quotations.find(row=>String(row.id)===String(pointers.quotation_id)).status='cancelled';tables.handmade_proposals.find(row=>String(row.quotation_id)===String(pointers.quotation_id)).status='superseded';}
    Object.assign(pointers,{current_batch_id:null,selection_id:null,shop_decision_id:null,quotation_id:null});
   }
   if(type==='SEND_QUOTATION'){
    const q=next.quotes.find(row=>row.id===String(payload.quoteId)),version=evidence.quote_versions.length+1,designId=900+version;
    const image=tables.handmade_ai_options.find(row=>String(row.id)===q.sampleId);
    tables.design_samples.push({id:designId,custom_request_id:1,version,image_url:image.image_url,status:'pending',created_by:9,created_at:NOW});
    tables.quotations.push({id:payload.quoteId,custom_request_id:1,quotation_code:'MOCK-'+payload.quoteId,unit_price:q.unitPrice,quantity:q.quantity,shipping_fee:q.shippingFee,total_amount:q.total,status:'sent',created_by:9,created_at:NOW,confirmed_at:null});
    evidence.quote_versions.push({quotation_id:payload.quoteId,version,custom_request_id:1,ai_option_id:Number(q.sampleId),shop_decision_id:pointers.shop_decision_id,sent_at:NOW});
    tables.handmade_proposals.push({id:80+version,custom_request_id:1,quotation_id:payload.quoteId,quotation_version:version,design_sample_id:designId,ai_option_id:Number(q.sampleId),order_id:null,status:'sent'});pointers.quotation_id=payload.quoteId;
   }
   if(type==='ACCEPT_QUOTATION'){
    const row=tables.quotations.find(row=>String(row.id)===String(payload.quoteId));row.status='confirmed';row.confirmed_at=NOW;
    const version=evidence.quote_versions.find(row=>String(row.quotation_id)===String(payload.quoteId));evidence.quote_acceptances.push({quotation_id:payload.quoteId,version:version.version,custom_request_id:1,customer_id:7,decision:'accepted',decided_at:NOW});
   }
   if(type==='CREATE_ORDER'){
    const order=next.order;tables.orders.push({id:Number(order.id),custom_request_id:1,user_id:7,subtotal:order.subtotal,shipping_fee:order.shippingFee,total_amount:order.total,payment_method:'bank_transfer',payment_status:'pending',order_status:'pending',created_at:NOW});
    const q=next.quotes.find(q=>q.id===order.quoteId);tables.order_items.push({id:700,order_id:Number(order.id),product_id:null,product_name:'Mock handmade item',price:q.unitPrice,quantity:q.quantity,subtotal:q.subtotal});
    tables.payments.push({id:600,order_id:Number(order.id),payment_method:'bank_transfer',payment_stage:'deposit',amount:order.deposit,status:'pending',paid_at:null,confirmed_by:null});
    const proposal=tables.handmade_proposals.find(row=>String(row.quotation_id)===order.quoteId);proposal.order_id=Number(order.id);proposal.status='confirmed';pointers.order_id=Number(order.id);
   }
   state=next;return next;
  },
  snapshot(){
   const workflow={workflow_version:2,origin:'new_ai_request',custom_request_id:1,customer_id:7,initialized_at:NOW,phase:state.phase,revision:state.revision,...pointers};
   const history=state.history.map(row=>({type:row.type,actor_id:row.by,actor_role:row.role,at:row.at,revision:row.revision}));
   return structuredClone({request,tables,principals,workflow,evidence:{...evidence,history}});
  }
 };
}
const batch=(id=10,first=101)=>({id,requestId:1,origin:'ai',status:'ready',options:[0,1,2].map(n=>({id:first+n,imageUrl:'/fixtures/NOT-REAL-AI-'+(first+n)+'.png'}))});
function selected(){const d=storage();d.apply('SUBMIT_REQUEST');d.apply('AI_GENERATION_STARTED');d.apply('AI_SAMPLES_READY',{}, {batch:batch()});d.apply('SELECT_SAMPLE',{sampleId:101});return d;}
const sendQuote=(d,id=300,sampleId=101)=>d.apply('SEND_QUOTATION',{quoteId:id,sampleId,unitPrice:'200000.00',quantity:2,shippingFee:'30000.00'});
function approved(){const d=selected();d.apply('SHOP_APPROVE_SAMPLE',{sampleId:101});return d;}
function accepted(){const d=approved();sendQuote(d);d.apply('ACCEPT_QUOTATION',{quoteId:300});return d;}
function makeOrder(d){return d.apply('CREATE_ORDER',{}, {order:{id:500,requestId:1,customerId:7,quoteId:300,status:'pending',subtotal:'400000.00',shippingFee:'30000.00',total:'430000.00'}});}
const rejects=(fn,code)=>assert.throws(fn,error=>error.code===code);

// Proposed checkpoint envelope through the ACTUAL SELECT-only loader.
async function throughLoader(s){
 const fields={users:['id','role','full_name'],custom_requests:['id','user_id','status','created_at'],custom_request_images:['id','custom_request_id','image_url'],design_samples:['id','custom_request_id','version','image_url','status','created_by','created_at'],design_revisions:['id','design_sample_id','customer_id','content'],quotations:['id','custom_request_id','unit_price','quantity','shipping_fee','total_amount','status','created_by','created_at','confirmed_at'],orders:['id','custom_request_id','user_id','subtotal','shipping_fee','total_amount','payment_method','payment_status','order_status','created_at'],order_items:['id','order_id','product_id','product_name','price','quantity','subtotal'],payments:['id','order_id','payment_method','amount','status','paid_at','payment_stage','confirmed_by'],handmade_ai_batches:['id','custom_request_id','prompt','status','created_at'],handmade_ai_options:['id','batch_id','image_url','selected_at'],handmade_proposals:['id','custom_request_id','quotation_id','design_sample_id','ai_option_id','order_id','status'],handmade_workflows:['custom_request_id','customer_id','workflow_json','evidence_json','system_principals_json','workflow_version','phase','revision']};
 const rows={...s.tables,users:s.principals.filter(row=>row.role!=='system'),custom_requests:[s.request]};
 const calls=[];
 const execute=async(sql,params=[])=>{
  calls.push(sql);assert.match(sql,/^SELECT /);
  if(sql.includes('information_schema.TABLES'))return [Object.keys(fields).map(TABLE_NAME=>({TABLE_NAME,TABLE_TYPE:'BASE TABLE'})),[]];
  if(sql.includes('information_schema.COLUMNS'))return [Object.entries(fields).flatMap(([TABLE_NAME,cols])=>cols.map(COLUMN_NAME=>({TABLE_NAME,COLUMN_NAME}))),[]];
  const table=sql.match(/FROM \x60([^\x60]+)\x60/)[1];
  if(table==='handmade_workflows')return [[{source_request_id:1,source_customer_id:7,workflow_payload:JSON.stringify(s.workflow),evidence_payload:JSON.stringify(s.evidence),system_principals_payload:JSON.stringify(s.principals.filter(row=>row.role==='system'))}],[]];
  const all=rows[table]||[];
  const key=table==='users'||table==='custom_requests'?'id':{design_revisions:'design_sample_id',order_items:'order_id',payments:'order_id',handmade_ai_options:'batch_id'}[table]||'custom_request_id';
  return [all.filter(row=>params.map(String).includes(String(row[key]))),[]];
 };
 return {result:await load(execute,{requestId:1,actor:owner,v2Source:{table:'handmade_workflows'}}),calls};
}

test('proposed checkpoint JSON + existing rows round-trip through loader, adapter and eight-step model',async()=>{
 const d=accepted();makeOrder(d);const s=d.snapshot();const {result:r,calls}=await throughLoader(s);
 assert.equal(r.status,'ok',JSON.stringify(r.issues));assert.equal(r.classification,'v2');assert.equal(r.adaptation.state.phase,'awaiting_deposit');assert.equal(r.adaptation.progress.steps.length,8);assert.equal(r.adaptation.progress.amounts.collected,'0.00');assert.equal(r.adaptation.state.order.id,'500');assert.ok(calls.every(sql=>sql.startsWith('SELECT ')));
});
test('mocked image-generation batch contains exactly three persistent options, not three products',()=>{
 const d=storage();d.apply('SUBMIT_REQUEST');d.apply('AI_SAMPLES_READY',{}, {batch:batch()});const s=d.snapshot();assert.equal(s.tables.handmade_ai_options.length,3);assert.equal(Object.hasOwn(s.tables,'products'),false);assert.equal(adapt(s).requiresReview,false);assert.equal(adapt(s).state.selection,null);
});
test('two or duplicate options cannot be published as a ready V2 batch',()=>{
 const d=storage();d.apply('SUBMIT_REQUEST');assert.throws(()=>d.apply('AI_SAMPLES_READY',{}, {batch:{...batch(),options:batch().options.slice(0,2)}}));assert.throws(()=>d.apply('AI_SAMPLES_READY',{}, {batch:{...batch(),options:[batch().options[0],batch().options[0],batch().options[2]]}}));assert.equal(d.snapshot().tables.handmade_ai_batches.length,0);
});
test('customer selection persists independently from shop approval and official quote',()=>{
 const d=selected();const s=d.snapshot(),r=adapt(s);assert.equal(r.requiresReview,false);assert.equal(s.evidence.selections.length,1);assert.equal(s.evidence.shop_decisions.length,0);assert.equal(s.tables.quotations.length,0);assert.equal(r.state.shopDecision,null);assert.equal(r.progress.steps[2].status,'waiting');
});
test('shop rejection is persisted with actor/time/reason and cannot publish a price',()=>{
 const d=selected();d.apply('SHOP_REJECT_SAMPLE',{sampleId:101,reason:'Test: không sản xuất được mẫu này'});const s=d.snapshot(),r=adapt(s);assert.equal(r.requiresReview,false);assert.equal(r.state.shopDecision.decision,'rejected');assert.equal(s.evidence.shop_decisions[0].confirmed_by,9);rejects(()=>sendQuote(d),'OUT_OF_ORDER');assert.equal(s.tables.quotations.length,0);
});
test('shop approval precedes official versioned quote; sent quote does not mean acceptance',()=>{
 const d=approved();sendQuote(d);const s=d.snapshot(),r=adapt(s);assert.equal(r.requiresReview,false);assert.equal(s.evidence.quote_versions[0].shop_decision_id,51);assert.equal(s.tables.handmade_proposals[0].quotation_version,1);assert.equal(r.state.quotes[0].status,'sent');assert.equal(r.state.order,null);
});
test('official quote before shop approval is rejected without changing any storage projection',()=>{
 const d=selected();const before=d.snapshot();rejects(()=>sendQuote(d),'OUT_OF_ORDER');assert.deepEqual(d.snapshot(),before);
});
test('a customer cannot choose another request option or impersonate another request owner',()=>{
 const d=selected();rejects(()=>d.apply('SELECT_SAMPLE',{sampleId:999}),'SAMPLE_NOT_IN_CURRENT_BATCH');rejects(()=>d.apply('SELECT_SAMPLE',{sampleId:102},{},{id:8,role:'customer'}),'FORBIDDEN');assert.equal(d.snapshot().evidence.selections.length,1);
});
test('revision/reselection retains old choices and approval records; a new choice needs new shop approval',()=>{
 const d=approved();d.apply('REQUEST_ADJUSTMENT',{reason:'Test: đổi màu và tạo lại mẫu'});d.apply('AI_SAMPLES_READY',{}, {batch:batch(11,201)});d.apply('SELECT_SAMPLE',{sampleId:201});
 const s=d.snapshot(),r=adapt(s);assert.equal(r.requiresReview,false,JSON.stringify(r.issues));assert.equal(s.tables.handmade_ai_options.length,6);assert.equal(s.evidence.selections.length,2);assert.equal(s.evidence.shop_decisions.length,1);assert.equal(r.state.shopDecision,null);rejects(()=>sendQuote(d,301,201),'OUT_OF_ORDER');
 d.apply('SHOP_APPROVE_SAMPLE',{sampleId:201});sendQuote(d,301,201);assert.equal(adapt(d.snapshot()).requiresReview,false);
});
test('quote revision preserves old quote/proposal and acceptance binds the new exact version',()=>{
 const d=approved();sendQuote(d);d.apply('REQUEST_ADJUSTMENT',{reason:'Test: điều chỉnh mẫu trước khi đồng ý giá'});d.apply('AI_SAMPLES_READY',{}, {batch:batch(11,201)});d.apply('SELECT_SAMPLE',{sampleId:201});d.apply('SHOP_APPROVE_SAMPLE',{sampleId:201});sendQuote(d,301,201);
 let s=d.snapshot();assert.equal(s.tables.quotations[0].status,'cancelled');assert.equal(s.tables.handmade_proposals[0].status,'superseded');assert.equal(s.evidence.quote_versions[1].version,2);assert.equal(adapt(s).requiresReview,false,JSON.stringify(adapt(s).issues));
 rejects(()=>d.apply('ACCEPT_QUOTATION',{quoteId:300}),'STALE_QUOTE');d.apply('ACCEPT_QUOTATION',{quoteId:301});s=d.snapshot();assert.equal(s.evidence.quote_acceptances[0].version,2);assert.equal(adapt(s).requiresReview,false);
});
test('accepted quote admits one pending order and deposit only; repeated creation is rejected',()=>{
 const d=accepted();makeOrder(d);rejects(()=>makeOrder(d),'DUPLICATE_ORDER');const s=d.snapshot();assert.equal(s.tables.orders.length,1);assert.equal(s.tables.payments.length,1);assert.equal(s.tables.payments[0].status,'pending');assert.equal(s.tables.payments[0].amount,'200000.00');assert.equal(s.tables.orders[0].shipping_fee,'30000.00');assert.equal(adapt(s).progress.amounts.collected,'0.00');
});
test('checkpoint revision conflicts, stale selection links and false provider attestation require review',()=>{
 const d=approved();sendQuote(d);const s=d.snapshot();s.workflow.revision++;assert.equal(adapt(s).requiresReview,true);
 const stale=d.snapshot();stale.workflow.selection_id=999;assert.equal(adapt(stale).requiresReview,true);
 const textOnly=d.snapshot();textOnly.evidence.ai_batches[0].kind='text_analysis';assert.equal(adapt(textOnly).requiresReview,true);
});
test('historical accepted/approved/quoted requests without registration remain on the legacy contract',()=>{
 for(const status of ['accepted','design_approved','quotation_confirmed']){
  const s={request:{id:1,user_id:7,status,created_at:NOW},tables:{design_samples:[],quotations:[],orders:[],payments:[]}};
  if(status==='design_approved')s.tables.design_samples=[{id:11,custom_request_id:1,version:1,status:'approved'}];if(status==='quotation_confirmed')s.tables.quotations=[{id:300,custom_request_id:1,status:'confirmed'}];
  const before=structuredClone(s),r=adapt(s);assert.equal(r.mode,'legacy');assert.equal(r.requiresReview,false);assert.equal(r.legacy.alterActions,false);assert.equal(r.state,null);assert.deepEqual(s,before);
 }
});

// Exercise the current Cloudflare image-service boundary with fake service/fs/SQL. No provider or filesystem is used.
function aiHarness({configured=true,providerOk=true,metadataReady=true}={}){
 const calls={fetch:[],writes:[],queries:[],batchStatus:null};
 const request={id:1,user_id:7,status:'pending',product_type:'Móc khóa len',description:'Test synthetic idea',color:'green',size:'small'};
 const execute=async(sql,params=[])=>{
  calls.queries.push(sql);if(sql.includes('information_schema.TABLES'))return [[{total:metadataReady?3:0}]];
  if(sql.startsWith('SELECT * FROM custom_requests'))return [[request]];
  if(sql.startsWith('SELECT image_url FROM custom_request_images'))return [[]];
  if(sql.startsWith('SELECT id FROM orders'))return [[]];if(sql.startsWith('SELECT id, status FROM handmade_ai_batches'))return [[]];
  if(sql.startsWith('INSERT INTO handmade_ai_batches'))return [{insertId:10}];
  if(sql.startsWith('INSERT INTO handmade_ai_options'))return [{insertId:101}];
  if(sql.startsWith('UPDATE handmade_ai_batches')){calls.batchStatus=sql.includes("'ready'")?'ready':'failed';return [{affectedRows:1}];}
  throw Error('Unexpected fake SQL '+sql);
 };
 const connection={execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}};
 const fakeFs={mkdir:async()=>{},writeFile:async(file,data)=>{calls.writes.push({file,bytes:data.length});},unlink:async()=>{}};
 const cloudflareService={createHandmadeCloudflareImageService:()=>({generate:async({prompt,referenceFiles,count})=>{if(!configured)throw Object.assign(Error('Mock service not configured'),{status:503});calls.fetch.push({prompt,referenceCount:referenceFiles.length,count});if(!providerOk)throw Object.assign(Error('Mock provider failure'),{status:502});return {items:Array.from({length:count},()=>({buffer:Buffer.from('synthetic image bytes; fake service boundary'),ext:'.png',mime:'image/png'}))};}}),MAX_PROMPT_LENGTH:2048};
 const sandbox={module:{exports:{}},__dirname:path.resolve(__dirname,'../src/controllers'),console:{error(){}},process:{env:configured?{HANDMADE_AI_ENABLED:'true',HANDMADE_AI_PROVIDER:'cloudflare-workers-ai',HANDMADE_AI_QUOTA_APPROVED:'true',CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'MOCK_ONLY_NOT_A_REAL_TOKEN'}:{}},Buffer,AbortSignal,
 require:name=>{if(name==='../services/handmadeActivation')return {assertCombinedWriteAllowed(){if(!metadataReady)throw Object.assign(Error('Mock unavailable schema'),{status:503});}};if(name==='../config/uploadRoot')return 'test-upload-root';if(name==='../utils/imageValidation')return require('../src/utils/imageValidation');if(name==='../services/handmadeCloudflareImageService')return cloudflareService;if(name==='fs/promises')return fakeFs;if(name==='../config/database')return {execute,getConnection:async()=>connection};if(name==='../utils/handmadeWorkflow')return require('../src/utils/handmadeWorkflow');if(name==='../services/paymentService')return {};if(name==='path'||name==='crypto')return require(name);throw Error('Unexpected dependency');}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/controllers/handmadeWorkflowController'),'utf8'),sandbox);
 return {calls,run:async(user=owner)=>{const res={statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};await sandbox.module.exports.generateAiOptions({params:{id:1},user},res);return res;}};
}
test('existing AI code requests three images and persists three mocked files/options without network or disk',async()=>{
 const h=aiHarness();const result=await h.run();assert.equal(result.statusCode,201);assert.equal(h.calls.fetch.length,1);assert.equal(h.calls.fetch[0].count,3);assert.match(h.calls.fetch[0].prompt,/Móc khóa len/);assert.equal(h.calls.writes.length,3);assert.equal(h.calls.queries.filter(sql=>sql.startsWith('INSERT INTO handmade_ai_options')).length,3);assert.equal(h.calls.batchStatus,'ready');
});
test('unconfigured AI, unavailable schema and unauthorized owner do not invoke mocked provider',async()=>{
 for(const [options,status] of [[{configured:false},403],[{metadataReady:false},503]]){const h=aiHarness(options);assert.equal((await h.run()).statusCode,status);assert.equal(h.calls.fetch.length,0);assert.equal(h.calls.writes.length,0);}
 const wrong=aiHarness();assert.equal((await wrong.run({id:8,role:'customer'})).statusCode,404);assert.equal(wrong.calls.fetch.length,0);
});
test('provider failure keeps batch failed, returns error and creates no image option',async()=>{
 const h=aiHarness({providerOk:false});assert.equal((await h.run()).statusCode,502);assert.equal(h.calls.batchStatus,'failed');assert.equal(h.calls.writes.length,0);assert.equal(h.calls.queries.some(sql=>sql.startsWith('INSERT INTO handmade_ai_options')),false);
});
