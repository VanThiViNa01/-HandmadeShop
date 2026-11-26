const test=require('node:test');
const assert=require('node:assert/strict');
const {confirmOrdinaryTransfer,ordinaryTransferView}=require('../src/services/ordinaryTransferService');
const {harness}=require('./helpers/checkoutHarness');
const admin={id:9,role:'admin'};
const order=(patch={})=>({id:100,user_id:7,custom_request_id:null,order_status:'pending',cancel_request_status:'none',payment_method:'bank_transfer',payment_status:'pending',subtotal:'200000.00',shipping_fee:'30000.00',total_amount:'230000.00',...patch});
const payment=(patch={})=>({id:200,order_id:100,payment_method:'bank_transfer',amount:'230000.00',status:'pending',paid_at:null,transaction_code:'existing-reference',...patch});
const seeded=(patch={},receipts=[payment()],options={})=>harness({...options,state:{orders:[order(patch)],payments:receipts}});
const confirm=(h,body={payment_id:200,expected_amount:'230000.00'},user=admin)=>confirmOrdinaryTransfer(h.db,{orderId:100,user,body});
const reject409=promise=>assert.rejects(promise,error=>error.status===409);
test('CK checkout creates a full-total pending receipt on legacy and multi layouts, never collected money',async()=>{
 for(const mode of ['legacy','multi']){
  const h=harness({mode});const result=await h.call(h.request({payment_method:'bank_transfer',amount:'1.00'}));
  assert.equal(result.statusCode,201);assert.equal(result.body.data.payment_status,'pending');assert.equal(result.body.data.total_amount,'230000.00');assert.equal(result.body.data.paid_amount,'0.00');
  assert.equal(h.store.state.orders[0].custom_request_id,null);assert.equal(h.store.state.orders[0].payment_method,'bank_transfer');
  const receipt=h.store.state.payments[0];assert.equal(receipt.status,'pending');assert.equal(receipt.paid_at,null);assert.equal(receipt.amount,'230000.00');
  assert.equal(Object.hasOwn(receipt,'payment_stage'),mode==='multi');
 }
});
test('CK shares COD rollback and duplicate-selection protection in the in-memory lock model',async()=>{
 const h=harness();const results=await Promise.all([h.call(h.request({payment_method:'bank_transfer'})),h.call(h.request({payment_method:'bank_transfer'}))]);
 assert.deepEqual(results.map(result=>result.statusCode).sort(),[201,409]);assert.equal(h.store.state.orders.length,1);assert.equal(h.store.state.payments.length,1);
 const failure=harness({failAt:'payment'});const before=structuredClone(failure.store.state);assert.equal((await failure.call(failure.request({payment_method:'bank_transfer'}))).statusCode,500);assert.deepEqual(failure.store.state,before);
});
test('read-only view exposes backend total including shipping; no mutation or collection from viewing QR',()=>{
 const o=order(),p=payment();const before=structuredClone([o,p]);const view=ordinaryTransferView(o,[p]);
 assert.equal(view.can_pay,true);assert.equal(view.can_confirm,true);assert.equal(view.amount,'230000.00');assert.deepEqual([o,p],before);
 const paid=ordinaryTransferView(order({payment_status:'paid'}),[payment({status:'paid',paid_at:'2026-10-25'})]);assert.equal(paid.can_pay,false);assert.equal(paid.paid,true);
});
test('view and confirmation reject Handmade, COD, cancelled orders, failed or inconsistent historic receipts',async()=>{
 const cases=[ [{custom_request_id:14},[payment()]], [{payment_method:'cod'},[payment()]], [{order_status:'cancelled'},[payment()]],
  [{payment_status:''},[payment()]], [{total_amount:'229999.00'},[payment()]], [{cancel_request_status:'pending'},[payment()]],
  [{},[]],[{},[payment(),payment({id:201})]], [{},[payment({amount:'200000.00'})]], [{},[payment({status:'failed'})]],
  [{},[payment({paid_at:'2026-10-25'})]], [{},[payment({status:'paid',paid_at:'2026-10-25'})]], [{payment_status:'paid'},[payment()]],
  [{},[payment({payment_method:'cod'})]], [{},[payment({order_id:999})]] ];
 for(const[patch,receipts]of cases){
  const view=ordinaryTransferView(order(patch),receipts);assert.equal(view.can_pay,false);assert.ok(view.blocked_reason);
  const h=seeded(patch,receipts);const before=structuredClone(h.store.state);await reject409(confirm(h));assert.deepEqual(h.store.state,before);
 }
});
test('only authenticated admin may confirm and request must identify exact payment and backend amount',async()=>{
 for(const user of [{id:7,role:'customer'},null,{role:'admin'}]){
  const h=seeded();await assert.rejects(confirm(h,undefined,user),error=>error.status===403);assert.equal(h.store.calls.length,0);
 }
 for(const body of [{payment_id:201,expected_amount:'230000.00'},{payment_id:200,expected_amount:'1.00'}]){const h=seeded();await reject409(confirm(h,body));assert.equal(h.store.state.payments[0].status,'pending');}
 const h=seeded();await assert.rejects(confirm(h,{}),error=>error.status===400);
});
test('admin confirmation only updates status/timestamp and order flag, never amount/reference or payment count',async()=>{
 const h=seeded();const result=await confirm(h);assert.equal(result.replayed,false);assert.equal(h.store.state.payments.length,1);
 assert.equal(h.store.state.payments[0].amount,'230000.00');assert.equal(h.store.state.payments[0].transaction_code,'existing-reference');assert.equal(h.store.state.payments[0].status,'paid');assert.ok(h.store.state.payments[0].paid_at);assert.equal(h.store.state.orders[0].payment_status,'paid');assert.equal(h.store.state.orders[0].order_status,'confirmed');
 const writes=h.store.calls.filter(call=>/^(INSERT|UPDATE|DELETE)/.test(call.sql));assert.equal(writes.length,2);assert.equal(writes.some(call=>call.sql.startsWith('INSERT')||/SET[^]*amount\s*=/.test(call.sql)),false);
});
test('repeat or simultaneous confirmations transition a single receipt once and preserve first paid_at',async()=>{
 const h=seeded();const results=await Promise.all([confirm(h),confirm(h),confirm(h)]);assert.equal(results.filter(result=>!result.replayed).length,1);
 const paidAt=h.store.state.payments[0].paid_at;assert.equal((await confirm(h)).replayed,true);assert.equal(h.store.state.payments[0].paid_at,paidAt);
 assert.equal(h.store.calls.filter(call=>call.sql.startsWith("UPDATE payments SET status = 'paid'")).length,1);
});
test('errors rollback payment/order confirmation together; multi layout cannot use legacy confirmation endpoint',async()=>{
 for(const failAt of ['confirm_payment','confirm_order','commit']){const h=seeded({},[payment()],{failAt});const before=structuredClone(h.store.state);await assert.rejects(confirm(h));assert.deepEqual(h.store.state,before);}
 const h=seeded({},[payment()],{mode:'multi'});await assert.rejects(confirm(h),error=>error.status===503);assert.equal(h.store.state.payments[0].status,'pending');
});
test('ordinary confirmation controller refuses customers even when called outside the router',async()=>{
 const h=seeded();const res={statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;}};
 await h.controller.confirmOrdinaryTransferPayment({params:{id:100},user:{id:7,role:'customer'},body:{payment_id:200,expected_amount:'230000.00'}},res);
 assert.equal(res.statusCode,403);assert.equal(h.store.calls.length,0);
});

test('detail API exposes a read-only legacy transfer view only to the order owner',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');const {schema,metadata}=require('./helpers/checkoutHarness');const s=schema();let writes=0;
 const db={execute:async(sql,params)=>{if(/^(INSERT|UPDATE|DELETE)/.test(sql)){writes++;throw Error('Write during read');}const meta=metadata(s,sql);if(meta)return meta;
  if(sql.includes('FROM orders o'))return [Number(params[1])===7?[order()]:[]];
  if(sql.includes('FROM order_items oi'))return [[]];
  if(sql.includes('FROM payments'))return [[payment()]];
  if(sql.includes('FROM loyalty_point_transactions'))return [[]];
  if(sql.includes('FROM loyalty_settings'))return [[]];
  throw Error('Unexpected detail SQL');}};
const sandbox={module:{exports:{}},console:{error(){}},process:{env:{}},require:name=>{if(name==='../config/database')return db;if(name==='../services/paymentService')return require('../src/services/paymentService');if(name==='../services/ordinaryCheckoutService')return require('../src/services/ordinaryCheckoutService');if(name==='../services/ordinaryTransferService')return require('../src/services/ordinaryTransferService');if(name==='../services/ordinaryTransferReportService')return {readLatestReport:async()=>({available:false,report:null}),submitTransferReport:async()=>{},listPendingTransferReports:async()=>[],markReportNotReceived:async()=>{}};if(name==='../services/sepayProviderEventService')return {listSePayEventsForOrder:async()=>({available:true,events:[]})};if(name==='../services/voucherService')return require('../src/services/voucherService');if(name==='../services/notificationService')return {createForUser:async()=>false,notifyAdmins:async()=>false};if(name==='../services/loyaltyService')return {createLoyaltyService:()=>({awardForCompletedOrder:async()=>({awarded:false,points:0}),environment:()=> 'demo'}),calculateEarnedPoints:()=>0};if(name==='../services/bankTransferQrConfig')return {getPublicBankTransferQrConfig:()=>({mode:'demo'})};if(name==='../../src/services/sepayProviderEventService')return {listSePayEventsForOrder:async()=>({available:true,events:[]})};if(name==='../../src/services/ordinaryTransferReportService')return {markLatestReportConfirmed:async()=>false};if(name==='../utils/handmadeOrderMoney')return require('../src/utils/handmadeOrderMoney');if(name==='../utils/deliveryCoordinates')return require('../src/utils/deliveryCoordinates');throw Error('Unexpected dependency');}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/controllers/orderController'),'utf8'),sandbox);
 for(const [user,status]of [[7,200],[8,404]]){const res={statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;}};await sandbox.module.exports.getMyOrderDetail({params:{id:100},user:{id:user}},res);assert.equal(res.statusCode,status);if(status===200){assert.equal(res.body.data.ordinary_transfer.amount,'230000.00');assert.equal(res.body.data.ordinary_transfer.can_pay,true);assert.equal(res.body.data.payment_schema_ready,false);}}
 assert.equal(writes,0);
});
