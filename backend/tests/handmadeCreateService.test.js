
const test=require('node:test'),assert=require('node:assert/strict');
const {validateInput,createHandmadeRequestService}=require('../src/services/handmadeCreateService');
const {POLICY,sqlUtc,provesUtc,resolveV2TimestampPolicy}=require('../src/services/handmadeTimestampPolicy');
const actor={id:16,role:'customer'},input={title:'TEST DEMO handmade',description:'TEST/DEMO synthetic description only'},key='TEST_UNIT_5D2_KEY_0001';
test('normalizes input and scopes idempotency to authenticated customer',()=>{
 const a=validateInput(actor,input,key),b=validateInput(actor,{title:' '+input.title+' ',description:input.description},key);
 assert.equal(a.inputHash,b.inputHash);assert.equal(a.eventKey,b.eventKey);assert.notEqual(a.eventKey,validateInput({id:17,role:'customer'},input,key).eventKey);
});
for(const [name,a,i,k,status] of [
 ['anonymous',null,input,key,401],['admin',{id:18,role:'admin'},input,key,403],
 ['short title',actor,{...input,title:'x'},key,400],['short description',actor,{...input,description:'bad'},key,400],
 ['spoofed owner',actor,{...input,user_id:17},key,400],['spoofed role',actor,{...input,role:'admin'},key,400],
 ['checkpoint from client',actor,{...input,workflow_json:{}},key,400],['missing key',actor,input,undefined,400],
 ['control characters',actor,{...input,title:'TEST\u0000BAD'},key,400]]) {
 test('rejects '+name+' before connecting',async()=>{let connections=0;const create=createHandmadeRequestService({openDb:async()=>{connections++;throw Error('unexpected');}});await assert.rejects(create({actor:a,input:i,idempotencyKey:k}),e=>e.status===status);assert.equal(connections,0);});
}
const at='2026-10-29T01:02:03.456Z';
const workflow={workflow_version:2,origin:'new_ai_request',custom_request_id:31,customer_id:16,initialized_at:at,timestamp_policy:POLICY};
const event={custom_request_id:31,customer_id:16,revision:1,event_type:'SUBMIT_REQUEST',actor_kind:'customer',actor_user_id:16,system_actor_id:null,recorded_at:sqlUtc(at),evidence_json:{at,timestamp_policy:POLICY}};
const request={id:31,user_id:16,created_at:sqlUtc(at)};
test('UTC serialization preserves milliseconds and rejects naive input',()=>{assert.equal(sqlUtc(at),'2026-10-29 01:02:03.456');assert.throws(()=>sqlUtc('2026-10-29 01:02:03'));});
test('UTC proof requires matching marker and initial audit actor/time',()=>{assert.equal(provesUtc(workflow,event,request,event.recorded_at),true);});
for(const [name,change]of[
 ['missing marker',e=>{delete e.evidence_json.timestamp_policy;}],['foreign owner',e=>{e.actor_user_id=17;}],
 ['wrong revision',e=>{e.revision=2;}],['wrong instant',e=>{e.evidence_json.at='2026-10-29T08:02:03.456Z';}],
 ['ambiguous actor',e=>{e.system_actor_id='WORKER';}]])test('UTC proof rejects '+name,()=>{const e=structuredClone(event);change(e);assert.equal(provesUtc(workflow,e,request,e.recorded_at),false);});
function policyDb({w=workflow,e=event,registeredAt=sqlUtc(at)}={}){
 return {execute:async sql=>{
 if(sql.includes('information_schema'))return [[...['custom_request_id','customer_id','workflow_json','initialized_at'].map(COLUMN_NAME=>({TABLE_NAME:'handmade_workflows',COLUMN_NAME})),...Object.keys(event).map(COLUMN_NAME=>({TABLE_NAME:'handmade_workflow_events',COLUMN_NAME}))],[]];
 if(sql.includes('FROM handmade_workflows'))return [[{workflow_json:w,initialized_at:registeredAt}],[]];
 if(sql.includes('FROM handmade_workflow_events'))return [[e],[]];throw Error('unexpected');
 }};
}
test('resolver grants UTC with verified initial audit and SQL instants',async()=>{assert.equal((await resolveV2TimestampPolicy(policyDb(),request)).timezone,'+00:00');});
test('unmarked history never acquires UTC',async()=>{const w={...workflow};delete w.timestamp_policy;assert.deepEqual(await resolveV2TimestampPolicy(policyDb({w}),request),{});});
test('unknown policy blocked',async()=>{assert.equal((await resolveV2TimestampPolicy(policyDb({w:{...workflow,timestamp_policy:'unknown'}}),request)).invalid,true);});
test('missing audit proof blocked',async()=>{assert.equal((await resolveV2TimestampPolicy(policyDb({e:{...event,evidence_json:{at}}}),request)).invalid,true);});
test('shifted SQL time blocked',async()=>{assert.equal((await resolveV2TimestampPolicy(policyDb({registeredAt:'2026-10-29 08:02:03.456'}),request)).invalid,true);});
test('driver-local Date is not silently reinterpreted',async()=>{assert.equal((await resolveV2TimestampPolicy(policyDb({registeredAt:new Date(at)}),request)).invalid,true);});
test('bad timestamp requires review',async()=>{assert.equal((await resolveV2TimestampPolicy(policyDb({w:{...workflow,initialized_at:'bad'}}),request)).invalid,true);});

for(const [name,patch]of[
 ['production port',{port:3306}],['other server port',{port:3309}],
 ['wrong datadir',{datadir:'C:/xampp/mysql/data'}],['wrong database',{database_name:'handmade_shop'}],
 ['wrong listener',{bind_address:'0.0.0.0'}]]) {
 test('guard rejects '+name+' before transaction or write',async()=>{
  const {ROOT}=require('../scripts/lib/handmadeTestDb');let queries=0,closed=false;
  const identity={port:13306,server_id:513306,bind_address:'127.0.0.1',version:'11.5.2-MariaDB',
   datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log',database_name:'handmade_shop_test',...patch};
  const create=createHandmadeRequestService({openDb:async()=>({verify:async()=>identity,query:async()=>{queries++;throw Error('No writes allowed');},close:async()=>{closed=true;}})});
  await assert.rejects(create({actor,input,idempotencyKey:key}),e=>e.status===503);assert.equal(queries,0);assert.equal(closed,true);
 });
}
