// Start explicitly with HANDMADE_DEMO_ENABLED=true. No dotenv or production server import.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {ROOT,openTestDb}=require('./lib/handmadeTestDb');
const {createHandmadeDemoApp,verified,ORIGIN}=require('./handmadeDemoApp');
function checkResources(){
 const code="$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;$c=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\";@{ramMiB=$m.AvailableMBytes;commit=100*$m.CommittedBytes/$m.CommitLimit;cGiB=$c.FreeSpace/1GB}|ConvertTo-Json -Compress";
 const exe=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const r=JSON.parse(require('node:child_process').execFileSync(exe,['-NoProfile','-NonInteractive','-Command',code],{encoding:'utf8',windowsHide:true,timeout:20000}).trim().replace(/^\uFEFF/,''));
 if(r.ramMiB<700||r.commit>=90||r.cGiB<2)throw Error('RESOURCE_THRESHOLD');
 return r;
}
async function start(){
 if(process.env.HANDMADE_DEMO_ENABLED!=='true')throw Error('DEMO_OFF');
 checkResources();
 const staticDir=path.resolve(__dirname,'../../frontend/.handmade-demo-dist');
 if(!fs.existsSync(path.join(staticDir,'handmade-demo.html')))throw Error('Build the gated demo entry first');
 const dir=path.join(ROOT,'web-demo');fs.mkdirSync(dir,{recursive:true});
 const manifest=path.join(dir,'accounts.json');
 let accounts;
 await verified(openTestDb,async db=>{
  if(fs.existsSync(manifest)){
   const m=JSON.parse(fs.readFileSync(manifest,'utf8'));
   if(m.kind!=='HANDMADE_WEB_DEMO_V1'||m.accounts?.length!==3)throw Error('Account manifest requires review');
   accounts=m.accounts;
   const definitions=[['khach-a','customer'],['khach-b','customer'],['admin-demo','admin']];
   for(const [login,role]of definitions){
    const a=accounts.find(a=>a.login===login&&a.role===role);
    if(!a||!a.dbName.startsWith('TEST_WEB_DEMO_'))throw Error('Unsafe demo account');
    const [r]=await db.query('SELECT id,role,full_name FROM users WHERE id=?',[a.id]);
    if(r.length!==1||r[0].role!==role||r[0].full_name!==a.dbName)throw Error('Demo user identity changed');
   }
  }else{
   accounts=[];await db.query('START TRANSACTION');
   try{
    const tag=crypto.randomBytes(5).toString('hex');
    for(const [login,name,role]of [['khach-a','Khách DEMO A','customer'],['khach-b','Khách DEMO B','customer'],['admin-demo','Admin DEMO','admin']]){
     const dbName='TEST_WEB_DEMO_'+tag+'_'+login;
     const [r]=await db.query('INSERT INTO users (full_name,role) VALUES (?,?)',[dbName,role]);
     accounts.push({login,name,role,id:r.insertId,dbName});
    }
    await db.query('COMMIT');
   }catch(e){await db.query('ROLLBACK');throw e;}
   fs.writeFileSync(manifest,JSON.stringify({kind:'HANDMADE_WEB_DEMO_V1',accounts},null,2),{flag:'wx'});
  }
 });
 checkResources();
 const app=createHandmadeDemoApp({enabled:true,accounts,secret:crypto.randomBytes(48).toString('hex'),staticDir});
 const server=app.listen(13307,'127.0.0.1',()=>{
  const address=server.address();
  if(address.address!=='127.0.0.1'||address.port!==13307){server.close();return;}
  const file=path.join(dir,'run-'+Date.now()+'.json');
  fs.writeFileSync(file,JSON.stringify({pid:process.pid,port:13307,host:'127.0.0.1',database:'handmade_shop_test',databasePort:13306,staticDir,url:ORIGIN+'/handmade-demo.html'}),{flag:'wx'});
  console.log('HANDMADE_DEMO_READY '+ORIGIN+'/handmade-demo.html');
 });
 server.on('error',()=>{console.error('DEMO_LISTEN_FAILED; no alternate port/server attempted');process.exitCode=1;});
}
if(require.main===module)start().catch(()=>{console.error('DEMO_START_STOPPED; check identity/build/accounts; no automatic repair or production fallback');process.exitCode=1;});
module.exports={start};
