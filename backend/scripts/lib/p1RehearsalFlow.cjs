// Real SQL fixture flow on the guarded isolated original-shaped schema only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
async function run({db,openDb,directory}){
 const {createCombinedRequestService}=require('../../src/services/handmadeCombinedCreate');
 const {createCombinedRepository,materialize}=require('../../src/repositories/handmadeCombinedRepository');
 const {confirmPayment,paymentState}=require('../../src/services/paymentService');
 const env={HANDMADE_COMBINED_ENABLED:'true',HANDMADE_COMBINED_SCHEMA_VERIFIED:'true'};
 const customer={id:1,role:'customer'},admin={id:2,role:'admin'},other={id:3,role:'customer'};
 const uploadRoot=path.join(directory,'uploads');fs.mkdirSync(path.join(uploadRoot,'design-samples'),{recursive:true});
 const bytes=fs.readFileSync(path.resolve(__dirname,'../../../frontend/public/images/about-finished-products.png'));const digest=crypto.createHash('sha256').update(bytes).digest('hex');fs.writeFileSync(path.join(uploadRoot,'design-samples','combined-'+digest+'.png'),bytes);
 const sample={id:'upload:'+digest,imageUrl:'/uploads/design-samples/combined-'+digest+'.png',verified:true};
 const create=createCombinedRequestService({env,openDb,uploadRoot});
 const creation={actor:customer,idempotencyKey:'P1_REHEARSAL_CREATE_00001',input:{product_type:'Túi len',title:'Synthetic production-shaped P1',description:'Synthetic rehearsal, no production data.',color:'Xanh',size:'20cm',quantity:'2',expected_budget:'400000',desired_date:''},files:[]};
 const made=await create(creation);assert.equal((await create(creation)).requestId,made.requestId);
 const requestId=made.requestId,repo=createCombinedRepository({env,openDb,uploadRoot});
 const badRole="INSERT INTO handmade_workflow_events (custom_request_id,customer_id,revision,event_type,actor_kind,actor_user_id,actor_user_role,recorded_at,event_key,evidence_json) VALUES (?,1,999,'ROLE_NEGATIVE_TEST','admin',1,?,UTC_TIMESTAMP(3),'P1_BAD_ROLE_00001','{}')";
 await assert.rejects(db.query(badRole,[requestId,'admin']),e=>e.code==='ER_NO_REFERENCED_ROW_2');
 await assert.rejects(db.query(badRole,[requestId,null]),e=>e.errno===4025&&/ck_p1_human_role/.test(e.message));
 const price={baseUnitPrice:'150000.01',additionalUnitCost:'0',additionalCostNote:'',quantity:2,shippingFee:'25000.25',completionDays:7,expiresAt:null,note:'Synthetic manual sample, no paid AI'};
 const args=(action,revision,input,actor=customer)=>({requestId,actor,key:'P1_REHEARSAL_'+action+'_'+revision+'_00001',expectedRevision:revision,action,input});
 const offer=args('offer',0,{pricing:price,samples:[sample]},admin);
 const faulty=createCombinedRepository({env,openDb,uploadRoot,materialize:async(...a)=>{await materialize(...a);throw Error('INJECTED_ROLLBACK')}});
 await assert.rejects(faulty.execute(offer),/INJECTED_ROLLBACK/);assert.equal((await db.query('SELECT id FROM quotations WHERE custom_request_id=?',[requestId]))[0].length,0);
 await repo.execute(offer);await repo.execute(args('revise',1,{offerVersion:1,reason:'Synthetic handle revision'}));await repo.execute(args('offer',2,{pricing:price,samples:[sample]},admin));
 const delivery={receiver_name:'Synthetic Receiver',receiver_phone:'0900000000',shipping_address:'Synthetic shipping address',accept_terms:true};
 const confirm=args('confirm',3,{offerVersion:2,sampleId:sample.id,delivery});
 await assert.rejects(repo.execute({...confirm,actor:other}),e=>e.status===404);
 await assert.rejects(repo.execute({...confirm,key:'P1_REHEARSAL_STALE_0001',input:{...confirm.input,offerVersion:1}}),e=>e.code==='STALE_OFFER');
 const results=await Promise.all([repo.execute(confirm),repo.execute(confirm)]);assert(results.every(r=>r.state.orderId===results[0].state.orderId));const orderId=results[0].state.orderId;
 assert((await repo.execute(confirm)).replayed);const [orders]=await db.query('SELECT * FROM orders WHERE custom_request_id=?',[requestId]);assert.equal(orders.length,1);assert.equal(orders[0].total_amount,'325000.27');assert.equal(orders[0].receiver_name,delivery.receiver_name);
 await assert.rejects(db.query("INSERT INTO payments (order_id,payment_method,amount,status,payment_stage) VALUES (?,'bank_transfer',150000,'pending','deposit')",[orderId]),e=>e.code==='ER_DUP_ENTRY');
 const pool={async getConnection(){const lease=await openDb();return {execute:(s,p)=>lease.query(s,p),beginTransaction:()=>lease.query('START TRANSACTION'),commit:()=>lease.query('COMMIT'),rollback:()=>lease.query('ROLLBACK'),release:()=>lease.close()}}};
 async function pay(actor,body){const [u]=await db.query('SELECT role,status FROM users WHERE id=?',[actor.id]);if(actor.role!=='admin'||u[0]?.role!=='admin'||u[0]?.status!=='active')throw Object.assign(Error('FORBIDDEN'),{status:403});return confirmPayment(pool,{orderId,adminId:actor.id,body})}
 const deposit={payment_scope:'deposit',amount:'150000.00',expected_paid_amount:'0.00',confirmation_key:'P1_REHEARSAL_DEPOSIT_00001'};
 const balance={payment_scope:'balance',amount:'175000.27',expected_paid_amount:'150000.00',confirmation_key:'P1_REHEARSAL_BALANCE_00001'};
 await assert.rejects(pay(customer,deposit),e=>e.status===403);await assert.rejects(pay(admin,balance),e=>e.status===409);
 const deposits=await Promise.all([pay(admin,deposit),pay(admin,deposit)]);assert.equal(deposits.filter(r=>!r.replayed).length,1);assert((await pay(admin,deposit)).replayed);
 const balances=await Promise.all([pay(admin,balance),pay(admin,balance)]);assert.equal(balances.filter(r=>!r.replayed).length,1);assert((await pay(admin,balance)).replayed);
 await assert.rejects(pay(admin,{...balance,confirmation_key:'P1_REHEARSAL_EXTRA_MONEY_01'}),e=>e.status===409);
 const [paidOrders]=await db.query('SELECT * FROM orders WHERE id=?',[orderId]);const [payments]=await db.query('SELECT * FROM payments WHERE order_id=? ORDER BY id',[orderId]);assert.equal(payments.length,2);assert.equal(paymentState(paidOrders[0],payments).paid,32500027n);assert(payments.every(p=>p.status==='paid'&&p.confirmed_by===2&&p.confirmation_key));
 // Explicitly report combined reader/payment evolution incompatibility if present.
 let combinedAfterPayment;try{await repo.read({requestId,actor:customer});combinedAfterPayment='PASS'}catch(e){combinedAfterPayment='FAIL:'+e.code}
 return {passed:combinedAfterPayment==='PASS',requestId,orderId,total:'325000.27',deposit:'150000.00',balance:'175000.27',rollback:true,revision:true,ownership:true,auditRole:true,stageUnique:true,concurrentOrder:true,concurrentPayments:true,combinedAfterPayment};
}
module.exports={run};

