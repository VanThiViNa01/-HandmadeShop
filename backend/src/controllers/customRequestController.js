const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const db = require("../config/database");
const { parseVndCents, formatVndCents } = require("../utils/vndMoney");
const uploadRoot = require('../config/uploadRoot');
const aiPreviewStore = require('../services/handmadeAiPreviewStore');
const { createForUser, notifyAdmins } = require('../services/notificationService');

const statusLabels = {
    pending: "Chờ tiếp nhận",
    need_more_info: "Cần bổ sung thông tin",
    accepted: "Đã tiếp nhận",
    discussing: "Đang trao đổi",
    designing: "Đang thiết kế mẫu",
    waiting_design_approval: "Chờ khách duyệt mẫu",
    revision_requested: "Yêu cầu chỉnh sửa",
    design_approved: "Đã duyệt mẫu",
    waiting_quotation: "Chờ xác nhận báo giá",
    quotation_adjustment_requested: "Khách yêu cầu điều chỉnh báo giá",
    quotation_confirmed: "Đã xác nhận báo giá",
    converted_to_order: "Đã chuyển thành đơn hàng",
    rejected: "Đã từ chối",
    cancelled: "Đã hủy"
};

const allowedProductTypes = [
    "Thú len",
    "Móc khóa len",
    "Hoa len",
    "Túi len",
    "Đồ trang trí len",
    "Phụ kiện len"
];

const adminAllowedStatuses = ["accepted", "need_more_info", "rejected"];
const terminalRequestStatuses = ["rejected", "cancelled", "converted_to_order"];
const customerCancelableStatuses = [
    "pending",
    "need_more_info",
    "accepted",
    "discussing",
    "designing",
    "waiting_design_approval",
    "revision_requested",
    "design_approved",
    "waiting_quotation",
    "quotation_adjustment_requested"
];

const quotationStatusLabels = {
    sent: "Chờ xác nhận báo giá",
    adjustment_requested: "Yêu cầu điều chỉnh báo giá",
    confirmed: "Đã xác nhận báo giá",
    rejected: "Đã từ chối báo giá",
    cancelled: "Đã hủy báo giá"
};

const getImageUrl = (file) => `/uploads/custom-requests/${file.filename}`;

const removeUploadedFiles = (files = []) => {
    files.forEach((file) => {
        fs.unlink(file.path, () => {});
    });
};

const mapRequestRow = (row) => ({
    ...row,
    status_label: statusLabels[row.status] || row.status
});

const mapQuotationRow = (row) => {
    if (!row) return null;
    const completionMatch = row.design_sample_id == null ? null : row.note?.match(/^Thời gian hoàn thành dự kiến: (\d+) ngày\.$/m);
    const displayNote = completionMatch ? row.note.replace(completionMatch[0], '').trim() : row.note;
    return {
        ...row,
        note: displayNote || null,
        status_label: quotationStatusLabels[row.status] || row.status,
        subtotal: Number(row.unit_price) * Number(row.quantity),
        completion_days: Number(completionMatch?.[1]) || null
    };
};

let hasCombinedQuotationLinkCache;
const hasCombinedQuotationLink = async () => {
    if (hasCombinedQuotationLinkCache === undefined) {
        const [rows] = await db.execute(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'quotations' AND COLUMN_NAME = 'design_sample_id' LIMIT 1`);
        hasCombinedQuotationLinkCache = rows.length === 1;
    }
    return hasCombinedQuotationLinkCache;
};

const loadLatestQuotation = async (requestId) => {
    const sampleLinkColumn = await hasCombinedQuotationLink() ? 'q.design_sample_id' : 'NULL AS design_sample_id';
    const [quotations] = await db.execute(
        `SELECT q.id, q.custom_request_id, ${sampleLinkColumn}, q.quotation_code, q.unit_price,
                q.quantity, q.shipping_fee, q.total_amount, q.note, q.status,
                q.adjustment_note, q.adjustment_requested_at, q.confirmed_at,
                q.rejection_reason, q.rejected_at,
                q.created_by, q.created_at, q.updated_at,
                u.full_name AS created_by_name
         FROM quotations q
         JOIN users u ON u.id = q.created_by
         WHERE q.custom_request_id = ?
         ORDER BY q.id DESC
         LIMIT 1`,
        [requestId]
    );

    return mapQuotationRow(quotations[0] || null);
};

const loadQuotationHistory = async (requestId) => {
    const sampleLinkColumn = await hasCombinedQuotationLink() ? 'q.design_sample_id' : 'NULL AS design_sample_id';
    const [quotations] = await db.execute(
        `SELECT q.id, q.custom_request_id, ${sampleLinkColumn}, q.quotation_code, q.unit_price,
                q.quantity, q.shipping_fee, q.total_amount, q.note, q.status,
                q.adjustment_note, q.adjustment_requested_at, q.confirmed_at,
                q.rejection_reason, q.rejected_at,
                q.created_by, q.created_at, q.updated_at,
                u.full_name AS created_by_name
         FROM quotations q
         JOIN users u ON u.id = q.created_by
         WHERE q.custom_request_id = ?
         ORDER BY q.id DESC`,
        [requestId]
    );

    return quotations.map(mapQuotationRow);
};


const loadCustomRequestOrder = async (requestId) => {
    const [orders] = await db.execute(
        `SELECT id, order_code, order_status, total_amount, created_at,
                cancel_request_status, cancel_request_reason, cancel_requested_at,
                cancel_request_decision_note, cancel_request_decided_at
         FROM orders
         WHERE custom_request_id = ?
         LIMIT 1`,
        [requestId]
    );

    return orders[0] || null;
};
const loadRequestImages = async (requestId) => {
    const [images] = await db.execute(
        `SELECT id, image_url, created_at
         FROM custom_request_images
         WHERE custom_request_id = ?
         ORDER BY id ASC`,
        [requestId]
    );

    return images;
};

const canAccessCustomRequest = async (requestId, user) => {
    const [requests] = await db.execute(
        `SELECT id, user_id, status
         FROM custom_requests
         WHERE id = ?
         LIMIT 1`,
        [requestId]
    );

    if (requests.length === 0) {
        return null;
    }

    const request = requests[0];

    if (user.role !== "admin" && Number(request.user_id) !== Number(user.id)) {
        return null;
    }

    return request;
};

const mapMessageRow = (row) => ({
    id: row.id,
    custom_request_id: row.custom_request_id,
    sender_id: row.sender_id,
    message: row.message,
    created_at: row.created_at,
    sender_name: row.sender_name,
    sender_role: row.sender_role,
    sender_label: row.sender_role === "admin" ? "Cửa hàng" : "Khách hàng"
});

const validateCustomerPayload = (body) => {
    const quantity = Number(body.quantity);
    const budget = body.expected_budget === "" || body.expected_budget === undefined
        ? null
        : Number(body.expected_budget);

    if (!body.product_type || !allowedProductTypes.includes(body.product_type)) {
        return "Vui lòng chọn loại sản phẩm hợp lệ";
    }

    if (!body.title || !body.title.trim()) {
        return "Tiêu đề yêu cầu không được để trống";
    }

    if (!body.description || !body.description.trim()) {
        return "Mô tả ý tưởng không được để trống";
    }

    if (!body.color || !body.color.trim()) {
        return "Màu sắc mong muốn không được để trống";
    }

    if (!body.size || !body.size.trim()) {
        return "Kích thước không được để trống";
    }

    if (!Number.isInteger(quantity) || quantity < 1) {
        return "Số lượng phải lớn hơn hoặc bằng 1";
    }

    if (budget !== null && (Number.isNaN(budget) || budget < 0)) {
        return "Ngân sách dự kiến không hợp lệ";
    }

    return null;
};

const createCustomRequest = async (req, res) => {
    const connection = await db.getConnection();
    let generatedImagePath = null;
    let selectedPreviewId = null;
    let committed = false;

    try {
        const validationError = validateCustomerPayload(req.body);

        if (validationError) {
            removeUploadedFiles(req.files);
            return res.status(400).json({
                success: false,
                message: validationError
            });
        }

        const payload = {
            user_id: req.user.id,
            product_type: req.body.product_type,
            title: req.body.title.trim(),
            description: req.body.description.trim(),
            color: req.body.color.trim(),
            size: req.body.size.trim(),
            quantity: Number(req.body.quantity),
            expected_budget: req.body.expected_budget ? Number(req.body.expected_budget) : null,
            desired_date: req.body.desired_date || null
        };

        const hasPreviewId = Boolean(typeof req.body.ai_preview_id === 'string' && req.body.ai_preview_id.trim());
        const hasPreviewIndex = req.body.ai_option_index !== undefined && req.body.ai_option_index !== '';
        if (hasPreviewId !== hasPreviewIndex) {
            removeUploadedFiles(req.files);
            return res.status(400).json({ success: false, code: 'AI_PREVIEW_SELECTION_INVALID', message: 'Hãy chọn đúng một mẫu AI trước khi gửi yêu cầu.' });
        }
        let generatedImageUrl = null;
        if (hasPreviewId) {
            const previewId = req.body.ai_preview_id.trim();
            const rawIndex = String(req.body.ai_option_index);
            const optionIndex = /^\d+$/.test(rawIndex) ? Number(rawIndex) : -1;
            const option = await aiPreviewStore.claimOwnedOption(req.user.id, previewId, optionIndex);
            if (!option) {
                removeUploadedFiles(req.files);
                return res.status(400).json({ success: false, code: 'AI_PREVIEW_EXPIRED', message: 'Mẫu AI đã hết hạn hoặc không thuộc tài khoản này. Hãy tạo lại mẫu trước khi gửi yêu cầu.' });
            }
            const targetDirectory = path.resolve(uploadRoot, 'custom-requests');
            await fs.promises.mkdir(targetDirectory, { recursive: true });
            const actualDirectory = await fs.promises.realpath(targetDirectory);
            if (path.resolve(actualDirectory).toLowerCase() !== path.resolve(targetDirectory).toLowerCase()) {
                throw new Error('Unsafe custom request upload directory');
            }
            const extension = path.extname(option.filePath).toLowerCase();
            if (!['.png', '.jpg', '.webp'].includes(extension)) throw new Error('Invalid selected AI image type');
            const filename = `ai-${crypto.randomUUID()}${extension}`;
            generatedImagePath = path.join(targetDirectory, filename);
            await fs.promises.copyFile(option.filePath, generatedImagePath, fs.constants.COPYFILE_EXCL);
            selectedPreviewId = previewId;
            generatedImageUrl = `/uploads/custom-requests/${filename}`;
        }

        await connection.beginTransaction();

        const [result] = await connection.execute(
            `INSERT INTO custom_requests
                (request_code, user_id, product_type, title, description, color, size,
                 quantity, expected_budget, desired_date, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [
                `TEMP-${Date.now()}-${Math.round(Math.random() * 1e9)}`,
                payload.user_id,
                payload.product_type,
                payload.title,
                payload.description,
                payload.color,
                payload.size,
                payload.quantity,
                payload.expected_budget,
                payload.desired_date
            ]
        );

        const requestCode = `YC${String(result.insertId).padStart(6, "0")}`;

        await connection.execute(
            "UPDATE custom_requests SET request_code = ? WHERE id = ?",
            [requestCode, result.insertId]
        );

        const imageValues = (req.files || []).map((file) => [
                result.insertId,
                getImageUrl(file)
            ]);
        if (generatedImageUrl) imageValues.push([result.insertId, generatedImageUrl]);

        if (imageValues.length > 0) {
            await connection.query(
                "INSERT INTO custom_request_images (custom_request_id, image_url) VALUES ?",
                [imageValues]
            );
        }

        await connection.commit();
        committed = true;
        void notifyAdmins({ type: 'handmade_request_new', title: 'Có yêu cầu handmade mới',
            message: `Yêu cầu ${requestCode} đang chờ shop tiếp nhận.`, targetUrl: `/admin/custom-requests/${result.insertId}`,
            dedupeKey: `custom-request:${result.insertId}:created` });
        if (selectedPreviewId) await aiPreviewStore.consumePreview(selectedPreviewId).catch(() => {});

        const [requests] = await db.execute(
            `SELECT id, request_code, user_id, product_type, title, description, color,
                    size, quantity, expected_budget, desired_date, status, admin_note,
                    cancel_reason, cancelled_at, cancelled_by,
                    reject_reason, rejected_at, rejected_by,
                    created_at, updated_at
             FROM custom_requests
             WHERE id = ?`,
            [result.insertId]
        );

        const request = mapRequestRow(requests[0]);
        request.images = await loadRequestImages(result.insertId);

        return res.status(201).json({
            success: true,
            message: "Gửi yêu cầu thành công",
            request_code: requestCode,
            request
        });
    } catch (error) {
        if (!committed) {
            await connection.rollback();
            removeUploadedFiles(req.files);
            if (generatedImagePath) await fs.promises.unlink(generatedImagePath).catch(() => {});
            if (selectedPreviewId) aiPreviewStore.releasePreviewClaim(selectedPreviewId);
        }
        console.error("Create custom request error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi gửi yêu cầu Handmade"
        });
    } finally {
        connection.release();
    }
};

const getMyCustomRequests = async (req, res) => {
    try {
        const [requests] = await db.execute(
            `SELECT id, request_code, product_type, title, quantity, status,
                    admin_note, cancel_reason, cancelled_at, reject_reason, rejected_at,
                    created_at, updated_at
             FROM custom_requests
             WHERE user_id = ?
             ORDER BY created_at DESC`,
            [req.user.id]
        );

        return res.json({
            success: true,
            data: requests.map(mapRequestRow)
        });
    } catch (error) {
        console.error("Get my custom requests error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy yêu cầu của bạn"
        });
    }
};

const getMyCustomRequestDetail = async (req, res) => {
    try {
        const { id } = req.params;
        const [requests] = await db.execute(
            `SELECT id, request_code, user_id, product_type, title, description, color,
                    size, quantity, expected_budget, desired_date, status, admin_note,
                    cancel_reason, cancelled_at, cancelled_by,
                    reject_reason, rejected_at, rejected_by,
                    created_at, updated_at
             FROM custom_requests
             WHERE id = ? AND user_id = ?
             LIMIT 1`,
            [id, req.user.id]
        );

        if (requests.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const request = mapRequestRow(requests[0]);
        request.images = await loadRequestImages(id);
        request.quotation = await loadLatestQuotation(id);
        request.quotation_history = await loadQuotationHistory(id);
        request.order = await loadCustomRequestOrder(id);

        return res.json({
            success: true,
            data: request
        });
    } catch (error) {
        console.error("Get custom request detail error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy chi tiết yêu cầu"
        });
    }
};

const getAdminCustomRequests = async (req, res) => {
    try {
        const { status = "" } = req.query;
        const params = [];
        let whereClause = "";

        if (status) {
            whereClause = "WHERE cr.status = ?";
            params.push(status);
        }

        const [requests] = await db.execute(
            `SELECT cr.id, cr.request_code, cr.product_type, cr.title, cr.quantity,
                    cr.status, cr.admin_note, cr.cancel_reason, cr.cancelled_at,
                    cr.reject_reason, cr.rejected_at, cr.created_at, cr.updated_at,
                    u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone
             FROM custom_requests cr
             JOIN users u ON u.id = cr.user_id
             ${whereClause}
             ORDER BY cr.created_at DESC`,
            params
        );

        return res.json({
            success: true,
            data: requests.map(mapRequestRow)
        });
    } catch (error) {
        console.error("Get admin custom requests error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy danh sách yêu cầu"
        });
    }
};

const getAdminCustomRequestDetail = async (req, res) => {
    try {
        const { id } = req.params;
        const [requests] = await db.execute(
            `SELECT cr.id, cr.request_code, cr.user_id, cr.product_type, cr.title,
                    cr.description, cr.color, cr.size, cr.quantity, cr.expected_budget,
                    cr.desired_date, cr.status, cr.admin_note,
                    cr.cancel_reason, cr.cancelled_at, cr.cancelled_by,
                    cr.reject_reason, cr.rejected_at, cr.rejected_by,
                    cr.created_at, cr.updated_at,
                    u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone
             FROM custom_requests cr
             JOIN users u ON u.id = cr.user_id
             WHERE cr.id = ?
             LIMIT 1`,
            [id]
        );

        if (requests.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const request = mapRequestRow(requests[0]);
        request.images = await loadRequestImages(id);
        request.quotation = await loadLatestQuotation(id);
        request.quotation_history = await loadQuotationHistory(id);
        request.order = await loadCustomRequestOrder(id);

        return res.json({
            success: true,
            data: request
        });
    } catch (error) {
        console.error("Get admin custom request detail error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy chi tiết yêu cầu"
        });
    }
};

const updateAdminCustomRequest = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, admin_note } = req.body;

        if (status && !adminAllowedStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                message: "Trạng thái này chưa được hỗ trợ ở bước hiện tại"
            });
        }

        if (status === "rejected") {
            return res.status(400).json({
                success: false,
                message: "Vui lòng dùng chức năng từ chối yêu cầu và nhập lý do"
            });
        }

        const [currentRows] = await db.execute(
            "SELECT id, status FROM custom_requests WHERE id = ? LIMIT 1",
            [id]
        );

        if (currentRows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const currentStatus = currentRows[0].status;

        if (status === "accepted" && currentStatus !== "pending") {
            return res.status(400).json({
                success: false,
                message: "Chỉ yêu cầu đang chờ tiếp nhận mới có thể chuyển sang đã tiếp nhận"
            });
        }

        if (status === "need_more_info" && !["pending", "accepted"].includes(currentStatus)) {
            return res.status(400).json({
                success: false,
                message: "Chỉ yêu cầu đang chờ hoặc đã tiếp nhận mới có thể yêu cầu bổ sung"
            });
        }

        const nextStatus = status || currentStatus;
        const nextAdminNote = admin_note === undefined ? null : admin_note;

        if (!status) {
            await db.execute('UPDATE custom_requests SET admin_note = COALESCE(?, admin_note) WHERE id = ?', [nextAdminNote, id]);
        } else {
            const [updated] = await db.execute(
                `UPDATE custom_requests SET status = ?, admin_note = COALESCE(?, admin_note) WHERE id = ? AND status = ?`,
                [nextStatus, nextAdminNote, id, currentStatus]
            );
            if (!updated.affectedRows) return res.status(409).json({ success: false, message: 'Yêu cầu vừa được cập nhật. Vui lòng tải lại.' });
        }

        const [requests] = await db.execute(
            `SELECT cr.id, cr.request_code, cr.user_id, cr.product_type, cr.title,
                    cr.description, cr.color, cr.size, cr.quantity, cr.expected_budget,
                    cr.desired_date, cr.status, cr.admin_note,
                    cr.cancel_reason, cr.cancelled_at, cr.cancelled_by,
                    cr.reject_reason, cr.rejected_at, cr.rejected_by,
                    cr.created_at, cr.updated_at,
                    u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone
             FROM custom_requests cr
             JOIN users u ON u.id = cr.user_id
             WHERE cr.id = ?
             LIMIT 1`,
            [id]
        );

        const request = mapRequestRow(requests[0]);
        request.images = await loadRequestImages(id);
        request.quotation = await loadLatestQuotation(id);
        request.quotation_history = await loadQuotationHistory(id);
        request.order = await loadCustomRequestOrder(id);

        return res.json({
            success: true,
            message: "Cập nhật yêu cầu Handmade thành công",
            data: request
        });
    } catch (error) {
        console.error("Update custom request error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi cập nhật yêu cầu"
        });
    }
};

const getCustomRequestPayload = async (requestId, adminView = false) => {
    const selectCustomerFields = adminView
        ? "u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone"
        : "NULL AS customer_name, NULL AS customer_email, NULL AS customer_phone";

    const joinCustomer = adminView ? "JOIN users u ON u.id = cr.user_id" : "LEFT JOIN users u ON u.id = cr.user_id";

    const [requests] = await db.execute(
        `SELECT cr.id, cr.request_code, cr.user_id, cr.product_type, cr.title,
                cr.description, cr.color, cr.size, cr.quantity, cr.expected_budget,
                cr.desired_date, cr.status, cr.admin_note,
                cr.cancel_reason, cr.cancelled_at, cr.cancelled_by,
                cr.reject_reason, cr.rejected_at, cr.rejected_by,
                cr.created_at, cr.updated_at,
                ${selectCustomerFields}
         FROM custom_requests cr
         ${joinCustomer}
         WHERE cr.id = ?
         LIMIT 1`,
        [requestId]
    );

    if (requests.length === 0) {
        return null;
    }

    const request = mapRequestRow(requests[0]);
    request.images = await loadRequestImages(requestId);
    request.quotation = await loadLatestQuotation(requestId);
    request.quotation_history = await loadQuotationHistory(requestId);
    request.order = await loadCustomRequestOrder(requestId);

    return request;
};

const cancelMyCustomRequest = async (req, res) => {
    const connection = await db.getConnection();

    try {
        if (req.user.role !== "customer") {
            return res.status(403).json({
                success: false,
                message: "Chỉ khách hàng mới được hủy yêu cầu Handmade"
            });
        }

        const reason = req.body.reason ? req.body.reason.trim() : "";

        if (!reason) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập lý do hủy yêu cầu"
            });
        }

        await connection.beginTransaction();

        const [requests] = await connection.execute(
            `SELECT cr.id, cr.user_id, cr.status, o.id AS order_id
             FROM custom_requests cr
             LEFT JOIN orders o ON o.custom_request_id = cr.id
             WHERE cr.id = ? AND cr.user_id = ?
             LIMIT 1
             FOR UPDATE`,
            [req.params.id, req.user.id]
        );

        if (requests.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const request = requests[0];

        if (request.order_id || request.status === "converted_to_order") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Yêu cầu này đã chuyển thành đơn hàng. Vui lòng gửi yêu cầu hủy trong trang đơn hàng."
            });
        }

        if (!customerCancelableStatuses.includes(request.status)) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Yêu cầu này không còn ở trạng thái có thể hủy"
            });
        }

        await connection.execute(
            `UPDATE custom_requests
             SET status = 'cancelled',
                 cancel_reason = ?,
                 cancelled_at = NOW(),
                 cancelled_by = ?
             WHERE id = ?`,
            [reason, req.user.id, request.id]
        );

        await connection.execute(
            `UPDATE quotations
             SET status = 'cancelled'
             WHERE custom_request_id = ? AND status IN ('sent', 'adjustment_requested')`,
            [request.id]
        );

        await connection.commit();

        void notifyAdmins({ type: 'handmade_request_cancelled', title: 'Khách đã hủy yêu cầu handmade',
            message: `Yêu cầu ${request.id} đã được khách hủy.`, targetUrl: `/admin/custom-requests/${request.id}`,
            dedupeKey: `custom-request:${request.id}:cancelled` });

        return res.json({
            success: true,
            message: "Đã hủy yêu cầu Handmade",
            data: await getCustomRequestPayload(request.id)
        });
    } catch (error) {
        await connection.rollback();
        console.error("Cancel custom request error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi hủy yêu cầu Handmade"
        });
    } finally {
        connection.release();
    }
};

const rejectQuotation = async (req, res) => {
    const connection = await db.getConnection();

    try {
        if (req.user.role !== "customer") {
            return res.status(403).json({
                success: false,
                message: "Chỉ khách hàng mới được từ chối báo giá"
            });
        }

        const { requestId, quotationId } = req.params;
        const reason = req.body.reason ? req.body.reason.trim() : "";

        if (!reason) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập lý do từ chối báo giá"
            });
        }

        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT cr.id AS request_id, cr.user_id, cr.status AS request_status,
                    q.id AS quotation_id, q.status AS quotation_status
             FROM custom_requests cr
             JOIN quotations q ON q.custom_request_id = cr.id
             WHERE cr.id = ? AND q.id = ? AND cr.user_id = ?
             LIMIT 1
             FOR UPDATE`,
            [requestId, quotationId, req.user.id]
        );

        if (rows.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy báo giá"
            });
        }

        const current = rows[0];

        if (current.quotation_status !== "sent" || current.request_status !== "waiting_quotation") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Báo giá này đã được xử lý hoặc không còn chờ xác nhận"
            });
        }

        await connection.execute(
            `UPDATE quotations
             SET status = 'rejected',
                 rejection_reason = ?,
                 rejected_at = NOW()
             WHERE id = ?`,
            [reason, quotationId]
        );

        await connection.execute(
            `UPDATE custom_requests
             SET status = 'rejected',
                 reject_reason = ?,
                 rejected_at = NOW(),
                 rejected_by = ?
             WHERE id = ?`,
            [reason, req.user.id, requestId]
        );

        await connection.commit();

        return res.json({
            success: true,
            message: "Đã từ chối báo giá",
            data: await getCustomRequestPayload(requestId)
        });
    } catch (error) {
        await connection.rollback();
        console.error("Reject quotation error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi từ chối báo giá"
        });
    } finally {
        connection.release();
    }
};

const rejectAdminCustomRequest = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const reason = req.body.reason ? req.body.reason.trim() : "";
        const adminNote = req.body.admin_note === undefined ? null : String(req.body.admin_note).trim();

        if (!reason) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập lý do từ chối yêu cầu"
            });
        }

        await connection.beginTransaction();

        const [requests] = await connection.execute(
            `SELECT cr.id, cr.status, o.id AS order_id
             FROM custom_requests cr
             LEFT JOIN orders o ON o.custom_request_id = cr.id
             WHERE cr.id = ?
             LIMIT 1
             FOR UPDATE`,
            [req.params.id]
        );

        if (requests.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const request = requests[0];

        if (request.order_id || request.status === "converted_to_order") {
            await connection.rollback();
            return res.status(409).json({
                success: false,
                message: "Yêu cầu đã chuyển thành đơn hàng, không thể từ chối ở trang yêu cầu."
            });
        }

        if (request.status !== "pending") {
            await connection.rollback();
            return res.status(409).json({
                success: false,
                message: "Chỉ yêu cầu đang chờ tiếp nhận mới có thể bị từ chối. Trạng thái yêu cầu đã thay đổi."
            });
        }

        const [updated] = await connection.execute(
            `UPDATE custom_requests
             SET status = 'rejected',
                 admin_note = COALESCE(?, admin_note),
                 reject_reason = ?,
                 rejected_at = NOW(),
                 rejected_by = ?
             WHERE id = ? AND status = 'pending'`,
            [adminNote || null, reason, req.user.id, request.id]
        );

        if (!updated.affectedRows) {
            await connection.rollback();
            return res.status(409).json({
                success: false,
                message: "Yêu cầu vừa được cập nhật. Vui lòng tải lại trước khi từ chối."
            });
        }

        await connection.execute(
            `UPDATE quotations
             SET status = 'cancelled'
             WHERE custom_request_id = ? AND status IN ('sent', 'adjustment_requested')`,
            [request.id]
        );

        await connection.commit();

        return res.json({
            success: true,
            message: "Đã từ chối yêu cầu Handmade",
            data: await getCustomRequestPayload(request.id, true)
        });
    } catch (error) {
        await connection.rollback();
        console.error("Reject custom request error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi từ chối yêu cầu"
        });
    } finally {
        connection.release();
    }
};

const createAdminQuotation = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const { id } = req.params;
        let unitPriceCents;
        let shippingFeeCents;
        try { unitPriceCents = parseVndCents(req.body.unit_price); } catch {
            return res.status(400).json({ success: false, message: "Đơn giá không hợp lệ" });
        }
        const quantity = Number(req.body.quantity);
        try {
            shippingFeeCents = parseVndCents(req.body.shipping_fee === undefined || req.body.shipping_fee === "" ? "0" : req.body.shipping_fee);
        } catch {
            return res.status(400).json({ success: false, message: "Phí vận chuyển không hợp lệ" });
        }
        const note = req.body.note ? req.body.note.trim() : null;

        if (unitPriceCents <= 0n) {
            return res.status(400).json({
                success: false,
                message: "Đơn giá phải lớn hơn 0"
            });
        }

        if (!Number.isInteger(quantity) || quantity <= 0) {
            return res.status(400).json({
                success: false,
                message: "Số lượng phải lớn hơn 0"
            });
        }

        let unitPrice;
        let shippingFee;
        let totalAmount;
        try {
            unitPrice = formatVndCents(unitPriceCents);
            shippingFee = formatVndCents(shippingFeeCents);
            totalAmount = formatVndCents(unitPriceCents * BigInt(quantity) + shippingFeeCents);
        } catch {
            return res.status(400).json({ success: false, message: "Tổng báo giá vượt giới hạn hỗ trợ" });
        }

        await connection.beginTransaction();

        const [requests] = await connection.execute(
            `SELECT id, user_id, status
             FROM custom_requests
             WHERE id = ?
             LIMIT 1
             FOR UPDATE`,
            [id]
        );

        if (requests.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        if (!["design_approved", "quotation_adjustment_requested"].includes(requests[0].status)) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Chỉ có thể gửi báo giá khi khách đã duyệt mẫu hoặc yêu cầu điều chỉnh báo giá"
            });
        }

        const [existingQuotations] = await connection.execute(
            "SELECT id, status FROM quotations WHERE custom_request_id = ? ORDER BY id DESC LIMIT 1",
            [id]
        );

        if (existingQuotations.length > 0 && existingQuotations[0].status !== "adjustment_requested") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Chỉ có thể gửi lại báo giá khi khách hàng yêu cầu điều chỉnh"
            });
        }

        const [result] = await connection.execute(
            `INSERT INTO quotations
                (custom_request_id, quotation_code, unit_price, quantity, shipping_fee,
                 total_amount, note, status, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?)`,
            [
                id,
                `TEMP-${Date.now()}-${Math.round(Math.random() * 1e9)}`,
                unitPrice,
                quantity,
                shippingFee,
                totalAmount,
                note,
                req.user.id
            ]
        );

        const quotationCode = `BG${String(result.insertId).padStart(6, "0")}`;

        await connection.execute(
            "UPDATE quotations SET quotation_code = ? WHERE id = ?",
            [quotationCode, result.insertId]
        );

        await connection.execute(
            "UPDATE custom_requests SET status = 'waiting_quotation' WHERE id = ?",
            [id]
        );

        await connection.commit();

        void createForUser({ userId: requests[0].user_id, type: 'quotation_sent', title: 'Shop đã gửi báo giá',
            message: `Báo giá ${quotationCode} đã sẵn sàng để bạn xem.`, targetUrl: `/custom-requests/${id}`,
            dedupeKey: `quotation:${result.insertId}:sent` });

        return res.status(201).json({
            success: true,
            message: "Gửi báo giá thành công",
            data: {
                quotation: await loadLatestQuotation(id),
                request_status: "waiting_quotation",
                request_status_label: statusLabels.waiting_quotation
            }
        });
    } catch (error) {
        await connection.rollback();
        console.error("Create quotation error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi gửi báo giá"
        });
    } finally {
        connection.release();
    }
};
const confirmQuotation = async (req, res) => {
    const connection = await db.getConnection();

    try {
        if (req.user.role !== "customer") {
            return res.status(403).json({
                success: false,
                message: "Chỉ khách hàng mới được xác nhận báo giá"
            });
        }

        const { requestId, quotationId } = req.params;

        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT cr.id AS request_id, cr.user_id, cr.status AS request_status,
                    q.id AS quotation_id, q.status AS quotation_status
             FROM custom_requests cr
             JOIN quotations q ON q.custom_request_id = cr.id
             WHERE cr.id = ? AND q.id = ? AND cr.user_id = ?
             LIMIT 1
             FOR UPDATE`,
            [requestId, quotationId, req.user.id]
        );

        if (rows.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy báo giá"
            });
        }

        const current = rows[0];

        if (current.quotation_status !== "sent" || current.request_status !== "waiting_quotation") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Báo giá này đã được xử lý hoặc không còn chờ xác nhận"
            });
        }

        await connection.execute(
            "UPDATE quotations SET status = 'confirmed', confirmed_at = NOW() WHERE id = ?",
            [quotationId]
        );

        await connection.execute(
            "UPDATE custom_requests SET status = 'quotation_confirmed' WHERE id = ?",
            [requestId]
        );

        await connection.commit();

        void notifyAdmins({ type: 'handmade_offer_accepted', title: 'Khách đã xác nhận báo giá handmade',
            message: 'Khách đã chấp nhận báo giá và mẫu liên quan; chờ chuẩn bị thanh toán cọc.',
            targetUrl: `/admin/custom-requests/${requestId}`, dedupeKey: `quotation:${quotationId}:confirmed` });

        return res.json({
            success: true,
            message: "Đã xác nhận báo giá",
            data: {
                quotation: await loadLatestQuotation(requestId),
                request_status: "quotation_confirmed",
                request_status_label: statusLabels.quotation_confirmed
            }
        });
    } catch (error) {
        await connection.rollback();
        console.error("Confirm quotation error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi xác nhận báo giá"
        });
    } finally {
        connection.release();
    }
};

const requestQuotationAdjustment = async (req, res) => {
    const connection = await db.getConnection();

    try {
        if (req.user.role !== "customer") {
            return res.status(403).json({
                success: false,
                message: "Chỉ khách hàng mới được yêu cầu điều chỉnh báo giá"
            });
        }

        const { requestId, quotationId } = req.params;
        const adjustmentNote = req.body.adjustment_note ? req.body.adjustment_note.trim() : "";

        if (!adjustmentNote) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập nội dung cần điều chỉnh"
            });
        }

        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT cr.id AS request_id, cr.user_id, cr.status AS request_status,
                    q.id AS quotation_id, q.status AS quotation_status
             FROM custom_requests cr
             JOIN quotations q ON q.custom_request_id = cr.id
             WHERE cr.id = ? AND q.id = ? AND cr.user_id = ?
             LIMIT 1
             FOR UPDATE`,
            [requestId, quotationId, req.user.id]
        );

        if (rows.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy báo giá"
            });
        }

        const current = rows[0];

        if (current.quotation_status !== "sent" || current.request_status !== "waiting_quotation") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Báo giá này đã được xử lý hoặc không còn chờ xác nhận"
            });
        }

        await connection.execute(
            `UPDATE quotations
             SET status = 'adjustment_requested',
                 adjustment_note = ?,
                 adjustment_requested_at = NOW()
             WHERE id = ?`,
            [adjustmentNote, quotationId]
        );

        await connection.execute(
            "UPDATE custom_requests SET status = 'quotation_adjustment_requested' WHERE id = ?",
            [requestId]
        );

        await connection.commit();

        void notifyAdmins({ type: 'handmade_revision_requested', title: 'Khách yêu cầu điều chỉnh báo giá',
            message: 'Khách đã gửi yêu cầu điều chỉnh báo giá handmade.', targetUrl: `/admin/custom-requests/${requestId}`,
            dedupeKey: `quotation:${quotationId}:adjustment-requested` });

        return res.json({
            success: true,
            message: "Đã gửi yêu cầu điều chỉnh báo giá",
            data: {
                quotation: await loadLatestQuotation(requestId),
                request_status: "quotation_adjustment_requested",
                request_status_label: statusLabels.quotation_adjustment_requested
            }
        });
    } catch (error) {
        await connection.rollback();
        console.error("Request quotation adjustment error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi yêu cầu điều chỉnh báo giá"
        });
    } finally {
        connection.release();
    }
};
const getRequestMessages = async (req, res) => {
    try {
        const { id } = req.params;
        const request = await canAccessCustomRequest(id, req.user);

        if (!request) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const [messages] = await db.execute(
            `SELECT rm.id, rm.custom_request_id, rm.sender_id, rm.message, rm.created_at,
                    u.full_name AS sender_name, u.role AS sender_role
             FROM request_messages rm
             JOIN users u ON u.id = rm.sender_id
             WHERE rm.custom_request_id = ?
             ORDER BY rm.created_at ASC, rm.id ASC`,
            [id]
        );

        return res.json({
            success: true,
            data: messages.map(mapMessageRow)
        });
    } catch (error) {
        console.error("Get request messages error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy nội dung trao đổi"
        });
    }
};

const createRequestMessage = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const { id } = req.params;
        const message = req.body.message ? req.body.message.trim() : "";

        if (!message) {
            return res.status(400).json({
                success: false,
                message: "Nội dung tin nhắn không được để trống"
            });
        }

        await connection.beginTransaction();

        const [requests] = await connection.execute(
            `SELECT id, user_id, status
             FROM custom_requests
             WHERE id = ?
             LIMIT 1
             FOR UPDATE`,
            [id]
        );

        if (requests.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const request = requests[0];

        if (req.user.role !== "admin" && Number(request.user_id) !== Number(req.user.id)) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const [result] = await connection.execute(
            `INSERT INTO request_messages (custom_request_id, sender_id, message)
             VALUES (?, ?, ?)`,
            [id, req.user.id, message]
        );

        if (req.user.role === "admin" && request.status === "accepted") {
            await connection.execute(
                "UPDATE custom_requests SET status = 'discussing' WHERE id = ?",
                [id]
            );
        }

        await connection.commit();

        const [messages] = await db.execute(
            `SELECT rm.id, rm.custom_request_id, rm.sender_id, rm.message, rm.created_at,
                    u.full_name AS sender_name, u.role AS sender_role
             FROM request_messages rm
             JOIN users u ON u.id = rm.sender_id
             WHERE rm.id = ?
             LIMIT 1`,
            [result.insertId]
        );

        return res.status(201).json({
            success: true,
            message: "Gửi tin nhắn thành công",
            data: mapMessageRow(messages[0])
        });
    } catch (error) {
        await connection.rollback();
        console.error("Create request message error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi gửi tin nhắn"
        });
    } finally {
        connection.release();
    }
};

module.exports = {
    createCustomRequest,
    getMyCustomRequests,
    getMyCustomRequestDetail,
    getAdminCustomRequests,
    getAdminCustomRequestDetail,
    updateAdminCustomRequest,
    rejectAdminCustomRequest,
    cancelMyCustomRequest,
    createAdminQuotation,
    confirmQuotation,
    rejectQuotation,
    requestQuotationAdjustment,
    getRequestMessages,
    createRequestMessage
};





