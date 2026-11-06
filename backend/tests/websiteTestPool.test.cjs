const test=require('node:test'),assert=require('node:assert/strict');
const {createWebsiteTestPool}=require('../scripts/lib/websiteTestPool.cjs');
const good={host:'127.0.0.1',port:13306,database:'handmade_shop_test',user:'handmade_test',multipleStatements:false};
test('rejects bad host/port/schema/socket before pool creation',()=>{let opens=0;for(const patch of [{host:'localhost'},{port:3306},{port:3309},{database:'handmade_shop'},{socketPath:'bad'}])assert.throws(()=>createWebsiteTestPool({...good,...patch},{mysql:{createPool(){opens++}}}));assert.equal(opens,0)});
test('guards query execute and acquired connections; blocks writes and wrong identity',async()=>{
let targetCalls=0,checks=0,releases=0,bad=false;
const raw={config:good,connection:{stream:{remotePort:13306}},release(){releases++},async query(sql){if(typeof sql==='string'&&sql.includes('@@port')){checks++;return [[{port:bad?3306:13306}],[]]}targetCalls++;return [[],[]]},async execute(){targetCalls++;return [[],[]]}};
const pool=createWebsiteTestPool(good,{mysql:{createPool:()=>({getConnection:async()=>raw,end:async()=>{}})},verifyIdentity:r=>assert.equal(r.port,13306)});
await pool.query('SELECT 1');await pool.execute({sql:'SELECT 2',dateStrings:true});const c=await pool.getConnection();await c.query('SELECT 3');
for(const sql of ['INSERT INTO users VALUES(1)','SELECT 1; SELECT 2','SELECT * FROM users FOR UPDATE','SELECT * FROM handmade_shop.users','SELECT * FROM another_database.users','SHOW TABLES FROM handmade_shop','SELECT * FROM information_schema.COLUMNS'])await assert.rejects(pool.query(sql),{code:'TEST_READ_ONLY'});
await assert.rejects(c.execute('DELETE FROM users'),{code:'TEST_READ_ONLY'});assert.throws(()=>c.beginTransaction(),{code:'TEST_READ_ONLY'});c.release();
assert.equal(targetCalls,3);assert(checks>=6);bad=true;await assert.rejects(pool.query('SELECT 4'));assert.equal(targetCalls,3);assert(releases>=4);await pool.end();
});

