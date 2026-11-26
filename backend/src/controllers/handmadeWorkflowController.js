const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const db = require('../config/database');
const activation = require('../services/handmadeActivation');
const { requirePaymentSchema } = require('../services/paymentService');
const { activeStatuses, priceProposal, receiptToken } = require('../utils/handmadeWorkflow');
const uploadRoot = require('../config/uploadRoot');
const { validateImageContent } = require('../utils/imageValidation');
const { createHandmadeCloudflareImageService, MAX_PROMPT_LENGTH } = require('../services/handmadeCloudflareImageService');
const cloudflareImageService = createHandmadeCloudflareImageService();

const fail = (status, message) => Object.assign(new Error(message), { status });
const clean = (value, limit = 2000) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const aiBatchLimit = () => { const value = Number(process.env.HANDMADE_AI_MAX_BATCHES_PER_REQUEST || 1); return Number.isInteger(value) && value >= 1 ? Math.min(value, 3) : 1; };
const requireSchema = async () => activation.assertCombinedWriteAllowed();
const getRequest = async (connection, id, user, lock = false) => {
    const [rows] = await connection.execute(`SELECT * FROM custom_requests WHERE id = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [id]);
    const request = rows[0];
    if (!request || (user.role !== 'admin' && Number(request.user_id) !== Number(user.id))) throw fail(404, 'Không tìm thấy yêu cầu Handmade.');
    return request;
};
const ensureEditable = async (connection, request) => {
    if (!activeStatuses.includes(request.status)) throw fail(409, 'Yêu cầu đã kết thúc hoặc đã được xác nhận.');
    const [orders] = await connection.execute('SELECT id FROM orders WHERE custom_request_id = ? LIMIT 1', [request.id]);
    if (orders.length) throw fail(409, 'Yêu cầu đã có đơn hàng.');
};
const sendError = (res, error) => {
    if (!error.status) console.error('Handmade workflow:', error.code || error.message);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Không thể xử lý yêu cầu. Vui lòng thử lại.' });
};
const proposalSelect = `SELECT hp.*, q.quotation_code, q.unit_price, q.quantity, q.shipping_fee,
    q.total_amount, q.note, q.status AS quotation_status, ds.image_url, ds.note AS design_note
    FROM handmade_proposals hp JOIN quotations q ON q.id = hp.quotation_id
    JOIN design_samples ds ON ds.id = hp.design_sample_id`;

async function getWorkflow(req, res) {
    try {
        const request = await getRequest(db, req.params.id, req.user);
        const access = await activation.resolveHandmadeAccess(db, request, req.user);
        return res.json({ success: true, data: { ...access, proposals: [], options: [] } });
    } catch (error) { return sendError(res, error); }
}

async function sendProposal(req, res) {
    const connection = await db.getConnection();
    let committed = false;
    try {
        await requireSchema();
        let price;
        try { price = priceProposal(req.body); } catch { throw fail(400, 'Đơn giá, số lượng hoặc phí giao hàng không hợp lệ.'); }
        const days = Number(req.body.completion_days);
        if (!Number.isInteger(days) || days < 1 || days > 365) throw fail(400, 'Thời gian hoàn thiện từ 1 đến 365 ngày.');
        await connection.beginTransaction();
        const request = await getRequest(connection, req.params.id, req.user, true);
        await ensureEditable(connection, request);
        let imageUrl;
        let aiOptionId = null;
        if (req.file) imageUrl = `/uploads/design-samples/${req.file.filename}`;
        else if (req.body.ai_option_id) {
            const [options] = await connection.execute(`SELECT ao.id, ao.image_url FROM handmade_ai_options ao
                JOIN handmade_ai_batches b ON b.id = ao.batch_id WHERE ao.id = ? AND b.custom_request_id = ?
                AND b.status = 'ready' AND ao.selected_at IS NOT NULL`, [req.body.ai_option_id, request.id]);
            if (!options.length) throw fail(400, 'Vui lòng chọn đúng mẫu AI khách đã chọn.');
            imageUrl = options[0].image_url;
            aiOptionId = options[0].id;
        } else if (req.body.sample_id) {
            const [samples] = await connection.execute('SELECT image_url FROM design_samples WHERE id = ? AND custom_request_id = ?', [req.body.sample_id, request.id]);
            if (!samples.length) throw fail(400, 'Mẫu không thuộc yêu cầu này.');
            imageUrl = samples[0].image_url;
        } else throw fail(400, 'Vui lòng tải ảnh mẫu hoặc chọn mẫu đã có.');
        const [versions] = await connection.execute('SELECT COALESCE(MAX(version),0)+1 AS version FROM design_samples WHERE custom_request_id = ?', [request.id]);
        const [sample] = await connection.execute(`INSERT INTO design_samples (custom_request_id, version, image_url, note, status, created_by)
            VALUES (?, ?, ?, ?, 'pending', ?)`, [request.id, versions[0].version, imageUrl, clean(req.body.design_note), req.user.id]);
        await connection.execute("UPDATE handmade_proposals SET status = 'superseded' WHERE custom_request_id = ? AND status IN ('sent','revision_requested')", [request.id]);
        await connection.execute("UPDATE quotations SET status = 'cancelled' WHERE custom_request_id = ? AND status IN ('sent','adjustment_requested')", [request.id]);
        const [quote] = await connection.execute(`INSERT INTO quotations (custom_request_id, quotation_code, unit_price, quantity, shipping_fee, total_amount, note, status, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?)`, [request.id, `TMP-${receiptToken()}`, price.unitPrice, price.quantity, price.shipping, price.total, clean(req.body.note), req.user.id]);
        await connection.execute('UPDATE quotations SET quotation_code = ? WHERE id = ?', [`BG${String(quote.insertId).padStart(6, '0')}`, quote.insertId]);
        await connection.execute(`INSERT INTO handmade_proposals (custom_request_id, quotation_id, design_sample_id, ai_option_id, completion_days, confirmation_token)
            VALUES (?, ?, ?, ?, ?, ?)`, [request.id, quote.insertId, sample.insertId, aiOptionId, days, receiptToken()]);
        await connection.execute("UPDATE custom_requests SET status = 'waiting_quotation' WHERE id = ?", [request.id]);
        await connection.commit(); committed = true;
        return res.status(201).json({ success: true, message: 'Đã gửi mẫu và báo giá cho khách.' });
    } catch (error) {
        await connection.rollback();
        if (req.file && !committed) await fs.unlink(req.file.path).catch(() => {});
        return sendError(res, error);
    } finally { connection.release(); }
}

async function confirmAndOrder(req, res) {
    const connection = await db.getConnection();
    try {
        await requirePaymentSchema(connection);
        await requireSchema();
        if (req.user.role !== 'customer') throw fail(403, 'Chỉ khách hàng được xác nhận đặt hàng.');
        const name = clean(req.body.receiver_name, 150);
        const phone = clean(req.body.receiver_phone, 30);
        const address = clean(req.body.shipping_address, 1500);
        if (!name || !/^\+?[0-9\s.-]{8,20}$/.test(phone) || !address || req.body.accept_terms !== true) throw fail(400, 'Vui lòng nhập đủ thông tin nhận hàng và đồng ý điều kiện đặt cọc.');
        await connection.beginTransaction();
        const request = await getRequest(connection, req.params.id, req.user, true);
        const [rows] = await connection.execute(`${proposalSelect} WHERE hp.id = ? AND hp.custom_request_id = ?`, [req.params.proposalId, request.id]);
        const proposal = rows[0];
        if (!proposal || proposal.confirmation_token !== req.body.confirmation_token) throw fail(409, 'Mẫu hoặc báo giá không còn hợp lệ. Vui lòng tải lại.');
        if (proposal.status === 'confirmed' && proposal.order_id) {
            await connection.rollback();
            return res.json({ success: true, data: { id: proposal.order_id }, message: 'Đơn hàng đã được tạo trước đó.' });
        }
        await ensureEditable(connection, request);
        const [latest] = await connection.execute('SELECT id FROM handmade_proposals WHERE custom_request_id = ? ORDER BY id DESC LIMIT 1', [request.id]);
        if (Number(latest[0]?.id) !== Number(proposal.id) || proposal.status !== 'sent' || proposal.quotation_status !== 'sent' || request.status !== 'waiting_quotation') throw fail(409, 'Shop đã cập nhật đề xuất. Vui lòng xem phiên bản mới nhất.');
        const price = priceProposal(proposal);
        const [order] = await connection.execute(`INSERT INTO orders (user_id, custom_request_id, order_code, receiver_name, receiver_phone, shipping_address,
            subtotal, shipping_fee, total_amount, payment_method, payment_status, order_status, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'bank_transfer', 'pending', 'pending', ?)`,
        [req.user.id, request.id, `TMP-${receiptToken()}`, name, phone, address, price.subtotal, price.shipping, price.total,
            `Yêu cầu ${request.request_code}; báo giá ${proposal.quotation_code}; mẫu #${proposal.design_sample_id}; hoàn thiện dự kiến ${proposal.completion_days} ngày sau khi nhận cọc. Cọc 50% tiền hàng: ${price.deposit}đ.`]);
        const code = `DH${String(order.insertId).padStart(6, '0')}`;
        await connection.execute('UPDATE orders SET order_code = ? WHERE id = ?', [code, order.insertId]);
        await connection.execute('INSERT INTO order_items (order_id, product_id, product_name, price, quantity, subtotal) VALUES (?, NULL, ?, ?, ?, ?)', [order.insertId, request.title, price.unitPrice, price.quantity, price.subtotal]);
        await connection.execute("INSERT INTO payments (order_id, payment_method, amount, status, payment_stage) VALUES (?, 'bank_transfer', ?, 'pending', 'deposit')", [order.insertId, price.deposit]);
        await connection.execute("UPDATE quotations SET status = 'confirmed', confirmed_at = NOW() WHERE id = ?", [proposal.quotation_id]);
        await connection.execute("UPDATE design_samples SET status = 'approved' WHERE id = ?", [proposal.design_sample_id]);
        await connection.execute("UPDATE handmade_proposals SET status = 'confirmed', order_id = ?, confirmed_at = NOW() WHERE id = ?", [order.insertId, proposal.id]);
        await connection.execute("UPDATE custom_requests SET status = 'converted_to_order' WHERE id = ?", [request.id]);
        await connection.commit();
        return res.status(201).json({ success: true, data: { id: order.insertId, order_code: code }, message: 'Đã xác nhận mẫu và tạo đơn hàng.' });
    } catch (error) { await connection.rollback(); return sendError(res, error); }
    finally { connection.release(); }
}

async function reviseProposal(req, res) {
    const connection = await db.getConnection();
    try {
        await requireSchema();
        if (req.user.role !== 'customer') throw fail(403, 'Chỉ khách hàng được gửi chỉnh sửa.');
        const note = clean(req.body.content);
        if (!note) throw fail(400, 'Vui lòng nhập nội dung cần chỉnh sửa.');
        await connection.beginTransaction();
        const request = await getRequest(connection, req.params.id, req.user, true);
        await ensureEditable(connection, request);
        const [rows] = await connection.execute('SELECT * FROM handmade_proposals WHERE custom_request_id = ? ORDER BY id DESC LIMIT 1', [request.id]);
        const proposal = rows[0];
        if (!proposal || Number(proposal.id) !== Number(req.params.proposalId) || proposal.status !== 'sent' || request.status !== 'waiting_quotation') throw fail(409, 'Đề xuất đã được xử lý.');
        await connection.execute("UPDATE handmade_proposals SET status = 'revision_requested', revision_note = ? WHERE id = ?", [note, proposal.id]);
        await connection.execute("UPDATE quotations SET status = 'adjustment_requested', adjustment_note = ?, adjustment_requested_at = NOW() WHERE id = ?", [note, proposal.quotation_id]);
        await connection.execute('INSERT INTO design_revisions (design_sample_id, customer_id, content) VALUES (?, ?, ?)', [proposal.design_sample_id, req.user.id, note]);
        await connection.execute("UPDATE design_samples SET status = 'revision_requested' WHERE id = ?", [proposal.design_sample_id]);
        await connection.execute("UPDATE custom_requests SET status = 'quotation_adjustment_requested' WHERE id = ?", [request.id]);
        await connection.commit();
        return res.json({ success: true, message: 'Đã gửi nội dung chỉnh sửa cho shop.' });
    } catch (error) { await connection.rollback(); return sendError(res, error); }
    finally { connection.release(); }
}

async function generateAiOptions(req, res) {
    if (process.env.HANDMADE_AI_ENABLED !== 'true') return res.status(403).json({ success: false, code: 'AI_GENERATION_DISABLED', message: 'Tạo ảnh AI đang tắt. Chưa có yêu cầu nào được gửi tới dịch vụ.' });
    if (process.env.HANDMADE_AI_PROVIDER !== 'cloudflare-workers-ai') return res.status(503).json({ success: false, code: 'AI_PROVIDER_NOT_CONFIGURED', message: 'Chưa cấu hình Cloudflare Workers AI làm dịch vụ tạo ảnh.' });
    if (process.env.HANDMADE_AI_QUOTA_APPROVED !== 'true') return res.status(403).json({ success: false, code: 'AI_QUOTA_APPROVAL_REQUIRED', message: 'Chưa bật quyền dùng hạn mức Cloudflare Workers AI.' });
    if (!/^[a-f\d]{32}$/i.test(String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim()) || !String(process.env.CLOUDFLARE_API_TOKEN || '').trim()) return res.status(503).json({ success: false, code: 'AI_CLOUDFLARE_CONFIG_REQUIRED', message: 'Cấu hình Cloudflare Workers AI chưa đầy đủ trên máy chủ.' });
    const connection = await db.getConnection();
    let batchId;
    const files = [];
    try {
        await requireSchema();
        if (req.user.role !== 'customer') throw fail(403, 'Chỉ khách hàng được tạo gợi ý.');
        await connection.beginTransaction();
        const request = await getRequest(connection, req.params.id, req.user, true);
        await ensureEditable(connection, request);
        if (['waiting_quotation', 'quotation_adjustment_requested', 'design_approved'].includes(request.status)) throw fail(409, 'Shop đang xử lý mẫu hoặc báo giá. Vui lòng trao đổi với shop.');
        const [batches] = await connection.execute('SELECT id, status FROM handmade_ai_batches WHERE custom_request_id = ?', [request.id]);
        if (batches.some((b) => b.status === 'generating') || batches.length >= aiBatchLimit()) throw fail(409, `Yêu cầu đã đạt giới hạn ${aiBatchLimit()} lượt tạo ảnh AI. Vui lòng trao đổi với shop.`);
        const prompt = `Product concept photograph of one realistically hand-crocheted item, visible yarn texture, neutral background, no text. Create an original feasible design. Product: ${request.product_type}. Idea: ${request.description}. Colors: ${request.color}. Size: ${request.size}. Produce a distinct design option.`.slice(0, MAX_PROMPT_LENGTH);
        const [batch] = await connection.execute('INSERT INTO handmade_ai_batches (custom_request_id, prompt) VALUES (?, ?)', [request.id, prompt]);
        batchId = batch.insertId;
        await connection.commit();
        const referenceFiles = [];
        const [referenceRows] = await connection.execute('SELECT image_url FROM custom_request_images WHERE custom_request_id = ? ORDER BY id LIMIT 5', [request.id]);
        const referenceDirectory = path.resolve(uploadRoot, 'custom-requests');
        for (const row of referenceRows) {
            const imageUrl = String(row.image_url || '').replaceAll('\\', '/');
            if (!imageUrl.startsWith('/uploads/custom-requests/')) continue;
            const candidate = path.resolve(referenceDirectory, path.basename(imageUrl));
            if (!candidate.startsWith(`${referenceDirectory}${path.sep}`)) continue;
            const actual = await fs.realpath(candidate).catch(() => null);
            if (!actual || !actual.startsWith(`${referenceDirectory}${path.sep}`)) continue;
            const extension = path.extname(actual).toLowerCase();
            const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[extension];
            if (!mime) continue;
            const buffer = await fs.readFile(actual);
            if (!validateImageContent(buffer, mime, `reference${extension}`)) continue;
            referenceFiles.push({ buffer, originalname: path.basename(actual), mimetype: mime });
            break;
        }
        const result = await cloudflareImageService.generate({ prompt, referenceFiles, count: 3 });
        const folder = path.join(__dirname, '../../uploads/design-samples');
        await fs.mkdir(folder, { recursive: true });
        for (const item of result.items) {
            const filename = `ai-${crypto.randomUUID()}${item.ext}`;
            const file = path.join(folder, filename);
            await fs.writeFile(file, item.buffer, { flag: 'wx' });
            files.push({ file, url: `/uploads/design-samples/${filename}` });
        }
        await connection.beginTransaction();
        const current = await getRequest(connection, req.params.id, req.user, true);
        await ensureEditable(connection, current);
        if (['waiting_quotation', 'quotation_adjustment_requested', 'design_approved'].includes(current.status)) throw fail(409, 'Yêu cầu đã thay đổi trong khi tạo ảnh.');
        for (const file of files) await connection.execute('INSERT INTO handmade_ai_options (batch_id, image_url) VALUES (?, ?)', [batchId, file.url]);
        await connection.execute("UPDATE handmade_ai_batches SET status = 'ready' WHERE id = ?", [batchId]);
        await connection.commit();
        return res.status(201).json({ success: true, message: result.partial ? `Đã tạo ${files.length} mẫu trước khi quota dừng. Bạn vẫn có thể chọn một mẫu.` : 'Đã tạo mẫu gợi ý. Hãy chọn một mẫu để shop xác nhận.', data: { generated_count: files.length, partial: result.partial } });
    } catch (error) {
        await connection.rollback();
        if (batchId) await connection.execute("UPDATE handmade_ai_batches SET status = 'failed' WHERE id = ?", [batchId]).catch(() => {});
        await Promise.all(files.map(({ file }) => fs.unlink(file).catch(() => {})));
        return sendError(res, error);
    } finally { connection.release(); }
}

async function selectAiOption(req, res) {
    const connection = await db.getConnection();
    try {
        await requireSchema();
        if (req.user.role !== 'customer') throw fail(403, 'Chỉ khách hàng được chọn mẫu.');
        await connection.beginTransaction();
        const request = await getRequest(connection, req.params.id, req.user, true);
        await ensureEditable(connection, request);
        if (request.status === 'waiting_quotation') throw fail(409, 'Hãy yêu cầu chỉnh sửa báo giá trước khi đổi mẫu.');
        const [options] = await connection.execute(`SELECT ao.id FROM handmade_ai_options ao JOIN handmade_ai_batches b ON b.id = ao.batch_id
            WHERE ao.id = ? AND b.custom_request_id = ? AND b.status = 'ready'`, [req.params.optionId, request.id]);
        if (!options.length) throw fail(404, 'Không tìm thấy mẫu.');
        await connection.execute(`UPDATE handmade_ai_options ao JOIN handmade_ai_batches b ON b.id = ao.batch_id SET ao.selected_at = NULL WHERE b.custom_request_id = ?`, [request.id]);
        await connection.execute('UPDATE handmade_ai_options SET selected_at = NOW() WHERE id = ?', [options[0].id]);
        await connection.execute("UPDATE custom_requests SET status = 'accepted' WHERE id = ?", [request.id]);
        await connection.commit();
        return res.json({ success: true, message: 'Đã chọn mẫu. Shop sẽ xác nhận và gửi báo giá chính thức.' });
    } catch (error) { await connection.rollback(); return sendError(res, error); }
    finally { connection.release(); }
}

function createLegacyGuard({ db: guardDb = db } = {}) {
    return async function legacyGuard(req, res, next) {
        try {
            const request = await getRequest(guardDb, req.params.id || req.params.requestId, req.user);
            const access = await activation.resolveHandmadeAccess(guardDb, request, req.user);
            if (access.mode !== 'legacy' || !access.legacy_allowed) throw fail(409, access.message);
            return next();
        } catch (error) { return sendError(res, error); }
    };
}
const legacyGuard = createLegacyGuard();
async function inactiveWriteGuard(req, res) {
    try { await requireSchema(); } catch (error) { return sendError(res, error); }
    return res.status(503).json({ success: false, code: 'HANDMADE_V2_WRITES_DISABLED', message: 'Chức năng này hiện chưa sẵn sàng.' });
}
module.exports = { getWorkflow, sendProposal, confirmAndOrder, reviseProposal, generateAiOptions, selectAiOption, legacyGuard, createLegacyGuard, inactiveWriteGuard };
