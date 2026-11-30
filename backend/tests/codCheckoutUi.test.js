const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
function ui({method='cod',shipping=true,fail=false}={}){
 const source=fs.readFileSync(path.resolve(__dirname,'../../frontend/src/pages/Checkout.jsx'),'utf8');
 const start=source.indexOf('  const handleSubmit = async');const end=source.indexOf('\n  return (',start);
 if(start<0||end<0)throw Error('Missing submit handler boundaries');
 const state={calls:0,error:'',created:null,submission:{current:'idle'},busy:false};
 let resolve,reject;
 const pending=new Promise((yes,no)=>{resolve=yes;reject=no;});
 const sandbox={module:{exports:{}},submission:state.submission,formData:{payment_method:method,receiver_name:'Demo',receiver_phone:'0900000000',note:''},appliedVoucher:null,buyNowIntent:null,
  isShippingInfoComplete:shipping,isBuyNowMode:false,selectedCartItemIds:[20],selectedItems:[{cart_item_id:20}],getShippingAddress:()=> 'Demo address',
  setError:value=>{state.error=value;},setIsSubmitting:value=>{state.busy=value;},setCreatedOrder:value=>{state.created=value;},
  notifyOrderPlaced:()=>{},
  api:{post:async(url,body)=>{state.calls++;state.url=url;state.body=body;return pending;}},
  sessionStorage:{removeItem(){}},window:{dispatchEvent(){}},Event:class Event{}};
 vm.runInNewContext(source.slice(start,end)+'\nmodule.exports=handleSubmit;',sandbox);
 return {state,submit:()=>sandbox.module.exports({preventDefault(){}}),finish:()=>fail?reject(new Error('network')):resolve({data:{data:{id:100,payment_method:'cod',payment_status:'unpaid'}}})};
}
test('actual checkout submit handler suppresses rapid double-click and repeat after success without any HTTP request',async()=>{
 const h=ui();const first=h.submit();const second=h.submit();assert.equal(h.state.calls,1);h.finish();await Promise.all([first,second]);
 await h.submit();assert.equal(h.state.calls,1);assert.equal(h.state.created.payment_status,'unpaid');assert.equal(h.state.body.payment_method,'cod');assert.equal(h.state.submission.current,'completed');
});
test('checkout blocks unsupported methods or missing shipping before API; request errors release the local submission guard',async()=>{
 const bank=ui({method:'card'});await bank.submit();assert.equal(bank.state.calls,0);assert.match(bank.state.error,/không hợp lệ/);
 const missing=ui({shipping:false});await missing.submit();assert.equal(missing.state.calls,0);
 const failure=ui({fail:true});const task=failure.submit();failure.finish();await task;assert.equal(failure.state.submission.current,'idle');assert.equal(failure.state.busy,false);
});
test('COD detail notice preserves unpaid status and never enables payment or changes Handmade messages',async()=>{
 const {getOrderActions}=await import(pathToFileURL(path.resolve(__dirname,'../../frontend/src/utils/orderActions.js')));
 const order={custom_request_id:null,order_status:'pending',payment_method:'cod',payment_status:'unpaid',payment_schema_ready:false,total_amount:'230000.00',payments:[{payment_method:'cod',amount:'230000.00',status:'unpaid',paid_at:null}]};
 const result=getOrderActions(order);assert.match(result.paymentReason,/COD chưa thu tiền/);assert.equal(result.canSelectPayment,false);assert.equal(order.payment_status,'unpaid');
 const handmade=getOrderActions({...order,custom_request_id:3});assert.match(handmade.paymentReason,/cấu trúc database/);
 const abnormal=getOrderActions({...order,payments:[{...order.payments[0],amount:'1.00'}]});assert.match(abnormal.paymentReason,/cấu trúc database/);
});
