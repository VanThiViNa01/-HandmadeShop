const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'../../frontend');
const constants=import(pathToFileURL(path.join(root,'src/constants/payment.js')));
async function compile(source, sandbox, component){
 const {transformWithOxc}=await import(pathToFileURL(path.join(root,'node_modules/vite/dist/node/index.js')));
 const React=require(path.join(root,'node_modules/react'));
 const {renderToStaticMarkup}=require(path.join(root,'node_modules/react-dom/server'));
 const transformed=await transformWithOxc(source,component+'.jsx',{jsx:{runtime:'classic'}});
 const context={module:{exports:{}},React,...sandbox};
 vm.runInNewContext(transformed.code+'\nmodule.exports='+component+';',context);
 return props=>renderToStaticMarkup(React.createElement(context.module.exports,props));
}
const crc16=(text)=>{let crc=0xffff;for(const byte of new TextEncoder().encode(text)){crc^=byte<<8;for(let bit=0;bit<8;bit++){crc=(crc&0x8000)?((crc<<1)^0x1021):(crc<<1);crc&=0xffff;}}return crc.toString(16).toUpperCase().padStart(4,'0');};
test('default/demo QR is informational only and does not encode a beneficiary account',async()=>{
 const c=await constants;
 const payload=c.buildBankTransferQrPayload({amount:'230000.00',content:'DH000100',config:{mode:'demo',bankName:'TEST BANK'}});
 assert.match(payload,/230[.,]000/);assert.match(payload,/DH000100/);assert.match(payload,/DEMO - KHONG CHUYEN TIEN THAT/);assert.doesNotMatch(payload,/0000000000|999999/);
});
test('VietQR payload matches the mock beneficiary and encodes dynamic amount/memo with valid CRC',async()=>{
 const c=await constants;
 const example=c.buildVietQrPayload({config:{mode:'live',bankName:'TEST BANK',bankBin:'999999',accountNumber:'0000000000',accountName:'TEST ONLY ACCOUNT'},amount:'79000',content:'MOCK TRANSFER'});
 assert.equal(example,'00020101021238540010A00000072701240006999999011000000000000208QRIBFTTA53037045405790005802VN62170813MOCK TRANSFER6304F392');
 const actual=c.buildVietQrPayload({config:{mode:'live',bankName:'TEST BANK',bankBin:'999999',accountNumber:'0000000000',accountName:'TEST ONLY ACCOUNT'},amount:'123456',content:'DH000038'});
 assert.match(actual,/0006999999/);assert.match(actual,/01100000000000/);assert.match(actual,/5406123456/);assert.match(actual,/0808DH000038/);assert.equal(actual.slice(-4),crc16(actual.slice(0,-4)));
});
test('actual QR component keeps demo visibly disabled and renders live beneficiary details when enabled',async()=>{
 const React=require(path.join(root,'node_modules/react'));const c=await constants;
 const source=fs.readFileSync(path.join(root,'src/components/BankTransferQr.jsx'),'utf8').replace(/^import .*$/gm,'').replace('export default BankTransferQr','');
 const render=await compile(source,{...c,useEffect:React.useEffect,useMemo:React.useMemo,useState:React.useState,QRCode:{toDataURL(){throw Error('SSR must never send or generate a payment');}}},'BankTransferQr');
 const demo=render({amount:'230000.00',content:'DH000100',config:{mode:'demo',bankName:'TEST BANK'}});assert.match(demo,/QR thông tin DEMO/);assert.match(demo,/không chuyển tiền thật/);assert.match(demo,/DH000100/);assert.match(demo,/Chỉ hiển thị khi bật QR thật/);assert.doesNotMatch(demo,/0000000000/);
 const live=render({amount:'230000.00',content:'DH000100',config:{mode:'live',bankName:'TEST BANK',bankBin:'999999',accountName:'TEST ONLY ACCOUNT',accountNumber:'0000000000'}});assert.match(live,/QR VietQR chuyển khoản/);assert.match(live,/TEST ONLY ACCOUNT/);assert.match(live,/0000000000/);assert.match(live,/Trạng thái sẽ tự cập nhật khi giao dịch được đối soát/);
});
test('actual order detail guide shows only valid transfer amount and hides QR for COD, paid, cancelled or blocked orders',async()=>{
 const React=require(path.join(root,'node_modules/react'));const c=await constants;
 const source=fs.readFileSync(path.join(root,'src/pages/OrderDetail.jsx'),'utf8');
 const start=source.indexOf('function BankTransferGuide');const end=source.indexOf('function OrderDetail()',start);
 const getOrderStatusClass=status=>['completed','delivered'].includes(status)?'is-success':['cancelled','canceled'].includes(status)?'is-danger':['shipping','delivering','processing','ready'].includes(status)?'is-progress':'is-pending';
 const render=await compile(source.slice(start,end),{...c,formatCurrency:value=>String(value),getOrderStatusClass,BankTransferQr:props=>React.createElement('aside',{'data-amount':props.amount,'data-code':props.content,'data-mode':props.config?.mode})},'BankTransferGuide');
 const order={order_status:'pending',payment_method:'bank_transfer',order_code:'DH000100',bank_transfer_config:{mode:'demo'},total_amount:'1.00',ordinary_transfer:{mode:'legacy',can_pay:true,amount:'230000.00'}};
 const html=render({order});assert.match(html,/data-amount="230000.00"/);assert.match(html,/data-code="DH000100"/);assert.match(html,/data-mode="demo"/);
 for(const patch of [
  {order_status:'cancelled'},
  {order_status:'canceled'},
  {ordinary_transfer:{can_pay:false}},
  {ordinary_transfer:{can_pay:false,paid:true},payment_status:'paid'},
  {payment_method:'cod'},
 ])assert.equal(render({order:{...order,...patch}}),'');
 const handmade=render({order:{order_status:'pending',payment_method:'bank_transfer',order_code:'YC',bank_transfer_config:{mode:'demo'},next_payment_stage:'deposit',next_payment_amount:'200000.00',payment_blocked_reason:null}});assert.match(handmade,/data-amount="200000.00"/);
});
test('actual admin handler uses legacy payment ID endpoint while preserving multi-stage key protocol',async()=>{
 const source=fs.readFileSync(path.join(root,'src/pages/AdminOrderDetail.jsx'),'utf8');
 const start=source.indexOf('  const confirmPayment = async');const end=source.indexOf('  const getConfirmPaymentText',start);
 for(const paymentConfirm of [{legacy:true,paymentId:200,amount:'230000.00'},{scope:'deposit',amount:'200000.00',paidBefore:'0.00',key:'existing-confirmation-key'}]){
  const calls=[];let reloads=0;
  const sandbox={module:{exports:{}},id:100,paymentConfirm,api:{patch:async(url,body)=>{calls.push({url,body});return {data:{data:{id:100},message:'ok'}};}},loadOrder:async()=>{reloads++;},setError(){},setMessage(){},setIsConfirmingPayment(){},setOrder(){},setPaymentConfirm(){}};
  vm.runInNewContext(source.slice(start,end)+'\nmodule.exports=confirmPayment;',sandbox);await sandbox.module.exports();assert.equal(calls.length,1);
  if(paymentConfirm.legacy){assert.match(calls[0].url,/ordinary-transfer/);assert.equal(calls[0].body.payment_id,200);assert.equal(reloads,1);}else{assert.match(calls[0].url,/payment\/confirm/);assert.equal(calls[0].body.confirmation_key,'existing-confirmation-key');assert.equal(reloads,0);}
 }
});
test('legacy transfer notice does not alter COD or Handmade action rules',async()=>{
 const {getOrderActions}=await import(pathToFileURL(path.join(root,'src/utils/orderActions.js')));
 const result=getOrderActions({custom_request_id:null,order_status:'pending',payment_method:'bank_transfer',payment_status:'pending',payments:[{status:'pending'}],ordinary_transfer:{mode:'legacy',paid:false,can_pay:true}});
 assert.match(result.paymentReason,/chưa ghi nhận tiền/);assert.equal(result.canDirectCancel,true);assert.equal(result.canSelectPayment,false);
});
