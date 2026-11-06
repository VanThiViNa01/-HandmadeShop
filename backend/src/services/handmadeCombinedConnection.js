// Per-lease UTC. Never changes global timezone or leaves a modified legacy lease.
const assert=require('node:assert/strict');
function createCombinedPoolOpener({pool,expected}){
 if(!pool||typeof pool.getConnection!=='function'||!expected||!expected.host||!Number.isInteger(expected.port)||expected.port<1||expected.port>65535||!expected.database)throw Error('Explicit pool and expected identity required');
 return async()=>{const c=await pool.getConnection();let previous=null,closed=false;
 async function identity(){const cfg=c.connection?.config||c.config;assert.equal(cfg?.host,expected.host);assert.equal(Number(cfg?.port),expected.port);assert.equal(cfg?.database,expected.database);const [r]=await c.query('SELECT DATABASE() AS database_name,@@port AS port,@@session.time_zone AS session_time_zone');assert.equal(r.length,1);assert.equal(r[0].database_name,expected.database);assert.equal(Number(r[0].port),expected.port);return r[0]}
 async function close(){if(closed)return;closed=true;try{await c.query('ROLLBACK');if(previous!==null)await c.query('SET time_zone = ?',[previous]);c.release()}catch(e){if(typeof c.destroy==='function')c.destroy();else c.connection?.destroy();throw e}}
 try{previous=(await identity()).session_time_zone;if(typeof previous!=='string')throw Error('Session timezone unavailable');await c.query('SET time_zone = ?',['+00:00']);assert.equal((await identity()).session_time_zone,'+00:00')}catch(e){await close().catch(()=>{});throw e}
 async function verify(){if(closed)throw Error('Connection released');const r=await identity();assert.equal(r.session_time_zone,'+00:00');return r}
 const options=sql=>typeof sql==='string'?{sql,dateStrings:true}:{...sql,dateStrings:true};
 return {verify,query:(sql,...p)=>c.query(options(sql),...p),execute:(sql,...p)=>c.execute(options(sql),...p),close};
 };
}
module.exports={createCombinedPoolOpener};
