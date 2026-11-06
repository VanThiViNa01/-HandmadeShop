const db = require("../config/database");
const { paymentState } = require('../services/paymentService');

const mapReview = (row) => ({
    id: row.id,
    user_id: row.user_id,
    product_id: row.product_id,
    order_id: row.order_id,
    rating: Number(row.rating),
    comment: row.comment,
    created_at: row.created_at,
    updated_at: row.updated_at,
    customer_name: row.customer_name
});

const validateReviewPayload = ({ order_id, product_id, rating, comment }) => {
    const orderId = Number(order_id);
    const productId = Number(product_id);
    const normalizedRating = Number(rating);
    const normalizedComment = typeof comment === "string" ? comment.trim() : "";

    if (!Number.isInteger(orderId) || orderId <= 0) return { error: "Đơn hàng không hợp lệ" };
    if (!Number.isInteger(productId) || productId <= 0) return { error: "Sản phẩm không hợp lệ" };
    if (!Number.isInteger(normalizedRating) || normalizedRating < 1 || normalizedRating > 5) {
        return { error: "Vui lòng chọn số sao từ 1 đến 5" };
    }
    if (normalizedComment.length > 1000) return { error: "Nội dung đánh giá không được vượt quá 1000 ký tự" };

    return {
        value: {
            order_id: orderId,
            product_id: productId,
            rating: normalizedRating,
            comment: normalizedComment || null
        }
    };
};

const createReview = async (req, res) => {
    const connection = await db.getConnection();

    try {
        const validation = validateReviewPayload(req.body);
        if (validation.error) {
            return res.status(400).json({ success: false, message: validation.error });
        }

        const { order_id, product_id, rating, comment } = validation.value;

        await connection.beginTransaction();

        const [orders] = await connection.execute(
            `SELECT *
             FROM orders
             WHERE id = ? AND user_id = ?
             LIMIT 1
             FOR UPDATE`,
            [order_id, req.user.id]
        );

        if (orders.length === 0) {
            await connection.rollback();
            return res.status(404).json({ success: false, message: "Không tìm thấy đơn hàng của bạn" });
        }

        const order = orders[0];
        if (order.order_status !== "completed") {
            await connection.rollback();
            return res.status(400).json({ success: false, message: "Chỉ có thể đánh giá khi đơn hàng đã hoàn thành" });
        }

        const [payments] = await connection.execute(
            `SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE`,
            [order_id]
        );
        let verifiedPayment;
        try {
            verifiedPayment = paymentState(order, payments);
        } catch {
            await connection.rollback();
            return res.status(409).json({ success: false, message: "Thông tin thanh toán cần được cửa hàng đối soát trước khi đánh giá" });
        }
        if (verifiedPayment.paid !== verifiedPayment.total) {
            await connection.rollback();
            return res.status(400).json({ success: false, message: "Chỉ có thể đánh giá khi đơn hàng đã thanh toán đầy đủ" });
        }

        const [items] = await connection.execute(
            `SELECT id
             FROM order_items
             WHERE order_id = ? AND product_id = ? AND product_id IS NOT NULL
             LIMIT 1`,
            [order_id, product_id]
        );

        if (items.length === 0) {
            await connection.rollback();
            return res.status(403).json({ success: false, message: "Sản phẩm không thuộc đơn hàng này hoặc không thể đánh giá" });
        }

        const [products] = await connection.execute(
            "SELECT id FROM products WHERE id = ? LIMIT 1",
            [product_id]
        );

        if (products.length === 0) {
            await connection.rollback();
            return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm" });
        }

        const [existing] = await connection.execute(
            `SELECT id FROM reviews
             WHERE user_id = ? AND product_id = ? AND order_id = ?
             LIMIT 1`,
            [req.user.id, product_id, order_id]
        );

        if (existing.length > 0) {
            await connection.rollback();
            return res.status(409).json({ success: false, message: "Bạn đã đánh giá sản phẩm này trong đơn hàng này" });
        }

        const [result] = await connection.execute(
            `INSERT INTO reviews (user_id, product_id, order_id, rating, comment)
             VALUES (?, ?, ?, ?, ?)`,
            [req.user.id, product_id, order_id, rating, comment]
        );

        await connection.commit();

        const [rows] = await db.execute(
            `SELECT r.id, r.user_id, r.product_id, r.order_id, r.rating, r.comment,
                    r.created_at, r.updated_at, u.full_name AS customer_name
             FROM reviews r
             JOIN users u ON u.id = r.user_id
             WHERE r.id = ?`,
            [result.insertId]
        );

        return res.status(201).json({
            success: true,
            message: "Gửi đánh giá thành công",
            data: mapReview(rows[0])
        });
    } catch (error) {
        await connection.rollback();

        if (error && error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({ success: false, message: "Bạn đã đánh giá sản phẩm này trong đơn hàng này" });
        }

        console.error("Create review error:", error);
        return res.status(500).json({ success: false, message: "Có lỗi hệ thống khi gửi đánh giá" });
    } finally {
        connection.release();
    }
};

const getProductReviews = async (req, res) => {
    try {
        const productId = Number(req.params.id);
        if (!Number.isInteger(productId) || productId <= 0) {
            return res.status(400).json({ success: false, message: "Sản phẩm không hợp lệ" });
        }

        const [[stats]] = await db.execute(
            `SELECT ROUND(COALESCE(AVG(rating), 0), 1) AS average_rating,
                    COUNT(*) AS review_count
             FROM reviews
             WHERE product_id = ?`,
            [productId]
        );

        const [reviews] = await db.execute(
            `SELECT r.id, r.user_id, r.product_id, r.order_id, r.rating, r.comment,
                    r.created_at, r.updated_at, u.full_name AS customer_name
             FROM reviews r
             JOIN users u ON u.id = r.user_id
             WHERE r.product_id = ?
             ORDER BY r.created_at DESC, r.id DESC`,
            [productId]
        );

        return res.json({
            success: true,
            data: {
                average_rating: Number(stats.average_rating || 0),
                review_count: Number(stats.review_count || 0),
                reviews: reviews.map(mapReview)
            }
        });
    } catch (error) {
        console.error("Get product reviews error:", error);
        return res.status(500).json({ success: false, message: "Có lỗi hệ thống khi lấy đánh giá sản phẩm" });
    }
};

module.exports = {
    createReview,
    getProductReviews
};
