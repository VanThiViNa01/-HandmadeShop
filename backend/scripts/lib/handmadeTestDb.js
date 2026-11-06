// Isolated 5C tooling only: never imported by live controllers, no dotenv.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const mysql=require('mysql2/promise');
const {validateIdentity}=require('../verifyHandmadeTestInstance');
const ROOT='D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb';
const DATABASE='handmade_shop_test';
const normalize=s=>String(s).replaceAll(String.fromCharCode(92),'/').replace(/[/]+$/,'').toLowerCase();
const read=f=>JSON.parse(fs.readFileSync(path.join(ROOT,f),'utf8').replace(/^\uFEFF/,''));
const ident=s=>{assert.match(s,/^[A-Za-z][A-Za-z0-9_]{0,63}$/);return String.fromCharCode(96)+s+String.fromCharCode(96);};
async function openTestDb(){
 assert.equal(normalize(fs.realpathSync(ROOT)),normalize(ROOT));
 const m=read('instance.json'),c=read('config/test-credentials.private.json'),launcher=read('run/launcher.json');
 assert.equal(m.port,13306);assert.equal(m.database,DATABASE);assert.equal(c.host,'127.0.0.1');assert.equal(c.port,13306);assert.equal(c.database,DATABASE);assert.equal(c.appUser,'handmade_test');
 const expected={datadir:ROOT+'/data',basedir:ROOT+'/runtime',pid_file:ROOT+'/run/mariadb.pid',tmpdir:ROOT+'/tmp',log_error:ROOT+'/logs/mariadb-error.log'};
 for(const k of ['datadir','basedir','tmpdir'])assert.equal(normalize(fs.realpathSync(expected[k])),normalize(expected[k]));
 assert.equal(normalize(m.datadir),normalize(expected.datadir));
 const connection=await mysql.createConnection({host:'127.0.0.1',port:13306,user:c.appUser,password:c.appPassword,database:DATABASE,dateStrings:true,multipleStatements:false,connectTimeout:5000});
 let writes=0;
 async function verify(){
  assert.equal(connection.config.host,'127.0.0.1');assert.equal(connection.config.port,13306);assert.equal(connection.connection.stream.remotePort,13306);
  const [rows]=await connection.query('SELECT @@port AS port, @@server_id AS server_id, @@bind_address AS bind_address, VERSION() AS version, @@datadir AS datadir, @@basedir AS basedir, @@pid_file AS pid_file, @@tmpdir AS tmpdir, @@log_error AS log_error, DATABASE() AS database_name');
  validateIdentity(rows[0],expected,DATABASE);assert.equal(Number(fs.readFileSync(expected.pid_file,'utf8').trim()),launcher.pid);
  return rows[0];
 }
 try{await verify();}catch(e){await connection.end();throw e;}
 async function query(sql,params=[]){
  assert.ok(!/;|\b(?:USE|GRANT|REVOKE|DROP|TRUNCATE|REPAIR|OPTIMIZE|OUTFILE|LOAD\s+DATA)\b/i.test(sql),'Unsafe operation');
  assert.ok(!/\b(?:handmade_shop|mysql|information_schema|performance_schema)\s*\./i.test(sql.replaceAll(String.fromCharCode(96),'')) || /^\s*(SELECT|SHOW)\b/i.test(sql),'Cross-schema write');
  if(!/^\s*(SELECT|SHOW)\b/i.test(sql)){
   assert.ok(!/^\s*(UPDATE|DELETE\s+FROM)\s+handmade_workflow_events\b/i.test(sql.replaceAll(String.fromCharCode(96),'')),'Audit events are append-only');
   assert.match(sql,/^\s*(CREATE TABLE|INSERT INTO|UPDATE|START TRANSACTION|COMMIT|ROLLBACK)\b/i);
   await verify();writes++;
  }
  return connection.query(sql,params);
 }
 return {query,execute:query,verify,get writes(){return writes;},async close(){await connection.end();}};
}
module.exports={ROOT,DATABASE,ident,openTestDb};
