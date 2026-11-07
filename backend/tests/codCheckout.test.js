const test=require('node:test');
const assert=require('node:assert/strict');
const {requireOrdinaryCheckoutSchema,requireBuyNowCheckoutSchema}=require('../src/services/ordinaryCheckoutService');
const {schema,metadata,harness}=require('./helpers/checkoutHarness');
const gate=s=>requireOrdinaryCheckoutSchema({execute:async sql=>{const result=metadata(s,sql);if(!result)throw Error('Unexpected non-metadata query');return result;}});
const conflict=promise=>assert.rejects(promise,error=>error.status===503);
test('COD compatibility gate explicitly recognizes inspected legacy and full multi-payment schema',async()=>{
 assert.equal(await gate(schema('legacy')),'legacy'); assert.equal(await gate(schema('multi')),'multi');
});
test('Buy Now schema gate checks character and byte capacity for the longest marker',async()=>{
 for(const [dataType,length,bytes,charset,expected]of [['text',65535,65535,'utf8mb4',true],['varchar',255,1020,'utf8mb4',true],['varchar',89,356,'utf8mb4',false],['varchar',255,89,'utf8mb4',false],['varchar',255,1020,'latin1',false]]){
  const s=schema('multi');
  const connection={execute:async sql=>sql.includes('CHARACTER_MAXIMUM_LENGTH')?[[{DATA_TYPE:dataType,CHARACTER_MAXIMUM_LENGTH:length,CHARACTER_OCTET_LENGTH:bytes,CHARACTER_SET_NAME:charset}]]:metadata(s,sql)};
  if(expected)assert.deepEqual(await requireBuyNowCheckoutSchema(connection),{mode:'multi',noteMaxCharacters:length,noteMaxBytes:bytes,noteCharacterSet:charset});else await conflict(requireBuyNowCheckoutSchema(connection));
 }
});
test('schema gate refuses missing columns, nontransactional tables and partial migration without writes',async()=>{
 const variants=[s=>s.columns=s.columns.filter(c=>c.COLUMN_NAME!=='amount'),s=>s.engines[0].ENGINE='MyISAM',
  s=>s.columns.push({TABLE_NAME:'payments',COLUMN_NAME:'payment_stage',COLUMN_TYPE:"enum('deposit','balance','full')",IS_NULLABLE:'YES'}),
  s=>s.columns.find(c=>c.TABLE_NAME==='payments'&&c.COLUMN_NAME==='paid_at').COLUMN_DEFAULT='current_timestamp()',s=>s.engines.pop(),s=>s.columns.find(c=>c.TABLE_NAME==='orders'&&c.COLUMN_NAME==='custom_request_id').IS_NULLABLE='NO'];
 for(const change of variants){const s=schema();change(s);await conflict(gate(s));const h=harness({schemaOverride:s});assert.equal((await h.call()).statusCode,503);assert.equal(h.store.commits,0);assert.equal(h.store.calls.some(c=>/^(INSERT|UPDATE|DELETE)/.test(c.sql)),false);}
});
test('schema gate refuses missing uniqueness, missing FK, foreign-instance reference, trigger and required extra column',async()=>{
 for(const change of [s=>s.indexes=s.indexes.filter(i=>i.INDEX_NAME!=='uq_payments_order'),s=>s.indexes=s.indexes.filter(i=>i.TABLE_NAME!=='carts'||i.INDEX_NAME==='PRIMARY'),
  s=>s.foreign.pop(),s=>s.foreign[0].LOCAL_REFERENCE=0,s=>s.triggers.push({TRIGGER_NAME:'unknown_writer'}),
  s=>s.columns.push({TABLE_NAME:'payments',COLUMN_NAME:'required_unknown',COLUMN_TYPE:'int(11)',IS_NULLABLE:'NO',COLUMN_DEFAULT:null,EXTRA:''})]){
  const s=schema();change(s);await conflict(gate(s));
 }
});
test('multi layout retains the original schema gate: wrong confirmation collation is rejected',async()=>{
 const s=schema('multi');s.collation='ascii_general_ci';await conflict(gate(s));
});
test('legacy COD creates one ordinary order, one unpaid receipt, exact total and no historical metadata',async()=>{
 const historyOrder={id:777,payment_status:'paid'},historyPayment={id:888,order_id:777,status:'paid',amount:'7.00'};
 const h=harness({state:{orders:[historyOrder],payments:[historyPayment]}});const res=await h.call(h.request({custom_request_id:999}));
 assert.equal(res.statusCode,201);assert.equal(res.body.data.custom_request_id,null);assert.equal(res.body.data.payment_status,'unpaid');assert.equal(res.body.data.paid_amount,'0.00');assert.equal(res.body.data.payment_schema_ready,false);
 assert.equal(h.store.state.orders.length,2);assert.equal(h.store.state.payments.length,2);
 const payment=h.store.state.payments[1];assert.equal(payment.status,'unpaid');assert.equal(payment.paid_at,null);assert.equal(payment.amount,'230000.00');assert.equal(Object.hasOwn(payment,'payment_stage'),false);
 assert.equal(h.store.state.products[0].stock_quantity,8);assert.equal(h.store.state.items.length,0);
 assert.deepEqual(h.store.state.orders[0],historyOrder);assert.deepEqual(h.store.state.payments[0],historyPayment);
 assert.equal(h.store.calls.some(c=>c.sql.startsWith('INSERT INTO payments')&&c.sql.includes('payment_stage')),false);
});
test('multi schema COD writes only full unpaid stage; unsupported methods stay closed on both layouts',async()=>{
 const h=harness({mode:'multi'});assert.equal((await h.call()).statusCode,201);assert.equal(h.store.state.payments[0].payment_stage,'full');assert.equal(h.store.state.payments[0].status,'unpaid');
 for(const mode of ['legacy','multi']){const blocked=harness({mode});assert.equal((await blocked.call(blocked.request({payment_method:'card'}))).statusCode,400);assert.equal(blocked.store.commits,0);}
});
test('checkout refuses unauthenticated, other owners cart items and malformed shipping/selection',async()=>{
 const unauth=harness();assert.equal((await unauth.call(unauth.request({},{}))).statusCode,401);assert.equal(unauth.store.calls.length,0);
 const stranger=harness();assert.equal((await stranger.call(stranger.request({}, {id:8,role:'customer'}))).statusCode,400);assert.equal(stranger.store.state.orders.length,0);
 const otherItems=harness();assert.equal((await otherItems.call(otherItems.request({cart_item_ids:[999]}))).statusCode,409);assert.equal(otherItems.store.state.orders.length,0);
 for(const patch of [{receiver_name:{}},{receiver_phone:''},{shipping_address:null},{note:{}},{cart_item_ids:[]},{cart_item_ids:[20,'bad']}]){
  const h=harness();assert.equal((await h.call(h.request(patch))).statusCode,400);assert.equal(h.store.state.orders.length,0);
 }
});
test('invalid quantities, inactive products, missing stock and invalid prices cannot create orders',async()=>{
 for(const patch of [{quantity:0},{quantity:1.5},{quantity:11},{status:'inactive'},{stock_quantity:1},{price:'bad'},{price:'0.00'}]){
  const h=harness();if('quantity'in patch)h.store.state.items[0].quantity=patch.quantity;else Object.assign(h.store.state.products[0],patch);
  const before=structuredClone(h.store.state);assert.ok((await h.call()).statusCode>=400);assert.deepEqual(h.store.state,before);
 }
});
test('stock remaining positive stays active, exact sellout is out_of_stock, decimal prices remain exact',async()=>{
 for(const [quantity,remaining,status]of [[6,4,'active'],[10,0,'out_of_stock']]){
  const h=harness();h.store.state.items[0].quantity=quantity;assert.equal((await h.call()).statusCode,201);assert.equal(h.store.state.products[0].stock_quantity,remaining);assert.equal(h.store.state.products[0].status,status);
 }
 const h=harness();h.store.state.products[0].price='0.10';h.store.state.items[0].quantity=3;const res=await h.call();assert.equal(res.body.data.total_amount,'30000.30');
});
test('item/payment/stock/cart-delete/commit failures rollback order, payment, cart and stock together',async()=>{
 for(const failAt of ['item','payment','stock','delete','commit']){const h=harness({failAt});const before=structuredClone(h.store.state);assert.ok((await h.call()).statusCode>=400);assert.deepEqual(h.store.state,before);assert.equal(h.store.commits,0);assert.ok(h.store.rollbacks>0);}
});
test('sequential repeat, including ignored first response, cannot consume the same selected IDs twice',async()=>{
 const h=harness();assert.equal((await h.call()).statusCode,201);assert.equal((await h.call()).statusCode,409);
 assert.equal(h.store.state.orders.length,1);assert.equal(h.store.state.payments.length,1);assert.equal(h.store.state.products[0].stock_quantity,8);
});
test('simultaneous repeats consume one selection once in the in-memory cart-lock model',async()=>{
 const h=harness();const results=await Promise.all([h.call(),h.call(),h.call()]);assert.deepEqual(results.map(r=>r.statusCode).sort(),[201,409,409]);
 assert.equal(h.store.state.orders.length,1);assert.equal(h.store.state.payments.length,1);assert.equal(h.store.state.products[0].stock_quantity,8);
 const lock=h.store.calls.findIndex(c=>c.sql.startsWith('SELECT id FROM carts')&&c.sql.includes('FOR UPDATE'));
 const write=h.store.calls.findIndex(c=>c.sql.startsWith('INSERT'));assert.ok(lock>=0&&lock<write);
});
test('only selected cart rows are consumed; an unselected product remains unchanged',async()=>{
 const h=harness();h.store.state.items.push({id:21,cart_id:10,product_id:2,quantity:1});h.store.state.products.push({id:2,name:'Other',price:'500.00',stock_quantity:3,status:'active'});
 assert.equal((await h.call()).statusCode,201);assert.deepEqual(h.store.state.items,[{id:21,cart_id:10,product_id:2,quantity:1}]);assert.equal(h.store.state.products[1].stock_quantity,3);
});
