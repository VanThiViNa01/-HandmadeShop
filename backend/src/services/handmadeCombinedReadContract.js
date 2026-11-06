// Accepts only state already verified against DB/audit by repository.
const {decimal,cents}=require('./handmadeQuotationRules');
const CONTRACT='HANDMADE_COMBINED_TEST_V1';
function projectCombined(state){if(state.legacy===true)return {state:{legacy:true},view:{classification:'legacy'}};
 if(!state||!['awaiting_shop','awaiting_confirmation','confirmed'].includes(state.phase))throw Object.assign(Error('Unknown combined state'),{code:'DATA_REQUIRES_REVIEW',status:409});
 const current=state.phase==='confirmed'?4:state.phase==='awaiting_confirmation'?3:2;
 const safe={};for(const key of ['requestId','customerId','revision','phase','offer','reason','selectedSampleId','orderId','quotationId','deposit','balance','delivery','payment'])if(state[key]!==undefined)safe[key]=structuredClone(state[key]);
 const price=state.offer?.pricing;const deposit=price?decimal(((cents(price.subtotal)+100n)/200n)*100n):null;
 return {state:safe,view:{contract:CONTRACT,classification:'v2',requestId:state.requestId,revision:state.revision,requiresReview:false,phase:state.phase,currentStep:current,steps:['Gửi yêu cầu','Mẫu và báo giá','Xác nhận hoặc chỉnh sửa','Đặt hàng, thanh toán và giao hàng'].map((label,i)=>({number:i+1,label,status:i+1<current?'completed':i+1===current?'processing':'waiting'})),quotation:state.offer?{version:state.offer.version,status:state.offer.status,expiresAt:price.expiresAt,...price}:null,samples:state.offer?.samples||[],order:state.orderId?{id:state.orderId,status:'pending',paymentStatus:state.payment?.status||'unpaid',total:price.total,deposit,balance:decimal(cents(price.total)-cents(deposit)),collected:state.payment?.collected||'0.00',remaining:state.payment?.remaining||price.total,delivery:state.delivery||null}:null}};
}
module.exports={CONTRACT,projectCombined};
