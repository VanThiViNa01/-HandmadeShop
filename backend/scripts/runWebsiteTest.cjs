// Same website/server sources. No demo login, demo router or production env changes.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {ROOT,createWebsiteTestPool}=require('./lib/websiteTestPool.cjs');
for(const [key,value]of Object.entries({DB_HOST:'127.0.0.1',DB_PORT:'13306',DB_NAME:'handmade_shop_test',DB_USER:'handmade_test',PORT:'3001',HANDMADE_V2_ENABLED:'false'})){
 if(process.env[key]!=null&&process.env[key]!==value)throw Error('Conflicting test configuration: '+key);
 process.env[key]=value;
}
const credentials=JSON.parse(fs.readFileSync(ROOT+'/config/test-credentials.private.json'));
assert.equal(credentials.host,'127.0.0.1');assert.equal(credentials.port,13306);assert.equal(credentials.database,'handmade_shop_test');assert.equal(credentials.appUser,'handmade_test');
const seed=JSON.parse(fs.readFileSync(ROOT+'/config/website-e2e.private.json'));assert(seed.jwtSecret?.length>=64);
process.env.JWT_SECRET=seed.jwtSecret;process.env.DB_PASSWORD=credentials.appPassword;
process.env.HANDMADE_TEST_UPLOAD_ROOT=ROOT+'/website-uploads';
process.env.HANDMADE_TEST_BIND_HOST='127.0.0.1';
process.env.HANDMADE_WEBSITE_TEST='true';
if(process.env.HANDMADE_TEST_CREATE_V2_ENABLED!=null&&!['true','false'].includes(process.env.HANDMADE_TEST_CREATE_V2_ENABLED))throw Error('Invalid test create flag');
process.env.HANDMADE_TEST_CREATE_V2_ENABLED ||= 'false';
if(process.env.HANDMADE_TEST_ACTIONS_ENABLED!=null&&!['true','false'].includes(process.env.HANDMADE_TEST_ACTIONS_ENABLED))throw Error('Invalid test action flag');
process.env.HANDMADE_TEST_ACTIONS_ENABLED ||= 'false';
if(process.env.HANDMADE_TEST_ORDERS_ENABLED!=null&&!['true','false'].includes(process.env.HANDMADE_TEST_ORDERS_ENABLED))throw Error('Invalid test order flag');
process.env.HANDMADE_TEST_ORDERS_ENABLED ||= 'false';
if(process.env.HANDMADE_TEST_COMBINED_ENABLED!=null&&!['true','false'].includes(process.env.HANDMADE_TEST_COMBINED_ENABLED))throw Error('Invalid combined flag');
process.env.HANDMADE_TEST_COMBINED_ENABLED ||= 'false';
const pool=createWebsiteTestPool({host:'127.0.0.1',port:13306,database:'handmade_shop_test',user:'handmade_test',password:credentials.appPassword,multipleStatements:false});
require('dotenv').config = () => ({ parsed: {} }); // Test process must not load production .env.
const id=require.resolve('../src/config/database');require.cache[id]={id,filename:id,loaded:true,exports:pool};
const routerId=require.resolve('../src/routes/customRequestRoutes');
const legacy=require(routerId),combined=require('express').Router();
combined.use(require('./lib/websiteCombinedRouter.cjs').createWebsiteCombinedRouter());
combined.use(require('./lib/websiteCreateRouter.cjs').createWebsiteCreateRouter());
combined.use(require('./lib/websiteActionsRouter.cjs').createWebsiteActionsRouter());combined.use(legacy);
require.cache[routerId].exports=combined;
(async()=>{try{
await pool.query('SELECT DATABASE() AS database_name');
if(process.argv.length===2){console.log('Website test preflight passed; no HTTP server started');await pool.end();return;}
assert.deepEqual(process.argv.slice(2),['--start']);
// Refuse a busy port rather than switching to another port.
const net=require('node:net'),probe=net.createServer();await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(3001,'127.0.0.1',()=>probe.close(resolve))});
require('../src/server');
}catch(e){await pool.end();console.error('Website test startup refused: '+(e.code||e.name));process.exitCode=1}})();

