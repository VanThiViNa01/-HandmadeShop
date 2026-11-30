const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const machine=require('../src/services/handmadeStateMachine');
const {adaptHandmadeData:adapt}=require('../src/services/handmadeDataAdapter');
const NOW='2026-10-25T05:00:00.000Z';
const quote=()=>({id:300,custom_request_id:1,quotation_code:'TEST-QUOTE',unit_price:'200000.00',quantity:2,shipping_fee:'30000.00',total_amount:'430000.00',status:'sent',created_by:9,created_at:NOW,confirmed_at:null});
const order=()=>({id:500,custom_request_id:1,user_id:7,subtotal:'400000.00',shipping_fee:'30000.00',total_amount:'430000.00',payment_method:'bank_transfer',payment_status:'pending',order_status:'pending',created_at:NOW});
function legacy(status='accepted'){
 return {request:{id:1,user_id:7,status,created_at:NOW},tables:{design_samples:[],quotations:[],orders:[],payments:[]}};
}
const phaseList=['awaiting_samples','generating_samples','choosing_sample','shop_review','shop_approved','quote_sent','quote_accepted','awaiting_deposit','awaiting_production','producing','awaiting_balance','awaiting_shipping','shipping','completed'];
const events=['SUBMIT_REQUEST','AI_GENERATION_STARTED','AI_SAMPLES_READY','SELECT_SAMPLE','SHOP_APPROVE_SAMPLE','SEND_QUOTATION','ACCEPT_QUOTATION','CREATE_ORDER','CONFIRM_DEPOSIT','START_PRODUCTION','FINISH_PRODUCT','CONFIRM_BALANCE','SHIP_ORDER','COMPLETE_ORDER'];
const systemEvents=new Set(['AI_GENERATION_STARTED','AI_SAMPLES_READY','CREATE_ORDER']);
const customerEvents=new Set(['SUBMIT_REQUEST','SELECT_SAMPLE','ACCEPT_QUOTATION']);
function fixture(phase='shop_review'){
 const index=phaseList.indexOf(phase);assert.ok(index>=0);
 const s=legacy();s.principals=[{id:7,role:'customer'},{id:9,role:'admin'},{id:'ai-worker',role:'system'}];
 s.workflow={workflow_version:2,origin:'new_ai_request',custom_request_id:1,customer_id:7,initialized_at:NOW,phase,revision:index+1,
  current_batch_id:index>=2?10:null,selection_id:index>=3?41:null,shop_decision_id:index>=4?51:null,quotation_id:index>=5?300:null,order_id:index>=7?500:null};
 s.evidence={history:events.slice(0,index+1).map((type,i)=>{const role=systemEvents.has(type)?'system':customerEvents.has(type)?'customer':'admin';return {revision:i+1,type,actor_id:role==='system'?'ai-worker':role==='customer'?7:9,actor_role:role,at:NOW};}),ai_batches:[],selections:[],shop_decisions:[],quote_versions:[],quote_acceptances:[]};
 s.tables.handmade_ai_batches=[];s.tables.handmade_ai_options=[];
 if(index>=1){s.tables.handmade_ai_batches=[{id:10,custom_request_id:1,status:index===1?'generating':'ready',created_at:NOW}];s.evidence.ai_batches=[{batch_id:10,custom_request_id:1,kind:'image_generation',status:index===1?'generating':'ready',recorded_at:NOW,recorded_by:'ai-worker'}];}
 if(index>=2)s.tables.handmade_ai_options=[101,102,103].map(id=>({id,batch_id:10,image_url:'/fixtures/test-only-'+id+'.png',selected_at:index>=3&&id===101?NOW:null}));
 if(index>=3)s.evidence.selections=[{id:41,custom_request_id:1,batch_id:10,ai_option_id:101,customer_id:7,selected_at:NOW}];
 if(index>=4)s.evidence.shop_decisions=[{id:51,custom_request_id:1,selection_id:41,ai_option_id:101,decision:'approved',confirmed_by:9,confirmed_at:NOW}];
 if(index>=5){s.tables.quotations=[quote()];s.evidence.quote_versions=[{quotation_id:300,version:1,custom_request_id:1,ai_option_id:101,shop_decision_id:51,sent_at:NOW}];}
 if(index>=6){s.tables.quotations[0].status='confirmed';s.tables.quotations[0].confirmed_at=NOW;s.evidence.quote_acceptances=[{quotation_id:300,version:1,custom_request_id:1,customer_id:7,decision:'accepted',decided_at:NOW}];}
 if(index>=7){s.tables.orders=[order()];s.tables.order_items=[{id:700,order_id:500,product_id:null,product_name:'Test item',price:'200000.00',quantity:2,subtotal:'400000.00'}];s.tables.payments=[{id:600,order_id:500,payment_method:'bank_transfer',payment_stage:'deposit',amount:'200000.00',status:'pending',paid_at:null,confirmed_by:null}];}
 if(index>=8){Object.assign(s.tables.payments[0],{status:'paid',confirmed_by:9,paid_at:NOW});s.tables.orders[0].payment_status='deposit_paid';s.tables.orders[0].order_status='confirmed';}
 if(index>=9){s.workflow.production={started_at:NOW,started_by:9};s.tables.orders[0].order_status='processing';}
 if(index>=10){Object.assign(s.workflow.production,{finished_at:NOW,finished_by:9});s.tables.orders[0].order_status='ready';s.tables.payments.push({id:601,order_id:500,payment_method:'bank_transfer',payment_stage:'balance',amount:'230000.00',status:'pending',paid_at:null,confirmed_by:null});}
 if(index>=11){Object.assign(s.tables.payments[1],{status:'paid',confirmed_by:9,paid_at:NOW});s.tables.orders[0].payment_status='paid';}
 if(index>=12){s.workflow.delivery={shipped_at:NOW,shipped_by:9};s.tables.orders[0].order_status='shipping';}
 if(index>=13){Object.assign(s.workflow.delivery,{completed_at:NOW,completed_by:9});s.tables.orders[0].order_status='completed';}
 return s;
}
function review(snapshot,code){const result=adapt(snapshot);assert.equal(result.requiresReview,true,JSON.stringify(result));assert.equal(result.state,null);assert.equal(result.progress,null);if(code)assert.equal(result.issues[0].code,code);return result;}

test('adapter imports without I/O and never calls the state-machine transition function',()=>{
 const sandbox={module:{exports:{}},require:name=>{assert.equal(name,'./handmadeStateMachine');return {...machine,transition(){throw Error('Reducer must not be called');}};}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/services/handmadeDataAdapter'),'utf8'),sandbox);
 const result=sandbox.module.exports.adaptHandmadeData(fixture());assert.equal(result.requiresReview,false);assert.equal(result.state.phase,'shop_review');
});
test('legacy without designs stays legacy even with accepted status and absent optional AI tables',()=>{
 const s=legacy();const result=adapt(s);assert.equal(result.mode,'legacy');assert.equal(result.requiresReview,false);assert.equal(result.state,null);assert.equal(result.progress,null);assert.equal(result.legacy.preserveExistingWorkflow,true);assert.equal(result.legacy.alterActions,false);assert.equal(result.legacy.status,'accepted');
});
test('legacy approved design is not evidence of customer selecting AI or shop approving AI',()=>{
 const s=legacy('design_approved');s.tables.design_samples=[{id:11,custom_request_id:1,version:1,status:'approved'}];const r=adapt(s);assert.equal(r.mode,'legacy');assert.equal(r.requiresReview,false);assert.equal(r.state,null);assert.equal(r.legacy.status,'design_approved');
});
test('legacy confirmed quotation does not become a V2 acceptance or V2 order',()=>{
 const s=legacy('quotation_confirmed');s.tables.quotations=[{...quote(),status:'confirmed',confirmed_at:NOW}];const r=adapt(s);assert.equal(r.mode,'legacy');assert.equal(r.requiresReview,false);assert.equal(r.progress,null);
});
test('legacy with an existing unpaid order preserves handling and does not create a V2 model',()=>{
 const s=legacy('converted_to_order');s.tables.orders=[order()];s.tables.payments=[{id:600,order_id:500,payment_method:'bank_transfer',amount:'200000.00',status:'pending',paid_at:null}];const r=adapt(s);assert.equal(r.mode,'legacy');assert.equal(r.requiresReview,false);assert.equal(r.legacy.alterActions,false);
});
test('legacy missing projections or contradictory statuses require review but preserve legacy classification/actions',()=>{
 const missing=legacy('quotation_confirmed');const r=review(missing,'MISSING_LEGACY_CONFIRMED_QUOTE');assert.equal(r.mode,'legacy');assert.equal(r.legacy.preserveExistingWorkflow,true);
 const incomplete=legacy();delete incomplete.tables.payments;assert.equal(review(incomplete,'SOURCE_NOT_LOADED').mode,'legacy');
 const noOrder=legacy('converted_to_order');review(noOrder,'MISSING_LEGACY_ORDER');
});
test('a lone historical paid receipt never proves V2 or full payment; mismatches remain review-only',()=>{
 const s=legacy('converted_to_order');s.tables.orders=[{...order(),payment_status:'paid'}];s.tables.payments=[{id:600,order_id:500,payment_method:'bank_transfer',amount:'200000.00',status:'paid',paid_at:NOW}];const r=review(s);assert.equal(r.mode,'legacy');assert.ok(r.issues.some(issue=>issue.code==='PAYMENT_STATUS_MISMATCH'));assert.equal(r.state,null);
});
test('statuses or old proposal rows alone never enroll a request in V2',()=>{
 for(const status of ['accepted','design_approved','quotation_confirmed','converted_to_order']){const s=legacy(status);s.tables.handmade_proposals=[{id:1,status:'confirmed'}];const r=adapt(s);assert.equal(r.mode,'legacy');assert.equal(r.state,null);}
 const s=legacy();s.request.workflow_version=2;const r=review(s,'UNPROVEN_V2_REGISTRATION');assert.equal(r.mode,'legacy');
});
test('V2 requires a new-workflow registration with matching request/customer and supported version',()=>{
 for(const patch of [{workflow_version:3},{origin:'migrated_legacy'},{custom_request_id:2},{customer_id:8}]){const s=fixture();Object.assign(s.workflow,patch);const r=review(s);assert.notEqual(r.mode,'v2');}
});
test('V2 generating images stays waiting for a result, never fabricates three options',()=>{
 const r=adapt(fixture('generating_samples'));assert.equal(r.requiresReview,false);assert.equal(r.mode,'v2');assert.equal(r.state.batches.length,0);assert.equal(r.state.selection,null);assert.equal(r.progress.steps[1].status,'processing');
});
test('V2 selected sample without shop approval leaves approval waiting and quote/order absent',()=>{
 const r=adapt(fixture('shop_review'));assert.equal(r.requiresReview,false);assert.equal(r.state.selection.sampleId,'101');assert.equal(r.state.shopDecision,null);assert.equal(r.state.quotes.length,0);assert.equal(r.progress.steps[2].status,'waiting');
});
test('V2 approved shop sample and official quote retain version and do not imply acceptance',()=>{
 const r=adapt(fixture('quote_sent'));assert.equal(r.requiresReview,false);assert.equal(r.state.shopDecision.decision,'approved');assert.equal(r.state.quotes[0].version,1);assert.equal(r.state.quotes[0].status,'sent');assert.equal(r.state.order,null);assert.equal(r.progress.steps[3].status,'waiting');
});
test('V2 quote acceptance is tied to owner and exact version, not inferred from status confirmed',()=>{
 const s=fixture('quote_accepted');assert.equal(adapt(s).state.quotes[0].acceptedBy,'7');
 s.evidence.quote_acceptances=[];review(s,'MISSING_OR_STALE_QUOTE_ACCEPTANCE');
 const stale=fixture('quote_accepted');stale.evidence.quote_acceptances[0].version=2;review(stale,'MISSING_OR_STALE_QUOTE_ACCEPTANCE');
 const wrong=fixture('quote_accepted');wrong.evidence.quote_acceptances[0].customer_id=8;review(wrong);
});
test('V2 created order with pending deposit shows full remaining amount and cannot imply production started',()=>{
 const r=adapt(fixture('awaiting_deposit'));assert.equal(r.requiresReview,false);assert.equal(r.state.order.id,'500');assert.equal(r.state.receipts.length,0);assert.equal(r.progress.amounts.collected,'0.00');assert.equal(r.progress.amounts.total,'430000.00');assert.equal(r.progress.amounts.remaining,'430000.00');assert.equal(r.progress.steps[4].status,'waiting');assert.equal(r.state.production.startedAt,null);
});
test('V2 confirmed deposit verifies relation, method, amount, paid_at, admin role and order flag',()=>{
 const r=adapt(fixture('awaiting_production'));assert.equal(r.requiresReview,false);assert.equal(r.state.receipts[0].stage,'deposit');assert.equal(r.state.receipts[0].confirmedRole,'admin');assert.equal(r.progress.amounts.collected,'200000.00');assert.equal(r.progress.amounts.remaining,'230000.00');assert.equal(r.progress.steps[4].status,'completed');assert.equal(r.progress.steps[5].status,'waiting');
});
test('V2 production, remaining payment and completion are compatible with the unchanged state machine',()=>{
 for(const phase of ['producing','awaiting_balance','awaiting_shipping','shipping','completed']){const r=adapt(fixture(phase));assert.equal(r.requiresReview,false,JSON.stringify(r.issues));assert.equal(r.state.phase,phase);assert.deepEqual(r.progress,machine.getProgress(r.state));assert.equal(r.progress.steps.length,8);}
 const paid=adapt(fixture('awaiting_shipping'));assert.equal(paid.progress.amounts.balance,'230000.00');assert.equal(paid.progress.amounts.collected,'430000.00');assert.equal(paid.progress.amounts.remaining,'0.00');
 assert.ok(adapt(fixture('completed')).progress.steps.every(step=>step.status==='completed'));
});
test('optional AI sources are never assumed loaded for V2, even if workflow status claims a result',()=>{
 for(const key of ['handmade_ai_batches','handmade_ai_options']){const s=fixture();delete s.tables[key];review(s,'SOURCE_NOT_LOADED');}
 const s=fixture();s.evidence.ai_batches[0].kind='text_analysis';review(s,'UNVERIFIED_AI_IMAGE_GENERATION');
});
test('duplicates, foreign IDs, ambiguous selection and missing explicit shop decision block V2',()=>{
 const samples=fixture();samples.tables.handmade_ai_options[1].selected_at=NOW;review(samples,'AMBIGUOUS_CURRENT_SELECTION');
 const duplicate=fixture();duplicate.tables.handmade_ai_options.push({...duplicate.tables.handmade_ai_options[0]});review(duplicate,'DUPLICATE_RECORD');
 const missing=fixture('shop_approved');missing.evidence.shop_decisions=[];review(missing,'STALE_SHOP_DECISION');
 const foreign=fixture();foreign.tables.handmade_ai_options[0].batch_id=999;review(foreign,'WRONG_BATCH');
});
test('duplicate quotation versions and stale active quotation cannot silently select latest by numeric ID',()=>{
 const s=fixture('quote_sent');s.tables.quotations.push({...quote(),id:301});s.evidence.quote_versions.push({...s.evidence.quote_versions[0],quotation_id:301});review(s,'DUPLICATE_QUOTE_VERSION');
 s.evidence.quote_versions[1].version=2;review(s,'STALE_ACTIVE_QUOTE');
});
test('one order link, accepted quote and exact item/total relation are mandatory',()=>{
 const duplicate=fixture('awaiting_deposit');duplicate.tables.orders.push({...order(),id:501});review(duplicate,'MULTIPLE_ORDERS');
 const wrong=fixture('awaiting_deposit');wrong.tables.orders[0].user_id=8;review(wrong,'WRONG_ORDER_OWNER_OR_METHOD');
 const item=fixture('awaiting_deposit');item.tables.order_items[0].quantity=1;review(item,'ORDER_ITEM_MISMATCH');
 const total=fixture('awaiting_deposit');total.tables.orders[0].total_amount='1.00';review(total,'ORDER_TOTAL_MISMATCH');
});
test('paid is insufficient for wrong method/order/stage/amount/time/admin or inconsistent order status',()=>{
 for(const patch of [{payment_method:'cod'},{order_id:999},{payment_stage:null},{amount:'430000.00'},{paid_at:null},{confirmed_by:7},{status:'failed'}]){
  const s=fixture('awaiting_production');Object.assign(s.tables.payments[0],patch);review(s);
 }
 const s=fixture('awaiting_production');s.tables.orders[0].payment_status='paid';review(s,'PAYMENT_STATUS_MISMATCH');
});
test('duplicate payment IDs/stages and pending rows with confirmation metadata cannot become receipts',()=>{
 const same=fixture('awaiting_production');same.tables.payments.push({...same.tables.payments[0]});review(same,'DUPLICATE_RECORD');
 const stage=fixture('awaiting_production');stage.tables.payments.push({...stage.tables.payments[0],id:602});review(stage,'UNKNOWN_OR_DUPLICATE_PAYMENT_STAGE');
 const pending=fixture('awaiting_deposit');pending.tables.payments[0].paid_at=NOW;review(pending,'PENDING_PAYMENT_HAS_CONFIRMATION');
});
test('history must be complete, ordered by revision, authenticated and consistent with persisted phase',()=>{
 const missing=fixture();missing.evidence.history.pop();review(missing,'INCOMPLETE_HISTORY');
 const duplicate=fixture();duplicate.evidence.history[1].revision=1;review(duplicate,'INCOMPLETE_HISTORY');
 const wrongRole=fixture();wrongRole.evidence.history.at(-1).actor_id=9;review(wrongRole,'UNVERIFIED_ACTOR');
 const phase=fixture();phase.workflow.phase='shop_approved';review(phase,'PHASE_HISTORY_MISMATCH');
});
test('date objects normalize to ISO; naive SQL times need an explicit database timezone',()=>{
 const s=fixture('awaiting_production');s.tables.payments[0].paid_at=new Date(NOW);assert.equal(adapt(s).state.receipts[0].confirmedAt,NOW);
 const sql=fixture('awaiting_production');sql.tables.payments[0].paid_at='2026-10-25 12:00:00';review(sql,'TIMEZONE_REQUIRED');
 const r=adapt(sql,{databaseTimeZone:'+07:00'});assert.equal(r.requiresReview,false);assert.equal(r.state.receipts[0].confirmedAt,NOW);
});
test('adapter does not mutate frozen legacy data or V2 source records, invoke transitions or write receipts',()=>{
 function freeze(value){if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;}
 for(const s of [legacy(),fixture('awaiting_production')]){const before=structuredClone(s);freeze(s);const r=adapt(s);assert.equal(r.requiresReview,false);assert.deepEqual(s,before);if(r.state){r.state.request.id='999';assert.equal(s.request.id,1);}}
});

test('current shop decision must reference the exact current selection even for the same image',()=>{
 const s=fixture('shop_approved');s.evidence.selections.push({...s.evidence.selections[0],id:42});s.workflow.selection_id=42;review(s,'STALE_SHOP_DECISION');
});
test('current quotation cannot reuse another approval record for the same sample',()=>{
 const s=fixture('quote_sent');s.evidence.shop_decisions.push({...s.evidence.shop_decisions[0],id:52});s.evidence.quote_versions[0].shop_decision_id=52;review(s,'STALE_QUOTE_SHOP_DECISION');
});
test('payment confirmation must match audit actor/time; a future paid_at cannot advance progress',()=>{
 const s=fixture('awaiting_production');s.tables.payments[0].paid_at='2027-01-01T00:00:00Z';review(s,'AUDIT_EVIDENCE_MISMATCH');
 const other=fixture('awaiting_production');other.principals.push({id:10,role:'admin'});other.tables.payments[0].confirmed_by=10;review(other,'AUDIT_EVIDENCE_MISMATCH');
});
test('ready image metadata is checked independently from text-only generation and batch status',()=>{
 const s=fixture();s.evidence.ai_batches[0].status='generating';review(s,'UNVERIFIED_AI_IMAGE_GENERATION');
 const missing=fixture();missing.evidence.ai_batches=[];review(missing,'AI_ATTESTATION_LINK_MISMATCH');
 const later=fixture();later.evidence.ai_batches[0].recorded_at='2026-10-25T06:00:00Z';review(later,'SELECTION_BEFORE_READY_BATCH');
});
test('missing quotation versions and orphan acceptance evidence are not silently ignored',()=>{
 const gap=fixture('quote_sent');gap.evidence.quote_versions[0].version=2;review(gap,'MISSING_QUOTE_VERSION');
 const orphan=fixture('quote_sent');orphan.evidence.quote_acceptances=[{quotation_id:999,version:1,custom_request_id:1,customer_id:7,decision:'accepted',decided_at:NOW}];review(orphan,'QUOTE_ACCEPTANCE_LINK_MISMATCH');
});
test('invalid calendar timestamps and unconfigured SQL timezone cannot be guessed',()=>{
 const s=fixture();s.evidence.selections[0].selected_at='2026-02-30T00:00:00Z';review(s,'INVALID_TIMESTAMP');
 const bad=fixture();bad.workflow.initialized_at='2026-10-25 12:00:00';const result=adapt(bad,{databaseTimeZone:'+25:00'});assert.equal(result.requiresReview,true);assert.equal(result.issues[0].code,'TIMEZONE_REQUIRED');
});
test('explicit legacy registration remains legacy and unknown workflow versions never auto-migrate',()=>{
 const s=legacy();s.workflow={workflow_version:1,custom_request_id:1};assert.equal(adapt(s).mode,'legacy');assert.equal(adapt(s).requiresReview,false);
 const unknown=fixture();unknown.workflow.workflow_version=99;const r=review(unknown,'UNSUPPORTED_WORKFLOW_VERSION');assert.equal(r.mode,null);
});
test('shop rejection is normalized without implying terminal rejection or customer acceptance',()=>{
 const s=fixture('shop_approved');s.workflow.phase='sample_rejected';s.evidence.history.at(-1).type='SHOP_REJECT_SAMPLE';Object.assign(s.evidence.shop_decisions[0],{decision:'rejected',reason:'Test: cần điều chỉnh mẫu'});
 const r=adapt(s);assert.equal(r.requiresReview,false);assert.equal(r.progress.overallStatus,'rejected');assert.equal(r.progress.terminal,false);assert.equal(r.progress.steps[2].status,'rejected');assert.equal(r.state.quotes.length,0);
});
test('historical selection audit survives a later choice without reusing previous shop approval',()=>{
 const s=fixture('shop_approved');s.workflow.phase='shop_review';s.workflow.revision++;s.evidence.history.push({revision:s.workflow.revision,type:'SELECT_SAMPLE',actor_id:7,actor_role:'customer',at:NOW});
 s.evidence.selections.push({...s.evidence.selections[0],id:42,ai_option_id:102});s.workflow.selection_id=42;s.workflow.shop_decision_id=null;s.tables.handmade_ai_options[0].selected_at=null;s.tables.handmade_ai_options[1].selected_at=NOW;
 const r=adapt(s);assert.equal(r.requiresReview,false);assert.equal(r.state.selection.sampleId,'102');assert.equal(r.state.shopDecision,null);assert.equal(r.progress.steps[2].status,'waiting');
});
test('adapter result can be passed to reducer unchanged; adapter itself performs no transition',()=>{
 const s=fixture('awaiting_production');const r=adapt(s);const before=structuredClone(r.state);
 const next=machine.transition(r.state,{type:'START_PRODUCTION',expectedRevision:r.state.revision},{actor:{id:9,role:'admin'},at:NOW});
 assert.equal(next.phase,'producing');assert.deepEqual(r.state,before);assert.equal(s.tables.orders[0].order_status,'confirmed');
});

test('conflicting legacy/V2 version markers cannot promote historical data',()=>{
 const s=fixture();s.request.workflow_version=1;const r=review(s,'WORKFLOW_VERSION_CONFLICT');assert.equal(r.mode,null);assert.equal(r.state,null);
});
