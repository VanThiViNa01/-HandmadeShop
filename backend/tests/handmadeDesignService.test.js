const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {validate,createHandmadeDesignService}=require('../src/services/handmadeDesignService');
const {catalog,verifyAssets,asset}=require('../src/services/handmadeDemoCatalog');
const actor={id:16,role:'customer'},key='TEST_5D3_UNIT_KEY_0001';
test('catalog contains exactly three controlled, displayable, labelled SVG assets',()=>{
 assert.equal(verifyAssets().length,3);assert.equal(new Set(catalog.map(c=>c.imageUrl)).size,3);
 for(const item of catalog){const a=asset(item.name);assert.match(a.content,/<svg[^>]+xmlns=/);assert.match(a.content,/DEMO/);assert.match(a.content,/Not an AI generated image/);assert.doesNotMatch(a.content,/<script|https?:\/\/(?!www.w3.org\/2000\/svg)|foreignObject/i);assert.ok(item.description.includes('DEMO'));}
 assert.equal(asset('../../.env'),null);assert.equal(asset('unknown.svg'),null);
});
test('selection payload normalizes IDs and scopes idempotency to actor request and operation',()=>{
 const args={actor,requestId:31,action:'select',input:{expectedRevision:2,batchId:1,optionId:2},idempotencyKey:key};
 const a=validate(args),b=validate({...args,input:{expectedRevision:2,batchId:'1',optionId:'2'}});
 assert.equal(a.eventKey,b.eventKey);assert.equal(a.inputHash,b.inputHash);
 assert.notEqual(a.eventKey,validate({...args,requestId:32}).eventKey);
 assert.notEqual(a.eventKey,validate({...args,actor:{id:17,role:'customer'}}).eventKey);
});
for(const [name,action,a,input,status]of[
 ['anonymous','list',null,{},401],['customer publishing','publish',actor,{expectedRevision:1},403],
 ['admin selecting','select',{id:18,role:'admin'},{expectedRevision:2,batchId:1,optionId:1},403],
 ['admin adjusting','adjust',{id:18,role:'admin'},{expectedRevision:2,reason:'Change color'},403],
 ['missing revision','select',actor,{batchId:1,optionId:1},400],
 ['negative revision','select',actor,{expectedRevision:-1,batchId:1,optionId:1},400],
 ['invalid batch','select',actor,{expectedRevision:2,batchId:'1 OR 1',optionId:1},400],
 ['multiple choices','select',actor,{expectedRevision:2,batchId:1,optionId:[1,2]},400],
 ['empty feedback','adjust',actor,{expectedRevision:2,reason:' '},400],
 ['long feedback','adjust',actor,{expectedRevision:2,reason:'a'.repeat(2001)},400],
 ['spoofed owner','select',actor,{expectedRevision:2,batchId:1,optionId:1,user_id:17},400],
 ['client image URLs','publish',{id:18,role:'admin'},{expectedRevision:1,images:['evil']},400]]) {
 test('rejects '+name+' before connecting',async()=>{
 let opens=0;const service=createHandmadeDesignService({openDb:async()=>{opens++;throw Error('No connection allowed');}});
 const method={list:'list',publish:'publishDemo',select:'select',adjust:'adjust'}[action];
 await assert.rejects(service[method]({actor:a,requestId:31,input,idempotencyKey:key}),e=>e.status===status);assert.equal(opens,0);
 });
}
test('feedback is trimmed and mutation always requires idempotency key',()=>{
 const args={actor,requestId:31,action:'adjust',input:{expectedRevision:3,reason:'  Change to blue  '},idempotencyKey:key};
 assert.equal(validate(args).normalized.reason,'Change to blue');assert.throws(()=>validate({...args,idempotencyKey:undefined}),e=>e.status===400);
});
for(const [name,patch]of[['production port',{port:3306}],['other port',{port:3309}],['wrong database',{database_name:'handmade_shop'}],['wrong datadir',{datadir:'C:/xampp/mysql/data'}]]){
 test('guard refuses '+name+' before SQL',async()=>{
 const {ROOT}=require('../scripts/lib/handmadeTestDb');let queries=0,closed=false;
 const identity={port:13306,server_id:513306,version:'11.5.2-MariaDB',bind_address:'127.0.0.1',database_name:'handmade_shop_test',datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log',...patch};
 const service=createHandmadeDesignService({openDb:async()=>({verify:async()=>identity,query:async()=>{queries++;throw Error('No SQL allowed');},close:async()=>{closed=true;}})});
 await assert.rejects(service.select({actor,requestId:31,input:{expectedRevision:2,batchId:1,optionId:1},idempotencyKey:key}),e=>e.status===503);assert.equal(queries,0);assert.equal(closed,true);
 });
}
test('test router remains isolated from live route registration',()=>{
 const routes=fs.readFileSync(require.resolve('../src/routes/customRequestRoutes'),'utf8');
 assert.doesNotMatch(routes,/handmadeDesign|handmadeV2TestRoutes/);
});
