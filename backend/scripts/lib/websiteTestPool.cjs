const fs=require('node:fs'),assert=require('node:assert/strict');
const ROOT='D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb';
function validateConfig(c){assert.equal(c.host,'127.0.0.1');assert.equal(c.port,13306);assert.equal(c.database,'handmade_shop_test');assert.equal(c.user,'handmade_test');assert.equal(c.multipleStatements,false);assert.equal(c.socketPath,undefined);}
function createWebsiteTestPool(config,{mysql,verifyIdentity}={}){
 validateConfig(config);
 const driver=mysql||require('mysql2/promise');
 const native=driver.createPool({...config,connectionLimit:2,waitForConnections:true,connectTimeout:5000,dateStrings:true});
 const fail=()=>{throw Object.assign(new Error('Website test runtime is READ ONLY'),{code:'TEST_READ_ONLY'})};
 async function verify(c){
  assert.equal(c.config.host,'127.0.0.1');assert.equal(c.config.port,13306);assert.equal(c.config.database,'handmade_shop_test');assert.equal(c.connection.stream.remotePort,13306);
  const [r]=await c.query('SELECT @@port AS port,@@server_id AS server_id,@@bind_address AS bind_address,VERSION() AS version,@@datadir AS datadir,@@basedir AS basedir,@@pid_file AS pid_file,@@tmpdir AS tmpdir,@@log_error AS log_error,DATABASE() AS database_name');
  if(verifyIdentity)verifyIdentity(r[0]);else{
   require('../verifyHandmadeTestInstance').validateIdentity(r[0],{datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log'},'handmade_shop_test');
   assert.equal(Number(fs.readFileSync(ROOT+'/run/mariadb.pid','utf8').trim()),JSON.parse(fs.readFileSync(ROOT+'/run/launcher.json')).pid);
  }
 }
 function statement(value){const sql=typeof value==='string'?value:value?.sql;if(typeof sql!=='string'||!/^\s*SELECT\s/i.test(sql)||/;|--|\/\*|\b(?:INTO|FOR\s+UPDATE|LOCK|SLEEP|BENCHMARK|GET_LOCK|RELEASE_LOCK|LOAD_FILE)\b|\b(?:mysql|handmade_shop|performance_schema)\s*\./i.test(sql.replaceAll('`','')))fail();const plain=sql.replaceAll('`','');for(const match of plain.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_]\w*)\s*\./gi))if(!['handmade_shop_test','information_schema'].includes(match[1].toLowerCase()))fail();if(/information_schema\s*\./i.test(sql)&&!/TABLE_SCHEMA\s*=\s*DATABASE\(\)/i.test(sql))fail();return value;}
 async function connection(){const c=await native.getConnection();try{await verify(c)}catch(e){c.release();throw e}
  async function run(method,args){statement(args[0]);await verify(c);return c[method](...args)}
  return {query:(...a)=>run('query',a),execute:(...a)=>run('execute',a),release:()=>c.release(),beginTransaction:fail,commit:fail,rollback:fail};
 }
 async function run(method,args){statement(args[0]);const c=await connection();try{return await c[method](...args)}finally{c.release()}}
 return {query:(...a)=>run('query',a),execute:(...a)=>run('execute',a),getConnection:connection,end:()=>native.end()};
}
module.exports={ROOT,validateConfig,createWebsiteTestPool};
