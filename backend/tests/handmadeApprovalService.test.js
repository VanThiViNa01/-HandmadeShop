
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {validate,createHandmadeDesignService}=require('../src/services/handmadeDesignService');
const {createHandmadeDesignHandlers}=require('../src/controllers/handmadeDesignController');
const {createHandmadeV2TestRouter}=require('../src/routes/handmadeV2TestRoutes');
const {requireAdmin}=require('../src/middleware/adminMiddleware');
const {ROOT}=require('../scripts/lib/handmadeTestDb');
const actor={id:18,role:'admin'},input={expectedRevision:3,batchId:10,optionId:20,selectionId:30},key='TEST_5D4_UNIT_KEY_0001';
const identity={port:13306,server_id:513306,version:'11.5.2-MariaDB',bind_address:'127.0.0.1',database_name:'handmade_shop_test',datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log'};
test('approval normalizes request batch option and selection binding',()=>{
 const v=validate({actor,requestId:31,action:'approve',input,idempotencyKey:key});
 assert.deepEqual(v.normalized,{expectedRevision:3,batchId:'10',optionId:'20',selectionId:'30'});
 assert.notEqual(v.eventKey,validate({actor,requestId:32,action:'approve',input,idempotencyKey:key}).eventKey);
});
for(const [name,a,i,k,status]of[
 ['anonymous',null,input,key,401],['customer',{id:16,role:'customer'},input,key,403],
 ['missing revision',actor,{...input,expectedRevision:undefined},key,400],
 ['stale malformed revision',actor,{...input,expectedRevision:'3'},key,400],
 ['missing batch',actor,{...input,batchId:undefined},key,400],
 ['multiple samples',actor,{...input,optionId:[20,21]},key,400],
 ['missing selection',actor,{...input,selectionId:undefined},key,400],
 ['spoofed admin ID',actor,{...input,confirmed_by:999},key,400],
 ['client approval time',actor,{...input,confirmed_at:'2026-01-01T00:00:00Z'},key,400],
 ['client phase',actor,{...input,phase:'shop_approved'},key,400],
 ['missing retry key',actor,input,undefined,400]]) {
 test('approval rejects '+name+' before connection',async()=>{
 let opens=0;const service=createHandmadeDesignService({openDb:async()=>{opens++;throw Error('Not allowed');}});
 await assert.rejects(service.approve({actor:a,requestId:31,input:i,idempotencyKey:k}),e=>e.status===status);assert.equal(opens,0);
 });
}
test('revoked admin role from backend users blocks approval before any data mutation',async()=>{
 const calls=[];let closed=false;
 const service=createHandmadeDesignService({openDb:async()=>({verify:async()=>identity,close:async()=>{closed=true;},query:async(sql)=>{
  calls.push(sql);if(sql==='START TRANSACTION'||sql==='ROLLBACK')return [[],[]];
  if(sql.includes('FROM users'))return [[{id:actor.id,role:'customer'}],[]];throw Error('No request or mutation query should run');
 }})});
 await assert.rejects(service.approve({actor,requestId:31,input,idempotencyKey:key}),e=>e.status===403);
 assert.ok(calls.includes('ROLLBACK'));assert.equal(calls.some(s=>/^(INSERT|UPDATE|DELETE)/.test(s)),false);assert.equal(closed,true);
});
test('wrong database identity refuses approval before transaction',async()=>{
 let queries=0;const service=createHandmadeDesignService({openDb:async()=>({verify:async()=>({...identity,port:3306}),close:async()=>{},query:async()=>{queries++;}})});
 await assert.rejects(service.approve({actor,requestId:31,input,idempotencyKey:key}),e=>e.status===503);assert.equal(queries,0);
});
test('approval controller uses backend actor and route option ID',async()=>{
 let received;
 const h=createHandmadeDesignHandlers({service:{approve:async args=>{received=args;return {phase:'shop_approved'};}}}).approve;
 const res={set(){return this;},json(v){this.body=v;return this;},status(n){this.code=n;return this;}};
 await h({user:actor,params:{id:'31',optionId:'20'},body:{...input,optionId:'999'},query:{role:'admin'},get:()=>key},res);
 assert.equal(received.actor,actor);assert.equal(received.requestId,'31');assert.equal(received.input.optionId,'20');assert.equal(res.body.data.phase,'shop_approved');
});
test('approval test route retains JWT and requireAdmin; live routes untouched',()=>{
 const authenticate=()=>{},router=createHandmadeV2TestRouter({authenticate,designService:{approve:async()=>{}}});
 const route=router.stack.find(l=>l.route?.path==='/v2/admin/:id/options/:optionId/approve').route;
 assert.equal(route.methods.post,true);assert.equal(route.stack[0].handle,authenticate);assert.equal(route.stack[1].handle,requireAdmin);
 assert.doesNotMatch(fs.readFileSync(require.resolve('../src/routes/customRequestRoutes'),'utf8'),/handmadeDesign|handmadeV2TestRoutes/);
});
