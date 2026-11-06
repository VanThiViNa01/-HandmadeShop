const fs = require("fs");
const db = require("../config/database");
const { createForUser, notifyAdmins } = require('../services/notificationService');

const sampleStatusLabels = {
    pending: "Chờ khách duyệt mẫu",
    revision_requested: "Yêu cầu chỉnh sửa",
    approved: "Đã duyệt"
};

const requestStatusLabels = {
    waiting_design_approval: "Chờ khách duyệt mẫu",
    revision_requested: "Yêu cầu chỉnh sửa",
    design_approved: "Đã duyệt mẫu"
};

const allowedUploadRequestStatuses = ["accepted", "discussing", "revision_requested"];
const blockedRequestStatuses = ["rejected", "cancelled", "converted_to_order"];

const removeUploadedFile = (file) => {
    if (file && file.path) {
        fs.unlink(file.path, () => {});
    }
};

const getImageUrl = (file) => `/uploads/design-samples/${file.filename}`;

const mapSampleRow = (row) => ({
    ...row,
    status_label: sampleStatusLabels[row.status] || row.status,
    revisions: []
});

const attachRevisions = async (samples) => {
    if (samples.length === 0) {
        return samples;
    }

    const sampleIds = samples.map((sample) => sample.id);
    const [revisions] = await db.query(
        `SELECT dr.id, dr.design_sample_id, dr.customer_id, dr.content, dr.created_at,
                u.full_name AS customer_name
         FROM design_revisions dr
         JOIN users u ON u.id = dr.customer_id
         WHERE dr.design_sample_id IN (?)
         ORDER BY dr.created_at ASC, dr.id ASC`,
        [sampleIds]
    );

    const revisionMap = revisions.reduce((map, revision) => {
        if (!map[revision.design_sample_id]) {
            map[revision.design_sample_id] = [];
        }
        map[revision.design_sample_id].push(revision);
        return map;
    }, {});

    return samples.map((sample) => ({
        ...sample,
        revisions: revisionMap[sample.id] || []
    }));
};

const getAccessibleRequest = async (requestId, user, connection = db, lock = false) => {
    const query = `SELECT id, user_id, status
                   FROM custom_requests
                   WHERE id = ?
                   LIMIT 1${lock ? " FOR UPDATE" : ""}`;
    const [requests] = await connection.execute(query, [requestId]);

    if (requests.length === 0) {
        return null;
    }

    const request = requests[0];

    if (user.role !== "admin" && Number(request.user_id) !== Number(user.id)) {
        return null;
    }

    return request;
};

const getDesignSamples = async (req, res) => {
    try {
        const { id } = req.params;
        const request = await getAccessibleRequest(id, req.user);

        if (!request) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        const [rows] = await db.execute(
            `SELECT ds.id, ds.custom_request_id, ds.version, ds.image_url, ds.note,
                    ds.status, ds.created_by, ds.created_at, ds.updated_at,
                    u.full_name AS creator_name
             FROM design_samples ds
             JOIN users u ON u.id = ds.created_by
             WHERE ds.custom_request_id = ?
             ORDER BY ds.version ASC`,
            [id]
        );

        const samples = await attachRevisions(rows.map(mapSampleRow));

        return res.json({
            success: true,
            data: samples
        });
    } catch (error) {
        console.error("Get design samples error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy mẫu thiết kế"
        });
    }
};

const createDesignSample = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const { id } = req.params;
        const note = req.body.note ? req.body.note.trim() : null;

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng upload ảnh mẫu thiết kế"
            });
        }

        if (note && note.length > 1000) {
            removeUploadedFile(req.file);
            return res.status(400).json({
                success: false,
                message: "Ghi chú mẫu thiết kế tối đa 1000 ký tự"
            });
        }

        await connection.beginTransaction();

        const request = await getAccessibleRequest(id, req.user, connection, true);

        if (!request) {
            await connection.rollback();
            removeUploadedFile(req.file);
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        if (!allowedUploadRequestStatuses.includes(request.status)) {
            await connection.rollback();
            removeUploadedFile(req.file);
            return res.status(400).json({
                success: false,
                message: "Chỉ có thể gửi mẫu khi yêu cầu đã tiếp nhận, đang trao đổi hoặc đang chờ chỉnh sửa"
            });
        }

        const [versionRows] = await connection.execute(
            "SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM design_samples WHERE custom_request_id = ?",
            [id]
        );
        const nextVersion = versionRows[0].next_version;

        const [result] = await connection.execute(
            `INSERT INTO design_samples
                (custom_request_id, version, image_url, note, status, created_by)
             VALUES (?, ?, ?, ?, 'pending', ?)`,
            [id, nextVersion, getImageUrl(req.file), note, req.user.id]
        );

        await connection.execute(
            "UPDATE custom_requests SET status = 'waiting_design_approval' WHERE id = ?",
            [id]
        );

        await connection.commit();

        void createForUser({ userId: request.user_id, type: 'handmade_sample_sent', title: 'Shop đã gửi mẫu thiết kế',
            message: `Mẫu thiết kế phiên bản ${nextVersion} đã sẵn sàng để bạn xem.`, targetUrl: `/custom-requests/${id}`,
            dedupeKey: `design-sample:${result.insertId}:sent` });

        const [rows] = await db.execute(
            `SELECT ds.id, ds.custom_request_id, ds.version, ds.image_url, ds.note,
                    ds.status, ds.created_by, ds.created_at, ds.updated_at,
                    u.full_name AS creator_name
             FROM design_samples ds
             JOIN users u ON u.id = ds.created_by
             WHERE ds.id = ?
             LIMIT 1`,
            [result.insertId]
        );

        const sample = (await attachRevisions(rows.map(mapSampleRow)))[0];

        return res.status(201).json({
            success: true,
            message: `Gửi mẫu thiết kế #${nextVersion} thành công`,
            data: sample
        });
    } catch (error) {
        await connection.rollback();
        removeUploadedFile(req.file);
        console.error("Create design sample error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi gửi mẫu thiết kế"
        });
    } finally {
        connection.release();
    }
};

const approveDesignSample = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const { id, sampleId } = req.params;

        if (req.user.role !== "customer") {
            return res.status(403).json({
                success: false,
                message: "Chỉ khách hàng sở hữu yêu cầu mới được duyệt mẫu"
            });
        }

        await connection.beginTransaction();

        const request = await getAccessibleRequest(id, req.user, connection, true);

        if (!request) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        if (blockedRequestStatuses.includes(request.status)) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Không thể duyệt mẫu ở trạng thái yêu cầu hiện tại"
            });
        }

        const [samples] = await connection.execute(
            `SELECT id, custom_request_id, version, status
             FROM design_samples
             WHERE id = ? AND custom_request_id = ?
             LIMIT 1
             FOR UPDATE`,
            [sampleId, id]
        );

        if (samples.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy mẫu thiết kế"
            });
        }

        const sample = samples[0];

        const [latestRows] = await connection.execute(
            "SELECT id FROM design_samples WHERE custom_request_id = ? ORDER BY version DESC LIMIT 1",
            [id]
        );

        if (Number(latestRows[0].id) !== Number(sample.id) || sample.status !== "pending" || request.status !== "waiting_design_approval") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Chỉ mẫu mới nhất đang chờ duyệt mới có thể được duyệt"
            });
        }

        await connection.execute(
            "UPDATE design_samples SET status = 'approved' WHERE id = ?",
            [sampleId]
        );

        await connection.execute(
            "UPDATE custom_requests SET status = 'design_approved' WHERE id = ?",
            [id]
        );

        await connection.commit();

        void notifyAdmins({ type: 'handmade_sample_approved', title: 'Khách đã duyệt mẫu thiết kế',
            message: 'Khách đã chấp nhận mẫu; shop có thể tiếp tục hoàn thiện báo giá.', targetUrl: `/admin/custom-requests/${id}`,
            dedupeKey: `design-sample:${sampleId}:approved` });

        return res.json({
            success: true,
            message: "Duyệt mẫu thiết kế thành công",
            request_status: "design_approved",
            request_status_label: requestStatusLabels.design_approved
        });
    } catch (error) {
        await connection.rollback();
        console.error("Approve design sample error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi duyệt mẫu thiết kế"
        });
    } finally {
        connection.release();
    }
};

const requestDesignRevision = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const { id, sampleId } = req.params;
        const content = req.body.content ? req.body.content.trim() : "";

        if (req.user.role !== "customer") {
            return res.status(403).json({
                success: false,
                message: "Chỉ khách hàng sở hữu yêu cầu mới được yêu cầu chỉnh sửa mẫu"
            });
        }

        if (!content) {
            return res.status(400).json({
                success: false,
                message: "Vui lòng nhập nội dung cần chỉnh sửa"
            });
        }

        if (content.length > 1000) {
            return res.status(400).json({
                success: false,
                message: "Nội dung chỉnh sửa tối đa 1000 ký tự"
            });
        }

        await connection.beginTransaction();

        const request = await getAccessibleRequest(id, req.user, connection, true);

        if (!request) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy yêu cầu Handmade"
            });
        }

        if (blockedRequestStatuses.includes(request.status)) {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Không thể yêu cầu chỉnh sửa ở trạng thái hiện tại"
            });
        }

        const [samples] = await connection.execute(
            `SELECT id, custom_request_id, version, status
             FROM design_samples
             WHERE id = ? AND custom_request_id = ?
             LIMIT 1
             FOR UPDATE`,
            [sampleId, id]
        );

        if (samples.length === 0) {
            await connection.rollback();
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy mẫu thiết kế"
            });
        }

        const sample = samples[0];

        const [latestRows] = await connection.execute(
            "SELECT id FROM design_samples WHERE custom_request_id = ? ORDER BY version DESC LIMIT 1",
            [id]
        );

        if (Number(latestRows[0].id) !== Number(sample.id) || sample.status !== "pending" || request.status !== "waiting_design_approval") {
            await connection.rollback();
            return res.status(400).json({
                success: false,
                message: "Chỉ mẫu mới nhất đang chờ duyệt mới có thể yêu cầu chỉnh sửa"
            });
        }

        await connection.execute(
            `INSERT INTO design_revisions (design_sample_id, customer_id, content)
             VALUES (?, ?, ?)`,
            [sampleId, req.user.id, content]
        );

        await connection.execute(
            "UPDATE design_samples SET status = 'revision_requested' WHERE id = ?",
            [sampleId]
        );

        await connection.execute(
            "UPDATE custom_requests SET status = 'revision_requested' WHERE id = ?",
            [id]
        );

        await connection.commit();

        void notifyAdmins({ type: 'handmade_revision_requested', title: 'Khách yêu cầu chỉnh sửa mẫu',
            message: 'Khách đã gửi nội dung cần điều chỉnh cho mẫu thiết kế.', targetUrl: `/admin/custom-requests/${id}`,
            dedupeKey: `design-sample:${sampleId}:revision` });

        return res.status(201).json({
            success: true,
            message: "Đã gửi yêu cầu chỉnh sửa mẫu",
            request_status: "revision_requested",
            request_status_label: requestStatusLabels.revision_requested
        });
    } catch (error) {
        await connection.rollback();
        console.error("Request design revision error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi gửi yêu cầu chỉnh sửa"
        });
    } finally {
        connection.release();
    }
};

module.exports = {
    getDesignSamples,
    createDesignSample,
    approveDesignSample,
    requestDesignRevision
};
