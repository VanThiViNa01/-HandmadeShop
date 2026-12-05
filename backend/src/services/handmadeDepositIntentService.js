const crypto = require('node:crypto');
const db = require('../config/database');
const { cents, decimal, depositCents, requirePaymentSchema } = require('./paymentService');
const { coordinateColumnsState, coordinateRequestPresent, deliveryCoordinateCapability, readCoordinatePair } = require('../utils/deliveryCoordinates');
const { resolveManualTransferSimulation, requireSimulationDatabase, requireSimulationSystemUser } = require('./ordinaryTransferReportService');
const { notifyAdminsInTransaction, createForUserInTransaction } = require('./notificationService');

const failure = (status, code, message) => Object.assign(new Error(message), { status, code });
const conflict = (code = 'DEPOSIT_INTENT_CONFLICT', message = 'Khoản cọc đã thay đổi hoặc cần được đối soát.') => failure(409, code, message);
const enabledBy = (env) => String(env.HANDMADE_PREORDER_DEPOSIT_ENABLED || '').trim().toLowerCase() === 'true';
const validId = (value) => /^[1-9]\d{0,18}$/.test(String(value ?? ''));
const trimRequired = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max ? value.trim() : null;
const normalizeColumnDefault = (value) => {
    if (value == null) return null;
    const text = String(value).trim();
    return text.startsWith("'") && text.endsWith("'")
        ? text.slice(1, -1).replace(/''/g, "'")
        : text;
};
// Bank transfer memo has a 25-character VietQR limit after normalization.
const makeQrReference = () => `HMDEP${crypto.randomBytes(10).toString('hex').toUpperCase()}`;
const makeConfirmationKey = () => crypto.randomBytes(24).toString('base64url');

function normalizeQuote(quote) {
    if (!quote || quote.status !== 'confirmed' || !quote.confirmed_at) throw failure(409, 'QUOTE_NOT_CONFIRMED', 'Báo giá chưa được khách xác nhận.');
    const quantity = Number(quote.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) throw conflict('QUOTE_INVALID', 'Dữ liệu báo giá cần được kiểm tra.');
    const unit = cents(quote.unit_price);
    const subtotal = unit * BigInt(quantity);
    const shipping = cents(quote.shipping_fee);
    const total = cents(quote.total_amount);
    if (unit <= 0n || subtotal + shipping !== total || total <= 0n) throw conflict('QUOTE_INVALID', 'Tổng báo giá không khớp; chưa thể tạo khoản cọc.');
    const deposit = depositCents(decimal(subtotal));
    if (deposit <= 0n || deposit > subtotal) throw conflict('QUOTE_INVALID', 'Số tiền cọc không hợp lệ.');
    return { quantity, unitPrice: decimal(unit), subtotal: decimal(subtotal), shipping: decimal(shipping), total: decimal(total), deposit: decimal(deposit) };
}

function sameDelivery(intent, delivery) {
    return intent.recipient_name === delivery.recipient_name && intent.recipient_phone === delivery.recipient_phone
        && intent.shipping_address === delivery.shipping_address && (intent.delivery_note || '') === (delivery.delivery_note || '')
        && (intent.shipping_latitude == null ? null : Number(intent.shipping_latitude)) === delivery.latitude
        && (intent.shipping_longitude == null ? null : Number(intent.shipping_longitude)) === delivery.longitude;
}

function createHandmadeDepositIntentService({ pool = db, env = process.env, now = () => new Date(), newQrReference = makeQrReference, newConfirmationKey = makeConfirmationKey } = {}) {
    async function schemaReady() {
        if (!enabledBy(env)) return false;
        try {
            await requirePaymentSchema(pool);
            const [tables] = await pool.execute(`SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('handmade_deposit_intents','custom_requests','quotations','orders','order_items','payments','users')`);
            const byName = new Map(tables.map((table) => [table.TABLE_NAME, table.ENGINE]));
            if (tables.length !== 7 || [...byName.values()].some((engine) => engine !== 'InnoDB')) return false;
            const [columns] = await pool.execute(`SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('handmade_deposit_intents','custom_requests','quotations','orders','order_items','payments','users')`);
            const required = {
                handmade_deposit_intents: ['id','custom_request_id','quotation_id','customer_id','subtotal_snapshot','shipping_fee_snapshot',
                    'total_snapshot','deposit_amount','recipient_name','recipient_phone','shipping_address','qr_reference','status',
                    'bank_transaction_code','confirmation_source','confirmation_key','confirmed_at','confirmed_by','order_id','payment_id','active_quotation_id'],
                custom_requests: ['id','user_id','status','title','request_code'],
                quotations: ['id','custom_request_id','quotation_code','unit_price','quantity','shipping_fee','total_amount','status','confirmed_at'],
                orders: ['id','user_id','custom_request_id','order_code','receiver_name','receiver_phone','shipping_address','subtotal',
                    'shipping_fee','total_amount','payment_method','payment_status','order_status','note'],
                order_items: ['id','order_id','product_id','product_name','price','quantity','subtotal'],
                payments: ['id','order_id','payment_method','amount','status','payment_stage','paid_at','confirmed_by','confirmation_key','confirmation_paid_before'],
                users: ['id','role','status'],
            };
            if (!Object.entries(required).every(([table, names]) => names.every((name) => columns.some((column) => column.TABLE_NAME === table && column.COLUMN_NAME === name)))) return false;
            const [sourceColumns] = await pool.execute(`SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents' AND COLUMN_NAME = 'confirmation_source'`);
            if (sourceColumns.length !== 1 || !["enum('manual','simulation')", "enum('manual','simulation','sepay')"].includes(sourceColumns[0].COLUMN_TYPE)
                || sourceColumns[0].IS_NULLABLE !== 'NO' || normalizeColumnDefault(sourceColumns[0].COLUMN_DEFAULT) !== 'manual') return false;
            const [auditChecks] = await pool.execute(`SELECT CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS
                WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'chk_hdi_status_audit'`);
            const auditBranches = String(auditChecks[0]?.CHECK_CLAUSE || '').toLowerCase()
                .replace(/`/g, '').split(/\s+or\s+/).map((branch) => branch.replace(/[\s()]/g, ''));
            const requiredAuditBranches = [
                "status='pending'andconfirmation_source='manual'andbank_transaction_codeisnullandconfirmation_keyisnullandconfirmed_atisnullandconfirmed_byisnullandorder_idisnullandpayment_idisnull",
                "status='confirmed'andconfirmation_source='manual'andbank_transaction_codeisnotnullandconfirmation_keyisnotnullandconfirmed_atisnotnullandconfirmed_byisnotnullandorder_idisnotnullandpayment_idisnotnull",
                "status='confirmed'andconfirmation_source='simulation'andbank_transaction_codeisnullandconfirmation_keyisnotnullandconfirmed_atisnotnullandconfirmed_byisnotnullandorder_idisnotnullandpayment_idisnotnull",
                "status='cancelled'andconfirmation_source='manual'andbank_transaction_codeisnullandconfirmation_keyisnullandconfirmed_atisnullandconfirmed_byisnullandorder_idisnullandpayment_idisnull",
            ];
            if (auditChecks.length !== 1 || !requiredAuditBranches.every((requiredBranch) => auditBranches.some((branch) => branch.includes(requiredBranch)))) return false;
            for (const table of ['addresses', 'orders', 'handmade_deposit_intents']) await coordinateColumnsState(pool, table);
            const [indexes] = await pool.execute(`SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('handmade_deposit_intents','orders')`);
            const [foreignKeys] = await pool.execute(`SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
                WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents' AND CONSTRAINT_TYPE = 'FOREIGN KEY'`);
            const expectedForeignKeys = ['fk_hdi_request','fk_hdi_quotation','fk_hdi_customer','fk_hdi_confirming_admin','fk_hdi_order','fk_hdi_payment'];
            if (!expectedForeignKeys.every((name) => foreignKeys.some((row) => row.CONSTRAINT_NAME === name))) return false;
            const unique = new Map();
            for (const index of indexes.filter((row) => Number(row.NON_UNIQUE) === 0)) {
                const key = `${index.TABLE_NAME}.${index.INDEX_NAME}`;
                if (!unique.has(key)) unique.set(key, []);
                unique.get(key).push(index);
            }
            const uniqueKeys = [...unique.entries()].map(([name, rows]) => [name, rows.sort((a, b) => a.SEQ_IN_INDEX - b.SEQ_IN_INDEX).map((row) => row.COLUMN_NAME)]);
            const hasUnique = (table, column) => uniqueKeys.some(([name, key]) => name.startsWith(`${table}.`) && key.length === 1 && key[0] === column);
            return ['qr_reference', 'active_quotation_id', 'bank_transaction_code', 'confirmation_key', 'order_id', 'payment_id'].every(column => hasUnique('handmade_deposit_intents', column))
                && hasUnique('orders', 'custom_request_id');
        } catch {
            return false;
        }
    }

    async function withTransaction(work) {
        const connection = await pool.getConnection();
        let active = false;
        const query = (sql, values = []) => connection.execute(sql, values);
        try {
            await requirePaymentSchema(connection);
            await connection.beginTransaction(); active = true;
            const result = await work({ query, connection });
            await connection.commit(); active = false;
            return result;
        } catch (error) {
            if (active) await connection.rollback();
            if (error.code === 'ER_DUP_ENTRY') throw conflict('DEPOSIT_DUPLICATE', 'Khoản cọc hoặc giao dịch này đã được ghi nhận.');
            throw error;
        } finally { connection.release(); }
    }

    async function createOrGet({ requestId, customerId, quotationId, body }) {
        if (!(await schemaReady())) throw failure(503, 'DEPOSIT_SCHEMA_NOT_READY', 'Thanh toán cọc chưa được bật hoặc schema chưa sẵn sàng.');
        if (!validId(requestId) || !validId(customerId) || !validId(quotationId)) throw failure(400, 'INVALID_ID', 'Yêu cầu hoặc báo giá không hợp lệ.');
        const coordinates = readCoordinatePair(body || {});
        const delivery = {
            recipient_name: trimRequired(body?.recipient_name, 120),
            recipient_phone: trimRequired(body?.recipient_phone, 30),
            shipping_address: trimRequired(body?.shipping_address, 500),
            delivery_note: typeof body?.delivery_note === 'string' ? body.delivery_note.trim() : '',
            ...coordinates,
        };
        if (!delivery.recipient_name || !delivery.recipient_phone || !delivery.shipping_address || delivery.delivery_note.length > 2000) {
            throw failure(400, 'INVALID_DELIVERY', 'Vui lòng kiểm tra họ tên, số điện thoại, địa chỉ và ghi chú nhận hàng.');
        }
        return withTransaction(async ({ query, connection }) => {
            const intentCoordinateState = await coordinateColumnsState(connection, 'handmade_deposit_intents');
            const orderCoordinateState = await coordinateColumnsState(connection, 'orders');
            if (coordinateRequestPresent(body || {}) && (!intentCoordinateState.available || !orderCoordinateState.available
                || !(await deliveryCoordinateCapability(connection)))) {
                throw failure(503, 'DELIVERY_COORDINATE_SCHEMA_NOT_READY', 'Lưu vị trí giao hàng chưa sẵn sàng. Bạn vẫn có thể tiếp tục với địa chỉ dạng chữ.');
            }
            const [customerRows] = await query('SELECT id,role,status FROM users WHERE id=? LIMIT 1 FOR UPDATE', [customerId]);
            if (!customerRows[0] || customerRows[0].role !== 'customer' || customerRows[0].status !== 'active') throw failure(403, 'CUSTOMER_REQUIRED', 'Tài khoản khách hàng không được phép tạo khoản cọc.');
            const [requests] = await query('SELECT id,user_id,status,title,request_code FROM custom_requests WHERE id=? AND user_id=? LIMIT 1 FOR UPDATE', [requestId, customerId]);
            const request = requests[0];
            if (!request) throw failure(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu handmade.');
            if (request.status !== 'quotation_confirmed') throw failure(409, 'REQUEST_NOT_CONFIRMED', 'Chỉ yêu cầu đã xác nhận báo giá mới được thanh toán cọc.');
            const [quotes] = await query(`SELECT id,custom_request_id,quotation_code,unit_price,quantity,shipping_fee,total_amount,status,confirmed_at
                FROM quotations WHERE id=? AND custom_request_id=? LIMIT 1 FOR UPDATE`, [quotationId, requestId]);
            const quote = quotes[0];
            if (!quote) throw failure(404, 'QUOTE_NOT_FOUND', 'Không tìm thấy báo giá thuộc yêu cầu này.');
            const amounts = normalizeQuote(quote);
            const [existingRows] = await query(`SELECT * FROM handmade_deposit_intents
                WHERE quotation_id=? AND status<>'cancelled' LIMIT 1 FOR UPDATE`, [quotationId]);
            if (existingRows.length) {
                const existing = existingRows[0];
                const snapshotMatches = existing.subtotal_snapshot === amounts.subtotal && existing.shipping_fee_snapshot === amounts.shipping
                    && existing.total_snapshot === amounts.total && existing.deposit_amount === amounts.deposit;
                if (!snapshotMatches || !sameDelivery(existing, delivery)) throw conflict('DEPOSIT_INTENT_EXISTS', 'Đã có khoản cọc cho báo giá này. Vui lòng tải lại trang để xem trạng thái hiện tại.');
                return { intent: existing, replayed: true, quote, amounts };
            }
            const [orders] = await query('SELECT id FROM orders WHERE custom_request_id=? LIMIT 1 FOR UPDATE', [requestId]);
            if (orders.length) throw conflict('ORDER_ALREADY_EXISTS', 'Yêu cầu này đã có đơn hàng; cần đối soát trước khi tạo khoản cọc.');
            const qrReference = newQrReference();
            if (!/^HMDEP[A-F0-9]{20}$/.test(qrReference)) throw failure(500, 'REFERENCE_GENERATION_FAILED', 'Không thể tạo mã tham chiếu thanh toán.');
            const coordinateColumns = intentCoordinateState.available ? ', shipping_latitude, shipping_longitude' : '';
            const coordinateValues = intentCoordinateState.available ? ', ?, ?' : '';
            const intentValues = [requestId, quotationId, customerId, amounts.subtotal, amounts.shipping, amounts.total, amounts.deposit,
                delivery.recipient_name, delivery.recipient_phone, delivery.shipping_address, delivery.delivery_note || null, qrReference];
            if (intentCoordinateState.available) intentValues.push(delivery.latitude, delivery.longitude);
            const [inserted] = await query(`INSERT INTO handmade_deposit_intents
                (custom_request_id,quotation_id,customer_id,subtotal_snapshot,shipping_fee_snapshot,total_snapshot,deposit_amount,
                 recipient_name,recipient_phone,shipping_address,delivery_note,qr_reference,status${coordinateColumns})
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending'${coordinateValues})`, intentValues);
            const [saved] = await query('SELECT * FROM handmade_deposit_intents WHERE id=? LIMIT 1', [inserted.insertId]);
            if (!saved[0]) throw conflict('DEPOSIT_INTENT_READBACK_FAILED');
            return { intent: saved[0], replayed: false, quote, amounts };
        });
    }

    async function getCustomerIntent({ requestId, customerId }) {
        if (!(await schemaReady())) throw failure(503, 'DEPOSIT_SCHEMA_NOT_READY', 'Thanh toán cọc chưa được bật hoặc schema chưa sẵn sàng.');
        if (!validId(requestId) || !validId(customerId)) throw failure(400, 'INVALID_ID', 'Yêu cầu không hợp lệ.');
        const [rows] = await pool.execute(`SELECT i.* FROM handmade_deposit_intents i
            JOIN custom_requests r ON r.id=i.custom_request_id AND r.user_id=i.customer_id
            WHERE i.custom_request_id=? AND i.customer_id=? AND i.status<>'cancelled' ORDER BY i.id DESC LIMIT 1`, [requestId, customerId]);
        return rows[0] || null;
    }

    async function getAdminIntent({ requestId }) {
        if (!(await schemaReady())) throw failure(503, 'DEPOSIT_SCHEMA_NOT_READY', 'Thanh toán cọc chưa được bật hoặc schema chưa sẵn sàng.');
        if (!validId(requestId)) throw failure(400, 'INVALID_ID', 'Yêu cầu không hợp lệ.');
        const [rows] = await pool.execute('SELECT * FROM handmade_deposit_intents WHERE custom_request_id=? ORDER BY id DESC LIMIT 1', [requestId]);
        return rows[0] || null;
    }

    async function persistDepositOrder({ query, connection, intent, request, quote, amounts, actorId, confirmationKey, confirmationSource, bankTransactionCode }) {
        const orderCoordinateState = await coordinateColumnsState(connection, 'orders');
        const intentHasCoordinates = intent.shipping_latitude != null || intent.shipping_longitude != null;
        if (intentHasCoordinates && !orderCoordinateState.available) throw failure(503, 'DELIVERY_COORDINATE_SCHEMA_NOT_READY', 'Chưa thể tạo đơn vì schema chưa hỗ trợ lưu tọa độ giao hàng.');
        const orderCoordinates = readCoordinatePair({ latitude: intent.shipping_latitude, longitude: intent.shipping_longitude });
        const [existingOrders] = await query('SELECT id,order_code FROM orders WHERE custom_request_id=? LIMIT 1 FOR UPDATE', [intent.custom_request_id]);
        if (existingOrders.length) throw conflict('ORDER_ALREADY_EXISTS', 'Yêu cầu đã có đơn hàng; không tạo thêm đơn.');
        const orderNote = [`Đơn hàng từ yêu cầu Handmade ${request.request_code}`, `Báo giá ${quote.quotation_code}`,
            `Mã tham chiếu cọc ${intent.qr_reference}`, intent.delivery_note ? `Ghi chú nhận hàng: ${intent.delivery_note}` : null].filter(Boolean).join('\n');
        const coordinateColumns = orderCoordinateState.available ? ', shipping_latitude, shipping_longitude' : '';
        const coordinateValues = orderCoordinateState.available ? ', ?, ?' : '';
        const orderValues = [intent.customer_id, intent.custom_request_id,
            `TMP-${crypto.randomUUID()}`, intent.recipient_name, intent.recipient_phone, intent.shipping_address,
            intent.subtotal_snapshot, intent.shipping_fee_snapshot, intent.total_snapshot, orderNote];
        if (orderCoordinateState.available) orderValues.push(orderCoordinates.latitude, orderCoordinates.longitude);
        const [orderInsert] = await query(`INSERT INTO orders
            (user_id,custom_request_id,order_code,receiver_name,receiver_phone,shipping_address,subtotal,shipping_fee,total_amount,
             payment_method,payment_status,order_status,note${coordinateColumns})
            VALUES (?,?,?,?,?,?,?,?,?,'bank_transfer','deposit_paid','confirmed',?${coordinateValues})`, orderValues);
        const orderId = orderInsert.insertId;
        const orderCode = `DH${String(orderId).padStart(6, '0')}`;
        await query('UPDATE orders SET order_code=? WHERE id=?', [orderCode, orderId]);
        const [itemInsert] = await query(`INSERT INTO order_items (order_id,product_id,product_name,price,quantity,subtotal)
            VALUES (?,NULL,?,?,?,?)`, [orderId, request.title || `Sản phẩm Handmade - ${request.request_code}`,
            quote.unit_price, Number(quote.quantity), intent.subtotal_snapshot]);
        if (!itemInsert.insertId) throw conflict('ORDER_ITEM_CREATE_FAILED');
        const [paymentInsert] = await query(`INSERT INTO payments
            (order_id,payment_method,amount,status,payment_stage,paid_at,confirmed_by,confirmation_key,confirmation_paid_before)
            VALUES (?,'bank_transfer',?,'paid','deposit',NOW(),?,?, '0.00')`, [orderId, intent.deposit_amount, actorId, confirmationKey]);
        if (!paymentInsert.insertId) throw conflict('DEPOSIT_PAYMENT_CREATE_FAILED');
        const [updatedIntent] = await query(`UPDATE handmade_deposit_intents SET status='confirmed',confirmation_source=?,bank_transaction_code=?,confirmation_key=?,
            confirmed_at=NOW(3),confirmed_by=?,order_id=?,payment_id=? WHERE id=? AND status='pending'`,
        [confirmationSource, bankTransactionCode, confirmationKey, actorId, orderId, paymentInsert.insertId, intent.id]);
        if (updatedIntent.affectedRows !== 1) throw conflict('INTENT_CONFIRMATION_RACE');
        const [updatedRequest] = await query("UPDATE custom_requests SET status='converted_to_order' WHERE id=? AND status='quotation_confirmed'", [intent.custom_request_id]);
        if (updatedRequest.affectedRows !== 1) throw conflict('REQUEST_STATE_RACE');

        if (confirmationSource === 'simulation') {
            const balance = decimal(cents(amounts.total) - cents(amounts.deposit));
            const message = `Khoản cọc ${decimal(cents(amounts.deposit))}đ cho đơn ${orderCode} đã được xác nhận trong chế độ demo.`;
            await notifyAdminsInTransaction(connection, { type: 'handmade_deposit_simulated', title: 'Đã xác nhận tiền cọc Handmade (Demo)',
                message, targetUrl: `/admin/custom-requests/${intent.custom_request_id}`, dedupeKey: `deposit-intent:${intent.id}:simulation-confirmed` });
            await createForUserInTransaction(connection, { userId: intent.customer_id, type: 'handmade_deposit_confirmed',
                title: 'Đặt cọc thành công', message: `Đã ghi nhận ${decimal(cents(amounts.deposit))}đ tiền cọc. Số tiền còn lại là ${balance}đ.`,
                targetUrl: `/orders/${orderId}`, dedupeKey: `deposit-intent:${intent.id}:simulation-confirmed` });
            await createForUserInTransaction(connection, { userId: intent.customer_id, type: 'handmade_order_created',
                title: 'Đơn Handmade đã được tạo', message: `Đơn ${orderCode} đã sẵn sàng để theo dõi.`,
                targetUrl: `/orders/${orderId}`, dedupeKey: `handmade-order:${orderId}:created` });
        }
        return { replayed: false, intent: { ...intent, status: 'confirmed', confirmation_source: confirmationSource,
            bank_transaction_code: bankTransactionCode, confirmation_key: confirmationKey, confirmed_at: now(),
            confirmed_by: actorId, order_id: orderId, payment_id: paymentInsert.insertId },
        order: { id: orderId, order_code: orderCode, custom_request_id: intent.custom_request_id,
            total_amount: intent.total_snapshot, subtotal: intent.subtotal_snapshot, shipping_fee: intent.shipping_fee_snapshot,
            deposit_amount: intent.deposit_amount, remaining_amount: decimal(cents(intent.total_snapshot) - cents(intent.deposit_amount)),
            shipping_latitude: orderCoordinates.latitude, shipping_longitude: orderCoordinates.longitude,
            payment_status: 'deposit_paid', order_status: 'confirmed' } };
    }

    async function confirmAndCreateOrder({ intentId, adminId, amount, bankTransactionCode, confirmationKey }) {
        if (!(await schemaReady())) throw failure(503, 'DEPOSIT_SCHEMA_NOT_READY', 'Thanh toán cọc chưa được bật hoặc schema chưa sẵn sàng.');
        if (!validId(intentId) || !validId(adminId)) throw failure(400, 'INVALID_ID', 'Khoản cọc không hợp lệ.');
        const amountCents = cents(amount);
        const transaction = trimRequired(bankTransactionCode, 120);
        const key = typeof confirmationKey === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(confirmationKey) ? confirmationKey : null;
        if (!transaction || !key || amountCents <= 0n) throw failure(400, 'INVALID_CONFIRMATION', 'Cần mã giao dịch ngân hàng, mã xác nhận và số tiền hợp lệ.');
        return withTransaction(async ({ query, connection }) => {
            const [adminRows] = await query("SELECT id,role,status FROM users WHERE id=? LIMIT 1 FOR UPDATE", [adminId]);
            if (!adminRows[0] || adminRows[0].role !== 'admin' || adminRows[0].status !== 'active') throw failure(403, 'ADMIN_REQUIRED', 'Tài khoản không có quyền xác nhận khoản cọc.');
            const [unlockedIntents] = await query('SELECT * FROM handmade_deposit_intents WHERE id=? LIMIT 1', [intentId]);
            const unlockedIntent = unlockedIntents[0];
            if (!unlockedIntent) throw failure(404, 'INTENT_NOT_FOUND', 'Không tìm thấy khoản cọc.');
            const [requestRows] = await query('SELECT id,user_id,status,title,request_code FROM custom_requests WHERE id=? AND user_id=? LIMIT 1 FOR UPDATE', [unlockedIntent.custom_request_id, unlockedIntent.customer_id]);
            const request = requestRows[0];
            if (!request) throw failure(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu handmade.');
            const [quoteRows] = await query(`SELECT id,custom_request_id,quotation_code,unit_price,quantity,shipping_fee,total_amount,status,confirmed_at
                FROM quotations WHERE id=? AND custom_request_id=? LIMIT 1 FOR UPDATE`, [unlockedIntent.quotation_id, unlockedIntent.custom_request_id]);
            const quote = quoteRows[0];
            const [intents] = await query('SELECT * FROM handmade_deposit_intents WHERE id=? LIMIT 1 FOR UPDATE', [intentId]);
            const intent = intents[0];
            if (intent.status === 'confirmed') {
                if (intent.confirmation_source !== 'manual' || intent.bank_transaction_code !== transaction || intent.confirmation_key !== key
                    || cents(intent.deposit_amount) !== amountCents || !intent.order_id || !intent.payment_id) {
                    throw conflict('CONFIRMATION_REPLAY_MISMATCH', 'Khoản cọc đã được xác nhận bằng thông tin khác.');
                }
                return { replayed: true, intent, order: { id: intent.order_id } };
            }
            if (intent.status !== 'pending' || request.status !== 'quotation_confirmed') throw conflict('INTENT_NOT_PENDING', 'Khoản cọc không còn ở trạng thái chờ xác nhận.');
            if (cents(intent.deposit_amount) !== amountCents) throw conflict('DEPOSIT_AMOUNT_MISMATCH', 'Số tiền xác nhận không khớp chính xác với tiền cọc.');
            const amounts = normalizeQuote(quote);
            if (String(quote.id) !== String(intent.quotation_id) || amounts.subtotal !== intent.subtotal_snapshot
                || amounts.shipping !== intent.shipping_fee_snapshot || amounts.total !== intent.total_snapshot || amounts.deposit !== intent.deposit_amount) {
                throw conflict('QUOTE_SNAPSHOT_MISMATCH', 'Báo giá đã thay đổi so với khoản cọc; cần kiểm tra lại.');
            }
            return persistDepositOrder({ query, connection, intent, request, quote, amounts, actorId: adminId,
                confirmationKey: key, confirmationSource: 'manual', bankTransactionCode: transaction });
        });
    }

    async function sepaySchemaReady() {
        if (!await schemaReady()) return false;
        try {
            const [sourceColumns] = await pool.execute(`SELECT COLUMN_TYPE FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents' AND COLUMN_NAME = 'confirmation_source'`);
            const [checks] = await pool.execute(`SELECT CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS
                WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'chk_hdi_status_audit'`);
            const branches = String(checks[0]?.CHECK_CLAUSE || '').toLowerCase().replace(/`/g, '')
                .split(/\s+or\s+/).map(branch => branch.replace(/[\s()]/g, ''));
            const expectedSepayBranch = "status='confirmed'andconfirmation_source='sepay'andbank_transaction_codeisnotnullandconfirmation_keyisnotnullandconfirmed_atisnotnullandconfirmed_byisnullandorder_idisnotnullandpayment_idisnotnull";
            return sourceColumns.length === 1 && sourceColumns[0].COLUMN_TYPE === "enum('manual','simulation','sepay')"
                && branches.length === 5 && branches.includes(expectedSepayBranch);
        } catch { return false; }
    }

    // The webhook owns the outer transaction. This shares the same request/quote/intent
    // locks and order-creation routine as manual confirmation, without nesting a transaction.
    async function confirmSePayInTransaction({ connection, intentId, amount, bankTransactionCode, confirmationKey }) {
        if (!validId(intentId) || !/^\d{1,80}$/.test(String(bankTransactionCode || ''))
            || typeof confirmationKey !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(confirmationKey)) {
            throw conflict('SEPAY_DEPOSIT_REFERENCE_INVALID');
        }
        const query = (sql, values = []) => connection.execute(sql, values);
        const amountCents = cents(amount);
        const [unlockedRows] = await query('SELECT * FROM handmade_deposit_intents WHERE id=? LIMIT 1', [intentId]);
        const unlocked = unlockedRows[0];
        if (!unlocked) throw failure(404, 'DEPOSIT_INTENT_NOT_FOUND', 'Không tìm thấy khoản cọc.');
        const [requestRows] = await query('SELECT id,user_id,status,title,request_code FROM custom_requests WHERE id=? AND user_id=? LIMIT 1 FOR UPDATE',
            [unlocked.custom_request_id, unlocked.customer_id]);
        const request = requestRows[0];
        if (!request) throw conflict('DEPOSIT_REQUEST_NOT_FOUND');
        const [quoteRows] = await query(`SELECT id,custom_request_id,quotation_code,unit_price,quantity,shipping_fee,total_amount,status,confirmed_at
            FROM quotations WHERE id=? AND custom_request_id=? LIMIT 1 FOR UPDATE`, [unlocked.quotation_id, unlocked.custom_request_id]);
        const quote = quoteRows[0];
        const [intentRows] = await query('SELECT * FROM handmade_deposit_intents WHERE id=? LIMIT 1 FOR UPDATE', [intentId]);
        const intent = intentRows[0];
        if (!intent || intent.status === 'cancelled') throw conflict('DEPOSIT_INTENT_INACTIVE');
        if (intent.status === 'confirmed') {
            if (intent.confirmation_source === 'manual' && intent.bank_transaction_code === bankTransactionCode
                && cents(intent.deposit_amount) === amountCents && intent.order_id && intent.payment_id) {
                const [orders] = await query('SELECT id,order_code,custom_request_id,total_amount,subtotal,shipping_fee,payment_status,order_status FROM orders WHERE id=? AND custom_request_id=? LIMIT 1',
                    [intent.order_id, intent.custom_request_id]);
                const [payments] = await query('SELECT id,amount,status,payment_stage,paid_at FROM payments WHERE id=? AND order_id=? LIMIT 1', [intent.payment_id, intent.order_id]);
                if (orders[0] && payments[0]?.status === 'paid' && payments[0]?.payment_stage === 'deposit'
                    && payments[0].paid_at && cents(payments[0].amount) === amountCents) {
                    return { replayed: true, intent, order: orders[0], payment: payments[0] };
                }
            }
            throw conflict('DEPOSIT_ALREADY_CONFIRMED');
        }
        if (intent.status !== 'pending' || request.status !== 'quotation_confirmed') throw conflict('DEPOSIT_NOT_ELIGIBLE');
        if (cents(intent.deposit_amount) !== amountCents) throw conflict('DEPOSIT_AMOUNT_MISMATCH');
        const amounts = normalizeQuote(quote);
        if (String(quote.id) !== String(intent.quotation_id) || amounts.subtotal !== intent.subtotal_snapshot
            || amounts.shipping !== intent.shipping_fee_snapshot || amounts.total !== intent.total_snapshot
            || amounts.deposit !== intent.deposit_amount) throw conflict('QUOTE_SNAPSHOT_MISMATCH');
        return persistDepositOrder({ query, connection, intent, request, quote, amounts, actorId: null,
            confirmationKey, confirmationSource: 'sepay', bankTransactionCode });
    }

    async function simulateAndCreateOrder({ requestId, customerId }) {
        if (!(await schemaReady())) throw failure(503, 'DEPOSIT_SCHEMA_NOT_READY', 'Thanh toán cọc chưa được bật hoặc schema chưa sẵn sàng.');
        if (!validId(requestId) || !validId(customerId)) throw failure(400, 'INVALID_ID', 'Yêu cầu không hợp lệ.');
        const simulation = resolveManualTransferSimulation(env);
        if (!simulation.selected) throw failure(403, 'SIMULATION_DISABLED', 'Xác nhận mô phỏng hiện không khả dụng.');
        const key = newConfirmationKey();
        return withTransaction(async ({ query, connection }) => {
            await requireSimulationDatabase(connection, simulation.databaseName);
            const [customerRows] = await query('SELECT id,role,status FROM users WHERE id=? LIMIT 1 FOR UPDATE', [customerId]);
            if (!customerRows[0] || customerRows[0].role !== 'customer' || customerRows[0].status !== 'active') throw failure(403, 'CUSTOMER_REQUIRED', 'Tài khoản khách hàng không được phép xác nhận khoản cọc.');
            const systemUser = await requireSimulationSystemUser(connection, simulation.systemUserId);
            const [requestRows] = await query('SELECT id,user_id,status,title,request_code FROM custom_requests WHERE id=? AND user_id=? LIMIT 1 FOR UPDATE', [requestId, customerId]);
            const request = requestRows[0];
            if (!request) throw failure(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu handmade.');

            const [unlockedIntents] = await query(`SELECT * FROM handmade_deposit_intents WHERE custom_request_id=? AND customer_id=?
                AND status<>'cancelled' ORDER BY id DESC LIMIT 1`, [requestId, customerId]);
            const unlockedIntent = unlockedIntents[0];
            if (!unlockedIntent) throw failure(404, 'DEPOSIT_INTENT_NOT_FOUND', 'Chưa có thông tin đặt cọc cho yêu cầu này.');
            const [quoteRows] = await query(`SELECT id,custom_request_id,quotation_code,unit_price,quantity,shipping_fee,total_amount,status,confirmed_at
                FROM quotations WHERE id=? AND custom_request_id=? LIMIT 1 FOR UPDATE`, [unlockedIntent.quotation_id, requestId]);
            const quote = quoteRows[0];
            const [lockedIntents] = await query('SELECT * FROM handmade_deposit_intents WHERE id=? LIMIT 1 FOR UPDATE', [unlockedIntent.id]);
            const intent = lockedIntents[0];
            if (!intent || String(intent.customer_id) !== String(customerId) || String(intent.custom_request_id) !== String(requestId)) {
                throw failure(404, 'DEPOSIT_INTENT_NOT_FOUND', 'Chưa có thông tin đặt cọc cho yêu cầu này.');
            }
            const checkedAmounts = normalizeQuote(quote);
            if (String(quote?.id) !== String(intent.quotation_id) || checkedAmounts.subtotal !== intent.subtotal_snapshot
                || checkedAmounts.shipping !== intent.shipping_fee_snapshot || checkedAmounts.total !== intent.total_snapshot
                || checkedAmounts.deposit !== intent.deposit_amount) {
                throw conflict('QUOTE_SNAPSHOT_MISMATCH', 'Báo giá đã thay đổi so với khoản cọc; cần kiểm tra lại.');
            }
            if (intent.status === 'confirmed' && intent.confirmation_source === 'simulation' && intent.order_id && intent.payment_id) {
                const [orders] = await query(`SELECT id,order_code,custom_request_id,total_amount,subtotal,shipping_fee,payment_status,order_status
                    FROM orders WHERE id=? AND custom_request_id=? AND user_id=? LIMIT 1`, [intent.order_id, requestId, customerId]);
                const order = orders[0];
                const [payments] = await query(`SELECT id,amount,status,payment_stage FROM payments WHERE id=? AND order_id=? LIMIT 1`, [intent.payment_id, intent.order_id]);
                if (!order || !payments[0] || payments[0].status !== 'paid' || payments[0].payment_stage !== 'deposit'
                    || order.payment_status !== 'deposit_paid' || cents(order.total_amount) !== cents(intent.total_snapshot)
                    || cents(order.subtotal) !== cents(intent.subtotal_snapshot) || cents(order.shipping_fee) !== cents(intent.shipping_fee_snapshot)) {
                    throw conflict('SIMULATION_REPLAY_MISMATCH', 'Không thể xác minh trạng thái khoản cọc đã xác nhận.');
                }
                const amountCents = cents(intent.deposit_amount);
                if (cents(payments[0].amount) !== amountCents) throw conflict('SIMULATION_REPLAY_MISMATCH', 'Số tiền cọc đã ghi nhận không khớp.');
                return { replayed: true, simulated: true, intent, order: { ...order, deposit_amount: intent.deposit_amount,
                    remaining_amount: decimal(cents(order.total_amount) - amountCents) } };
            }
            if (intent.status !== 'pending' || request.status !== 'quotation_confirmed') throw conflict('INTENT_NOT_PENDING', 'Khoản cọc không còn ở trạng thái chờ xác nhận.');
            return { ...await persistDepositOrder({ query, connection, intent, request, quote, amounts: checkedAmounts,
                actorId: systemUser.id, confirmationKey: key, confirmationSource: 'simulation', bankTransactionCode: null }), simulated: true };
        });
    }

    return { enabledBy: () => enabledBy(env), schemaReady, sepaySchemaReady, confirmSePayInTransaction, coordinatesReady: () => deliveryCoordinateCapability(pool),
        simulationMode: () => resolveManualTransferSimulation(env), createOrGet, getCustomerIntent, getAdminIntent,
        confirmAndCreateOrder, simulateAndCreateOrder };
}

module.exports = { createHandmadeDepositIntentService, normalizeQuote, enabledBy, makeQrReference, makeConfirmationKey };
