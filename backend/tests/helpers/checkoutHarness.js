const fs = require('node:fs');
const vm = require('node:vm');
const paymentService = require('../../src/services/paymentService');
const checkoutService = require('../../src/services/ordinaryCheckoutService');
function schema(mode = 'legacy') {
    // Independent fixture based on the inspected schema, not the compatibility implementation.
    const definitions = {
        orders: { id:'bigint(20)', user_id:'int(11)', custom_request_id:'bigint(20)', order_code:'varchar(50)', receiver_name:'varchar(150)', receiver_phone:'varchar(30)', shipping_address:'text',
            subtotal:'decimal(12,2)', shipping_fee:'decimal(12,2)', total_amount:'decimal(12,2)', note:'text', payment_method:"enum('cod','bank_transfer')",
            payment_status:"enum('unpaid','pending','deposit_paid','paid','failed')", order_status:"enum('pending','confirmed','processing','ready','shipping','delivered','completed','cancelled')" },
        payments: { id:'bigint(20)', order_id:'bigint(20)', payment_method:"enum('cod','bank_transfer')", amount:'decimal(12,2)', status:"enum('unpaid','pending','paid','failed')", paid_at:'timestamp' },
        carts: { id:'bigint(20)', user_id:'int(11)' },
        cart_items: { id:'bigint(20)', cart_id:'bigint(20)', product_id:'bigint(20)', quantity:'int(11)' },
        products: { id:'bigint(20)', name:'varchar(255)', price:'decimal(12,2)', stock_quantity:'int(11)', status:"enum('active','inactive','out_of_stock')" },
        order_items: { id:'bigint(20)', order_id:'bigint(20)', product_id:'bigint(20)', product_name:'varchar(255)', price:'decimal(12,2)', quantity:'int(11)', subtotal:'decimal(12,2)' },
    };
    if (mode === 'multi') Object.assign(definitions.payments, { payment_stage:"enum('deposit','balance','full')", confirmed_by:'bigint(20)', confirmation_key:'varchar(64)', confirmation_paid_before:'decimal(12,2)' });
    const nullable = ['custom_request_id','note','paid_at','payment_stage','confirmed_by','confirmation_key','confirmation_paid_before'];
    const columns = Object.entries(definitions).flatMap(([table, cols]) => Object.entries(cols).map(([name, type]) => ({ TABLE_NAME:table, COLUMN_NAME:name, COLUMN_TYPE:type,
        IS_NULLABLE:nullable.includes(name)?'YES':'NO', COLUMN_DEFAULT:null, EXTRA:name === 'id'?'auto_increment':'' })));
    const indexes = [];
    const add = (table, name, cols) => cols.forEach((column, index) => indexes.push({ TABLE_NAME:table, INDEX_NAME:name, NON_UNIQUE:0, COLUMN_NAME:column, SEQ_IN_INDEX:index + 1 }));
    Object.keys(definitions).forEach(table => add(table, 'PRIMARY', ['id']));
    add('carts','user_id',['user_id']); add('cart_items','uq_cart_product',['cart_id','product_id']); add('orders','order_code',['order_code']);
    if(mode === 'legacy') add('payments','uq_payments_order',['order_id']);
    else { add('payments','uq_payments_stage',['order_id','payment_stage']); add('payments','uq_payment_confirmation',['confirmation_key']); }
    const foreign = [['orders','user_id','users'],['payments','order_id','orders'],['carts','user_id','users'],['cart_items','cart_id','carts'],['cart_items','product_id','products'],['order_items','order_id','orders'],['order_items','product_id','products']]
        .map(([table,column,parent]) => ({ TABLE_NAME:table,COLUMN_NAME:column,REFERENCED_TABLE_NAME:parent,REFERENCED_COLUMN_NAME:'id',LOCAL_REFERENCE:1 }));
    return { columns, indexes, foreign, engines:Object.keys(definitions).map(TABLE_NAME => ({ TABLE_NAME,ENGINE:'InnoDB' })), triggers:[], collation:'ascii_bin' };
}
function metadata(connectionSchema, sql) {
    const s = connectionSchema;
    if (sql.includes('COLLATION_NAME')) return [[{ COLLATION_NAME:s.collation }]];
    if (sql.includes("COLUMN_NAME IN ('voucher_id','voucher_code','discount_amount')")) {
        return [s.columns.filter(row => row.TABLE_NAME === 'orders' && ['voucher_id','voucher_code','discount_amount'].includes(row.COLUMN_NAME))];
    }
    if (sql.includes('information_schema.COLUMNS')) return [s.columns];
    if (sql.includes('information_schema.STATISTICS')) return [sql.includes("TABLE_NAME = 'payments'") ? s.indexes.filter(row=>row.TABLE_NAME==='payments') : s.indexes];
    if (sql.includes('information_schema.TABLES')) return [sql.includes("TABLE_NAME IN ('orders','payments')") ? s.engines.filter(row=>['orders','payments'].includes(row.TABLE_NAME)) : s.engines];
    if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return [s.foreign];
    if (sql.includes('information_schema.TRIGGERS')) return [s.triggers];
    return null;
}
function harness({ mode = 'legacy', schemaOverride, state = {}, failAt } = {}) {
    const s = schemaOverride || schema(mode);
    const store = { state: { carts:[{id:10,user_id:7}], items:[{id:20,cart_id:10,product_id:1,quantity:2}],
        products:[{id:1,name:'Demo yarn',price:'100000.00',stock_quantity:10,status:'active'}], orders:[], orderItems:[], payments:[], nextId:100, ...state }, calls:[], tail:Promise.resolve(), commits:0, rollbacks:0 };
    const db = { execute: async () => { throw Error('Checkout must not perform a post-commit detail query'); }, getConnection:async () => {
        let local, started=false, unlock;
        return { beginTransaction:async()=>{started=true;}, release(){},
            commit:async()=>{ if(failAt==='commit') throw Error('commit failed before persistence'); store.state=local; local=null; store.commits++; unlock?.(); unlock=null; },
            rollback:async()=>{local=null;store.rollbacks++;unlock?.();unlock=null;},
            execute:async(sql, params=[])=>{
                store.calls.push({sql,params}); const meta=metadata(s,sql); if(meta)return meta;
                if(sql.startsWith('SELECT * FROM orders')) {
                    if(!started || !sql.includes('FOR UPDATE'))throw Error('Missing order lock');
                    const previous=store.tail;store.tail=new Promise(resolve=>{unlock=resolve;});await previous;
                    local=structuredClone(store.state);return [local.orders.filter(order=>String(order.id)===String(params[0]))];
                }
                if(sql.startsWith('SELECT * FROM payments')) {
                    if(!local || !sql.includes('FOR UPDATE'))throw Error('Missing payment lock after order');
                    return [local.payments.filter(payment=>String(payment.order_id)===String(params[0]))];
                }
                if(sql.startsWith("UPDATE payments SET status = 'paid'")) {
                    const payment=local.payments.find(payment=>String(payment.id)===String(params[0])&&String(payment.order_id)===String(params[1]));
                    if(failAt==='confirm_payment'||!payment||!['pending','unpaid'].includes(payment.status)||payment.paid_at)return [{affectedRows:0}];
                    payment.status='paid';payment.paid_at='2026-10-25 12:00:00';return [{affectedRows:1}];
                }
                if(sql.startsWith("UPDATE orders SET payment_status = 'paid'")) {
                    if(failAt==='confirm_order')throw Error('Order update failure');
                    const order=local.orders.find(order=>String(order.id)===String(params[0]));
                    if(!order||!['pending','unpaid'].includes(order.payment_status))return [{affectedRows:0}];
                    order.payment_status='paid';if(sql.includes('order_status = CASE')&&order.order_status==='pending')order.order_status='confirmed';return [{affectedRows:1}];
                }
                if(sql.startsWith('SELECT id FROM carts')) {
                    if(!started || !sql.includes('FOR UPDATE')) throw Error('Missing cart transaction lock');
                    const previous=store.tail; store.tail=new Promise(resolve=>{unlock=resolve;}); await previous;
                    local=structuredClone(store.state);
                    return [local.carts.filter(cart=>String(cart.user_id)===String(params[0])).slice(0,1)];
                }
                if(!local)throw Error('Data operation before cart lock');
                if(sql.includes('FROM cart_items ci JOIN products')) {
                    if(!sql.includes('FOR UPDATE')) throw Error('Missing item/product locks');
                    return [local.items.filter(item=>item.cart_id===params[0] && params.slice(1).includes(item.id)).flatMap(item=>{
                        const p=local.products.find(p=>p.id===item.product_id); return p?[{cart_item_id:item.id,quantity:item.quantity,product_id:p.id,...Object.fromEntries(['name','price','stock_quantity','status'].map(key=>[key,p[key]]))}]:[];
                    })];
                }
                if(sql.startsWith('INSERT INTO orders')) {
                    if(!sql.includes('NULL'))throw Error('Ordinary order must explicitly have no custom request');
                    const id=local.nextId++;
                    local.orders.push({id,user_id:params[0],custom_request_id:null,order_code:params[1],subtotal:params[5],shipping_fee:params[6],total_amount:params[7],payment_method:params[8],payment_status:params[9],order_status:'pending'});
                    return [{insertId:id}];
                }
                if(sql.startsWith('UPDATE orders SET order_code')) {local.orders.find(order=>order.id===params[1]).order_code=params[0];return [{affectedRows:1}];}
                if(sql.includes('FROM ordinary_transfer_reports')) return [[]];
                if(sql.startsWith('INSERT INTO order_items')) {if(failAt==='item')throw Error('item failure');local.orderItems.push(Array.from(params));return [{affectedRows:1}];}
                if(sql.startsWith('UPDATE products')) {
                    const p=local.products.find(p=>p.id===params[2]);
                    if(failAt==='stock' || p.stock_quantity<params[3] || p.status!=='active')return [{affectedRows:0}];
                    if(sql.indexOf('status = CASE')>sql.indexOf('stock_quantity = stock_quantity -'))throw Error('Stock status double subtraction regression');
                    const remaining=p.stock_quantity-params[1]; if(remaining===0)p.status='out_of_stock';p.stock_quantity=remaining;return [{affectedRows:1}];
                }
                if(sql.startsWith('INSERT INTO payments')) {
                    if(failAt==='payment')throw Error('payment failure');
                    const staged=sql.includes('payment_stage');if(staged!==(mode==='multi'))throw Error('Wrong schema payment INSERT');
                    local.payments.push({id:200+local.payments.length,order_id:params[0],payment_method:params[1],amount:params[2],status:params[3],paid_at:null,...(staged?{payment_stage:'full'}:{})});return [{affectedRows:1}];
                }
                if(sql.startsWith('DELETE FROM cart_items')) {
                    const before=local.items.length;local.items=local.items.filter(item=>!(item.cart_id===params[0] && params.slice(1).includes(item.id)));
                    return [{affectedRows:failAt==='delete'?0:before-local.items.length}];
                }
                throw Error('Unexpected SQL: '+sql);
            },
        };
    } };
    const sandbox={module:{exports:{}},console:{error(){}},process:{env:{}},require:name=>{
        if(name==='../config/database')return db;
        if(name==='../services/paymentService')return paymentService;
        if(name==='../services/ordinaryCheckoutService')return checkoutService;
        if(name==='../services/ordinaryTransferService')return require('../../src/services/ordinaryTransferService');
        if(name==='../services/ordinaryTransferReportService')return {readLatestReport:async()=>({available:false,report:null}),submitTransferReport:async()=>{throw Error('Unexpected report submit')},listPendingTransferReports:async()=>[],markReportNotReceived:async()=>{throw Error('Unexpected report review')}};
        if(name==='../services/sepayProviderEventService')return {listSePayEventsForOrder:async()=>({available:true,events:[]})};
        if(name==='../services/voucherService')return require('../../src/services/voucherService');
        if(name==='../services/notificationService')return {createForUser:async()=>false,notifyAdmins:async()=>false};
        if(name==='../services/loyaltyService')return {createLoyaltyService:()=>({awardForCompletedOrder:async()=>({awarded:false,points:0})}),calculateEarnedPoints:()=>0};
        if(name==='../services/bankTransferQrConfig')return {getPublicBankTransferQrConfig:()=>({mode:'demo'})};
        if(name==='../utils/handmadeOrderMoney')return require('../../src/utils/handmadeOrderMoney');
        if(name==='../utils/deliveryCoordinates')return require('../../src/utils/deliveryCoordinates');
        if(name==='node:crypto')return require('node:crypto');
        throw Error('Unexpected controller dependency: '+name);
    }};
    vm.runInNewContext(fs.readFileSync(require.resolve('../../src/controllers/orderController'),'utf8'),sandbox);
    const request=(patch={},user={id:7,role:'customer'})=>({user,body:{receiver_name:'Demo',receiver_phone:'0900000000',shipping_address:'Demo address',cart_item_ids:[20],payment_method:'cod',...patch}});
    const call=async(req=request())=>{const res={statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};await sandbox.module.exports.createOrder(req,res);return res;};
    return {store,db,schema:s,request,call,controller:sandbox.module.exports};
}
module.exports={schema,metadata,harness};
