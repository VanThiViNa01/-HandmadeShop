// Gated migration/backup tooling: ONLY the explicitly approved 13306 test database.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const mysql=require('mysql2/promise');
const {ROOT,DATABASE,ident:q,openTestDb}=require('./lib/handmadeTestDb');
const baseNames=['users','custom_requests','custom_request_images','design_samples','design_revisions','quotations','orders','order_items','payments'];
const v2Names=['handmade_workflows','handmade_ai_batches','handmade_ai_options','handmade_workflow_events','handmade_proposals'];
const dbValue=value=>value!==null&&typeof value==='object'?JSON.stringify(value):value;
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const canonical=rows=>JSON.stringify(rows.map(row=>Object.fromEntries(Object.entries(row).sort(([a],[b])=>a.localeCompare(b)))));
async function tables(db){const [rows]=await db.query('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = ?', ['BASE TABLE']);return rows.map(r=>r.TABLE_NAME);}
async function capture(db){
 const names=await tables(db), result=[];
 const [nonTables]=await db.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE<>'BASE TABLE'");assert.equal(nonTables.length,0,'Views require extended backup');
 for(const kind of ['TRIGGERS','ROUTINES','EVENTS']){const column={TRIGGERS:'TRIGGER_SCHEMA',ROUTINES:'ROUTINE_SCHEMA',EVENTS:'EVENT_SCHEMA'}[kind];const [r]=await db.query('SELECT COUNT(*) AS n FROM information_schema.'+kind+' WHERE '+column+'=DATABASE()');assert.equal(r[0].n,0,'Unsupported backup object');}
 const [refs]=await db.query('SELECT TABLE_NAME, REFERENCED_TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL');
 const pending=new Set(names);const ordered=[];
 while(pending.size){const ready=[...pending].filter(n=>refs.filter(r=>r.TABLE_NAME===n&&r.REFERENCED_TABLE_NAME!==n).every(r=>ordered.includes(r.REFERENCED_TABLE_NAME)));assert.ok(ready.length,'Cyclic backup dependencies');for(const n of ready.sort()){ordered.push(n);pending.delete(n);}}
 await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
 try{for(const name of ordered){const [ddl]=await db.query('SHOW CREATE TABLE '+q(name));const [keys]=await db.query('SHOW KEYS FROM '+q(name)+" WHERE Key_name='PRIMARY'");const order=keys.sort((a,b)=>a.Seq_in_index-b.Seq_in_index).map(k=>q(k.Column_name));assert.ok(order.length,'Primary key required for deterministic backup');const [rows]=await db.query('SELECT * FROM '+q(name)+' ORDER BY '+order.join(','));result.push({name,ddl:ddl[0]['Create Table'],rows,rowsSha256:sha(canonical(rows))});}await db.query('COMMIT');}catch(e){await db.query('ROLLBACK');throw e;}
 return {format:'HANDMADE_TEST_LOGICAL_BACKUP_V1',database:DATABASE,port:13306,datadir:ROOT+'/data',tables:result};
}
async function backup(db){
 const dir=path.join(ROOT,'backups');fs.mkdirSync(dir,{recursive:true});const target=path.join(dir,'before_5c_'+crypto.randomBytes(6).toString('hex')+'.json');
 const snapshot=await capture(db);const content=JSON.stringify(snapshot,null,2);fs.writeFileSync(target,content,{flag:'wx'});
 const digest=sha(content);fs.writeFileSync(target+'.sha256',digest+'\n',{flag:'wx'});
 let sql='-- TEST ONLY logical backup: handmade_shop_test, 127.0.0.1:13306. No USE/DROP statements.\n';
 for(const table of snapshot.tables){sql+=table.ddl+';\n';for(const row of table.rows)sql+=mysql.format('INSERT INTO '+q(table.name)+' ('+Object.keys(row).map(q).join(',')+') VALUES ('+Object.keys(row).map(()=>'?').join(',')+')',Object.values(row).map(dbValue))+';\n';}
 fs.writeFileSync(target+'.sql',sql,{flag:'wx'});fs.writeFileSync(target+'.sql.sha256',sha(sql)+'\n',{flag:'wx'});
 return {backup:target,sha256:digest,tableCount:snapshot.tables.length,rowCount:snapshot.tables.reduce((n,t)=>n+t.rows.length,0)};
}
function readBackup(file){
 assert.ok(file&&path.resolve(file).toLowerCase().startsWith(path.resolve(ROOT,'backups').toLowerCase()+path.sep),'Backup must be in the test instance backup folder');
 const raw=fs.readFileSync(file,'utf8');assert.equal(sha(raw),fs.readFileSync(file+'.sha256','utf8').trim());
 const snapshot=JSON.parse(raw);assert.equal(snapshot.format,'HANDMADE_TEST_LOGICAL_BACKUP_V1');assert.equal(snapshot.database,DATABASE);assert.equal(snapshot.port,13306);assert.equal(snapshot.datadir,ROOT+'/data');return {snapshot,digest:sha(raw)};
}
async function restore(db,file){
 const {snapshot,digest}=readBackup(file),prefix='r5c_'+crypto.randomBytes(3).toString('hex')+'_',mapping=Object.fromEntries(snapshot.tables.map(t=>[t.name,prefix+t.name]));
 for(const name of Object.values(mapping))q(name);
 for(const table of snapshot.tables){
  let ddl=table.ddl.replace(/^CREATE TABLE \x60([^\x60]+)\x60/,(_,n)=>{assert.equal(n,table.name);return 'CREATE TABLE '+q(mapping[n]);});
  ddl=ddl.replace(/REFERENCES \x60([^\x60]+)\x60/g,(_,n)=>{assert.ok(mapping[n],'Foreign database dependency');return 'REFERENCES '+q(mapping[n]);});
  ddl=ddl.replace(/CONSTRAINT \x60([^\x60]+)\x60/g,(_,n)=>'CONSTRAINT '+q(prefix+'c_'+sha(n).slice(0,16)));
  await db.query(ddl);
  for(const row of table.rows)await db.query('INSERT INTO '+q(mapping[table.name])+' ('+Object.keys(row).map(q).join(',')+') VALUES ('+Object.keys(row).map(()=>'?').join(',')+')',Object.values(row).map(dbValue));
 }
 return verifyRestore(db,file,prefix);
}
const sortedRefs=rows=>rows.slice().sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
async function verifyRestore(db,file,prefix){
 assert.match(prefix,/^r5c_[a-f0-9]{6}_$/);
 const {snapshot,digest}=readBackup(file),mapping=Object.fromEntries(snapshot.tables.map(t=>[t.name,prefix+t.name]));
 const result=[];
 for(const table of snapshot.tables){
  const [keys]=await db.query('SHOW KEYS FROM '+q(mapping[table.name])+" WHERE Key_name='PRIMARY'");const order=keys.sort((a,b)=>a.Seq_in_index-b.Seq_in_index).map(k=>q(k.Column_name));
  const [rows]=await db.query('SELECT * FROM '+q(mapping[table.name])+' ORDER BY '+order.join(','));assert.equal(sha(canonical(rows)),table.rowsSha256);
  const columns='COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME';
  const [a]=await db.query('SELECT '+columns+' FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION',[table.name]);
  const [b]=await db.query('SELECT '+columns+' FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION',[mapping[table.name]]);assert.deepEqual(a,b);
  const [originalFks]=await db.query('SELECT COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY COLUMN_NAME',[table.name]);
  const [restoredFks]=await db.query('SELECT COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY COLUMN_NAME',[mapping[table.name]]);
  assert.deepEqual(sortedRefs(restoredFks),sortedRefs(originalFks.map(r=>({...r,REFERENCED_TABLE_NAME:mapping[r.REFERENCED_TABLE_NAME]}))));
  result.push({source:table.name,restored:mapping[table.name],rows:rows.length,rowsSha256:table.rowsSha256});
 }
 // Originals must also still match the backup; no source tables were overwritten.
 for(const table of snapshot.tables){const [keys]=await db.query('SHOW KEYS FROM '+q(table.name)+" WHERE Key_name='PRIMARY'");const [rows]=await db.query('SELECT * FROM '+q(table.name)+' ORDER BY '+keys.sort((a,b)=>a.Seq_in_index-b.Seq_in_index).map(k=>q(k.Column_name)).join(','));assert.equal(sha(canonical(rows)),table.rowsSha256);}
 const proof={passed:true,backupSha256:digest,database:DATABASE,port:13306,prefix,tables:result};fs.writeFileSync(file+'.restore.json',JSON.stringify(proof,null,2),{flag:'wx'});return proof;
}
async function migrate(db,kind,file){
 const {snapshot,digest}=readBackup(file),proof=JSON.parse(fs.readFileSync(file+'.restore.json','utf8'));assert.equal(proof.passed,true);assert.equal(proof.backupSha256,digest);assert.equal(proof.database,DATABASE);assert.equal(proof.port,13306);
 const names=await tables(db),expected=kind==='base'?baseNames:v2Names;assert.ok(expected.every(n=>!names.includes(n)),'Refuse existing or partially migrated schema');
 if(kind==='v2'){assert.ok(baseNames.every(n=>names.includes(n)),'Missing base schema');assert.ok(baseNames.every(n=>snapshot.tables.some(t=>t.name===n)),'Backup must include all base tables');}
 for(const table of snapshot.tables){const [keys]=await db.query('SHOW KEYS FROM '+q(table.name)+" WHERE Key_name='PRIMARY'");const [rows]=await db.query('SELECT * FROM '+q(table.name)+' ORDER BY '+keys.sort((a,b)=>a.Seq_in_index-b.Seq_in_index).map(k=>q(k.Column_name)).join(','));assert.equal(sha(canonical(rows)),table.rowsSha256,'Data changed since backup');}
 const sql=fs.readFileSync(path.join(__dirname,'../migrations/test/005c_handmade_'+kind+'.sql'),'utf8');
 const statements=sql.split(';').map(s=>s.trim()).filter(Boolean);assert.equal(statements.length,expected.length);
 for(let i=0;i<statements.length;i++){assert.ok(statements[i].startsWith('CREATE TABLE '+expected[i]+' ('),'Migration allowlist mismatch');await db.query(statements[i]);}
 const report={passed:true,kind,created:expected,backup:file,backupSha256:digest,port:13306,database:DATABASE};
 fs.writeFileSync(path.join(ROOT,'evidence','migration_5c_'+kind+'_'+crypto.randomBytes(4).toString('hex')+'.json'),JSON.stringify(report,null,2),{flag:'wx'});return report;
}
module.exports={sortedRefs,verifyRestore,dbValue,baseNames,v2Names,capture,backup,restore,migrate};
if(require.main===module)(async()=>{let db;try{const mode=process.argv[2],file=process.argv[3];assert.ok(['backup','restore','verify-restore','base','v2'].includes(mode));db=await openTestDb();const result=mode==='backup'?await backup(db):mode==='restore'?await restore(db,file):mode==='verify-restore'?await verifyRestore(db,file,process.argv[4]):await migrate(db,mode,file);console.log(JSON.stringify(result,null,2));}finally{if(db)await db.close();}})().catch(e=>{console.error(JSON.stringify({passed:false,code:e.code||e.name,message:e.code==='ERR_ASSERTION'?e.message:'Stopped without cleanup or production fallback'}));process.exitCode=1;});
