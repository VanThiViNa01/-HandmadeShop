// Pure plan builder: never opens a pool, reads .env, or enables a feature.
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const normalize=ddl=>ddl.replace(/ AUTO_INCREMENT=\d+/g,'').replace(/\r/g,'').trim();
function buildPlan(draft){
 const sql=draft.replace(/^\s*--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean);
 const steps=sql.filter(x=>/^(ALTER TABLE|CREATE TABLE)\b/.test(x));
 assert.equal(steps.filter(x=>x.startsWith('CREATE TABLE')).length,5);
 assert.equal(steps.filter(x=>/^ALTER TABLE payments DROP INDEX/.test(x)).length,1);
 const drop=steps.findIndex(x=>/^ALTER TABLE payments DROP INDEX/.test(x));
 steps.splice(drop,0,
  'ALTER TABLE payments ADD COLUMN legacy_order_id BIGINT GENERATED ALWAYS AS (CASE WHEN payment_stage IS NULL THEN order_id ELSE NULL END) VIRTUAL',
  'ALTER TABLE payments ADD UNIQUE INDEX uq_p1_legacy_payment_order (legacy_order_id)');
 assert(steps.findIndex(x=>x.includes('uq_p1_legacy_payment_order'))<steps.findIndex(x=>x.startsWith('ALTER TABLE payments DROP')));
 assert(!steps.some(x=>/DROP TABLE|DELETE|TRUNCATE|UPDATE /i.test(x)));
 return steps.map((sql,i)=>({id:String(i+1).padStart(2,'0'),sql,sha256:sha(sql)}));
}
function assertCloneIdentity(config,row){
 assert.equal(config.host,'127.0.0.1');assert.equal(Number(config.port),13306);
 assert.match(config.database,/^p1_(?:rehearsal|deploy)_[0-9]{13}(?:_restore)?$/);
 assert.equal(row.database_name,config.database);assert.equal(Number(row.port),13306);
 assert.equal(Number(row.server_id),513306);assert.match(row.version,/^11\.5\.2-MariaDB/);
 assert.equal(row.datadir.replaceAll('\\','/').replace(/\/$/, '').toLowerCase(),'d:/handmadeshop_testmariadb/instance_20261027_93f745bb/data');
}
module.exports={buildPlan,normalize,sha,assertCloneIdentity};
