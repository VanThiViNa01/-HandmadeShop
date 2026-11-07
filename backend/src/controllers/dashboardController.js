const db = require("../config/database");
const { calculateOrderCollection } = require("../services/dashboardRevenue");

const orderStatusLabels = {
    pending: "Chờ xác nhận",
    confirmed: "Chờ lấy hàng",
    processing: "Đang chuẩn bị",
    ready: "Sẵn sàng giao hàng",
    shipping: "Đang giao hàng",
    delivered: "Đã giao hàng",
    completed: "Hoàn thành",
    cancelled: "Đã hủy"
};

const handmadeOrderStatusLabels = {
    pending: "Chờ xác nhận đơn",
    confirmed: "Chờ thực hiện",
    processing: "Đang làm sản phẩm handmade",
    ready: "Sản phẩm đã hoàn thiện",
    shipping: "Đang giao hàng",
    delivered: "Đã giao hàng",
    completed: "Hoàn thành đơn hàng",
    cancelled: "Đã hủy"
};

const getOrderStatusLabel = (order) => order.custom_request_id
    ? handmadeOrderStatusLabels[order.order_status] || orderStatusLabels[order.order_status] || order.order_status
    : order.order_status === 'pending' && order.payment_method === 'bank_transfer'
        && ['pending', 'unpaid'].includes(order.payment_status)
        ? 'Chờ thanh toán'
        : orderStatusLabels[order.order_status] || order.order_status;

const customRequestStatusLabels = {
    pending: "Chờ tiếp nhận",
    need_more_info: "Cần bổ sung thông tin",
    accepted: "Đã tiếp nhận",
    discussing: "Đang trao đổi",
    designing: "Đang thiết kế mẫu",
    waiting_design_approval: "Chờ khách duyệt mẫu",
    revision_requested: "Yêu cầu chỉnh sửa",
    design_approved: "Đã duyệt mẫu",
    waiting_quotation: "Chờ xác nhận báo giá",
    quotation_confirmed: "Đã xác nhận báo giá",
    converted_to_order: "Đã chuyển thành đơn hàng",
    rejected: "Đã từ chối",
    cancelled: "Đã hủy"
};

const getCount = async (sql, params = []) => {
    const [rows] = await db.execute(sql, params);
    return Number(rows[0]?.total || 0);
};

const getMoneyValue = async (sql, params = []) => {
    const [rows] = await db.execute(sql, params);
    return Number(rows[0]?.total || 0);
};

const getDashboardSummary = async (req, res) => {
    try {
        const [
            products,
            orders,
            customRequests,
            customers,
            pendingOrders,
            pendingCustomRequests,
            revisionRequests,
            collectedRevenue,
            collectedToday,
            collectedThisMonth,
            orderCollectionRows
        ] = await Promise.all([
            getCount("SELECT COUNT(*) AS total FROM products"),
            getCount("SELECT COUNT(*) AS total FROM orders"),
            getCount("SELECT COUNT(*) AS total FROM custom_requests"),
            getCount("SELECT COUNT(*) AS total FROM users WHERE role = 'customer' AND status = 'active'"),
            getCount("SELECT COUNT(*) AS total FROM orders WHERE order_status = 'pending'"),
            getCount("SELECT COUNT(*) AS total FROM custom_requests WHERE status = 'pending'"),
            getCount("SELECT COUNT(*) AS total FROM custom_requests WHERE status IN ('revision_requested', 'need_more_info')"),
            getMoneyValue("SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE status = 'paid'"),
            getMoneyValue("SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE status = 'paid' AND DATE(paid_at) = CURDATE()"),
            getMoneyValue("SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE status = 'paid' AND YEAR(paid_at) = YEAR(CURDATE()) AND MONTH(paid_at) = MONTH(CURDATE())"),
            db.execute(`SELECT o.order_status, o.total_amount,
                    COALESCE(SUM(CASE WHEN p.status = 'paid' THEN p.amount ELSE 0 END), 0) AS paid_amount
                FROM orders o
                LEFT JOIN payments p ON p.order_id = o.id
                GROUP BY o.id, o.order_status, o.total_amount`)
        ]);
        const [orderRows] = orderCollectionRows;
        const collection = calculateOrderCollection(orderRows);

        const [recentOrders] = await db.execute(
            `SELECT
                o.id, o.custom_request_id, o.order_code, o.total_amount, o.payment_method, o.payment_status, o.order_status, o.created_at,
                u.full_name AS customer_name
             FROM orders o
             JOIN users u ON u.id = o.user_id
             ORDER BY o.created_at DESC
             LIMIT 5`
        );

        const [recentCustomRequests] = await db.execute(
            `SELECT
                cr.id, cr.request_code, cr.title, cr.status, cr.created_at,
                u.full_name AS customer_name
             FROM custom_requests cr
             JOIN users u ON u.id = cr.user_id
             ORDER BY cr.created_at DESC
             LIMIT 5`
        );

        const [revenueTrend] = await db.execute(
            `SELECT DATE(paid_at) AS revenue_date, COALESCE(SUM(amount), 0) AS total
             FROM payments
             WHERE status = 'paid'
               AND paid_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
             GROUP BY DATE(paid_at)
             ORDER BY revenue_date ASC`
        );

        const [orderStatusStats] = await db.execute(
            `SELECT order_status, COUNT(*) AS total
             FROM orders
             GROUP BY order_status
             ORDER BY total DESC`
        );

        return res.json({
            success: true,
            data: {
                summary: {
                    products,
                    orders,
                    customRequests,
                    customers
                },
                needAttention: {
                    pendingOrders,
                    pendingCustomRequests,
                    revisionRequests
                },
                revenue: {
                    expected: collection.expected,
                    collected: collectedRevenue,
                    activeCollected: collection.activeCollected,
                    receivable: collection.receivable,
                    activeOrderCount: collection.activeOrderCount,
                    cancelledCollected: collection.cancelledCollected,
                    overCollected: collection.overCollected,
                    today: collectedToday,
                    thisMonth: collectedThisMonth
                },
                revenueTrend: revenueTrend.map((item) => ({
                    date: item.revenue_date,
                    total: Number(item.total || 0)
                })),
                orderStatusStats: orderStatusStats.map((item) => ({
                    status: item.order_status,
                    label: orderStatusLabels[item.order_status] || item.order_status,
                    total: Number(item.total || 0)
                })),
                recentOrders: recentOrders.map((order) => ({
                    ...order,
                    order_status_label: getOrderStatusLabel(order)
                })),
                recentCustomRequests: recentCustomRequests.map((request) => ({
                    ...request,
                    status_label: customRequestStatusLabels[request.status] || request.status
                }))
            }
        });
    } catch (error) {
        console.error("Get dashboard summary error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy dữ liệu tổng quan"
        });
    }
};

const topProductRanges = Object.freeze({
    '7d': 7,
    '30d': 30,
    '90d': 90
});

const createGetTopProducts = ({ db: database = db } = {}) => async (req, res) => {
    const range = req.query?.range || '30d';
    const requestedLimit = req.query?.limit == null ? 5 : Number(req.query.limit);
    if (!['7d', '30d', '90d', 'all'].includes(range)) {
        return res.status(400).json({ success: false, message: 'Khoảng thời gian không hợp lệ.' });
    }
    if (![5, 10].includes(requestedLimit)) {
        return res.status(400).json({ success: false, message: 'Số lượng sản phẩm chỉ được là 5 hoặc 10.' });
    }

    try {
        const dateCondition = range === 'all'
            ? ''
            : `AND o.created_at >= DATE_SUB(NOW(), INTERVAL ${topProductRanges[range]} DAY)`;
        const [rows] = await database.execute(
            `SELECT oi.product_id AS productId,
                    COALESCE(p.name, MAX(oi.product_name)) AS productName,
                    SUM(oi.quantity) AS quantitySold,
                    SUM(oi.subtotal) AS revenue
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             LEFT JOIN products p ON p.id = oi.product_id
             WHERE oi.product_id IS NOT NULL
               AND o.order_status IN ('delivered', 'completed')
               ${dateCondition}
             GROUP BY oi.product_id, p.name
             ORDER BY quantitySold DESC, revenue DESC, oi.product_id ASC
             LIMIT ?`,
            [requestedLimit]
        );
        return res.json({
            success: true,
            data: rows.map((row) => ({
                productId: Number(row.productId),
                productName: row.productName,
                quantitySold: Number(row.quantitySold || 0),
                revenue: Number(row.revenue || 0)
            }))
        });
    } catch (error) {
        console.error('Get dashboard top products error:', error.code || 'DB_ERROR');
        return res.status(500).json({ success: false, message: 'Không thể tải thống kê sản phẩm bán chạy.' });
    }
};

const getTopProducts = createGetTopProducts();

const getCustomers = async (req, res) => {
    try {
        const [customers] = await db.execute(
            `SELECT id, full_name, email, phone, status, created_at
             FROM users
             WHERE role = 'customer' AND status = 'active'
             ORDER BY created_at DESC`
        );

        return res.json({
            success: true,
            data: customers
        });
    } catch (error) {
        console.error("Get customers error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi lấy danh sách khách hàng"
        });
    }
};

const deleteCustomer = async (req, res) => {
    try {
        const customerId = Number(req.params.id);

        if (!Number.isInteger(customerId) || customerId <= 0) {
            return res.status(400).json({
                success: false,
                message: "Mã khách hàng không hợp lệ"
            });
        }

        const [customers] = await db.execute(
            "SELECT id, status FROM users WHERE id = ? AND role = 'customer' LIMIT 1",
            [customerId]
        );

        if (customers.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Không tìm thấy khách hàng"
            });
        }

        if (customers[0].status !== "active") {
            return res.status(400).json({
                success: false,
                message: "Khách hàng này đã được xóa hoặc đang bị khóa"
            });
        }

        await db.execute(
            "UPDATE users SET status = 'inactive' WHERE id = ? AND role = 'customer'",
            [customerId]
        );

        return res.json({
            success: true,
            message: "Xóa khách hàng thành công"
        });
    } catch (error) {
        console.error("Delete customer error:", error);
        return res.status(500).json({
            success: false,
            message: "Có lỗi hệ thống khi xóa khách hàng"
        });
    }
};
module.exports = {
    getDashboardSummary,
    getTopProducts,
    createGetTopProducts,
    getCustomers,
    deleteCustomer
};



