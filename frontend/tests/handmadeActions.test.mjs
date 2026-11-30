import test from 'node:test'
import assert from 'node:assert/strict'
import { actionRequest, createActionClient } from '../src/services/handmadeActions.js'
const detail={requestId:'52',revision:5,phase:'shop_approved',progress:{requiresReview:false},batch:{id:'7'},options:[{id:'21'}],selectedOptionId:'21',selectionId:'102',shopConfirmed:true,confirmedSample:{decisionId:'103'},quotation:{id:'99',version:1,canAccept:true}}

test('order recovery sends only revision, rejects admin/rejected/review and client prices',()=>{const d={...detail,phase:'quote_accepted'};assert.deepEqual(actionRequest('order',d,{total:'1.00'}),{path:'/custom-requests/v2/52/orders',payload:{expectedRevision:5}});assert.throws(()=>actionRequest('order',d,{},true));assert.throws(()=>actionRequest('order',{...d,phase:'rejected'}));assert.throws(()=>actionRequest('order',{...d,progress:{requiresReview:true}}))});
test('builds scoped endpoints with authoritative revision, selection and approval IDs',()=>{const q=actionRequest('quote',detail,{baseUnitPrice:'100000.10',additionalUnitCost:'0',additionalCostNote:'',quantity:'2',shippingFee:'0',completionDays:'7',note:'',expiresAt:''},true);assert.equal(q.path,'/custom-requests/v2/admin/52/quotations');assert.equal(q.payload.approvalId,'103');assert.equal(q.payload.expectedRevision,5);assert.equal(q.payload.quantity,2);assert.equal(q.payload.baseUnitPrice,'100000.10');assert.equal(q.payload.expiresAt,null);assert.throws(()=>actionRequest('publish',detail,{},true));assert.throws(()=>actionRequest('quote',{...detail,progress:{requiresReview:true}},{},true));assert.throws(()=>actionRequest('quote',detail,{},false))});
test('select, feedback, approval and quotation decisions preserve role/phase requirements',()=>{assert.equal(actionRequest('publish',{...detail,phase:'awaiting_samples'},{},true).payload.expectedRevision,5);assert.equal(actionRequest('select',{...detail,phase:'choosing_sample'},{optionId:'21'}).payload.batchId,'7');assert.throws(()=>actionRequest('select',{...detail,phase:'choosing_sample'},{optionId:'999'}));assert.equal(actionRequest('approve',{...detail,phase:'shop_review'},{},true).payload.selectionId,'102');assert.equal(actionRequest('adjust',{...detail,phase:'shop_review'},{reason:'Đổi màu'}).payload.reason,'Đổi màu');assert.equal(actionRequest('reject',{...detail,phase:'quote_sent'},{reason:'Chi phí'}).payload.reason,'Chi phí');assert.throws(()=>actionRequest('accept',{...detail,phase:'quote_sent',quotation:{...detail.quotation,canAccept:false}}))});
test('unknown response persists exact operation for same-key retry and prevents another mutation', async () => {
 const memory=new Map(),calls=[];let fail=true
 const options={actorId:22,requestId:'52',randomUUID:()=> 'TEST_ACTION_KEY_0000001',
  storage:{getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)},
  api:{post:async(path,payload,config)=>{
   calls.push({path,payload,key:config.headers['Idempotency-Key']})
   if(fail)throw Error('Network lost')
   return {data:{success:true,data:{replayed:true}}}
  }}
 }
 let client=createActionClient(options)
 const op=actionRequest('select',{...detail,phase:'choosing_sample'},{optionId:'21'})
 await assert.rejects(client.run(op));assert.equal(memory.size,1)
 await assert.rejects(client.run(op));client=createActionClient(options);fail=false
 await client.retry();assert.deepEqual(calls[1],calls[0]);assert.equal(memory.size,0)
 await assert.rejects(client.run({path:'/orders',payload:{}}))
});
test('expired revision clears pending but idempotency conflict does not silently replace its key',async()=>{for(const code of ['STALE_REVISION','IDEMPOTENCY_CONFLICT']){const map=new Map();const client=createActionClient({actorId:22,requestId:'52',storage:{getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)},randomUUID:()=> 'TEST_ACTION_KEY_0000002',api:{post:async()=>{throw {response:{status:409,data:{code}}}}}});await assert.rejects(client.run(actionRequest('adjust',{...detail,phase:'choosing_sample'},{reason:'Đổi màu'})));assert.equal(Boolean(client.getPending()),code==='IDEMPOTENCY_CONFLICT')}});

test('website action UI exposes only role/phase controls and hides gate-OFF/requiresReview states',async()=>{
 const fs=await import('node:fs/promises'),{pathToFileURL}=await import('node:url'),{createRequire}=await import('node:module')
 const require=createRequire(import.meta.url),React=(await import('react')).default
 const {renderToStaticMarkup}=await import('react-dom/server'),{transformWithOxc}=await import('vite')
 let values=[],index=0
 globalThis.__actionUIHooks={useState(initial){const i=index++;return [i<values.length&&values[i]!==undefined?values[i]:initial,()=>{}]},useEffect(){},useRef:()=>({current:null})}
 const filename=new URL('../src/components/HandmadeV2Actions.jsx',import.meta.url)
 let code=await fs.readFile(filename,'utf8')
 code=code.replace("import { useEffect, useRef, useState } from 'react'",'const {useEffect,useRef,useState}=globalThis.__actionUIHooks')
  .replace("import api from '../services/api'",'const api={}')
  .replace("from '../services/handmadeActions'",`from ${JSON.stringify(new URL('../src/services/handmadeActions.js',import.meta.url).href)}`)
 const output=await transformWithOxc(code,'HandmadeV2Actions.jsx',{jsx:{runtime:'classic'}})
 const Component=(await import('data:text/javascript;base64,'+Buffer.from('import React from '+JSON.stringify(pathToFileURL(require.resolve('react')).href)+';\n'+output.code).toString('base64'))).default
 const render=(d,adminView=false,{enabled=true,pending=false,orders=false}={})=>{values=[d,enabled,'',false,pending,'','',undefined,orders];index=0;return renderToStaticMarkup(Component({requestId:'52',adminView}))}
 try{
  assert.equal(render(detail,false,{enabled:false}),'')
  assert.equal(render({...detail,progress:{requiresReview:true}},true),'')
  assert.match(render({...detail,phase:'awaiting_samples'},true),/Tạo 3 mẫu minh họa DEMO/)
  const customer=render({...detail,phase:'choosing_sample'});assert.match(customer,/Xác nhận chọn mẫu/);assert.match(customer,/Gửi yêu cầu chỉnh sửa/);assert.doesNotMatch(customer,/Tạo 3 mẫu minh họa DEMO/)
  assert.match(render({...detail,phase:'shop_review'},true),/Phê duyệt mẫu khách đã chọn/)
  assert.match(render(detail,true),/Gửi báo giá chính thức/)
  const quote=render({...detail,phase:'quote_sent'});assert.match(quote,/Chấp nhận báo giá/);assert.match(quote,/Từ chối báo giá/)
  assert.match(render({...detail,phase:'quote_sent',quotation:{...detail.quotation,canAccept:false}}),/<button[^>]*disabled=""[^>]*>Chấp nhận/)
  assert.match(render({...detail,phase:'choosing_sample'},false,{pending:true}),/Thử lại cùng thao tác/)
  assert.match(render({...detail,phase:'quote_sent'},false,{orders:true}),/Chấp nhận báo giá và tạo đơn chờ cọc/)
  assert.match(render({...detail,phase:'quote_accepted'},false,{orders:true}),/Tạo đơn từ báo giá đã chấp nhận/)
  assert.doesNotMatch(render({...detail,phase:'quote_accepted'},false,{orders:false}),/Tạo đơn từ báo giá đã chấp nhận/)
  assert.doesNotMatch(render({...detail,phase:'quote_accepted'},true,{orders:true}),/Tạo đơn từ báo giá đã chấp nhận/)
  assert.match(render({...detail,phase:'awaiting_deposit'},false,{orders:true}),/Chưa ghi nhận thanh toán/)
 }finally{delete globalThis.__actionUIHooks}
});

test('original detail order summary separates pending order, unpaid amount and future balance',async()=>{
 const {readFile}=await import('node:fs/promises'),{createRequire}=await import('node:module'),{pathToFileURL}=await import('node:url');const require=createRequire(import.meta.url),React=(await import('react')).default,{renderToStaticMarkup}=await import('react-dom/server'),{transformWithOxc}=await import('vite');
 const code=await readFile(new URL('../src/components/HandmadeV2ReadViews.jsx',import.meta.url),'utf8'),out=await transformWithOxc(code,'HandmadeV2ReadViews.jsx',{jsx:{runtime:'classic'}}),views=await import('data:text/javascript;base64,'+Buffer.from('import React from '+JSON.stringify(pathToFileURL(require.resolve('react')).href)+';\n'+out.code).toString('base64'));
 assert.equal(renderToStaticMarkup(React.createElement(views.HandmadeV2Order,{})),'');const html=renderToStaticMarkup(React.createElement(views.HandmadeV2Order,{order:{id:'1',orderCode:'TEST_V2_ORDER_52',quoteId:'1',sampleId:'99',status:'pending',paymentStatus:'unpaid',subtotal:'210000.60',shippingFee:'30000.40',total:'240001.00',deposit:'105000.00',balance:'135001.00',collected:'0.00',remaining:'240001.00'}}));for(const pattern of [/TEST_V2_ORDER_52/,/Chưa thanh toán/,/105\.000,00/,/135\.001,00/,/Đã ghi nhận thanh toán<\/dt><dd>0,00 đ/,/Còn phải thanh toán<\/dt><dd>240\.001,00 đ/])assert.match(html,pattern);assert.doesNotMatch(html,/<button|<form|\/payments/);
});
