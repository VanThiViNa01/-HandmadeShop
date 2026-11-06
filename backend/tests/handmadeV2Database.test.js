const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {ROOT,openTestDb}=require('../scripts/lib/handmadeTestDb');
const store=require('../scripts/lib/handmadeV2TestStore');
const {resolveHandmadeAccess}=require('../src/services/handmadeActivation');
const {getProgress}=require('../src/services/handmadeStateMachine');
const {loadHandmadeSnapshot}=require('../src/services/handmadeReadLoader');
const tag='TEST_5C_'+crypto.randomBytes(5).toString('hex'),at='2026-10-27T03:00:00.000Z';
const total=(db,table,where='',params=[])=>db.query('SELECT COUNT(*) AS n FROM '+table+(where?' WHERE '+where:''),params).then(([r])=>r[0].n);
const failure=async(fn,codes)=>assert.rejects(fn,e=>codes.includes(e.code)||(e.errno===4025&&codes.includes('ER_CONSTRAINT_FAILED'))||codes.some(code=>String(e.message).includes(code)));
test('MariaDB 11.5.2 / 13306: isolated Handmade V2 schema, fixtures and invariants',{skip:process.env.RUN_HANDMADE_V2_TESTS!=='yes'},async t=>{
 const db=await openTestDb();const ids={};const cases=[];
 const check=async(name,fn)=>t.test(name,async()=>{try{await fn();cases.push({name,passed:true});}catch(e){cases.push({name,passed:false,code:e.code||e.name});throw e;}});
 try{
  await check('exact instance verified; all 14 business tables are InnoDB and five V2 tables have FKs/unique constraints',async()=>{
   const [r]=await db.query("SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME NOT LIKE 'r5c_%'");assert.equal(r.filter(x=>x.TABLE_NAME!=='phase5b_probe').length,14);assert.ok(r.every(x=>x.ENGINE==='InnoDB'));
   const [fk]=await db.query("SELECT CONSTRAINT_NAME FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME LIKE 'handmade_%'");assert.ok(fk.length>=12);
   const [unique]=await db.query("SELECT TABLE_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND CONSTRAINT_TYPE='UNIQUE' AND TABLE_NAME LIKE 'handmade_%'");assert.ok(unique.length>=12);
  });
  await check('seed only clearly marked synthetic users, requests and reference URLs',async()=>{
   for(const [key,role]of [['owner','customer'],['other','customer'],['admin','admin']]){const [r]=await db.query('INSERT INTO users (full_name,role) VALUES (?,?)',[tag+' '+key+' DEMO',role]);ids[key]={id:r.insertId,role};}
   for(const [key,owner]of [['main',ids.owner],['rejected',ids.other],['reselect',ids.owner],['awaiting',ids.owner],['legacy',ids.owner]]){const [r]=await db.query('INSERT INTO custom_requests (user_id,request_code,title,description,status,created_at) VALUES (?,?,?,?,?,?)',[owner.id,tag+'_'+key,tag+' '+key,'TEST/DEMO synthetic request; no real customer or AI output','pending',store.utc(at)]);ids[key]=r.insertId;}
   await db.query('INSERT INTO custom_request_images (custom_request_id,image_url,created_at) VALUES (?,?,?)',[ids.main,'/TEST_DEMO/NOT_REAL_REFERENCE.svg',store.utc(at)]);
  });
  await check('registration and submission round-trip loader -> adapter -> eight-step state machine',async()=>{
   for(const [key,actor]of [['main',ids.owner],['rejected',ids.other],['reselect',ids.owner],['awaiting',ids.owner]]){const r=await store.register(db,ids[key],actor);assert.equal(r.classification,'v2');assert.equal(r.adaptation.state.phase,'awaiting_samples');assert.equal(r.adaptation.progress.steps.length,8);assert.deepEqual(r.adaptation.progress,getProgress(r.adaptation.state));}
  });
  await check('legacy stays independent after all V2 tables exist; no inferred registration',async()=>{
   const r=await loadHandmadeSnapshot(db,{requestId:ids.legacy,actor:ids.owner,v2Source:{table:'handmade_workflows'},databaseTimeZone:'+00:00'});assert.equal(r.classification,'legacy');assert.equal(r.adaptation.state,null);assert.equal(await total(db,'handmade_workflows','custom_request_id=?',[ids.legacy]),0);
  });
  await check('generating state does not invent images; publishing requires exactly three DEMO options',async()=>{
   const started=await store.apply(db,ids.main,'AI_GENERATION_STARTED',{},store.WORKER);assert.equal(started.adaptation.state.phase,'generating_samples');assert.equal(started.adaptation.state.batches.length,0);
   await failure(()=>store.apply(db,ids.main,'AI_SAMPLES_READY',{optionCount:2},store.WORKER),['Exactly three']);
   for(const [key,actor]of [['main',ids.owner],['rejected',ids.other],['reselect',ids.owner]]){const r=await store.apply(db,ids[key],'AI_SAMPLES_READY',{},store.WORKER);assert.equal(r.adaptation.state.batches[0].options.length,3);ids[key+'Options']=r.adaptation.state.batches[0].options.map(o=>Number(o.id));}
   const [rows]=await db.query('SELECT provider,model,is_demo FROM handmade_ai_batches WHERE custom_request_id=?',[ids.main]);assert.equal(rows[0].provider,'TEST_DEMO');assert.equal(rows[0].model,'NOT_REAL_AI');assert.equal(rows[0].is_demo,1);
  });
  await check('customer selection is not shop approval and does not create a quotation',async()=>{
   const r=await store.apply(db,ids.main,'SELECT_SAMPLE',{sampleId:ids.mainOptions[0]},ids.owner);assert.equal(r.adaptation.state.phase,'shop_review');assert.equal(r.adaptation.state.shopDecision,null);assert.equal(await total(db,'quotations','custom_request_id=?',[ids.main]),0);
  });
  await check('customer cannot select an option of another request/customer',async()=>{
   await failure(()=>store.apply(db,ids.main,'SELECT_SAMPLE',{sampleId:ids.rejectedOptions[0]},ids.owner),['SAMPLE_NOT_IN_CURRENT_BATCH']);
   await failure(()=>store.apply(db,ids.main,'SELECT_SAMPLE',{sampleId:ids.mainOptions[0]},ids.other),['Wrong request owner']);
  });
  await check('admin role is loaded from users and cannot be forged by a customer',async()=>{await failure(()=>store.apply(db,ids.main,'SHOP_APPROVE_SAMPLE',{sampleId:ids.mainOptions[0]},{id:ids.owner.id,role:'admin'}),['ERR_ASSERTION']);});
  await check('shop cannot approve a different selected sample or another request option',async()=>{await failure(()=>store.apply(db,ids.main,'SHOP_APPROVE_SAMPLE',{sampleId:ids.rejectedOptions[0]},ids.admin),['STALE_SAMPLE']);});
  await check('no quotation before shop approval; no partial quote or proposal is left behind',async()=>{
   await failure(()=>store.apply(db,ids.main,'SEND_QUOTATION',{sampleId:ids.mainOptions[0],unitPrice:'200000.00',quantity:2,shippingFee:'30000.00'},ids.admin),['OUT_OF_ORDER']);assert.equal(await total(db,'quotations','custom_request_id=?',[ids.main]),0);assert.equal(await total(db,'handmade_proposals','custom_request_id=?',[ids.main]),0);
  });
  await check('shop approval -> official quote version -> customer acceptance, without creating order/payment',async()=>{
   await store.apply(db,ids.main,'SHOP_APPROVE_SAMPLE',{sampleId:ids.mainOptions[0]},ids.admin);
   const quote=await store.apply(db,ids.main,'SEND_QUOTATION',{sampleId:ids.mainOptions[0],unitPrice:'200000.00',quantity:2,shippingFee:'30000.00'},ids.admin);
   assert.equal(quote.adaptation.state.phase,'quote_sent');assert.equal(quote.adaptation.state.quotes[0].status,'sent');assert.equal(quote.adaptation.state.order,null);
   ids.quoteId=Number(quote.adaptation.state.quoteId);const accepted=await store.apply(db,ids.main,'ACCEPT_QUOTATION',{quoteId:ids.quoteId},ids.owner);assert.equal(accepted.adaptation.state.phase,'quote_accepted');assert.equal(accepted.adaptation.state.quotes[0].acceptedBy,String(ids.owner.id));assert.equal(accepted.adaptation.progress.amounts,null);assert.equal(accepted.adaptation.state.receipts.length,0);assert.equal(await total(db,'orders'),0);assert.equal(await total(db,'payments'),0);
  });
  await check('repeated quotation acceptance cannot append another acceptance event',async()=>{const before=await total(db,'handmade_workflow_events','custom_request_id=?',[ids.main]);await failure(()=>store.apply(db,ids.main,'ACCEPT_QUOTATION',{quoteId:ids.quoteId},ids.owner),['OUT_OF_ORDER']);assert.equal(await total(db,'handmade_workflow_events','custom_request_id=?',[ids.main]),before);});
  await check('shop rejection remains recorded and blocks quotation',async()=>{
   await store.apply(db,ids.rejected,'SELECT_SAMPLE',{sampleId:ids.rejectedOptions[0]},ids.other);
   const r=await store.apply(db,ids.rejected,'SHOP_REJECT_SAMPLE',{sampleId:ids.rejectedOptions[0],reason:'TEST/DEMO cannot produce this mock design'},ids.admin);assert.equal(r.adaptation.state.phase,'sample_rejected');
   await failure(()=>store.apply(db,ids.rejected,'SEND_QUOTATION',{sampleId:ids.rejectedOptions[0],unitPrice:'100000.00',quantity:1,shippingFee:'0.00'},ids.admin),['OUT_OF_ORDER']);
  });
  await check('reselection appends history, preserves rejection and clears only current approval projection',async()=>{
   await store.apply(db,ids.reselect,'SELECT_SAMPLE',{sampleId:ids.reselectOptions[0]},ids.owner);
   await store.apply(db,ids.reselect,'SHOP_REJECT_SAMPLE',{sampleId:ids.reselectOptions[0],reason:'TEST/DEMO choose another mock option'},ids.admin);
   const [before]=await db.query('SELECT * FROM handmade_workflow_events WHERE custom_request_id=? ORDER BY revision',[ids.reselect]);
   const result=await store.apply(db,ids.reselect,'SELECT_SAMPLE',{sampleId:ids.reselectOptions[1]},ids.owner);
   const [after]=await db.query('SELECT * FROM handmade_workflow_events WHERE custom_request_id=? ORDER BY revision',[ids.reselect]);assert.deepEqual(after.slice(0,before.length),before);assert.equal(after.length,before.length+1);assert.equal(result.snapshot.evidence.selections.length,2);assert.equal(result.snapshot.evidence.shop_decisions.length,1);assert.equal(result.adaptation.state.shopDecision,null);
  });
  await check('event history UPDATE/DELETE is refused by the test writer boundary',async()=>{
   await failure(()=>db.query('UPDATE handmade_workflow_events SET event_type=? WHERE custom_request_id=?',['TEST_TAMPER',ids.main]),['append-only']);
   await failure(()=>db.query('DELETE FROM handmade_workflow_events WHERE custom_request_id=?',[ids.main]),['append-only']);
  });
  await check('SQL FKs reject orphan and cross-request options',async()=>{
   await db.query('START TRANSACTION');
   try{
    const [next]=await db.query('SELECT COALESCE(MAX(attempt_no),0)+1 AS n FROM handmade_ai_batches WHERE custom_request_id=?',[ids.rejected]);
    const [batch]=await db.query('INSERT INTO handmade_ai_batches (custom_request_id,attempt_no,generation_key,prompt,status,provider,model,is_demo,created_at,started_at) VALUES (?,?,?,?,?,?,?,?,?,?)',[ids.rejected,next[0].n,'TEST_FK_ONLY_'+crypto.randomUUID(),'TEST/DEMO rollback-only FK fixture','generating','TEST_DEMO','NOT_REAL_AI',1,store.utc(at),store.utc(at)]);
    for(const batchId of [batch.insertId,900000000])await failure(()=>db.query('INSERT INTO handmade_ai_options (custom_request_id,batch_id,option_number,image_url,mime_type,is_demo,created_at) VALUES (?,?,?,?,?,?,?)',[ids.main,batchId,1,'/TEST_DEMO/INVALID.svg','image/svg+xml',1,store.utc(at)]),['ER_NO_REFERENCED_ROW_2']);
   }finally{await db.query('ROLLBACK');}
  });
  await check('SQL CHECK/UNIQUE reject a fourth option and duplicate option number',async()=>{
   const [batch]=await db.query('SELECT id FROM handmade_ai_batches WHERE custom_request_id=?',[ids.main]);
   for(const [number,codes]of [[4,['ER_CONSTRAINT_FAILED']],[1,['ER_DUP_ENTRY']]])await failure(()=>db.query('INSERT INTO handmade_ai_options (custom_request_id,batch_id,option_number,image_url,mime_type,is_demo,created_at) VALUES (?,?,?,?,?,?,?)',[ids.main,batch[0].id,number,'/TEST_DEMO/INVALID.svg','image/svg+xml',1,store.utc(at)]),codes);
  });
  await check('SQL FK rejects workflow registration for wrong request owner',async()=>{
   const [wf]=await db.query('SELECT * FROM handmade_workflows WHERE custom_request_id=?',[ids.main]);const w=store.json(wf[0].workflow_json);w.customer_id=ids.other.id;
   await failure(()=>db.query('UPDATE handmade_workflows SET customer_id=?,workflow_json=? WHERE custom_request_id=?',[ids.other.id,JSON.stringify(w),ids.main]),['ER_NO_REFERENCED_ROW_2','ER_ROW_IS_REFERENCED_2']);
  });
  await check('SQL CHECK rejects malformed JSON and mismatched scalar revision',async()=>{
   await failure(()=>db.query('UPDATE handmade_workflows SET workflow_json=? WHERE custom_request_id=?',['{broken',ids.main]),['ER_CONSTRAINT_FAILED']);
   await failure(()=>db.query('UPDATE handmade_workflows SET revision=revision+1 WHERE custom_request_id=?',[ids.main]),['ER_CONSTRAINT_FAILED']);
  });
  await check('SQL unique registration/event revision/event key prevents duplicate records',async()=>{
   await failure(()=>store.register(db,ids.main,ids.owner),['Already registered']);
   const columns='custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,system_actor_id,recorded_at,event_key,evidence_json,ai_option_id,selection_event_id,selection_event_type';
   await failure(()=>db.query('INSERT INTO handmade_workflow_events ('+columns+') SELECT '+columns+' FROM handmade_workflow_events WHERE custom_request_id=? LIMIT 1',[ids.main]),['ER_DUP_ENTRY']);
   const [event]=await db.query('SELECT * FROM handmade_workflow_events WHERE custom_request_id=? ORDER BY revision LIMIT 1',[ids.main]);
   await failure(()=>db.query('INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,recorded_at,event_key,evidence_json) VALUES (?,?,?,?,?,?,?,?,?)',[ids.main,ids.owner.id,900,'SUBMIT_REQUEST','customer',ids.owner.id,store.utc(at),event[0].event_key,'{}']),['ER_DUP_ENTRY']);
  });
  await check('SQL unique batch generation key/attempt and quotation/version prevent duplication',async()=>{
   const cols='custom_request_id,attempt_no,generation_key,prompt,status,provider,model,is_demo,created_at,started_at,finished_at';await failure(()=>db.query('INSERT INTO handmade_ai_batches ('+cols+') SELECT '+cols+' FROM handmade_ai_batches WHERE custom_request_id=?',[ids.main]),['ER_DUP_ENTRY']);
   const p='custom_request_id,quotation_id,quotation_version,design_sample_id,ai_option_id,approval_event_id,completion_days,status,confirmation_token,created_at';await failure(()=>db.query('INSERT INTO handmade_proposals ('+p+') SELECT '+p+' FROM handmade_proposals WHERE custom_request_id=?',[ids.main]),['ER_DUP_ENTRY']);
  });
  await check('generation key remains unique even with a new attempt number',async()=>{
   const columns='custom_request_id,attempt_no,generation_key,prompt,status,provider,model,is_demo,created_at,started_at,finished_at';
   await failure(()=>db.query('INSERT INTO handmade_ai_batches ('+columns+') SELECT custom_request_id,attempt_no+1000,generation_key,prompt,status,provider,model,is_demo,created_at,started_at,finished_at FROM handmade_ai_batches WHERE custom_request_id=?',[ids.main]),['ER_DUP_ENTRY']);
  });
  await check('quotation link remains unique even with a new version and confirmation token',async()=>{
   const cols='custom_request_id,quotation_id,quotation_version,design_sample_id,ai_option_id,approval_event_id,completion_days,status,confirmation_token,created_at';
   await failure(()=>db.query('INSERT INTO handmade_proposals ('+cols+') SELECT custom_request_id,quotation_id,quotation_version+1000,design_sample_id,ai_option_id,approval_event_id,completion_days,status,?,created_at FROM handmade_proposals WHERE custom_request_id=?',[crypto.randomUUID(),ids.main]),['ER_DUP_ENTRY']);
  });
  await check('SQL FK rejects shop decision that points at selection of another request',async()=>{
   const [selected]=await db.query("SELECT id FROM handmade_workflow_events WHERE custom_request_id=? AND event_type='SELECT_SAMPLE' LIMIT 1",[ids.rejected]);
   await failure(()=>db.query('INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,recorded_at,event_key,evidence_json,ai_option_id,selection_event_id,selection_event_type) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',[ids.reselect,ids.owner.id,901,'SHOP_APPROVE_SAMPLE','admin',ids.admin.id,store.utc(at),'TEST_BAD_SCOPE_'+crypto.randomUUID(),'{}',ids.reselectOptions[1],selected[0].id,'SELECT_SAMPLE']),['ER_NO_REFERENCED_ROW_2']);
  });
  await check('SQL FK requires approval event, never a rejection, before a proposal',async()=>{
   const [p]=await db.query('SELECT * FROM handmade_proposals WHERE custom_request_id=?',[ids.main]);const [rejected]=await db.query("SELECT id FROM handmade_workflow_events WHERE custom_request_id=? AND event_type='SHOP_REJECT_SAMPLE'",[ids.rejected]);
   await failure(()=>db.query('UPDATE handmade_proposals SET approval_event_id=? WHERE id=?',[rejected[0].id,p[0].id]),['ER_NO_REFERENCED_ROW_2']);
  });
  await check('simulated failure before checkpoint rolls back new event and selected_at changes',async()=>{
   const read=async()=>{const [a]=await db.query('SELECT * FROM handmade_workflows WHERE custom_request_id=?',[ids.reselect]);const [b]=await db.query('SELECT * FROM handmade_ai_options WHERE custom_request_id=? ORDER BY id',[ids.reselect]);const [c]=await db.query('SELECT * FROM handmade_workflow_events WHERE custom_request_id=? ORDER BY revision',[ids.reselect]);return {a,b,c};};const before=await read();
   const fault=Object.create(db);fault.query=async(sql,params)=>{if(sql.startsWith('UPDATE handmade_workflows SET phase='))throw Object.assign(Error('TEST_SIMULATED_CHECKPOINT_FAILURE'),{code:'TEST_SIMULATED'});return db.query(sql,params);};
   await failure(()=>store.apply(fault,ids.reselect,'SELECT_SAMPLE',{sampleId:ids.reselectOptions[2]},ids.owner),['TEST_SIMULATED']);assert.deepEqual(await read(),before);
  });
  await check('stale CAS affects zero rows without modifying checkpoint',async()=>{const [r]=await db.query('UPDATE handmade_workflows SET updated_at=updated_at WHERE custom_request_id=? AND revision=?',[ids.main,-1]);assert.equal(r.affectedRows,0);});
  await check('all V2 checkpoints match event audit and actual eight-step progress; no receipts inferred',async()=>{
   for(const [key,owner]of [['main',ids.owner],['rejected',ids.other],['reselect',ids.owner],['awaiting',ids.owner]]){const r=await store.load(db,ids[key],owner);await store.audit(db,ids[key],r.adaptation);assert.deepEqual(r.adaptation.progress,getProgress(r.adaptation.state));assert.equal(r.adaptation.progress.amounts,null);assert.equal(r.adaptation.state.receipts.length,0);}
  });
  await check('creating tables and valid registrations does not enable V2 or legacy writes for V2',async()=>{
   for(const key of ['main','legacy']){const [r]=await db.query('SELECT * FROM custom_requests WHERE id=?',[ids[key]]);const access=await resolveHandmadeAccess(db,r[0],ids.owner,{env:{},databaseTimeZone:'+00:00'});assert.equal(access.mode,key==='main'?'v2':'legacy');assert.equal(access.writes_enabled,false);assert.equal(access.ready,false);assert.equal(access.legacy_allowed,key==='legacy');if(key==='main')assert.equal(access.feature_enabled,false);}
  });
  await check('existing phase5b probe and legacy request remain unchanged; no orders/payments',async()=>{const [r]=await db.query('SELECT id,amount FROM phase5b_probe');assert.deepEqual(r,[{id:1,amount:'150000.00'}]);assert.equal(await total(db,'orders'),0);assert.equal(await total(db,'payments'),0);assert.equal(await total(db,'handmade_workflows','custom_request_id=?',[ids.legacy]),0);});
  await check('migration rerun refuses existing V2 schema before any mutation',async()=>{
   const {migrate}=require('../scripts/prepareHandmadeV2Test');const count=db.writes;
   await failure(()=>migrate(db,'v2',path.join(ROOT,'backups/before_5c_7ecdffe51038.json')),['Refuse existing']);assert.equal(db.writes,count);
  });
  fs.writeFileSync(path.join(ROOT,'evidence','handmade_v2_5c_'+tag+'.json'),JSON.stringify({testDemoOnly:true,tag,ids,database:'handmade_shop_test',port:13306,datadir:ROOT+'/data',cases,allPassed:cases.every(c=>c.passed),passed:cases.filter(c=>c.passed).length,failed:cases.filter(c=>!c.passed).length,handmadeV2Enabled:false,realAiCalled:false,ordersCreated:0,paymentsCreated:0},null,2),{flag:'wx'});
 }finally{await db.close();}
});
