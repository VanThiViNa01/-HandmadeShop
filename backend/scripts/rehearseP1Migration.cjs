// Isolated rehearsal only. Production is read for SHOW CREATE metadata, never data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const mysql=require('mysql2/promise');
const {buildPlan,normalize,sha,assertCloneIdentity}=require('./lib/p1MigrationPlan.cjs');
const ROOT='D:/HandmadeShop_TestMariaDB/instance_20261027_93f745bb',PROJECT=path.resolve(__dirname,'../..');
const quote=n=>{assert.match(n,/^[A-Za-z][A-Za-z0-9_]*$/);return '`'+n+'`'};
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
function resourceGate(){const out=require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-Command',"$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory; [pscustomobject]@{ram=$m.AvailableMBytes;commit=$m.PercentCommittedBytesInUse;c=(Get-PSDrive C).Free}|ConvertTo-Json -Compress"],{windowsHide:true,encoding:'utf8'});const r=JSON.parse(out);assert(r.ram>=700&&r.commit<90&&r.c>=2*1024**3,'RESOURCE_LIMIT_STOP');console.log(JSON.stringify({resource:r}));return r}
async function connect(database){
 const c=read(ROOT+'/config/test-credentials.private.json');assert.equal(c.host,'127.0.0.1');assert.equal(c.port,13306);
 const cfg={host:'127.0.0.1',port:13306,database,user:c.rootUser,password:c.rootPassword,dateStrings:true,multipleStatements:false,connectTimeout:5000};
 const raw=await mysql.createConnection(cfg);
 async function verify(){assert.equal(raw.connection.stream.remotePort,13306);const [r]=await raw.query('SELECT DATABASE() AS database_name,@@port AS port,@@server_id AS server_id,VERSION() AS version,@@datadir AS datadir');assertCloneIdentity(cfg,r[0]);}
 try{await verify();await raw.query("SET time_zone='+00:00'");await raw.query("SET SESSION sql_mode='STRICT_ALL_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'");}catch(e){await raw.end();throw e}
 return {async query(sql,p=[]){await verify();assert(!/\b(?:USE|DROP|TRUNCATE|GRANT|REVOKE|OUTFILE|LOAD\s+DATA|FOREIGN_KEY_CHECKS)\b/i.test(sql)||/^ALTER TABLE payments DROP INDEX uq_payments_order$/.test(sql));return raw.query(sql,p)},execute:async function(sql,p=[]){return this.query(sql,p)},verify,close:()=>raw.end()};
}
async function createDatabase(name){
 assert.match(name,/^p1_rehearsal_[0-9]{13}(?:_restore)?$/);
 const c=read(ROOT+'/config/test-credentials.private.json');assert.equal(c.host,'127.0.0.1');assert.equal(c.port,13306);
 const raw=await mysql.createConnection({host:'127.0.0.1',port:13306,user:c.rootUser,password:c.rootPassword,database:'handmade_shop_test',multipleStatements:false,connectTimeout:5000});
 try{const [r]=await raw.query('SELECT DATABASE() AS database_name,@@port AS port,@@server_id AS server_id,VERSION() AS version,@@datadir AS datadir');assertCloneIdentity({host:'127.0.0.1',port:13306,database:name},{...r[0],database_name:name});assert.equal(raw.connection.stream.remotePort,13306);await raw.query('CREATE DATABASE '+quote(name)+' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');}finally{await raw.end()}
}
async function metadata(db){const [tables]=await db.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME");const result={};for(const t of tables)result[t.TABLE_NAME]=normalize((await db.query('SHOW CREATE TABLE '+quote(t.TABLE_NAME)))[0][0]['Create Table']);return result}
const fingerprint=m=>sha(JSON.stringify(m));
async function capture(db,database){
 const ddl=await metadata(db),tables=[];
 await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
 try{for(const [name,create]of Object.entries(ddl)){const [pk]=await db.query('SHOW KEYS FROM '+quote(name)+" WHERE Key_name='PRIMARY'");assert(pk.length);const [rows]=await db.query('SELECT * FROM '+quote(name)+' ORDER BY '+pk.sort((a,b)=>a.Seq_in_index-b.Seq_in_index).map(k=>quote(k.Column_name)).join(','));tables.push({name,ddl:create,rows,hash:sha(JSON.stringify(rows))})}await db.query('COMMIT')}catch(e){await db.query('ROLLBACK');throw e}
 return {format:'P1_ISOLATED_SNAPSHOT_V1',database,port:13306,syntheticOnly:true,tables};
}
async function restore(db,snapshot){const todo=new Map(snapshot.tables.map(t=>[t.name,t]));while(todo.size){let progress=false;for(const [name,t]of todo){const deps=[...t.ddl.matchAll(/REFERENCES `([^`]+)`/g)].map(x=>x[1]);if(deps.some(d=>d!==name&&todo.has(d)))continue;await db.query(t.ddl);const [generated]=await db.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND EXTRA LIKE '%GENERATED%'",[name]);const excluded=new Set(generated.map(x=>x.COLUMN_NAME));for(const row of t.rows){const cols=Object.keys(row).filter(k=>!excluded.has(k));await db.query('INSERT INTO '+quote(name)+' ('+cols.map(quote).join(',')+') VALUES ('+cols.map(()=>'?').join(',')+')',cols.map(k=>row[k]!==null&&typeof row[k]==='object'?JSON.stringify(row[k]):row[k]))}todo.delete(name);progress=true}assert(progress,'Missing/cyclic FK dependencies')}}
async function preflight(db){
 const checks=["SELECT order_id FROM payments WHERE payment_stage IS NULL GROUP BY order_id HAVING COUNT(*)>1", "SELECT order_id,payment_stage FROM payments WHERE payment_stage IS NOT NULL GROUP BY order_id,payment_stage HAVING COUNT(*)>1"];
 const [cols]=await db.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payments'");
 if(cols.some(x=>x.COLUMN_NAME==='payment_stage'))for(const sql of checks)assert.equal((await db.query(sql))[0].length,0);
 for(const sql of ["SELECT p.id FROM payments p LEFT JOIN orders o ON o.id=p.order_id WHERE o.id IS NULL", "SELECT id FROM payments WHERE amount<=0 OR (status='paid' AND paid_at IS NULL) OR (status<>'paid' AND paid_at IS NOT NULL)"])assert.equal((await db.query(sql))[0].length,0,'Payment anomaly: stop, never repair automatically');
}
async function applyPlan(db,steps,journal,file){
 assert(journal.backupVerified);assert.equal(sha(fs.readFileSync(journal.backupFile)),journal.backupSha256,'Backup checksum mismatch');assert.equal(fingerprint(await metadata(db)),journal.schemaHash,'Schema changed outside journal; stop');await preflight(db);
 for(let i=journal.done.length;i<steps.length;i++){assert.equal(journal.planHash,sha(JSON.stringify(steps)));await db.query(steps[i].sql);const [warnings]=await db.query('SHOW WARNINGS');assert.equal(warnings.length,0,'DDL warning: inspect before resume');journal.done.push(steps[i].id);journal.schemaHash=fingerprint(await metadata(db));fs.writeFileSync(file,JSON.stringify(journal,null,2));}
 await require('../src/services/ordinaryCheckoutService').requireOrdinaryCheckoutSchema(db);
 await require('../src/services/paymentService').requirePaymentSchema(db);
 return {done:journal.done.length,schemaHash:journal.schemaHash};
}
async function originalMetadata(){
 const env=require('dotenv').parse(fs.readFileSync(PROJECT+'/backend/.env'));assert.equal(env.DB_NAME,'handmade_shop');assert.equal(Number(env.DB_PORT||3306),3306);assert(['localhost','127.0.0.1'].includes(env.DB_HOST));
 const c=await mysql.createConnection({host:env.DB_HOST,port:3306,user:env.DB_USER,password:env.DB_PASSWORD,database:'handmade_shop',multipleStatements:false,connectTimeout:5000});
 try{const [r]=await c.query('SELECT DATABASE() AS db,@@port AS port');assert.equal(r[0].db,'handmade_shop');assert.equal(Number(r[0].port),3306);assert.equal(c.connection.stream.remotePort,3306);
 const snapshot=read(PROJECT+'/backend/scripts/fixtures/p1/P1_SCHEMA_READONLY.json').prod.ddl;
 const result={};for(const name of [...Object.keys(snapshot),'categories']){result[name]=normalize((await c.query('SHOW CREATE TABLE '+quote(name)))[0][0]['Create Table']);if(snapshot[name])assert.equal(result[name],normalize(snapshot[name]),'Original metadata drift: '+name)}return result;
 }finally{await c.end()}
}
async function main(){
 assert.equal(process.argv[2],'--isolated-rehearsal');const name='p1_rehearsal_'+Date.now();const dir=ROOT+'/evidence/'+name;fs.mkdirSync(dir,{recursive:true});let db,restored;
 const report={database:name,port:13306,productionWrites:false,productionDataCopied:false};
 try{
 report.resourcesBefore=resourceGate();const ddl=await originalMetadata();fs.writeFileSync(dir+'/original-ddl-metadata.json',JSON.stringify(ddl,null,2));
 await createDatabase(name);db=await connect(name);await restore(db,{tables:Object.entries(ddl).map(([name,ddl])=>({name,ddl,rows:[]}))});
 // Synthetic legacy receipt to prove history preservation, never copied production users.
 await db.query("INSERT INTO users (full_name,email,password,role) VALUES ('Synthetic Customer','customer@p1.invalid','NOT_A_LOGIN_HASH','customer'),('Synthetic Admin','admin@p1.invalid','NOT_A_LOGIN_HASH','admin'),('Other Customer','other@p1.invalid','NOT_A_LOGIN_HASH','customer')");
 await db.query("INSERT INTO orders (user_id,order_code,receiver_name,receiver_phone,shipping_address,subtotal,total_amount,payment_method) VALUES (1,'REHEARSAL_LEGACY','Synthetic','0900000000','Synthetic address',100000,100000,'bank_transfer')");
 await db.query("INSERT INTO payments (order_id,payment_method,amount,status) VALUES (1,'bank_transfer',100000,'pending')");
 const before=await capture(db,name),bytes=JSON.stringify(before);fs.writeFileSync(dir+'/before.json',bytes,{flag:'wx'});fs.writeFileSync(dir+'/before.json.sha256',sha(bytes));assert.equal(sha(fs.readFileSync(dir+'/before.json')),sha(bytes));
 resourceGate();await createDatabase(name+'_restore');restored=await connect(name+'_restore');await restore(restored,JSON.parse(fs.readFileSync(dir+'/before.json')));const recovered=await capture(restored,name+'_restore');assert.deepEqual(recovered.tables,before.tables);report.backupRestorePassed=true;report.backupSha256=sha(bytes);await restored.close();restored=null;
 const steps=buildPlan(fs.readFileSync(PROJECT+'/backend/scripts/fixtures/p1/P1_MIGRATION_DRAFT_NOT_EXECUTED.sql','utf8'));fs.writeFileSync(dir+'/plan.sql',steps.map(x=>x.sql+';').join('\n\n'));
 const journal={backupVerified:true,backupFile:dir+'/before.json',backupSha256:sha(bytes),planHash:sha(JSON.stringify(steps)),schemaHash:fingerprint(await metadata(db)),done:[]};const journalFile=dir+'/journal.json';fs.writeFileSync(journalFile,JSON.stringify(journal,null,2));
 resourceGate();report.migration=await applyPlan(db,steps,journal,journalFile);report.rerun=await applyPlan(db,steps,journal,journalFile);
 const [legacy]=await db.query('SELECT '+Object.keys(before.tables.find(x=>x.name==='payments').rows[0]).map(quote).join(',')+' FROM payments WHERE id=1');assert.deepEqual(legacy,before.tables.find(x=>x.name==='payments').rows);report.legacyPreserved=true;
 await assert.rejects(db.query("INSERT INTO payments (order_id,payment_method,amount,status) VALUES (1,'bank_transfer',100000,'pending')"),e=>e.code==='ER_DUP_ENTRY');report.nullStageDuplicateRejected=true;
 resourceGate();report.integration=await require('./lib/p1RehearsalFlow.cjs').run({db,openDb:()=>connect(name),directory:dir});
 resourceGate();const after=await capture(db,name),afterBytes=JSON.stringify(after);fs.writeFileSync(dir+'/after.json',afterBytes,{flag:'wx'});fs.writeFileSync(dir+'/after.json.sha256',sha(afterBytes));assert.equal(sha(fs.readFileSync(dir+'/after.json')),sha(afterBytes));
 const recoveryName='p1_rehearsal_'+Date.now()+'_restore';await createDatabase(recoveryName);restored=await connect(recoveryName);await restore(restored,JSON.parse(fs.readFileSync(dir+'/after.json')));assert.deepEqual((await capture(restored,recoveryName)).tables,after.tables);report.afterPaymentRestore={passed:true,database:recoveryName,sha256:sha(afterBytes)};await restored.close();restored=null;
 report.resourcesAfter=resourceGate();report.passed=report.integration.passed;if(!report.passed)process.exitCode=1;
 }catch(e){report.passed=false;report.error={code:e.code||e.name,message:e.code==='ERR_ASSERTION'?e.message: String(e.message).replace(/'[^']*'/g,"'[redacted]'"),sqlState:e.sqlState};process.exitCode=1}finally{if(db)await db.close();if(restored)await restored.close();fs.writeFileSync(dir+'/result.json',JSON.stringify(report,null,2));console.log(JSON.stringify({...report,artifactDirectory:dir}));}
}
module.exports={buildPlan,applyPlan,capture,restore,connect,metadata};
if(require.main===module)main();

