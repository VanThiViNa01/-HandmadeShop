
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {commercial,normalizeQuote}=require('../src/services/handmadeQuotationRules');
const {validate,createHandmadeDesignService}=require('../src/services/handmadeDesignService');
const admin={id:18,role:'admin'},customer={id:16,role:'customer'},key='TEST_5D5_UNIT_KEY_0001';
const input={expectedRevision:4,batchId:1,optionId:2,selectionId:3,approvalId:4,baseUnitPrice:'100000.10',additionalUnitCost:'5000.20',additionalCostNote:'TEST/DEMO decoration per item',quantity:2,shippingFee:'30000.40',completionDays:7,expiresAt:null};
test('exact commercial total uses all explicit amounts and quantity',()=>{const c=commercial(input);assert.equal(c.unitPrice,'105000.30');assert.equal(c.additionalCostTotal,'10000.40');assert.equal(c.subtotal,'210000.60');assert.equal(c.total,'240001.00');});
test('decimal fractions are exact without binary floating point',()=>{const c=commercial({...input,baseUnitPrice:'0.10',additionalUnitCost:'0.20',quantity:3,shippingFee:'0.10'});assert.equal(c.subtotal,'0.90');assert.equal(c.total,'1.00');});
test('zero extra and zero shipping must be explicitly entered',()=>{const c=commercial({...input,additionalUnitCost:'0',additionalCostNote:'',shippingFee:'0'});assert.equal(c.additionalUnitCost,'0.00');assert.equal(c.shippingFee,'0.00');});
for(const [name,patch]of[
 ['missing shipping',{shippingFee:undefined}],['missing additional cost',{additionalUnitCost:undefined}],
 ['negative shipping',{shippingFee:'-1'}],['negative extra',{additionalUnitCost:'-1'}],
 ['zero base',{baseUnitPrice:'0'}],['floating number',{baseUnitPrice:100000.1}],
 ['extra precision',{baseUnitPrice:'100.001'}],['exponent',{baseUnitPrice:'1e5'}],
 ['total overflow',{baseUnitPrice:'9999999999.99',additionalUnitCost:'0',quantity:2}],
 ['unit overflow',{baseUnitPrice:'9999999999.99',additionalUnitCost:'0.01'}],
 ['quantity fractional',{quantity:1.5}],['quantity too large',{quantity:10001}],['unexplained extra',{additionalCostNote:''}]
])test('commercial validation rejects '+name,()=>{assert.throws(()=>commercial({...input,...patch}),e=>e.status===400);});
test('expiry requires explicit UTC ISO and no expiry is supported',()=>{assert.equal(normalizeQuote(input).expiresAt,null);assert.equal(normalizeQuote({...input,expiresAt:'2026-11-01T12:00:00.000Z'}).expiresAt,'2026-11-01T12:00:00.000Z');assert.throws(()=>normalizeQuote({...input,expiresAt:'2026-11-01 12:00:00'}));});
for(const [name,action,actor,data]of[
 ['customer cannot send','quote',customer,input],['admin cannot accept','acceptQuote',admin,{expectedRevision:5,quoteId:10,quoteVersion:1}],
 ['missing approval','quote',admin,{...input,approvalId:undefined}],['client total','quote',admin,{...input,total:'1'}],
 ['client owner','acceptQuote',customer,{expectedRevision:5,quoteId:10,quoteVersion:1,user_id:17}],
 ['missing quote version','acceptQuote',customer,{expectedRevision:5,quoteId:10}],
 ['missing rejection reason','rejectQuote',customer,{expectedRevision:5,quoteId:10,quoteVersion:1}]
])test(name+' is blocked before connecting',async()=>{let opens=0;const service=createHandmadeDesignService({openDb:async()=>{opens++;throw Error('No connection');}});const method={quote:'sendQuote',acceptQuote:'acceptQuote',rejectQuote:'rejectQuote'}[action];await assert.rejects(service[method]({actor,requestId:31,input:data,idempotencyKey:key}),e=>[400,403].includes(e.status));assert.equal(opens,0);});
test('idempotency includes complete commercial breakdown and expiry',()=>{const a=validate({actor:admin,requestId:31,action:'quote',input,idempotencyKey:key});const b=validate({actor:admin,requestId:31,action:'quote',input:{...input,shippingFee:'30001'},idempotencyKey:key});assert.equal(a.eventKey,b.eventKey);assert.notEqual(a.inputHash,b.inputHash);});
test('production routes do not import quotation writer or test router',()=>{assert.doesNotMatch(fs.readFileSync(require.resolve('../src/routes/customRequestRoutes'),'utf8'),/handmadeV2TestRoutes|handmadeQuotationRules/);});
